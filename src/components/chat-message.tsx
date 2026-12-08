import { type FileUIPart, getToolName, isFileUIPart, isToolUIPart, type ReasoningUIPart } from "ai";
import {
  BotIcon,
  BrainIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CopyIcon,
  FastForwardIcon,
  FileTextIcon,
  FoldVerticalIcon,
  GitForkIcon,
  HandIcon,
  ListTodoIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Volume2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type FormEvent,
  memo,
  type ReactNode,
  useEffect,
  useState,
} from "react";

import { type AgentStatus, agentCall, shownAgent, useAgentState } from "@/components/agents";
import { Hint } from "@/components/hint";
import { Markdown } from "@/components/markdown";
import { type OpenChat, useOpenChat } from "@/components/open-chats";
import { QuestionsForm } from "@/components/questions";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { compactNumber, decimalNumber, secondsDuration, t } from "@/i18n";
import { useBlobURL } from "@/lib/blobs";
import {
  type ChatMessage,
  isCheckpoint,
  maxSteps,
  messageText,
  steeredText,
  stopReason,
} from "@/lib/chat";
import { speak } from "@/lib/speech";
import { type Notice, type TaskOutput, taskOutputSchema } from "@/lib/tasks";
import { agentToolName } from "@/lib/tools/agents";
import {
  type Answers,
  answersSchema,
  askToolName,
  questionsSchema,
  type Question,
} from "@/lib/tools/ask";
import { toolCall, type ToolPart } from "@/lib/tools/calls";
import { type ContentResult, contentResultSchema } from "@/lib/tools/content";
import { type Todo, todoCall, todoToolName } from "@/lib/tools/todo";
import { cn, now, secondsBetween } from "@/lib/utils";

// The actions take the message's id, so that all messages share them.
interface ChatMessageViewProps {
  message: ChatMessage;
  streaming: boolean;
  busy: boolean;
  last: boolean;
  // the tokens at which the conversation is summarized, which tells why a reply stopped
  contextLength?: number;
  onRetry: (messageId: string) => void;
  onContinue: () => void;
  onEdit: (messageId: string, text: string, files: FileUIPart[]) => void;
  onFork: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  onApprove: (approvalId: string, approved: boolean) => void;
  onAnswer: (toolCallId: string, answers: Answers) => void;
}

// Memoized, so that only the streaming message re-renders while a reply streams.
export const ChatMessageView = memo(function ChatMessageView({
  message,
  streaming,
  busy,
  last,
  contextLength,
  onRetry,
  onContinue,
  onEdit,
  onFork,
  onDelete,
  onApprove,
  onAnswer,
}: ChatMessageViewProps) {
  const [editing, setEditing] = useState(false);
  const isUser = message.role === "user";
  const files = message.parts.filter(isFileUIPart);
  const text = messageText(message);
  const stopped = isUser || streaming ? undefined : stopReason(message, contextLength);

  const notice = message.metadata?.notice;

  if (notice !== undefined) {
    return <NoticeLine notice={notice} />;
  }

  if (isCheckpoint(message)) {
    return <Checkpoint summary={text} busy={busy} onDelete={() => onDelete(message.id)} />;
  }

  if (editing) {
    return (
      <EditForm
        text={text}
        files={files}
        onCancel={() => setEditing(false)}
        onSave={(nextText, nextFiles) => {
          setEditing(false);
          onEdit(message.id, nextText, nextFiles);
        }}
      />
    );
  }

  return (
    <Message align={isUser ? "end" : "start"}>
      <MessageContent>
        {files.length > 0 && <Attachments files={files} />}
        {message.parts.map((part, index) => {
          const key = `${message.id}-${index}`;

          if (isToolUIPart(part)) {
            return (
              <ToolPartView
                key={key}
                part={part}
                streaming={streaming}
                onApprove={onApprove}
                onAnswer={onAnswer}
              />
            );
          }

          switch (part.type) {
            case "text":
              return isUser ? (
                <UserBubble key={key} text={part.text} />
              ) : (
                <Markdown key={key} streaming={streaming && part.state === "streaming"}>
                  {part.text}
                </Markdown>
              );
            case "reasoning":
              return <Reasoning key={key} part={part} streaming={streaming} />;
            // a message that the user sent during the reply, which it received at this point
            case "steering-message": {
              const steeredNotice = message.metadata?.notices?.[part.id];
              return steeredNotice === undefined ? (
                <UserBubble key={key} text={steeredText(part)} align="end" />
              ) : (
                <NoticeLine key={key} notice={steeredNotice} />
              );
            }
            default:
              return null;
          }
        })}
        {stopped && (
          <TraceLine status="error">
            <TraceIcon>
              <CircleAlertIcon />
            </TraceIcon>
            <TraceTitle>{t(($) => $.message.stopped[stopped], { steps: maxSteps })}</TraceTitle>
          </TraceLine>
        )}
        {/* hidden instead of removed while streaming, so the reply does not jump once it ends */}
        <MessageFooter
          inert={streaming}
          className={cn(
            "flex-wrap gap-1",
            // revealed on hover with a mouse, always shown on touch screens
            "pointer-fine:opacity-0 pointer-fine:transition-opacity pointer-fine:group-hover/message:opacity-100 pointer-fine:focus-within:opacity-100",
            !isUser && "px-0",
            streaming && "invisible",
          )}
        >
          <CopyButton text={text} />
          <Action
            label={t(($) => $.message.readAloud)}
            onClick={() => (speechSynthesis.speaking ? speechSynthesis.cancel() : speak(text))}
          >
            <Volume2Icon />
          </Action>
          {isUser ? (
            <Action
              label={t(($) => $.common.edit)}
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              <PencilIcon />
            </Action>
          ) : (
            <>
              <Action
                label={t(($) => $.common.retry)}
                disabled={busy}
                onClick={() => onRetry(message.id)}
              >
                <RefreshCwIcon />
              </Action>
              {last && (
                <Action label={t(($) => $.message.continue)} disabled={busy} onClick={onContinue}>
                  <FastForwardIcon />
                </Action>
              )}
            </>
          )}
          <Action
            label={t(($) => $.message.fork)}
            disabled={busy}
            onClick={() => onFork(message.id)}
          >
            <GitForkIcon />
          </Action>
          <Action
            label={t(($) => $.common.delete)}
            disabled={busy}
            onClick={() => onDelete(message.id)}
          >
            <Trash2Icon />
          </Action>
          {message.metadata?.model && <MessageDetails message={message} />}
        </MessageFooter>
      </MessageContent>
    </Message>
  );
});

function UserBubble({ text, align }: { text: string; align?: "start" | "end" }) {
  return (
    <Bubble variant="secondary" align={align}>
      <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
    </Bubble>
  );
}

export function Action({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Hint label={label}>
      <Button variant="ghost" size="icon-xs" {...props} />
    </Hint>
  );
}

function MessageDetails({ message }: { message: ChatMessage }) {
  const { model, createdAt, firstTokenAt, finishedAt, inputTokens, outputTokens } =
    message.metadata ?? {};
  const details = [model];

  if (inputTokens !== undefined && outputTokens !== undefined) {
    details.push(
      t(($) => $.message.inputTokens, { tokens: compactNumber.format(inputTokens) }),
      t(($) => $.message.outputTokens, { tokens: compactNumber.format(outputTokens) }),
    );
  }

  if (firstTokenAt !== undefined && finishedAt !== undefined && outputTokens !== undefined) {
    const rate = outputTokens / secondsBetween(firstTokenAt, finishedAt);
    details.push(t(($) => $.message.tokenRate, { rate: decimalNumber.format(rate) }));
  }

  if (createdAt !== undefined && firstTokenAt !== undefined) {
    const duration = secondsDuration.format(secondsBetween(createdAt, firstTokenAt));
    details.push(t(($) => $.message.firstToken, { duration }));
  }

  // on its own line on phones, where the actions take the full width
  return <span className="ml-1 truncate max-sm:ml-0 max-sm:basis-full">{details.join(" · ")}</span>;
}

interface AttachmentsProps {
  files: FileUIPart[];
  onRemove?: (index: number) => void;
}

function BlobImage({ url, alt, className }: { url: string; alt: string; className?: string }) {
  return <img src={useBlobURL(url)} alt={alt} className={className} />;
}

export function Attachments({ files, onRemove }: AttachmentsProps) {
  return (
    <AttachmentGroup>
      {files.map((file, index) => (
        <Attachment key={index} orientation="vertical" size="sm">
          {file.mediaType.startsWith("image/") ? (
            <AttachmentMedia variant="image">
              <BlobImage url={file.url} alt={file.filename ?? t(($) => $.message.attachment)} />
            </AttachmentMedia>
          ) : (
            <>
              <AttachmentMedia>
                <FileTextIcon />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{file.filename}</AttachmentTitle>
              </AttachmentContent>
            </>
          )}
          {onRemove && (
            <AttachmentActions>
              <AttachmentAction
                aria-label={t(($) => $.message.removeAttachment)}
                onClick={() => onRemove(index)}
              >
                <XIcon />
              </AttachmentAction>
            </AttachmentActions>
          )}
        </Attachment>
      ))}
    </AttachmentGroup>
  );
}

interface ToolValueProps {
  label: string;
  value: unknown;
  className?: string;
}

function ToolValue({ label, value, className }: ToolValueProps) {
  const result = contentResultSchema.safeParse(value);
  const parts: ContentResult["content"] = result.success
    ? result.data.content
    : [
        {
          type: "text",
          // the output of a task, such as the report of a stopped agent, without the status that the header shows
          text:
            taskOutputSchema.safeParse(value).data?.output ??
            (typeof value === "string" ? value : JSON.stringify(value, null, 2)),
        },
      ];
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      {parts.map((part, index) =>
        part.type === "text" ? (
          <pre
            key={index}
            className={cn(
              "max-h-64 overflow-auto overscroll-contain rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap",
              className,
            )}
          >
            {part.text}
          </pre>
        ) : (
          <BlobImage
            key={index}
            url={part.uri}
            alt={part.name}
            className="max-h-64 max-w-full self-start rounded-md"
          />
        ),
      )}
    </section>
  );
}

interface ToolPartViewProps {
  part: ToolPart;
  streaming: boolean;
  onApprove: (id: string, approved: boolean) => void;
  onAnswer: (toolCallId: string, answers: Answers) => void;
}

/** A tool call, shown by what its tool does once its input is complete, and otherwise like any tool. */
function ToolPartView({ part, streaming, onApprove, onAnswer }: ToolPartViewProps) {
  switch (getToolName(part)) {
    case agentToolName: {
      const agent = agentCall(part);

      // a call that failed before the agent started shows its error like other tools
      if (agent?.output === undefined) {
        return <ToolCall part={part} title={agent?.description} onApprove={onApprove} />;
      }

      return <AgentCall description={agent.description} output={agent.output} />;
    }
    case todoToolName: {
      const todos = todoCall(part);
      return todos === undefined ? (
        <ToolCall part={part} onApprove={onApprove} />
      ) : (
        <TodoCall todos={todos} />
      );
    }
    case askToolName: {
      const questions = toolCall(part, askToolName, questionsSchema)?.input.questions;
      return questions === undefined ? (
        <ToolCall part={part} onApprove={onApprove} />
      ) : (
        <AskCall part={part} questions={questions} streaming={streaming} onAnswer={onAnswer} />
      );
    }
    default:
      return <ToolCall part={part} onApprove={onApprove} />;
  }
}

interface ToolCallProps {
  part: ToolPart;
  // the name of the call, the tool's name by default
  title?: string;
  onApprove: (id: string, approved: boolean) => void;
}

function ToolCall({ part, title = getToolName(part), onApprove }: ToolCallProps) {
  const failed = part.state === "output-error" || part.state === "output-denied";
  const running = part.state === "input-streaming" || part.state === "input-available";

  return (
    <Trace>
      <TraceCollapsible>
        <TraceHeader
          icon={<WrenchIcon />}
          title={title}
          description={t(($) => $.tool.states[part.state])}
          status={failed ? "error" : running ? "running" : undefined}
        />
        <TraceCollapsibleContent className="flex flex-col gap-3">
          <ToolValue label={t(($) => $.tool.input)} value={part.input} />
          {part.state === "output-available" && (
            <ToolValue label={t(($) => $.tool.output)} value={part.output} />
          )}
          {part.state === "output-error" && (
            <ToolValue
              label={t(($) => $.tool.error)}
              value={part.errorText}
              className="text-destructive"
            />
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {part.state === "approval-requested" && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => onApprove(part.approval.id, true)}>
            {t(($) => $.tool.approve)}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onApprove(part.approval.id, false)}>
            {t(($) => $.tool.deny)}
          </Button>
        </div>
      )}
    </Trace>
  );
}

interface TraceHeaderProps {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  status?: ComponentProps<typeof TraceLine>["status"];
}

// Running steps stand out like in AI Elements: in the foreground color,
// with a narrow and fast shimmer that sweeps to the background color.
function TraceSummary({ icon, title, description, status }: TraceHeaderProps) {
  return (
    <TraceLine status={status} className="data-[status=running]:text-foreground">
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle className="shimmer-color-background shimmer-spread-6 shimmer-duration-1000">
        {title}
      </TraceTitle>
      {description && <TraceDescription>{description}</TraceDescription>}
    </TraceLine>
  );
}

function TraceHeader(props: TraceHeaderProps) {
  return (
    <TraceCollapsibleTrigger>
      <TraceSummary {...props} />
    </TraceCollapsibleTrigger>
  );
}

/** The whole seconds since the start, or since mounting, counted while running. */
function useElapsedSeconds(running: boolean, start?: number): number {
  const [mounted] = useState(now);
  const from = start ?? mounted;
  const [seconds, setSeconds] = useState(() => Math.floor(secondsBetween(from, now())));

  useEffect(() => {
    if (!running) {
      return;
    }

    const id = setInterval(() => setSeconds(Math.floor(secondsBetween(from, now()))), 1000);
    return () => clearInterval(id);
  }, [running, from]);

  return seconds;
}

const agentIcons: Record<AgentStatus, ReactNode> = {
  running: <BotIcon />,
  approval: <HandIcon />,
  input: <MessageCircleQuestionIcon />,
  done: <BotIcon />,
  failed: <CircleAlertIcon />,
  stopped: <SquareIcon />,
  incomplete: <TriangleAlertIcon />,
};

interface AgentLineProps {
  id: string;
  title: string;
  status?: AgentStatus;
  detail?: string;
}

function NoticeLine({ notice }: { notice: Notice }) {
  return <AgentLine id={notice.id} title={notice.description} status={notice.status} />;
}

/** A line of a subagent, which opens it in the side panel, and tells its status unless given another detail. */
function AgentLine({
  id,
  title,
  status,
  detail = status && t(($) => $.agents.status[status]),
}: AgentLineProps) {
  return (
    <Trace>
      <button type="button" onClick={() => shownAgent.set(id)}>
        <TraceSummary
          icon={status === undefined ? <BotIcon /> : agentIcons[status]}
          title={title}
          description={detail}
          status={status === "failed" ? "error" : status === "running" ? "running" : undefined}
        />
      </button>
    </Trace>
  );
}

/**
 * The call of a subagent, which shows its live state while its chat is open, such as while it runs,
 * and otherwise how the call ended, so that it does not load its chat.
 */
function AgentCall({ description, output }: { description: string; output: TaskOutput }) {
  const open = useOpenChat(output.id);
  const ended =
    output.status === "running" || output.status === "background" ? undefined : output.status;
  return open === undefined ? (
    <AgentLine id={output.id} title={description} status={ended} />
  ) : (
    <LiveAgentLine open={open} title={description} />
  );
}

function LiveAgentLine({ open, title }: { open: OpenChat; title: string }) {
  const { status, tool, startedAt, finishedAt } = useAgentState(open);
  const active = status === "running" || status === "approval" || status === "input";
  const elapsed = useElapsedSeconds(active, startedAt);
  const seconds = active
    ? elapsed
    : startedAt !== undefined && finishedAt !== undefined
      ? Math.round(secondsBetween(startedAt, finishedAt))
      : undefined;
  const activity =
    tool === undefined ? t(($) => $.agents.status[status]) : t(($) => $.agents.tool, { tool });
  const detail =
    seconds === undefined ? activity : `${activity} · ${secondsDuration.format(seconds)}`;
  return <AgentLine id={open.chat.id} title={title} status={status} detail={detail} />;
}

interface AskCallProps {
  part: ToolPart;
  questions: Question[];
  streaming: boolean;
  onAnswer: (toolCallId: string, answers: Answers) => void;
}

/** Questions of the model, asked in a form while the reply waits for them, and with their answers once it continues. */
function AskCall({ part, questions, streaming, onAnswer }: AskCallProps) {
  if (part.state === "input-available") {
    return streaming ? null : (
      <QuestionsForm
        questions={questions}
        onAnswer={(answers) => onAnswer(part.toolCallId, answers)}
      />
    );
  }

  const answers =
    part.state === "output-available" ? answersSchema.safeParse(part.output).data : undefined;

  return (
    <Trace>
      <TraceCollapsible>
        <TraceHeader
          icon={<MessageCircleQuestionIcon />}
          title={t(($) => $.ask.title, { count: questions.length })}
          description={t(($) => (answers === undefined ? $.ask.unanswered : $.ask.answered))}
          status={part.state === "output-error" ? "error" : undefined}
        />
        <TraceCollapsibleContent>
          <dl className="flex flex-col gap-2 text-sm">
            {questions.map(({ question }, index) => (
              <div key={index}>
                <dt className="font-medium">{question}</dt>
                <dd className="text-muted-foreground">
                  {answers?.[index]?.answers.join(", ") || t(($) => $.ask.noAnswer)}
                </dd>
              </div>
            ))}
          </dl>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

const todoIcons: Record<Todo["status"], ReactNode> = {
  pending: <CircleIcon />,
  in_progress: <CircleDotIcon />,
  completed: <CircleCheckIcon />,
};

export function todoProgress(todos: Todo[]): string {
  const done = todos.filter((todo) => todo.status === "completed").length;
  return t(($) => $.todo.progress, { done, count: todos.length });
}

/** The items of a todo list, where the one in progress stands out and completed ones are struck through. */
export function TodoItems({ todos }: { todos: Todo[] }) {
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {todos.map((todo, index) => (
        <li
          key={index}
          className={cn(
            "flex items-start gap-2 [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0",
            todo.status === "in_progress" && "font-medium",
            todo.status === "completed" && "text-muted-foreground line-through",
          )}
        >
          {todoIcons[todo.status]}
          <span className="sr-only">{t(($) => $.todo.statuses[todo.status])}</span>
          <span>{todo.content}</span>
        </li>
      ))}
    </ul>
  );
}

/** A call that wrote the todo list, which shows the list it wrote. */
function TodoCall({ todos }: { todos: Todo[] }) {
  return (
    <Trace>
      <TraceCollapsible>
        <TraceHeader
          icon={<ListTodoIcon />}
          title={t(($) => $.todo.title)}
          description={todoProgress(todos)}
        />
        <TraceCollapsibleContent>
          <TodoItems todos={todos} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function Reasoning({ part, streaming }: { part: ReasoningUIPart; streaming: boolean }) {
  const [open, setOpen] = useState<boolean>();
  const running = streaming && part.state === "streaming";
  const seconds = useElapsedSeconds(running);

  // Opens while the model is thinking unless the user toggled it.
  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceHeader
          icon={<BrainIcon />}
          title={t(($) => $.message[running ? "thinking" : "thoughts"])}
          description={running && secondsDuration.format(seconds)}
          status={running ? "running" : undefined}
        />
        <TraceCollapsibleContent>
          <Markdown streaming={running}>{part.text}</Markdown>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

interface CheckpointProps {
  summary: string;
  busy: boolean;
  onDelete: () => void;
}

/** The summary that replaces the messages before it in requests, which deleting it sends again. */
function Checkpoint({ summary, busy, onDelete }: CheckpointProps) {
  return (
    <Trace>
      <TraceCollapsible>
        <TraceHeader icon={<FoldVerticalIcon />} title={t(($) => $.message.checkpoint)} />
        <TraceCollapsibleContent className="flex flex-col gap-2">
          <Markdown streaming={false}>{summary}</Markdown>
          <div className="flex gap-1">
            <CopyButton text={summary} />
            <Action label={t(($) => $.message.deleteCheckpoint)} disabled={busy} onClick={onDelete}>
              <Trash2Icon />
            </Action>
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Action label={t(($) => $.common.copy)} onClick={() => void copy()}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Action>
  );
}

interface EditFormProps {
  text: string;
  files: FileUIPart[];
  onCancel: () => void;
  onSave: (text: string, files: FileUIPart[]) => void;
}

function EditForm({ text, files: initialFiles, onCancel, onSave }: EditFormProps) {
  const [value, setValue] = useState(text);
  const [files, setFiles] = useState(initialFiles);

  const submit = (event: FormEvent) => {
    event.preventDefault();

    if (value.trim() || files.length > 0) {
      onSave(value, files);
    }
  };

  return (
    <form onSubmit={submit}>
      <InputGroup>
        {files.length > 0 && (
          <InputGroupAddon align="block-start">
            <Attachments
              files={files}
              onRemove={(index) => setFiles((current) => current.filter((_, i) => i !== index))}
            />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          autoFocus
          aria-label={t(($) => $.common.message)}
          // leaves room for the buttons while the on-screen keyboard is open
          className="max-h-[calc(var(--viewport-height)*0.4)]"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && onCancel()}
        />
        <InputGroupAddon align="block-end" className="justify-end">
          <InputGroupButton onClick={onCancel}>{t(($) => $.common.cancel)}</InputGroupButton>
          <InputGroupButton type="submit" variant="default">
            {t(($) => $.common.send)}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
