import { Chat } from "@ai-sdk/react";
import { type ChatStatus, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";

import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  awaitsAnswers,
  type ChatContext,
  type ChatMessage,
  checkpointMessage,
  createTransport,
  deriveTitle,
  needsCompaction,
  resumesAfterSummary,
  settleToolCalls,
  summarize,
} from "@/lib/chat";
import type { Session } from "@/lib/connection";
import { errorReport } from "@/lib/errors";
import type { ServerErrorHandler } from "@/lib/mcp";
import { openThread } from "@/lib/route";
import { chatSettingsSchema, metadataSchema } from "@/lib/schemas";
import { type ChatSettings, currentChatSettings, type ResolvedSettings } from "@/lib/settings";
import { createStore, type Store } from "@/lib/store";
import { type LoadedThread, threadSaver, watchDeletedThreads } from "@/lib/threads";
import { errorMessage } from "@/lib/utils";

/** A chat that is shown or still busy, so replies keep running while other chats are shown. */
export interface OpenChat {
  readonly chat: Chat<ChatMessage>;
  readonly session: Session;
  // the chat layer of the settings, which also replies in the background use
  readonly settings: Store<ChatSettings>;
  // the running summary of the conversation, which stopping the chat aborts
  readonly compaction: Store<AbortController | undefined>;
  // whether the queue waits for the next message, since the last reply was stopped or failed
  readonly paused: Store<boolean>;
  // the queued message to send once the running step ends, see sendQueuedNow
  readonly interrupt: Store<string | undefined>;
  // the number of views that show the chat
  readonly views: Store<number>;
  // undefined for temporary chats
  readonly save: ReturnType<typeof threadSaver> | undefined;
}

const openChats = new Map<string, OpenChat>();

// Streamed text arrives in many small chunks, so views of a chat re-render at most this often while it streams.
export const renderInterval = 50;

const reportServerError: ServerErrorHandler = (server, error) =>
  toast.add({
    type: "error",
    title: t(($) => $.chat.serverUnavailable, { server }),
    description: errorMessage(error),
  });

/** Reports a failure of a chat, which is named since it may run in the background. */
function reportFailure(
  open: OpenChat,
  failure: "backgroundFailed" | "compactionFailed",
  error: unknown,
) {
  const report = errorReport(error);
  toast.add({
    type: "error",
    title: t(($) => $.chat[failure], { title: deriveTitle(open.chat.messages) }),
    description: report.message ?? report.title,
  });
}

function isReplying(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming";
}

/** What a chat is doing, for the interface as for the chats in the background. */
interface Activity {
  status: ChatStatus;
  summarizing: boolean;
  queued: number;
  paused: boolean;
}

/** Whether the chat replies, summarizes, or has queued messages that are sent once it is done, unless they are paused. */
export function isBusy({ status, summarizing, queued, paused }: Activity): boolean {
  return isReplying(status) || summarizing || (queued > 0 && !paused);
}

/** Whether the chat is busy or holds queued messages, which exist only in memory, so they count also while paused. */
function isNeeded(open: OpenChat): boolean {
  return isBusy({
    status: open.chat.status,
    summarizing: open.compaction.get() !== undefined,
    queued: open.chat.experimental_queuedMessages.length,
    paused: false,
  });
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
    // unless the message was removed from the queue meanwhile
    interrupted: () => {
      const id = open.interrupt.get();
      return open.chat.experimental_queuedMessages.some((message) => message.id === id);
    },
  };
}

/** Saves the messages with the chat's settings, unless the chat is temporary. */
export function persistChat(open: OpenChat, messages: ChatMessage[]) {
  void open.save?.(chatSettingsSchema.parse(currentSettings(open)), messages);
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
  open.paused.set(true);
  closeIfUnused(open);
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

/** Summarizes the conversation into a checkpoint, while messages sent meanwhile wait, see sendChatMessage. */
export async function compactChat(open: OpenChat): Promise<void> {
  const controller = new AbortController();
  open.compaction.set(controller);

  try {
    const summary = await summarize(chatContext(open), open.chat.messages, controller.signal);
    const next = [...open.chat.messages, checkpointMessage(summary)];
    open.chat.messages = next;
    persistChat(open, next);
  } catch (error) {
    if (!controller.signal.aborted) {
      reportFailure(open, "compactionFailed", error);
    }
  } finally {
    open.compaction.set(undefined);
    closeIfUnused(open);
  }
}

/** Sends a message once the running summary ended, which the chat queues while a reply runs. */
export async function sendChatMessage(open: OpenChat, message: ChatMessage) {
  await open.compaction.when((controller) => controller === undefined);
  await open.chat.sendMessage(message);
}

/**
 * Sends a queued message once the running summary ended, and during a reply once its current step ended,
 * so that its work is kept. A reply that waits for the user's answers stops right away instead.
 */
export async function sendQueuedNow(open: OpenChat, messageId: string) {
  await open.compaction.when((controller) => controller === undefined);

  const { chat } = open;
  const queued = chat.experimental_queuedMessages;
  const message = queued.find((entry) => entry.id === messageId);

  if (message === undefined || !isReplying(chat.status) || awaitsAnswers(chat.messages.at(-1))) {
    await chat.experimental_sendQueuedMessageNow(messageId);
    return;
  }

  // Queues the message again in front of the others, which the chat sends once the reply ended,
  // and ends the reply after its current step, see ChatContext.interrupted.
  for (const entry of queued) {
    chat.experimental_removeQueuedMessage(entry.id);
  }

  for (const entry of [message, ...queued.filter((other) => other !== message)]) {
    void chat.sendMessage(entry);
  }

  open.interrupt.set(messageId);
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

  const open: OpenChat = Object.freeze({
    session,
    settings: createStore(loaded.settings),
    compaction: createStore<AbortController | undefined>(undefined),
    paused: createStore(false),
    interrupt: createStore<string | undefined>(undefined),
    views: createStore(0),
    save: temporary
      ? undefined
      : threadSaver(id, loaded, (forkId) => {
          toast.add({
            title: t(($) => $.chat.changedElsewhere),
            description: t(($) => $.chat.changedElsewhereHint),
          });

          // a chat in the background continues in the fork without leaving the shown one
          if (open.views.get() > 0) {
            openThread(forkId);
          }
        }),
    chat: new Chat<ChatMessage>({
      id,
      messages: loaded.messages,
      messageMetadataSchema: metadataSchema,
      transport: createTransport(
        () => chatContext(open),
        () => open.paused.set(false),
      ),
      // messages sent during a reply wait until it is done
      experimental_queue: true,
      // Resumes the agent once every pending tool call has been approved or denied,
      // and summarizes a reply that filled the context, which then continues if the full context stopped it.
      // Queued messages wait for this, so they follow the summary.
      sendAutomaticallyWhen: async ({ messages }) => {
        if (lastAssistantMessageIsCompleteWithApprovalResponses({ messages })) {
          return true;
        }

        if (!needsCompaction(messages, currentSettings(open))) {
          return false;
        }

        await compactChat(open);
        // a reply that the full context stopped continues from the summary, unless queued messages follow
        return (
          open.chat.experimental_queuedMessages.length === 0 &&
          resumesAfterSummary(open.chat.messages, currentSettings(open))
        );
      },
      // also called after errors and aborts, so partial responses are kept
      onFinish: ({ messages, isAbort, isError }) => {
        // the queue waits for the next message, like the SDK's
        open.paused.set(isAbort || isError);
        open.interrupt.set(undefined);
        // only the reply that just ended can hold unfinished tool calls
        const last = messages.at(-1);
        const next = last === undefined ? messages : messages.with(-1, settleToolCalls(last));

        if (next.at(-1) !== last) {
          open.chat.messages = next;
        }

        persistChat(open, next);

        // the chat stays open for the summary that follows, see sendAutomaticallyWhen
        if (isAbort || isError || !needsCompaction(next, currentSettings(open))) {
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
