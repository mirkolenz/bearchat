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
  ListTodoIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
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

import { Hint } from "@/components/hint";
import { Markdown } from "@/components/markdown";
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
  steeredMessage,
  stopReason,
} from "@/lib/chat";
import { speak } from "@/lib/speech";
import { agentFinished, agentInputSchema, agentReply, agentToolName } from "@/lib/tools/agents";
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
  responses: Responses;
}

// how the user responds to the tool calls that wait, which only those of the last message do
export interface Responses {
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
  responses,
}: ChatMessageViewProps) {
  const [editing, setEditing] = useState(false);
  const isUser = message.role === "user";
  const files = message.parts.filter(isFileUIPart);
  const text = messageText(message);
  const stopped = isUser || streaming ? undefined : stopReason(message, contextLength);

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
        <MessageParts
          message={message}
          streaming={streaming}
          responses={last ? responses : undefined}
        />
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

interface MessagePartsProps {
  message: ChatMessage;
  streaming: boolean;
  responses?: Responses;
}

/** The text, reasoning and tool calls of a message, also of the replies of agents within it. */
function MessageParts({ message, streaming, responses }: MessagePartsProps) {
  return message.parts.map((part, index) => {
    const key = `${message.id}-${index}`;

    if (isToolUIPart(part)) {
      return <ToolPartView key={key} part={part} streaming={streaming} responses={responses} />;
    }

    switch (part.type) {
      case "text":
        return message.role === "user" ? (
          <Bubble key={key} variant="secondary">
            <BubbleContent className="whitespace-pre-wrap">{part.text}</BubbleContent>
          </Bubble>
        ) : (
          <Markdown key={key} streaming={streaming && part.state === "streaming"}>
            {part.text}
          </Markdown>
        );
      case "reasoning":
        return <Reasoning key={key} part={part} streaming={streaming} />;
      // a message that the user steered into the reply
      case "steering-message":
        return (
          <div key={key} className="flex flex-col items-end">
            <MessageParts message={steeredMessage(part)} streaming={false} />
          </div>
        );
      default:
        return null;
    }
  });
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
          text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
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
  // whether the message streams, which an agent's reply only does while its call runs
  streaming: boolean;
  responses?: Responses;
}

/** A tool call, shown by what its tool does once its input is complete, and otherwise like any tool. */
function ToolPartView({ part, streaming, responses }: ToolPartViewProps) {
  return (
    specialToolView(part, streaming, responses) ?? <ToolCall part={part} responses={responses} />
  );
}

/** The view of a tool with an own presentation, undefined for other tools and malformed inputs. */
function specialToolView(
  part: ToolPart,
  streaming: boolean,
  responses: Responses | undefined,
): ReactNode {
  switch (getToolName(part)) {
    case agentToolName: {
      const description = toolCall(part, agentToolName, agentInputSchema)?.input.description;
      return (
        description !== undefined && (
          <AgentCall part={part} title={description} streaming={streaming} />
        )
      );
    }
    case todoToolName: {
      const todos = todoCall(part);
      return todos && <TodoCall todos={todos} />;
    }
    case askToolName: {
      const questions = toolCall(part, askToolName, questionsSchema)?.input.questions;
      return questions && <AskCall part={part} questions={questions} responses={responses} />;
    }
  }
}

function ToolCall({ part, responses }: { part: ToolPart; responses?: Responses }) {
  const failed = part.state === "output-error" || part.state === "output-denied";
  const running = part.state === "input-streaming" || part.state === "input-available";

  return (
    <TraceSection
      icon={<WrenchIcon />}
      title={getToolName(part)}
      description={t(($) => $.tool.states[part.state])}
      status={failed ? "error" : running ? "running" : undefined}
      contentClassName="flex flex-col gap-3"
      footer={
        part.state === "approval-requested" &&
        responses !== undefined && (
          <div className="flex flex-col gap-2">
            {part.approval.reason && (
              <p className="text-sm text-muted-foreground">{part.approval.reason}</p>
            )}
            <div className="flex gap-2">
              <Button size="sm" onClick={() => responses.onApprove(part.approval.id, true)}>
                {t(($) => $.tool.approve)}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => responses.onApprove(part.approval.id, false)}
              >
                {t(($) => $.tool.deny)}
              </Button>
            </div>
          </div>
        )
      }
    >
      <ToolValue label={t(($) => $.tool.input)} value={part.input} />
      {part.state === "output-available" && (
        <ToolValue label={t(($) => $.tool.output)} value={part.output} />
      )}
      <ToolError part={part} />
    </TraceSection>
  );
}

/** The error of a failed tool call, nothing for other calls. */
function ToolError({ part }: { part: ToolPart }) {
  return (
    part.state === "output-error" && (
      <ToolValue
        label={t(($) => $.tool.error)}
        value={part.errorText}
        className="text-destructive"
      />
    )
  );
}

interface TraceSectionProps extends TraceHeaderProps {
  contentClassName?: string;
  // below the collapsible, such as actions that stay visible
  footer?: ReactNode;
  children: ReactNode;
}

/** A collapsible step of a reply, whose header shows its state and whose content opens on click. */
function TraceSection({ contentClassName, footer, children, ...header }: TraceSectionProps) {
  return (
    <Trace>
      <TraceCollapsible>
        <TraceHeader {...header} />
        <TraceCollapsibleContent className={contentClassName}>{children}</TraceCollapsibleContent>
      </TraceCollapsible>
      {footer}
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
function TraceHeader({ icon, title, description, status }: TraceHeaderProps) {
  return (
    <TraceCollapsibleTrigger>
      <TraceLine status={status} className="data-[status=running]:text-foreground">
        <TraceIcon>{icon}</TraceIcon>
        <TraceTitle className="shimmer-color-background shimmer-spread-6 shimmer-duration-1000">
          {title}
        </TraceTitle>
        {description && <TraceDescription>{description}</TraceDescription>}
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

/** The whole seconds since mounting, counted while running. */
function useElapsedSeconds(running: boolean): number {
  const [start] = useState(now);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!running) {
      return;
    }

    const id = setInterval(() => setSeconds(Math.floor(secondsBetween(start, now()))), 1000);
    return () => clearInterval(id);
  }, [running, start]);

  return seconds;
}

interface AgentCallProps {
  part: ToolPart;
  title: string;
  streaming: boolean;
}

/** The call of an agent with its reply, which grows while the agent runs. */
function AgentCall({ part, title, streaming }: AgentCallProps) {
  const reply = agentReply(part);
  const running =
    streaming &&
    (part.state === "input-available" ||
      (part.state === "output-available" && part.preliminary === true));
  const stopped = !running && reply !== undefined && !agentFinished(reply);

  return (
    <TraceSection
      icon={<BotIcon />}
      title={title}
      description={t(($) =>
        stopped ? $.tool.stopped : $.tool.states[running ? "input-available" : part.state],
      )}
      status={part.state === "output-error" ? "error" : running ? "running" : undefined}
      contentClassName="flex flex-col gap-3 border-l pl-3"
    >
      {reply && <MessageParts message={reply} streaming={running} />}
      <ToolError part={part} />
    </TraceSection>
  );
}

interface AskCallProps {
  part: ToolPart;
  questions: Question[];
  responses?: Responses;
}

/** Questions of the model, asked in a form while the call waits for them, and with their answers once it ended. */
function AskCall({ part, questions, responses }: AskCallProps) {
  if (part.state === "input-available" && responses !== undefined) {
    return (
      <QuestionsForm
        questions={questions}
        onAnswer={(answers) => responses.onAnswer(part.toolCallId, answers)}
      />
    );
  }

  const answers =
    part.state === "output-available" ? answersSchema.safeParse(part.output).data : undefined;

  return (
    <TraceSection
      icon={<MessageCircleQuestionIcon />}
      title={t(($) => $.ask.title, { count: questions.length })}
      description={t(($) => (answers === undefined ? $.ask.unanswered : $.ask.answered))}
      status={part.state === "output-error" ? "error" : undefined}
    >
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
    </TraceSection>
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
    <TraceSection
      icon={<ListTodoIcon />}
      title={t(($) => $.todo.title)}
      description={todoProgress(todos)}
    >
      <TodoItems todos={todos} />
    </TraceSection>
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
    <TraceSection
      icon={<FoldVerticalIcon />}
      title={t(($) => $.message.checkpoint)}
      contentClassName="flex flex-col gap-2"
    >
      <Markdown streaming={false}>{summary}</Markdown>
      <div className="flex gap-1">
        <CopyButton text={summary} />
        <Action label={t(($) => $.message.deleteCheckpoint)} disabled={busy} onClick={onDelete}>
          <Trash2Icon />
        </Action>
      </div>
    </TraceSection>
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
