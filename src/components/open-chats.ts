import { Chat } from "@ai-sdk/react";
import { type ChatStatus, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";

import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  type ChatMessage,
  checkpointMessage,
  compactionAfter,
  createTransport,
  deriveTitle,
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
  // the number of views that show the chat
  readonly views: Store<number>;
  // undefined for temporary chats
  readonly save: ReturnType<typeof threadSaver> | undefined;
}

const openChats = new Map<string, OpenChat>();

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

function currentSettings(open: OpenChat): ResolvedSettings {
  return currentChatSettings(open.settings.get(), open.session.models);
}

/** Saves the messages with the chat's settings, unless the chat is temporary. */
export function persistChat(open: OpenChat, messages: ChatMessage[]) {
  void open.save?.(chatSettingsSchema.parse(currentSettings(open)), messages);
}

function closeIfUnused(open: OpenChat) {
  const { id, status } = open.chat;

  if (
    open.views.get() === 0 &&
    !isReplying(status) &&
    open.compaction.get() === undefined &&
    openChats.get(id) === open
  ) {
    openChats.delete(id);
  }
}

/** Stops the reply and the summary of the chat. */
export function stopChat(open: OpenChat) {
  open.compaction.get()?.abort();
  void open.chat.stop();
}

// deleting a chat stops its reply, also when another tab deleted it
watchDeletedThreads((ids) => {
  for (const id of ids) {
    const open = openChats.get(id);
    openChats.delete(id);

    if (open !== undefined) {
      stopChat(open);
    }
  }
});

/** Summarizes the conversation into a checkpoint, continuing the last reply if resume is set. */
export async function compactChat(open: OpenChat, resume: boolean) {
  const controller = new AbortController();
  open.compaction.set(controller);

  try {
    const summary = await summarize(
      open.session.connection,
      currentSettings(open),
      open.chat.id,
      open.chat.messages,
      reportServerError,
      controller.signal,
    );
    const next = [...open.chat.messages, checkpointMessage(summary)];
    open.chat.messages = next;
    persistChat(open, next);

    if (resume) {
      await open.chat.sendMessage();
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      reportFailure(open, "compactionFailed", error);
    }
  } finally {
    // the reply that continued may have started the next summary
    if (open.compaction.get() === controller) {
      open.compaction.set(undefined);
    }

    closeIfUnused(open);
  }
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
        session.connection,
        () => currentSettings(open),
        id,
        reportServerError,
      ),
      // resumes the agent once every pending tool call has been approved or denied
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
      // also called after errors and aborts, so partial responses are kept
      onFinish: ({ messages, isAbort, isError }) => {
        // only the reply that just ended can hold unfinished tool calls
        const last = messages.at(-1);
        const next = last === undefined ? messages : messages.with(-1, settleToolCalls(last));

        if (next.at(-1) !== last) {
          open.chat.messages = next;
        }

        persistChat(open, next);
        const pending =
          isAbort || isError ? undefined : compactionAfter(next, currentSettings(open));

        if (pending === undefined) {
          closeIfUnused(open);
        } else {
          void compactChat(open, pending.resume);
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

/** Keeps the chat open while it is shown, returning the function that ends showing it. */
export function showChat(open: OpenChat): () => void {
  open.views.set(open.views.get() + 1);
  openChats.set(open.chat.id, open);
  return () => {
    open.views.set(open.views.get() - 1);
    closeIfUnused(open);
  };
}
