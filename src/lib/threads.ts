import { isFileUIPart, isReasoningFileUIPart, isToolUIPart, validateUIMessages } from "ai";
import { Dexie, liveQuery } from "dexie";

import { t } from "@/i18n";
import { blobHash, loadBlob, persistBlobs, storeBlob } from "@/lib/blobs";
import {
  type ChatMessage,
  denyApprovals,
  deriveTitle,
  isCheckpoint,
  isReadable,
  messageText,
  turns,
  unreadableMessage,
  unreadableRow,
  withoutToolMetadata,
} from "@/lib/messages";
import { dataURL } from "@/lib/convert";
import { db, type MessageRow, type Thread, type ThreadRow } from "@/lib/db";
import {
  backupSchema,
  chatSettingsSchema,
  jsonCodec,
  metadataSchema,
  salvage,
} from "@/lib/schemas";
import type { ChatSettings } from "@/lib/settings";
import { createStore, useStoreValue } from "@/lib/store";
import { agentReply } from "@/lib/tools/agents";
import { contentResultSchema } from "@/lib/tools/content";
import { downloadFile, exclusive, memoize, now } from "@/lib/utils";

const importedSettingsSchema = chatSettingsSchema.omit({ mode: true });

/** The messages of a chat in order. */
function messagesOf(threadId: string) {
  return db.messages
    .where("[threadId+position]")
    .between([threadId, Dexie.minKey], [threadId, Dexie.maxKey]);
}

/** The messages of a chat by their primary key, which deletes in one range instead of row by row. */
function messageKeysOf(threadId: string) {
  return db.messages
    .where("[threadId+id]")
    .between([threadId, Dexie.minKey], [threadId, Dexie.maxKey]);
}

async function deleteUnusedBlobs(hashes: string[]) {
  const used = new Set(await db.messages.where("blobs").anyOf(hashes).keys());
  await db.blobs.bulkDelete([...new Set(hashes)].filter((hash) => !used.has(hash)));
}

/** Rewrites the URLs of a message's binary content, in file parts, steered messages and the images of tool results. */
function mapContentURLs(message: ChatMessage, map: (url: string) => string): ChatMessage {
  const parts = message.parts.map((part) => {
    if (isFileUIPart(part) || isReasoningFileUIPart(part)) {
      return { ...part, url: map(part.url) };
    }

    if (part.type === "steering-message") {
      const steered = part.parts.map((item) =>
        isFileUIPart(item) ? { ...item, url: map(item.url) } : item,
      );
      return { ...part, parts: steered };
    }

    if (!isToolUIPart(part) || part.state !== "output-available") {
      return part;
    }

    // the reply of an agent holds the parts of its own tool calls
    const reply = agentReply(part);

    if (reply !== undefined) {
      return { ...part, output: mapContentURLs(reply, map) };
    }

    const result = contentResultSchema.safeParse(part.output);

    if (!result.success) {
      return part;
    }

    const content = result.data.content.map((item) =>
      item.type === "resource_link" ? { ...item, uri: map(item.uri) } : item,
    );
    return { ...part, output: { content } };
  });
  return { ...message, parts };
}

/** The URLs of a message's binary content, collected by the same traversal that rewrites them. */
function contentURLs(message: ChatMessage): string[] {
  const urls: string[] = [];
  mapContentURLs(message, (url) => {
    urls.push(url);
    return url;
  });
  return urls;
}

async function mapContentURLsAsync(
  message: ChatMessage,
  map: (url: string) => Promise<string>,
): Promise<ChatMessage> {
  const urls = [...new Set(contentURLs(message))];
  const mapped = new Map(
    await Promise.all(urls.map(async (url) => [url, await map(url)] as const)),
  );
  return mapContentURLs(message, (url) => mapped.get(url) ?? url);
}

function blobHashes(message: ChatMessage): string[] {
  return contentURLs(message).flatMap((url) => blobHash(url) ?? []);
}

/** The row that stores a message, which for an unreadable one is its unchanged content. */
function toRow(message: ChatMessage, threadId: string, position: number): MessageRow {
  const row = unreadableRow(message) ?? { ...message, blobs: blobHashes(message) };
  return { ...row, threadId, position };
}

/** What a saver last saw of a chat. */
interface Base {
  // the stored revision, undefined for a chat that is not stored yet
  revision?: number;
  // the messages of that revision
  messages: readonly ChatMessage[];
}

/**
 * Replaces a chat and its messages in one transaction, which also stores the blobs they reference,
 * and resolves to the new revision.
 * Without a base, the chat is written as given, as by imports and forks.
 * Given the base a saver last saw, only the messages that were replaced since are written,
 * since the chat replaces a message object whenever it changes.
 * If the stored chat is no longer that base, nothing is written,
 * since the saver would discard the changes of another tab.
 */
function writeThread(
  id: string,
  messages: readonly ChatMessage[],
  build: (existing: Thread | undefined) => Thread,
  base?: Base,
): Promise<number | "deleted" | "changed"> {
  return db.transaction("rw", db.threads, db.messages, db.blobs, async () => {
    const existing = await db.threads.get(id);
    // rows of earlier versions have no revision, which counts as zero
    const stored = existing && (existing.revision ?? 0);

    if (base !== undefined && stored !== base.revision) {
      // a late save of a deleted chat, e.g. of its aborted response, must not restore it
      return stored === undefined ? "deleted" : "changed";
    }

    // the rows of the messages that the other version of the chat lacks at their position
    const rowsBeside = (own: readonly ChatMessage[], other: readonly ChatMessage[] = []) =>
      own.flatMap((message, position) =>
        other[position] === message ? [] : toRow(message, id, position),
      );
    const rows = rowsBeside(messages, base?.messages);
    const stale = base ? rowsBeside(base.messages, messages) : await messagesOf(id).toArray();
    const revision = (stored ?? 0) + 1;
    await db.threads.put({ ...build(existing), revision });
    await persistBlobs(rows.flatMap((row) => row.blobs));
    await db.messages.bulkDelete(stale.map((row) => [id, row.id]));
    await db.messages.bulkPut(rows);
    await deleteUnusedBlobs(stale.flatMap((row) => row.blobs));
    return revision;
  });
}

/** Reads a stored chat, whose settings are the only part that may be outdated. */
function toThread(row: ThreadRow): Thread {
  return { ...row, settings: salvage(chatSettingsSchema, row.settings) };
}

export async function listThreads(): Promise<Thread[]> {
  return (await db.threads.orderBy("updatedAt").reverse().toArray()).map(toThread);
}

const threadList = createStore<Thread[]>([]);

/** Keeps the list of chats up to date, also with changes of other tabs, resolving once it is loaded. */
export function watchThreads(): Promise<void> {
  return new Promise((resolve, reject) => {
    liveQuery(listThreads).subscribe({
      next: (threads) => {
        threadList.set(threads);
        resolve();
      },
      error: reject,
    });
  });
}

/** Calls the listener with the ids of all chats now and after every change, until the returned function is called. */
function watchThreadIds(listener: (ids: ReadonlySet<string>) => void): () => void {
  const notify = () => listener(new Set(threadList.get().map((thread) => thread.id)));
  notify();
  return threadList.subscribe(notify);
}

/**
 * Calls the listener with the ids of the chats that disappear from the list, also when another tab deletes them,
 * until the returned function is called. New and temporary chats are not listed, so they never count.
 */
export function watchDeletedThreads(listener: (ids: string[]) => void): () => void {
  let listed: ReadonlySet<string> = new Set();
  return watchThreadIds((ids) => {
    const deleted = [...listed.difference(ids)];
    listed = ids;

    if (deleted.length > 0) {
      listener(deleted);
    }
  });
}

/** The chats, most recently updated first. */
export function useThreads(): Thread[] {
  return useStoreValue(threadList);
}

/**
 * Validates messages against the AI SDK's message format,
 * including the replies of agents, which it accepts as any tool output.
 * Data parts are rejected, since they only exist in memory.
 */
async function validateMessages(messages: unknown[]): Promise<ChatMessage[]> {
  if (messages.length === 0) {
    return [];
  }

  const validated = await validateUIMessages<ChatMessage>({
    messages,
    metadataSchema,
    dataSchemas: {},
  });
  const replies = validated.flatMap((message) =>
    message.parts.flatMap((part) => (isToolUIPart(part) ? (agentReply(part) ?? []) : [])),
  );
  await validateMessages(replies);
  return validated;
}

const storedMessage = ({ id, role, metadata, parts }: MessageRow) => ({
  id,
  role,
  metadata,
  parts,
});

/** Reads a stored message without its outdated metadata, or keeps it as it is, see unreadableMessage. */
async function salvageMessage(row: MessageRow): Promise<ChatMessage> {
  try {
    const metadata = row.metadata && salvage(metadataSchema.unwrap(), row.metadata);
    const [message] = await validateMessages([{ ...storedMessage(row), metadata }]);
    return message;
  } catch {
    return unreadableMessage(row);
  }
}

async function toMessages(rows: MessageRow[]): Promise<ChatMessage[]> {
  try {
    return await validateMessages(rows.map(storedMessage));
  } catch {
    // only a chat with outdated messages is read message by message, to find them
    return Promise.all(rows.map(salvageMessage));
  }
}

export async function loadThread(id: string) {
  const { thread, rows } = await db.transaction("r", db.threads, db.messages, async () => ({
    thread: await db.threads.get(id),
    rows: await messagesOf(id).toArray(),
  }));
  return {
    messages: await toMessages(rows),
    // undefined if the chat is not stored, which new and deleted chats are not
    revision: thread === undefined ? undefined : (thread.revision ?? 0),
    settings: thread === undefined ? {} : toThread(thread).settings,
  };
}

export type LoadedThread = Awaited<ReturnType<typeof loadThread>>;

export interface Transcript {
  thread: Thread;
  messages: { role: ChatMessage["role"]; text: string }[];
}

/** The text of a chat's messages without their attachments, skipping summaries and messages without text. */
async function toTranscript(thread: Thread, rows: MessageRow[]): Promise<Transcript> {
  const messages = (await toMessages(rows)).flatMap((message) =>
    (isCheckpoint(message) ? [] : turns(message)).flatMap((turn) => {
      const text = messageText(turn);
      return text ? [{ role: turn.role, text }] : [];
    }),
  );
  return { thread, messages };
}

export async function loadTranscript(id: string): Promise<Transcript | undefined> {
  const { thread, rows } = await db.transaction("r", db.threads, db.messages, async () => ({
    thread: await db.threads.get(id),
    rows: await messagesOf(id).toArray(),
  }));
  return thread && toTranscript(toThread(thread), rows);
}

/** The transcripts of the given chats, read in one transaction. */
export async function loadTranscripts(threads: readonly Thread[]): Promise<Transcript[]> {
  const rows = await db.transaction("r", db.messages, () =>
    Promise.all(threads.map((thread) => messagesOf(thread.id).toArray())),
  );
  return Promise.all(threads.map((thread, index) => toTranscript(thread, rows[index])));
}

function writeChat(
  id: string,
  settings: ChatSettings,
  messages: readonly ChatMessage[],
  base?: Base,
) {
  const time = now();
  return writeThread(
    id,
    messages,
    (existing) => ({
      id,
      title: existing?.title ?? deriveTitle(messages),
      createdAt: existing?.createdAt ?? time,
      updatedAt: time,
      settings,
    }),
    base,
  );
}

/** Saves a new chat, such as a fork. */
export function saveThread(id: string, settings: ChatSettings, messages: readonly ChatMessage[]) {
  return writeChat(id, settings, messages);
}

/**
 * Saves the loaded chat whenever it changed, writing only the messages that changed since the last save.
 * The first save creates the chat, later ones only update it, so that a chat deleted meanwhile stays deleted.
 * If another tab saved the chat meanwhile, saving ends and onConflict is called,
 * so that this tab never discards the replies of the other. If that fails, the save fails and can be repeated.
 * Saves of a chat run one at a time, also across tabs, so a slow save never overwrites a later one.
 */
export function threadSaver(id: string, loaded: LoadedThread, onConflict: () => Promise<void>) {
  // Only advances once a save is committed, so a failed save is repeated by the next one.
  // Undefined after a conflict.
  let base: Base | undefined = { revision: loaded.revision, messages: loaded.messages };

  return (settings: ChatSettings, messages: readonly ChatMessage[]) =>
    exclusive(`thread:${id}`, async () => {
      if (base === undefined) {
        return;
      }

      const saved = base.messages;

      // A save without changed messages, such as before a reply is continued, keeps the revision,
      // which would otherwise conflict with other tabs. Settings are updated separately, see updateThread.
      if (
        saved.length === messages.length &&
        messages.every((message, position) => message === saved[position])
      ) {
        return;
      }

      const result = await writeChat(id, settings, messages, base);

      if (result === "changed") {
        await onConflict();
        base = undefined;
      } else if (typeof result === "number") {
        base = { revision: result, messages };
      }
    });
}

export function updateThread(id: string, patch: Partial<Pick<Thread, "title" | "settings">>) {
  return db.threads.update(id, patch);
}

/** Deletes chats with their messages in one transaction, and the blobs no other chat references. */
export function deleteThreads(ids: readonly string[]) {
  return db.transaction("rw", db.threads, db.messages, db.blobs, async () => {
    const rows = await Promise.all(ids.map((id) => messagesOf(id).toArray()));
    await Promise.all(ids.map((id) => messageKeysOf(id).delete()));
    await db.threads.bulkDelete([...ids]);
    await deleteUnusedBlobs(rows.flat().flatMap((row) => row.blobs));
  });
}

const backupCodec = jsonCodec(backupSchema);

/**
 * Downloads a backup of the given chats, or of all of them, with their attachments embedded,
 * independent of the database layout, which importThreads restores.
 * It lacks unreadable messages, since their attachments and URLs of MCP servers cannot be told,
 * and resolves to a warning in that case.
 */
export async function downloadBackup(ids?: readonly string[]): Promise<string | undefined> {
  const selected = ids && new Set(ids);
  // content shared by several messages is encoded once
  const encode = memoize(async (url: string) => {
    const data = await loadBlob(url);
    return dataURL(data.type, await data.bytes());
  });
  // one chat at a time, so that only one chat's messages are loaded besides the export itself
  const listed = (await listThreads()).filter((thread) => selected?.has(thread.id) ?? true);
  let missing = 0;
  const threads = await Array.fromAsync(listed, async (thread) => {
    const { messages } = await loadThread(thread.id);
    const readable = messages.filter(isReadable);
    missing += messages.length - readable.length;
    return {
      ...thread,
      messages: await Promise.all(
        readable.map((message) => mapContentURLsAsync(withoutToolMetadata(message), encode)),
      ),
    };
  });
  // encoded through the import's schema, so that the export contains exactly what an import accepts
  const text = backupCodec.encode({ app: "bearchat", version: 1, threads });
  downloadFile(`bearchat-${Temporal.Now.plainDateISO().toString()}.json`, text, "application/json");
  return missing > 0 ? t(($) => $.data.incomplete, { count: missing }) : undefined;
}

/** Imports a backup, replacing chats with the same id. */
export async function importThreads(text: string): Promise<number> {
  const backup = backupCodec.parse(text);
  const threads = await Promise.all(
    backup.threads.map(async ({ messages, settings, ...thread }) => {
      const validated = await validateMessages(messages);
      // embedded content only, so that importing never fetches remote URLs
      const stored = await Promise.all(
        validated.map((message) =>
          mapContentURLsAsync(message, async (url) => {
            if (URL.parse(url)?.protocol !== "data:") {
              throw new Error(t(($) => $.errors.notEmbedded, { title: thread.title }));
            }

            return storeBlob(await (await fetch(url)).blob());
          }),
        ),
      );

      // a shared backup must not grant tool permissions, so chats use the user's execution mode
      return {
        thread: { ...thread, settings: importedSettingsSchema.parse(settings) },
        messages: stored.map((message) =>
          // the next request would otherwise run approved calls,
          // while pending ones no longer tell the server and definition they were requested for
          denyApprovals(message, "Approvals of imported chats do not carry over", () => true),
        ),
      };
    }),
  );

  for (const { thread, messages } of threads) {
    await writeThread(thread.id, messages, () => thread);
  }

  return threads.length;
}
