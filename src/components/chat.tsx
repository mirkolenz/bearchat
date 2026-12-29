import { useChat } from "@ai-sdk/react";
import { type FileUIPart, isFileUIPart } from "ai";
import { ArrowUpIcon, GhostIcon, ListTodoIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Action, ChatMessageView, CopyButton } from "@/components/chat-message";
import { type Responses, TodoItems, todoProgress } from "@/components/message-parts";
import { Logo } from "@/components/logo";
import {
  compactChat,
  forkChat,
  isBusy,
  openChat,
  persistChat,
  renderInterval,
  sendQueuedNow,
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
import { Item, ItemActions, ItemContent, ItemDescription } from "@/components/ui/item";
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
import { continueRequest } from "@/lib/chat";
import {
  awaitsUser,
  type ChatMessage,
  isCheckpoint,
  messageText,
  userMessage,
} from "@/lib/messages";
import { config } from "@/lib/config";
import type { Session } from "@/lib/connection";
import { errorReport } from "@/lib/errors";
import { serverTools } from "@/lib/mcp";
import { type PromptMessages } from "@/lib/mcp-prompts";
import { openThread, type Route } from "@/lib/route";
import { chatSettingsSchema } from "@/lib/schemas";
import { type Settings, updateUserSettings, useChatSettings } from "@/lib/settings";
import { useStoreValue } from "@/lib/store";
import { type LoadedThread, updateThread } from "@/lib/threads";
import { askToolName } from "@/lib/tools/ask";
import { currentTodos, type Todo } from "@/lib/tools/todo";
import { now } from "@/lib/utils";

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
  const settings = useChatSettings(useStoreValue(open.settings), session.models);

  // Connects to the MCP servers before the first message, whose request reports the servers that cannot be reached.
  useEffect(() => {
    void serverTools(settings, () => undefined);
  }, [settings]);

  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    status,
    error,
    experimental_queuedMessages: queued,
    experimental_removeQueuedMessage: unqueue,
  } = useChat({ chat: open.chat, throttle: renderInterval });
  const summarizing = useStoreValue(open.compaction) !== undefined;
  const busy = isBusy(status, summarizing);
  // a checkpoint replaces the history, whose size is known again after the next reply
  const contextUsed = messages.findLast(
    (message) => message.role === "assistant" || isCheckpoint(message),
  )?.metadata?.contextTokens;
  const last = messages.at(-1);
  // apart from the callback, which would otherwise change with every update of a streaming reply
  const canCompact = last !== undefined && !isCheckpoint(last) && !awaitsUser(last);
  const todos = currentTodos(messages);

  // Changes apply to the user settings, and chat-scoped keys are also stored with the chat.
  const changeSettings = (patch: Partial<Settings>) => {
    updateUserSettings(patch);
    const next = { ...open.settings.get(), ...chatSettingsSchema.parse(patch) };
    open.settings.set(next);

    if (!temporary) {
      void updateThread(id, { settings: next });
    }
  };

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
  // timestamped like new messages, see userMessage
  const edit = useStableCallback(
    (messageId: string, text: string, files: FileUIPart[]) =>
      void sendMessage({ text, files, messageId, metadata: { createdAt: now() } }),
  );
  const [responses] = useState<Responses>(() => ({
    onApprove: (id, approved) => void open.chat.addToolApprovalResponse({ id, approved }),
    onAnswer: (toolCallId, output) =>
      void open.chat.addToolOutput({ tool: askToolName, toolCallId, output }),
  }));

  const fork = useStableCallback((messageId: string) => {
    const end = messages.findIndex((message) => message.id === messageId) + 1;
    void forkChat(open, messages.slice(0, end)).then(openThread);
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
                    responses={responses}
                  />
                </MessageScrollerItem>
              ))}
              {(status === "submitted" || summarizing) && (
                <MessageScrollerItem messageId="pending">
                  <TraceLine status="running">
                    <TraceTitle>
                      {t(($) => (summarizing ? $.chat.summarizing : $.chat.processing))}
                    </TraceTitle>
                  </TraceLine>
                </MessageScrollerItem>
              )}
              {error && (
                <RequestError error={error} onRetry={busy ? undefined : () => void regenerate()} />
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton aria-label={t(($) => $.app.scrollToEnd)} />
        </MessageScroller>
      </MessageScrollerProvider>
      {busy && todos.some((todo) => todo.status !== "completed") && <PinnedTodos todos={todos} />}
      {queued.length > 0 && (
        <QueuedMessages
          messages={queued}
          onSendNow={(messageId) => void sendQueuedNow(open, messageId)}
          onRemove={unqueue}
        />
      )}
      <PromptForm
        busy={busy}
        models={session.models}
        settings={settings}
        contextUsed={contextUsed}
        onSettingsChange={changeSettings}
        // a summary would miss messages sent meanwhile, so the composer keeps them until it ended
        onSubmit={
          summarizing ? undefined : (text, files) => void sendMessage(userMessage(text, files))
        }
        onInsertMessages={insert}
        // a summary would cut off the tool calls that wait for approval
        onCompact={canCompact ? () => void compactChat(open) : undefined}
        onStop={() => void stopChat(open)}
      />
    </>
  );
}

/** The todo list of the model while it works on unfinished items, collapsed to its progress and the current item. */
function PinnedTodos({ todos }: { todos: Todo[] }) {
  const current = todos.find((todo) => todo.status === "in_progress");

  return (
    <Collapsible className="mx-auto flex w-full max-w-3xl flex-col gap-1 px-4 pb-2">
      <CollapsibleTrigger
        render={
          <Button variant="ghost" size="xs" className="max-w-full justify-start self-start" />
        }
      >
        <ListTodoIcon data-icon="inline-start" />
        <span className="truncate">
          {[todoProgress(todos), current?.content].filter(Boolean).join(" · ")}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-2">
        <TodoItems todos={todos} />
      </CollapsibleContent>
    </Collapsible>
  );
}

interface QueuedMessagesProps {
  messages: ChatMessage[];
  onSendNow: (messageId: string) => void;
  onRemove: (messageId: string) => void;
}

/** The messages that wait for the reply to end, which may send them right away. */
function QueuedMessages({ messages, onSendNow, onRemove }: QueuedMessagesProps) {
  return (
    <ul
      aria-label={t(($) => $.composer.queued)}
      className="mx-auto flex w-full max-w-3xl flex-col gap-1 px-4 pb-2"
    >
      {messages.map((message) => (
        <Item key={message.id} render={<li />} variant="muted" size="xs">
          <ItemContent>
            <ItemDescription className="line-clamp-1">
              {messageText(message) ||
                message.parts
                  .filter(isFileUIPart)
                  .map((part) => part.filename)
                  .join(", ")}
            </ItemDescription>
          </ItemContent>
          <ItemActions className="gap-1">
            <Action label={t(($) => $.composer.sendNow)} onClick={() => onSendNow(message.id)}>
              <ArrowUpIcon />
            </Action>
            <Action label={t(($) => $.composer.unqueue)} onClick={() => onRemove(message.id)}>
              <XIcon />
            </Action>
          </ItemActions>
        </Item>
      ))}
    </ul>
  );
}

function RequestError({ error, onRetry }: { error: Error; onRetry?: () => void }) {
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
        <Button size="sm" variant="outline" disabled={onRetry === undefined} onClick={onRetry}>
          {t(($) => $.common.retry)}
        </Button>
      </AlertAction>
    </Alert>
  );
}
