// The parts of a message: its text, reasoning and tool calls, also within the replies of agents.
import { getToolName, isToolUIPart, type ReasoningUIPart } from "ai";
import {
  BotIcon,
  BrainIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  ListTodoIcon,
  MessageCircleQuestionIcon,
  WrenchIcon,
} from "lucide-react";
import { type ComponentProps, type ReactElement, type ReactNode, useEffect, useState } from "react";

import { Markdown } from "@/components/markdown";
import { QuestionsForm } from "@/components/questions";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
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
import { secondsDuration, t } from "@/i18n";
import { useBlobURL } from "@/lib/blobs";
import { type ChatMessage, steeredMessage } from "@/lib/messages";
import { agentDescription, agentFinished, agentReply, agentToolName } from "@/lib/tools/agents";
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

// how the user responds to the tool calls that wait, which only those of the last message do
export interface Responses {
  onApprove: (approvalId: string, approved: boolean) => void;
  onAnswer: (toolCallId: string, answers: Answers) => void;
}

interface MessagePartsProps {
  message: ChatMessage;
  streaming: boolean;
  responses?: Responses;
}

/** The text, reasoning and tool calls of a message, also of the replies of agents within it. */
export function MessageParts({ message, streaming, responses }: MessagePartsProps) {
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

export function BlobImage({
  url,
  alt,
  className,
}: {
  url: string;
  alt: string;
  className?: string;
}) {
  return <img src={useBlobURL(url)} alt={alt} className={className} />;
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

/**
 * The view of a tool with an own presentation, undefined for other tools and inputs it cannot show yet,
 * which the generic view shows instead. Unlike ReactNode, the type rules out false, which would show nothing.
 */
function specialToolView(
  part: ToolPart,
  streaming: boolean,
  responses: Responses | undefined,
): ReactElement | undefined {
  switch (getToolName(part)) {
    case agentToolName: {
      const description = agentDescription(part);
      return description === undefined ? undefined : (
        <AgentCall part={part} title={description} streaming={streaming} />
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
      // the user approves the input, so it is in view
      expanded={part.state === "approval-requested"}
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
      <ToolInput input={part.input} />
      {part.state === "output-available" && (
        <ToolValue label={t(($) => $.tool.output)} value={part.output} />
      )}
      <ToolError part={part} />
    </TraceSection>
  );
}

/** The input as JSON text, since arguments shaped like a tool result would otherwise hide the others from the approval. */
function ToolInput({ input }: { input: unknown }) {
  return <ToolValue label={t(($) => $.tool.input)} value={JSON.stringify(input, null, 2)} />;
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
  // whether the content shows until the user toggles it
  expanded?: boolean;
  contentClassName?: string;
  // below the collapsible, such as actions that stay visible
  footer?: ReactNode;
  children: ReactNode;
}

/** A collapsible step of a reply, whose header shows its state and whose content opens on click. */
export function TraceSection({
  expanded = false,
  contentClassName,
  footer,
  children,
  ...header
}: TraceSectionProps) {
  const [open, setOpen] = useState<boolean>();

  return (
    <Trace>
      <TraceCollapsible open={open ?? expanded} onOpenChange={setOpen}>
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
    (part.state === "input-streaming" ||
      part.state === "input-available" ||
      (part.state === "output-available" && part.preliminary === true));
  const stopped = !running && reply !== undefined && !agentFinished(reply);
  // the preliminary outputs of a running agent are its growing reply, not its result
  const state = running && part.state === "output-available" ? "input-available" : part.state;

  return (
    <TraceSection
      icon={<BotIcon />}
      title={title}
      description={t(($) => (stopped ? $.tool.stopped : $.tool.states[state]))}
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
  const running = streaming && part.state === "streaming";
  const seconds = useElapsedSeconds(running);

  return (
    <TraceSection
      icon={<BrainIcon />}
      title={t(($) => $.message[running ? "thinking" : "thoughts"])}
      description={running && secondsDuration.format(seconds)}
      status={running ? "running" : undefined}
      expanded={running}
    >
      <Markdown streaming={running}>{part.text}</Markdown>
    </TraceSection>
  );
}
