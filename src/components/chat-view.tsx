import { useChat } from "@ai-sdk/react";
import { type FileUIPart, isFileUIPart } from "ai";
import { ArrowUpIcon, GhostIcon, ListTodoIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import {
  Action,
  ChatMessageView,
  CopyButton,
  TodoItems,
  todoProgress,
} from "@/components/chat-message";
import { Logo } from "@/components/logo";
import {
  deliverMessage,
  type OpenChat,
  persistChat,
  renderInterval,
  sendQueuedNow,
  useChatBusy,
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
import { TraceLine, TraceTitle } from "@/components/ui/trace";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { t } from "@/i18n";
import {
  awaitedInput,
  type ChatMessage,
  continueRequest,
  isCheckpoint,
  messageText,
  summarizeRequest,
  userMessage,
} from "@/lib/chat";
import { config } from "@/lib/config";
import { errorReport } from "@/lib/errors";
import { type PromptMessages, serverTools } from "@/lib/mcp";
import { openThread } from "@/lib/route";
import { chatSettingsSchema } from "@/lib/schemas";
import { type Settings, updateUserSettings, useChatSettings } from "@/lib/settings";
import { saveThread, updateThread } from "@/lib/threads";
import { type Answers, askToolName } from "@/lib/tools/ask";
import { currentTodos, type Todo } from "@/lib/tools/todo";
import { now } from "@/lib/utils";

interface ChatViewProps {
  open: OpenChat;
  temporary: boolean;
  // the chat of a subagent in its side panel, whose form offers less, see PromptForm
  minimal?: boolean;
  // shown above the prompt form
  status?: ReactNode;
  onStop: () => void;
}

/** The messages of a chat with the form to message it, for the shown chat and for subagents. */
export function ChatView({
  open,
  temporary,
  minimal = false,
  status: banner,
  onStop,
}: ChatViewProps) {
  const { session } = open;
  const { id } = open.chat;
  const settings = useChatSettings(open.settings.useValue(), session.models);
  const snapshot = chatSettingsSchema.parse(settings);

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
    addToolApprovalResponse,
    addToolOutput,
    experimental_queuedMessages: queued,
    experimental_removeQueuedMessage: unqueue,
  } = useChat({ chat: open.chat, throttle: renderInterval });
  const summarizing = open.compaction.useValue() !== undefined;
  const steering = open.steering.useValue();
  const steered = open.steered.useValue();
  const busy = useChatBusy(open);
  // a checkpoint replaces the history, whose size is known again after the next reply
  const contextUsed = messages.findLast(
    (message) => message.role === "assistant" || isCheckpoint(message),
  )?.metadata?.contextTokens;
  const last = messages.at(-1);
  const todos = currentTodos(messages);
  // the list of a chat stays pinned until its reply finishes, also if the model left items open
  const finished = !busy && last?.role === "assistant" && last.metadata?.finishReason === "stop";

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
  const approve = useStableCallback(
    (approvalId: string, approved: boolean) =>
      void addToolApprovalResponse({ id: approvalId, approved }),
  );
  // saved right away, since the reply that continues with the answers may fail
  const respond = async (toolCallId: string, answers: Answers) => {
    await addToolOutput({ tool: askToolName, toolCallId, output: answers });
    persistChat(open, open.chat.messages);
  };
  const answer = useStableCallback(
    (toolCallId: string, answers: Answers) => void respond(toolCallId, answers),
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
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
                    onAnswer={answer}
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
              {error && <RequestError error={error} onRetry={() => void regenerate()} />}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton aria-label={t(($) => $.app.scrollToEnd)} />
        </MessageScroller>
      </MessageScrollerProvider>
      {!finished && todos.some((todo) => todo.status !== "completed") && (
        <PinnedTodos todos={todos} />
      )}
      {queued.length > 0 && (
        <QueuedMessages
          messages={queued}
          steered={steered}
          onSendNow={(messageId) => void sendQueuedNow(open, messageId)}
          onRemove={unqueue}
        />
      )}
      {banner}
      <PromptForm
        busy={busy}
        canSteer={steering !== undefined}
        // the shown chat takes the files dropped anywhere in the window
        dropTarget={minimal ? undefined : window}
        options={
          minimal
            ? undefined
            : {
                models: session.models,
                settings,
                contextUsed,
                onSettingsChange: changeSettings,
                onInsertMessages: insert,
                // a summary would cut off the tool calls that wait for the user
                onCompact:
                  last === undefined || isCheckpoint(last) || awaitedInput(last) !== undefined
                    ? undefined
                    : () => void sendMessage(undefined, summarizeRequest),
              }
        }
        onSubmit={(text, files, interrupt) =>
          void deliverMessage(open, userMessage(text, files), { interrupt })
        }
        onStop={onStop}
      />
    </div>
  );
}

/** The todo list of the model while it has unfinished items, collapsed to its progress and the current item. */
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
  // the messages that the running reply has not received yet, see deliverMessage
  steered: ReadonlySet<string>;
  onSendNow: (messageId: string) => void;
  onRemove: (messageId: string) => void;
}

/** The messages that wait for the reply to end or to receive them, which may send them right away. */
function QueuedMessages({ messages, steered, onSendNow, onRemove }: QueuedMessagesProps) {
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
            {steered.has(message.id) && (
              <span className="text-xs text-muted-foreground">{t(($) => $.composer.steering)}</span>
            )}
            <Action label={t(($) => $.composer.sendNow)} onClick={() => onSendNow(message.id)}>
              <ArrowUpIcon />
            </Action>
            {/* the reply receives a steered message anyway */}
            {!steered.has(message.id) && (
              <Action label={t(($) => $.composer.unqueue)} onClick={() => onRemove(message.id)}>
                <XIcon />
              </Action>
            )}
          </ItemActions>
        </Item>
      ))}
    </ul>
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
