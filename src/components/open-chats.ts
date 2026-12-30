import { Chat } from "@ai-sdk/react";
import { type ChatStatus, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";

import { reportServerError } from "@/components/toaster";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { type ChatContext, createTransport, summarize } from "@/lib/chat";
import {
  type ChatMessage,
  checkpointMessage,
  deriveTitle,
  needsCompaction,
  resumesAfterSummary,
  settleToolCalls,
} from "@/lib/messages";
import type { Session } from "@/lib/connection";
import { errorReport } from "@/lib/errors";
import { openThread } from "@/lib/route";
import { chatSettingsSchema, metadataSchema } from "@/lib/schemas";
import { type ChatSettings, currentChatSettings, type ResolvedSettings } from "@/lib/settings";
import { createStore, type Store } from "@/lib/store";
import { type LoadedThread, saveThread, threadSaver, watchDeletedThreads } from "@/lib/threads";
import { questionsAnswered } from "@/lib/tools/ask";

/** A chat that is shown or still busy, so replies keep running while other chats are shown. */
export interface OpenChat {
  readonly chat: Chat<ChatMessage>;
  readonly session: Session;
  // the chat layer of the settings, which also replies in the background use
  readonly settings: Store<ChatSettings>;
  // the running summary of the conversation, which stopping the chat aborts
  readonly compaction: Store<AbortController | undefined>;
  // the number of views that show the chat
  readonly views: Store<number>;
  // the messages whose save is pending or failed, which exist only in memory
  readonly unsaved: Store<readonly ChatMessage[] | undefined>;
  // undefined for temporary chats
  readonly save: ReturnType<typeof threadSaver> | undefined;
  // adds a message to the running reply, resolving whether it was delivered
  readonly steer: ReturnType<typeof createTransport>["steer"];
}

const openChats = new Map<string, OpenChat>();

// Streamed text arrives in many small chunks, so views of a chat re-render at most this often while it streams.
export const renderInterval = 50;

/** Reports a failure of a chat, which is named since it may run in the background. */
function reportFailure(
  open: OpenChat,
  failure: "backgroundFailed" | "compactionFailed" | "saveFailed",
  error: unknown,
  options?: Pick<Parameters<typeof toast.add>[0], "id" | "timeout" | "actionProps">,
) {
  const report = errorReport(error);
  toast.add({
    ...options,
    type: "error",
    title: t(($) => $.chat[failure], { title: deriveTitle(open.chat.messages) }),
    description: report.message ?? report.title,
  });
}

function isReplying(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming";
}

/** Whether the chat replies or summarizes, which changes to the conversation must wait for. */
export function isBusy(status: ChatStatus, summarizing: boolean): boolean {
  return isReplying(status) || summarizing;
}

/** Whether the chat is busy or holds unsaved or queued messages, which exist only in memory. */
function isNeeded(open: OpenChat): boolean {
  return (
    open.unsaved.get() !== undefined ||
    isBusy(open.chat.status, open.compaction.get() !== undefined) ||
    open.chat.experimental_queuedMessages.length > 0
  );
}

function currentSettings(open: OpenChat): ResolvedSettings {
  return currentChatSettings(open.settings.get(), open.session.models);
}

function chatContext(open: OpenChat): ChatContext {
  return {
    connection: open.session.connection,
    settings: currentSettings(open),
    threadId: open.chat.id,
    onServerError: reportServerError,
  };
}

const savedSettings = (open: OpenChat) => chatSettingsSchema.parse(currentSettings(open));

/**
 * Saves the messages with the chat's settings, unless the chat is temporary.
 * The chat stays open until its last save succeeded, so a failed one loses nothing and can be repeated.
 */
export async function persistChat(open: OpenChat, messages: readonly ChatMessage[]): Promise<void> {
  if (open.save === undefined) {
    return;
  }

  const id = `save:${open.chat.id}`;
  open.unsaved.set(messages);

  try {
    await open.save(savedSettings(open), messages);
  } catch (error) {
    // stays until a save succeeds
    reportFailure(open, "saveFailed", error, {
      id,
      timeout: 0,
      actionProps: {
        children: t(($) => $.common.retry),
        onClick: () => void persistChat(open, open.chat.messages),
      },
    });
    return;
  }

  // otherwise, a later save is pending
  if (open.unsaved.get() === messages) {
    open.unsaved.set(undefined);
    toast.close(id);
    closeIfUnused(open);
  }
}

// asks before leaving the page would lose unsaved messages
window.addEventListener("beforeunload", (event) => {
  if (openChats.values().some((open) => open.unsaved.get() !== undefined)) {
    event.preventDefault();
  }
});

/** Saves the messages as a new chat with the chat's settings, resolving to its id. */
export async function forkChat(open: OpenChat, messages: readonly ChatMessage[]): Promise<string> {
  const forkId = crypto.randomUUID();
  await saveThread(forkId, savedSettings(open), messages);
  return forkId;
}

function closeIfUnused(open: OpenChat) {
  const { id } = open.chat;

  if (open.views.get() === 0 && !isNeeded(open) && openChats.get(id) === open) {
    openChats.delete(id);
  }
}

/** Keeps the chat open while it is shown, returning the function that ends showing it. */
export function showChat(open: OpenChat): () => void {
  open.views.set(open.views.get() + 1);
  openChats.set(open.chat.id, open);
  return () => {
    open.views.set(open.views.get() - 1);
    closeIfUnused(open);
  };
}

/** Stops the reply and the summary of the chat, which pauses the queue. */
export async function stopChat(open: OpenChat): Promise<void> {
  open.compaction.get()?.abort();
  await open.chat.stop();
  closeIfUnused(open);
}

/**
 * Stops a chat that another tab saved meanwhile and saves it as a new chat, which a view of it opens,
 * so that the replies of both tabs are kept.
 */
async function forkChanged(open: OpenChat) {
  await stopChat(open);
  const forkId = await forkChat(open, open.chat.messages);

  if (openChats.get(open.chat.id) === open) {
    openChats.delete(open.chat.id);
  }

  toast.add({
    title: t(($) => $.chat.changedElsewhere),
    description: t(($) => $.chat.changedElsewhereHint),
  });

  if (open.views.get() > 0) {
    openThread(forkId);
  }
}

// deleting a chat stops its reply, also when another tab deleted it
watchDeletedThreads((ids) => {
  for (const id of ids) {
    const open = openChats.get(id);
    openChats.delete(id);

    if (open !== undefined) {
      void stopChat(open);
    }
  }
});

/** Summarizes the conversation into a checkpoint, while the composer keeps new messages, see Thread. */
async function compact(open: OpenChat): Promise<void> {
  const controller = new AbortController();
  open.compaction.set(controller);

  try {
    const summary = await summarize(chatContext(open), open.chat.messages, controller.signal);
    const next = [...open.chat.messages, checkpointMessage(summary)];
    open.chat.messages = next;
    void persistChat(open, next);
  } catch (error) {
    if (!controller.signal.aborted) {
      reportFailure(open, "compactionFailed", error);
    }
  } finally {
    open.compaction.set(undefined);
  }
}

/** Summarizes the conversation on request of the user, see compact. */
export async function compactChat(open: OpenChat): Promise<void> {
  await compact(open);
  closeIfUnused(open);
}

/** Sends a queued message right away, into the running reply if it takes it, or else stopping the reply or summary. */
export async function sendQueuedNow(open: OpenChat, messageId: string) {
  const { chat } = open;
  const message = chat.experimental_queuedMessages.find((queued) => queued.id === messageId);

  if (message !== undefined && isReplying(chat.status) && (await open.steer(message))) {
    chat.experimental_removeQueuedMessage(messageId);
    return;
  }

  open.compaction.get()?.abort();
  await chat.experimental_sendQueuedMessageNow(messageId);
}

/** The open chat of the id, or a new one of the loaded chat. */
export function openChat(
  id: string,
  temporary: boolean,
  loaded: LoadedThread,
  session: Session,
): OpenChat {
  const existing = openChats.get(id);

  if (existing !== undefined) {
    return existing;
  }

  const { transport, steer } = createTransport(
    () => chatContext(open),
    (messages) => void persistChat(open, messages),
  );
  const open: OpenChat = Object.freeze({
    session,
    settings: createStore(loaded.settings),
    compaction: createStore<AbortController | undefined>(undefined),
    views: createStore(0),
    unsaved: createStore<readonly ChatMessage[] | undefined>(undefined),
    save: temporary ? undefined : threadSaver(id, loaded, () => forkChanged(open)),
    steer,
    chat: new Chat<ChatMessage>({
      id,
      messages: loaded.messages,
      messageMetadataSchema: metadataSchema,
      transport,
      // messages sent during a reply wait until it is done
      experimental_queue: true,
      // Resumes the agent once the user responded to every pending approval or question,
      // and summarizes a reply that filled the context, which then continues if the full context stopped it.
      // Queued messages wait for this, so they follow the summary.
      sendAutomaticallyWhen: async ({ messages }) => {
        let continues =
          lastAssistantMessageIsCompleteWithApprovalResponses({ messages }) ||
          questionsAnswered({ messages });

        if (!continues && needsCompaction(messages, currentSettings(open))) {
          await compact(open);
          // a reply that the full context stopped continues from the summary, unless queued messages follow
          continues =
            open.chat.experimental_queuedMessages.length === 0 &&
            resumesAfterSummary(open.chat.messages, currentSettings(open));
        }

        // a reply that continues keeps the chat open until it ended
        if (!continues) {
          closeIfUnused(open);
        }

        return continues;
      },
      // saves the reply after each step, which may have run tools that cannot be repeated
      onData: (part) => {
        if (part.type === "data-stepEnd") {
          void persistChat(open, open.chat.messages);
        }
      },
      // also called after errors and aborts, so partial responses are kept
      onFinish: ({ messages, isAbort, isError, finishReason }) => {
        // replies that the SDK neither continues nor follows with queued messages, see sendAutomaticallyWhen
        const stopped = isAbort || isError || finishReason === "interrupted";
        // only such a reply leaves unfinished tool calls, while those of others wait for the user
        const last = messages.at(-1);
        const next =
          stopped && last !== undefined ? messages.with(-1, settleToolCalls(last)) : messages;

        if (next.at(-1) !== last) {
          open.chat.messages = next;
        }

        void persistChat(open, next);

        if (stopped) {
          closeIfUnused(open);
        }
      },
      // a shown chat shows its error, which a chat in the background loses once it is dropped
      onError: (error) => {
        if (open.views.get() === 0) {
          reportFailure(open, "backgroundFailed", error);
        }
      },
    }),
  });
  openChats.set(id, open);
  return open;
}
