import { Chat, useChat } from "@ai-sdk/react";
import { type ChatStatus, isFileUIPart, type ToolSet } from "ai";
import { useSyncExternalStore } from "react";

import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  type AgentContext,
  awaitedInput,
  awaitsAnswers,
  type ChatMessage,
  checkpointMessage,
  compactionAfter,
  createTransport,
  deriveTitle,
  isResolvedByUser,
  settleToolCalls,
  type Steer,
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
import { subagentPreamble } from "@/lib/tools/agents";
import { errorMessage } from "@/lib/utils";

/** A chat that is shown or still busy, so replies keep running while other chats are shown. */
export interface OpenChat {
  readonly chat: Chat<ChatMessage>;
  readonly session: Session;
  // the chat layer of the settings, which also replies in the background use
  readonly settings: Store<ChatSettings>;
  // the running summary of the conversation, which stopping the chat aborts
  readonly compaction: Store<AbortController | undefined>;
  // steers messages into the running reply, undefined if there is none
  readonly steering: Store<Steer | undefined>;
  // the queued messages that are steered into the running reply, until it receives them
  readonly steered: Store<ReadonlySet<string>>;
  // whether the queue waits for the next message, since the last reply was stopped or failed
  readonly paused: Store<boolean>;
  // the number of views that show the chat
  readonly views: Store<number>;
  // the number of tasks that need the chat to stay open, see holdChat
  readonly holds: Store<number>;
  // counts the ends of replies and summaries, see whenIdle
  readonly settled: Store<number>;
  // the open chats of its subagents, which stay open as long as it, see settle
  readonly children: Set<OpenChat>;
  // undefined for temporary chats
  readonly save: ReturnType<typeof threadSaver> | undefined;
  // the chat that started the subagent of this chat, which stays open as long as that chat
  readonly parentId: string | undefined;
  readonly agents: () => AgentContext;
}

// the open chats by id, replaced on every change
const openChats = createStore<ReadonlyMap<string, OpenChat>>(new Map());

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

export function isReplying(status: ChatStatus): boolean {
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
function isBusy({ status, summarizing, queued, paused }: Activity): boolean {
  return isReplying(status) || summarizing || (queued > 0 && !paused);
}

function chatActivity(open: OpenChat): Activity {
  return {
    status: open.chat.status,
    summarizing: open.compaction.get() !== undefined,
    queued: open.chat.experimental_queuedMessages.length,
    paused: open.paused.get(),
  };
}

function isChatBusy(open: OpenChat): boolean {
  return isBusy(chatActivity(open));
}

/** Whether the chat is busy or holds queued messages, which exist only in memory, so they count also while paused. */
function isChatNeeded(open: OpenChat): boolean {
  return isBusy({ ...chatActivity(open), paused: false });
}

/** Whether the chat is busy, see isBusy, re-rendering whenever that changes. */
export function useChatBusy(open: OpenChat): boolean {
  const { status, experimental_queuedMessages: queued } = useChat({
    chat: open.chat,
    throttle: renderInterval,
  });
  return isBusy({
    status,
    summarizing: open.compaction.useValue() !== undefined,
    queued: queued.length,
    paused: open.paused.useValue(),
  });
}

function currentSettings(open: OpenChat): ResolvedSettings {
  return currentChatSettings(open.settings.get(), open.session.models);
}

/** Saves the messages with the chat's settings, unless the chat is temporary. */
export function persistChat(open: OpenChat, messages: ChatMessage[]) {
  void open.save?.(chatSettingsSchema.parse(currentSettings(open)), messages);
}

export function getOpenChat(id: string): OpenChat | undefined {
  return openChats.get().get(id);
}

/** The open chat of the id, re-rendering once it opens or closes. */
export function useOpenChat(id: string): OpenChat | undefined {
  return useSyncExternalStore(openChats.subscribe, () => getOpenChat(id));
}

/** Lists the chat as open, also among the subagents of its chat. */
function register(open: OpenChat) {
  openChats.set(new Map(openChats.get()).set(open.chat.id, open));

  if (open.parentId !== undefined) {
    getOpenChat(open.parentId)?.children.add(open);
  }
}

function close(open: OpenChat) {
  const next = new Map(openChats.get());
  next.delete(open.chat.id);
  openChats.set(next);

  if (open.parentId !== undefined) {
    getOpenChat(open.parentId)?.children.delete(open);
  }
}

function isIdle(open: OpenChat): boolean {
  return !isChatBusy(open) && awaitedInput(open.chat.lastMessage) === undefined;
}

/** Resolves once a reply or summary that ends after the call leaves the chat neither busy nor waiting for the user, or once the signal aborts. */
export function whenIdle(open: OpenChat, signal: AbortSignal): Promise<void> {
  const start = open.settled.get();
  return open.settled.when((count) => count > start && isIdle(open), signal);
}

/**
 * Called once a reply or summary ends, which notifies whenIdle and closes the chat if nothing needs it.
 * A chat stays open while it is shown, held or needed, see isChatNeeded, and while its subagents are needed,
 * which stay open with it, since temporary ones cannot be loaded again.
 */
function settle(open: OpenChat) {
  open.settled.set(open.settled.get() + 1);
  const parent = open.parentId === undefined ? undefined : getOpenChat(open.parentId);

  if (parent !== undefined) {
    settle(parent);
    return;
  }

  const children = [...open.children];

  if (
    open.views.get() === 0 &&
    open.holds.get() === 0 &&
    !isChatNeeded(open) &&
    !children.some(isChatNeeded) &&
    getOpenChat(open.chat.id) === open
  ) {
    close(open);
    children.forEach(settle);
  }
}

/** Counts while the returned function is not called yet, closing the chat once nothing needs it. */
function retain(open: OpenChat, count: Store<number>): () => void {
  count.set(count.get() + 1);
  return () => {
    count.set(count.get() - 1);
    settle(open);
  };
}

/** Keeps the chat open while it is shown, returning the function that ends showing it. */
export function showChat(open: OpenChat): () => void {
  if (getOpenChat(open.chat.id) !== open) {
    register(open);
  }

  return retain(open, open.views);
}

/** Keeps the chat open for a task, such as one that reports its end to the chat, until the returned function is called. */
export function holdChat(open: OpenChat): () => void {
  return retain(open, open.holds);
}

/**
 * Ends the questions that the last reply waits for, also beside approvals, so that the next request is valid,
 * see settleToolCalls. A message usually follows, whose reply settles the chat.
 */
function endQuestions(open: OpenChat, reason: string) {
  const last = open.chat.lastMessage;

  if (last === undefined || !awaitsAnswers(last) || isReplying(open.chat.status)) {
    return;
  }

  const next = open.chat.messages.with(-1, settleToolCalls(last, reason));
  open.chat.messages = next;
  persistChat(open, next);
}

/**
 * Stops the reply and the summary of the chat, which pauses the queue, and ends the questions that wait for answers.
 * It settles the chat also if no reply ran, such as when it waited for answers.
 */
export async function stopChat(open: OpenChat): Promise<void> {
  open.compaction.get()?.abort();
  await open.chat.stop();
  open.paused.set(true);
  endQuestions(open, "The user stopped the chat instead of answering");
  settle(open);
}

// deleting a chat stops its reply and its subagents, also when another tab deleted it
watchDeletedThreads((ids) => {
  const deleted = new Set(ids);

  for (const open of openChats.get().values()) {
    if (deleted.has(open.chat.id) || (open.parentId !== undefined && deleted.has(open.parentId))) {
      close(open);
      void stopChat(open);
    }
  }
});

/**
 * Summarizes the conversation into a checkpoint, resolving whether the last reply continues,
 * which resume asks for and which keeps the chat open for it. The signal aborts it like stopping the chat.
 * Messages sent meanwhile are queued, since it runs as a request or before the queue sends the next one.
 */
async function compactChat(
  open: OpenChat,
  resume: boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const controller = new AbortController();
  const aborted =
    signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal]);
  open.compaction.set(controller);
  const summarized = open.chat.messages;
  let continues = false;

  try {
    const summary = await summarize(
      open.session.connection,
      currentSettings(open),
      open.chat.id,
      summarized,
      reportServerError,
      aborted,
      open.agents(),
    );
    // messages that were sent meanwhile follow the checkpoint
    const next = open.chat.messages.toSpliced(
      summarized.length,
      0,
      checkpointMessage(summary, summarized),
    );
    open.chat.messages = next;
    persistChat(open, next);
    continues = resume;
    return continues;
  } catch (error) {
    if (!aborted.aborted) {
      reportFailure(open, "compactionFailed", error);
    }

    return false;
  } finally {
    // a reply that was sent meanwhile may have started the next summary
    if (open.compaction.get() === controller) {
      open.compaction.set(undefined);
    }

    if (!continues) {
      settle(open);
    }
  }
}

/**
 * Delivers a message to the chat, which steers it into the running reply,
 * or else sends it once the reply, its approvals and the summary after it are done.
 * A message of the user ends the questions that the chat waits for, while the end of a task waits for the answers.
 */
export async function deliverMessage(
  open: OpenChat,
  message: ChatMessage,
  { interrupt = false }: { interrupt?: boolean } = {},
) {
  if (message.metadata?.notice === undefined) {
    endQuestions(open, "The user sent a message instead of answering");
  }

  // the steered parts of a reply only hold text
  const steer = message.parts.some(isFileUIPart) ? undefined : open.steering.get();

  if (steer === undefined) {
    await open.chat.sendMessage(message);
    return;
  }

  // Queued while the reply has not received it, since the reply runs,
  // so that it is shown and sent after the reply if that ends first, or kept if the reply is stopped.
  open.steered.set(open.steered.get().union(new Set([message.id])));
  void open.chat.sendMessage(message);
  const delivered = await steer(message, interrupt);
  open.steered.set(open.steered.get().difference(new Set([message.id])));

  if (delivered) {
    open.chat.experimental_removeQueuedMessage(message.id);
  }
}

/** Sends a queued message right away, which stops the reply, but waits for a running summary to end. */
export async function sendQueuedNow(open: OpenChat, messageId: string) {
  await open.compaction.when((controller) => controller === undefined);
  endQuestions(open, "The user sent a message instead of answering");
  await open.chat.experimental_sendQueuedMessageNow(messageId);
}

/**
 * The open chat of the id, or a new one of the loaded chat, whose model can start subagents with the given tools.
 * The chat of a subagent never starts others.
 */
export function openChat(
  id: string,
  temporary: boolean,
  loaded: LoadedThread,
  session: Session,
  agentTools?: (parent: OpenChat) => ToolSet,
): OpenChat {
  const existing = getOpenChat(id);

  if (existing !== undefined) {
    return existing;
  }

  const { parentId } = loaded;
  const open: OpenChat = Object.freeze({
    session,
    parentId,
    agents: () =>
      parentId === undefined
        ? { tools: agentTools?.(open) ?? {} }
        : { tools: {}, preamble: subagentPreamble },
    settings: createStore(loaded.settings),
    compaction: createStore<AbortController | undefined>(undefined),
    steering: createStore<Steer | undefined>(undefined),
    steered: createStore<ReadonlySet<string>>(new Set()),
    paused: createStore(false),
    views: createStore(0),
    holds: createStore(0),
    settled: createStore(0),
    children: new Set<OpenChat>(),
    save: temporary
      ? undefined
      : threadSaver(id, loaded, (forkId) => {
          toast.add({
            title: t(($) => $.chat.changedElsewhere),
            description: t(($) =>
              forkId === undefined ? $.chat.agentChangedElsewhereHint : $.chat.changedElsewhereHint,
            ),
          });

          // a subagent is not forked, since it belongs to its chat, so it stops instead
          if (forkId === undefined) {
            void stopChat(open);
          } else if (open.views.get() > 0) {
            // a chat in the background continues in the fork without leaving the shown one
            openThread(forkId);
          }
        }),
    chat: new Chat<ChatMessage>({
      id,
      messages: loaded.messages,
      messageMetadataSchema: metadataSchema,
      transport: createTransport(session.connection, id, {
        settings: () => currentSettings(open),
        agents: () => open.agents(),
        onServerError: reportServerError,
        onRequest: () => open.paused.set(false),
        onSteer: (steer) => open.steering.set(steer),
        onSummarize: (signal) => compactChat(open, false, signal),
      }),
      // messages sent during a reply wait until it is done
      experimental_queue: true,
      // Resumes the agent once the user approved, denied or answered every pending tool call,
      // and summarizes a reply that filled the context, continuing it if the limit stopped it.
      // Queued messages wait for this decision, so they follow the summary and the continued reply.
      sendAutomaticallyWhen: async ({ messages }) => {
        if (isResolvedByUser(messages)) {
          return true;
        }

        // a failed or aborted summary resolves false, so nothing is sent again automatically
        const pending = compactionAfter(messages, currentSettings(open));
        return pending !== undefined && compactChat(open, pending.resume);
      },
      // also called after errors and aborts, so partial responses are kept
      onFinish: ({ messages, isAbort, isError, finishReason }) => {
        open.steering.set(undefined);
        // the queue waits for the next message, like the SDK's
        const ended = isAbort || isError || finishReason === "interrupted";
        open.paused.set(ended);
        // only a reply that ended early leaves unfinished tool calls, while others may wait for answers
        const last = messages.at(-1);
        const next =
          ended && last !== undefined ? messages.with(-1, settleToolCalls(last)) : messages;

        if (next.at(-1) !== last) {
          open.chat.messages = next;
        }

        persistChat(open, next);

        // the chat stays open for the summary that follows, see sendAutomaticallyWhen
        if (ended || compactionAfter(next, currentSettings(open)) === undefined) {
          settle(open);
        }
      },
      // a shown chat shows its error, which a chat in the background loses once it is dropped,
      // while a subagent reports it to its chat
      onError: (error) => {
        if (open.views.get() === 0 && parentId === undefined) {
          reportFailure(open, "backgroundFailed", error);
        }
      },
    }),
  });
  register(open);
  return open;
}
