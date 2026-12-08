import { useChat } from "@ai-sdk/react";
import type { FileUIPart } from "ai";
import { GhostIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ChatMessageView, CopyButton } from "@/components/chat-message";
import { Logo } from "@/components/logo";
import {
  compactChat,
  isReplying,
  openChat,
  persistChat,
  showChat,
  stopChat,
} from "@/components/open-chats";
import { PromptForm } from "@/components/prompt-form";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { toast } from "@/components/ui/toast";
import { TraceLine, TraceTitle } from "@/components/ui/trace";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { t } from "@/i18n";
import { type ChatMessage, continueRequest, isCheckpoint } from "@/lib/chat";
import { config } from "@/lib/config";
import type { Session } from "@/lib/connection";
import { errorReport } from "@/lib/errors";
import { type PromptMessages, serverTools } from "@/lib/mcp";
import { type LoadedThread, saveThread, updateThread } from "@/lib/threads";
import { openThread, type Route } from "@/lib/route";
import { chatSettingsSchema } from "@/lib/schemas";
import { type Settings, updateUserSettings, useChatSettings } from "@/lib/settings";
import { now } from "@/lib/utils";

// Streamed text arrives in many small chunks, so the chat re-renders at most this often while it streams.
const renderInterval = 50;

interface ThreadProps {
  route: Route;
  thread: LoadedThread;
  session: Session;
}

export function Thread({ route: { id, temporary }, thread: initial, session }: ThreadProps) {
  useEffect(() => {
    if (initial.skipped > 0) {
      toast.add({
        type: "error",
        title: t(($) => $.chat.skipped, { count: initial.skipped }),
      });
    }
  }, [initial.skipped]);
  // a chat whose reply still runs is shown as it is, instead of as it was loaded
  const [open] = useState(() => openChat(id, temporary, initial, session));
  useEffect(() => showChat(open), [open]);
  const settings = useChatSettings(open.settings.useValue(), session.models);
  const snapshot = chatSettingsSchema.parse(settings);

  // Connects to the MCP servers before the first message, whose request reports the servers that cannot be reached.
  useEffect(() => {
    void serverTools(settings, () => undefined);
  }, [settings]);

  const { messages, setMessages, sendMessage, regenerate, status, error, addToolApprovalResponse } =
    useChat({ chat: open.chat, throttle: renderInterval });
  const compaction = open.compaction.useValue();
  const replying = isReplying(status);
  const busy = replying || compaction !== undefined;
  // a checkpoint replaces the history, whose size is known again after the next reply
  const contextUsed = messages.findLast(
    (message) => message.role === "assistant" || isCheckpoint(message),
  )?.metadata?.contextTokens;
  const last = messages.at(-1);

  // Changes apply to the user settings, and chat-scoped keys are also stored with the chat.
  const changeSettings = (patch: Partial<Settings>) => {
    updateUserSettings(patch);
    const next = { ...open.settings.get(), ...chatSettingsSchema.parse(patch) };
    open.settings.set(next);

    if (!temporary) {
      void updateThread(id, { settings: next });
    }
  };

  // the one path for user messages, so each one is timestamped like the replies
  const send = (text: string, files: FileUIPart[], messageId?: string) =>
    void sendMessage({ text, files, messageId, metadata: { createdAt: now() } });

  // Edits outside of a request, which the chat's onFinish does not see, and which a running reply would overwrite.
  // They apply to the chat's current messages, which the rendered ones may lag behind.
  const change = (edit: (current: ChatMessage[]) => ChatMessage[]) => {
    if (busy) {
      throw new Error(t(($) => $.chat.busy));
    }

    setMessages((current) => {
      const next = edit(current);
      persistChat(open, next);
      return next;
    });
  };

  // The actions of messages keep their identity while a reply streams, so that only the streaming message re-renders.
  const retry = useStableCallback((messageId: string) => void regenerate({ messageId }));
  const continueReply = useStableCallback(() => void sendMessage(undefined, continueRequest));
  const edit = useStableCallback((messageId: string, text: string, files: FileUIPart[]) =>
    send(text, files, messageId),
  );
  const approve = useStableCallback(
    (approvalId: string, approved: boolean) =>
      void addToolApprovalResponse({ id: approvalId, approved }),
  );

  const fork = useStableCallback((messageId: string) => {
    const forkId = crypto.randomUUID();
    const end = messages.findIndex((message) => message.id === messageId) + 1;
    void saveThread(forkId, snapshot, messages.slice(0, end)).then(() => openThread(forkId));
  });

  const remove = useStableCallback((messageId: string) =>
    change((current) => current.filter((message) => message.id !== messageId)),
  );

  // Prompts load asynchronously, so a reply may have started meanwhile.
  const insert = useStableCallback((inserted: PromptMessages) =>
    change((current) => [
      ...current,
      ...inserted.map((message) => ({
        id: crypto.randomUUID(),
        ...message,
        metadata: { createdAt: now() },
      })),
    ]),
  );

  return (
    <>
      <MessageScrollerProvider autoScroll>
        <MessageScroller className="flex-1">
          <MessageScrollerViewport>
            <MessageScrollerContent className="mx-auto w-full max-w-3xl px-4 py-6">
              {messages.length === 0 && (
                <Empty className="flex-1">
                  <EmptyHeader>
                    <EmptyMedia className="size-16">
                      {temporary ? (
                        <GhostIcon className="size-full text-muted-foreground" strokeWidth={1.5} />
                      ) : (
                        <Logo className="size-full" />
                      )}
                    </EmptyMedia>
                    <EmptyTitle>
                      {temporary ? t(($) => $.common.temporaryChat) : config.title}
                    </EmptyTitle>
                    <EmptyDescription>
                      {temporary
                        ? t(($) => $.chat.temporaryHint)
                        : t(($) => $.chat.start, { model: settings.model })}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
              {messages.map((message, index) => (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  scrollAnchor={message.role === "user"}
                  // items clip their paint, this padding keeps focus rings at their edges visible
                  className="-mx-1 px-1"
                >
                  <ChatMessageView
                    message={message}
                    streaming={status === "streaming" && index === messages.length - 1}
                    busy={busy}
                    last={index === messages.length - 1}
                    contextLength={settings.contextLength}
                    onRetry={retry}
                    onContinue={continueReply}
                    onEdit={edit}
                    onFork={fork}
                    onDelete={remove}
                    onApprove={approve}
                  />
                </MessageScrollerItem>
              ))}
              {(status === "submitted" || (compaction !== undefined && !replying)) && (
                <MessageScrollerItem messageId="pending">
                  <TraceLine status="running">
                    <TraceTitle>
                      {t(($) => (replying ? $.chat.processing : $.chat.summarizing))}
                    </TraceTitle>
                  </TraceLine>
                </MessageScrollerItem>
              )}
              {error && <RequestError error={error} onRetry={() => void regenerate()} />}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton aria-label={t(($) => $.app.scrollToEnd)} />
        </MessageScroller>
      </MessageScrollerProvider>
      <PromptForm
        busy={busy}
        models={session.models}
        settings={settings}
        contextUsed={contextUsed}
        onSettingsChange={changeSettings}
        onSubmit={(text, files) => send(text, files)}
        onInsertMessages={insert}
        onCompact={
          last === undefined || isCheckpoint(last) ? undefined : () => void compactChat(open, false)
        }
        onStop={() => stopChat(open)}
      />
    </>
  );
}

function RequestError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { title, message, details } = errorReport(error);

  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {message && <p>{message}</p>}
        <Collapsible>
          <div className="flex items-center gap-1">
            <CollapsibleTrigger
              render={<Button variant="link" size="xs" className="px-0 text-current" />}
            >
              {t(($) => $.chat.errorDetails)}
            </CollapsibleTrigger>
            <CopyButton text={details} />
          </div>
          <CollapsibleContent>
            <pre className="max-h-64 overflow-auto overscroll-contain rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
              {details}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      </AlertDescription>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t(($) => $.common.retry)}
        </Button>
      </AlertAction>
    </Alert>
  );
}
