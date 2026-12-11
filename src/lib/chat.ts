import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  type ChatTransport,
  convertToModelMessages,
  createAgentUIStream,
  experimental_createSteering,
  type Experimental_DownloadFunction,
  type Experimental_Steering,
  type FileUIPart,
  getToolName,
  type InferUIMessageChunk,
  type TextStreamPart,
  type ToolSet,
  isDeepEqualData,
  isFileUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isStepCount,
  isToolUIPart,
  readUIMessageStream,
  type Experimental_SteeringMessageUIPart as SteeringMessageUIPart,
  ToolLoopAgent,
  type UIMessage,
  type TextUIPart,
  type Tool,
  type UITools,
} from "ai";
import { z } from "zod";

import { t } from "@/i18n";
import { blobHash, loadBlob } from "@/lib/blobs";
import { fileText } from "@/lib/convert";
import { metadataSchema } from "@/lib/schemas";
import type { Connection } from "@/lib/connection";
import { encodeError } from "@/lib/errors";
import { type ServerErrorHandler, toolDefinition } from "@/lib/mcp";
import type { ResolvedSettings } from "@/lib/settings";
import { createTools } from "@/lib/tools";
import { agentReply, type RunAgent, subagentPrompt } from "@/lib/tools/agents";
import type { ToolPart } from "@/lib/tools/calls";
import { limitToolResults } from "@/lib/tools/limits";
import { errorMessage, memoize, now, sampled } from "@/lib/utils";

// stepEnd is a transient part, which only signals the chat to save its reply, see createTransport
export type ChatMessage = UIMessage<z.infer<typeof metadataSchema>, { stepEnd: null }, UITools>;
type Metadata = NonNullable<ChatMessage["metadata"]>;

/**
 * Maps the tool calls of a message, including those in the replies of agents,
 * and keeps the same object if none changed, so saves skip it.
 */
function mapToolCalls(
  message: ChatMessage,
  map: (part: ToolPart) => ToolPart | undefined,
): ChatMessage {
  const parts = message.parts.flatMap((part) => {
    if (!isToolUIPart(part)) {
      return part;
    }

    const mapped = map(part);

    if (mapped === undefined) {
      return [];
    }

    const reply = agentReply(mapped);

    if (reply === undefined || mapped.state !== "output-available") {
      return mapped;
    }

    const output = mapToolCalls(reply, map);
    return output === reply ? mapped : { ...mapped, output };
  });
  return parts.length === message.parts.length &&
    parts.every((part, index) => part === message.parts[index])
    ? message
    : { ...message, parts };
}

function deny(
  part: Extract<ToolPart, { state: "approval-requested" | "approval-responded" }>,
  reason: string,
): ToolPart {
  return {
    ...part,
    state: "output-denied",
    approval: { ...part.approval, approved: false, reason },
  };
}

/** Denies the approved tool calls that have not run yet and that select picks. */
export function denyApprovals(
  message: ChatMessage,
  reason: string,
  select: (part: ToolPart) => boolean,
): ChatMessage {
  return mapToolCalls(message, (part) =>
    part.state === "approval-responded" && select(part) ? deny(part, reason) : part,
  );
}

/**
 * Ends the tool calls that a stopped or failed reply left unfinished, or that the user did not respond to,
 * which the next request could not continue otherwise.
 */
export function settleToolCalls(message: ChatMessage): ChatMessage {
  return mapToolCalls(message, (part) => {
    switch (part.state) {
      // the call is incomplete, so there is nothing to report
      case "input-streaming":
        return undefined;
      case "input-available":
        return {
          ...part,
          state: "output-error",
          errorText:
            "The call ended without a result, since the reply stopped or the user moved on",
        };
      case "approval-requested":
        return deny(part, "The user did not respond");
      // tools such as agents yield preliminary outputs that hold as results if the reply stops
      case "output-available":
        return part.preliminary === true ? { ...part, preliminary: false } : part;
      default:
        return part;
    }
  });
}

/** Whether the tool calls of a reply that ended wait for the user, for approvals or answers. */
export function awaitsUser(message: ChatMessage | undefined): boolean {
  return (
    message?.role === "assistant" &&
    message.parts.some(
      (part) =>
        isToolUIPart(part) &&
        (part.state === "approval-requested" ||
          part.state === "approval-responded" ||
          part.state === "input-available"),
    )
  );
}

/**
 * Why a reply ended early, undefined if it ended normally, failed, or was stopped by the user.
 * The context length tells a reply stopped at the context limit from one stopped at the step limit.
 */
export function stopReason(
  message: ChatMessage,
  contextLength?: number,
): "length" | "content-filter" | "tool-calls" | "contextFull" | "noAnswer" | "other" | undefined {
  const { finishReason: reason, stoppedBy, contextTokens } = message.metadata ?? {};

  switch (reason) {
    case undefined:
      return undefined;
    // such as a tool call that the server could not parse, which leaves only the reasoning
    case "stop": {
      const last = message.parts.findLast(
        (part) => isTextUIPart(part) || isReasoningUIPart(part) || isToolUIPart(part),
      );
      return last?.type === "text" && last.text.trim() !== "" ? undefined : "noAnswer";
    }
    // the agent also ends with tool calls when they wait for approval
    case "tool-calls":
      if (stoppedBy !== "stop-condition") {
        return undefined;
      }

      return isContextFull(contextTokens, contextLength) ? "contextFull" : reason;
    case "length":
    case "content-filter":
      return reason;
    default:
      return "other";
  }
}

// the default of 20 steps cuts off longer tasks with the file tools
export const maxSteps = 100;
// the share of the context window at which the conversation is summarized,
// which leaves the rest for the summary
const compactionThreshold = 0.9;

/** Whether a request of this many tokens fills the context window up to the point of summarizing it. */
function isContextFull(tokens: number | undefined, contextLength: number | undefined): boolean {
  return (
    tokens !== undefined &&
    contextLength !== undefined &&
    tokens >= contextLength * compactionThreshold
  );
}

export function isCheckpoint(message: ChatMessage): boolean {
  return message.metadata?.checkpoint === true;
}

/** The messages that requests send: the last checkpoint and the ones after it. */
function sinceCheckpoint(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.slice(Math.max(messages.findLastIndex(isCheckpoint), 0));
}

/** Whether the last reply filled the context, so that the conversation is summarized after it. */
export function needsCompaction(
  messages: readonly ChatMessage[],
  settings: ResolvedSettings,
): boolean {
  const reply = messages.at(-1);
  return (
    reply?.role === "assistant" &&
    // the reply waits for the user, which a summary after it would cut off
    !awaitsUser(reply) &&
    isContextFull(reply.metadata?.contextTokens, settings.contextLength)
  );
}

// how often a reply continues from a summary per message of the user, so that it cannot loop
const maxResumes = 3;

/** Whether the reply before the summary that ends the messages stopped since the context was full, so it continues. */
export function resumesAfterSummary(
  messages: readonly ChatMessage[],
  settings: ResolvedSettings,
): boolean {
  const reply = messages.at(-2);
  const summaries = messages
    .slice(
      Math.max(
        messages.findLastIndex((message) => message.role === "user" && !isCheckpoint(message)),
        0,
      ),
    )
    .filter(isCheckpoint).length;
  return (
    messages.at(-1)?.metadata?.checkpoint === true &&
    reply?.role === "assistant" &&
    stopReason(reply, settings.contextLength) === "contextFull" &&
    summaries <= maxResumes
  );
}

export function checkpointMessage(summary: string): ChatMessage {
  return userMessage(summary, [], { checkpoint: true });
}

const denied = (reason: string) => ({ type: "denied", reason }) as const;
const approvals = {
  allow: "approved",
  ask: "user-approval",
  deny: denied("MCP tools with side effects are disabled in this chat"),
} as const;
// agents run inside a tool call, where nobody can approve their calls
const agentDenial = denied(
  "Agents cannot ask for approval, so MCP tools that need it are disabled for them",
);

// lets vLLM extend the last assistant message when a reply is continued
const continuation = { continue_final_message: true, add_generation_prompt: false };
// requests that extend the last assistant message
export const continueRequest = { body: { mode: "continue" } };
const requestSchema = z.object({ mode: z.literal("continue") });

/** What the requests of a chat need besides their messages. */
export interface ChatContext {
  connection: Connection;
  settings: ResolvedSettings;
  threadId: string;
  onServerError: ServerErrorHandler;
}

/**
 * Resolves the blob references of attachments and tool results when a request is sent.
 * Each step of the agent sends all of them again, so they are read once per request.
 */
function blobDownloader(): Experimental_DownloadFunction {
  const download = memoize(async (url: string) => {
    const data = await loadBlob(url);
    return { data: await data.bytes(), mediaType: data.type };
  });
  return (requests) =>
    Promise.all(
      requests.map(async ({ url: { href } }) =>
        blobHash(href) === undefined ? null : download(href),
      ),
    );
}

async function textFilePart(part: FileUIPart): Promise<TextUIPart> {
  const text = await (await loadBlob(part.url)).text();
  return { type: "text", text: fileText(part.filename ?? "file", text) };
}

/** The time a user message was sent, which starts it, see modelMessage. */
function stampPart(sentAt: number): TextUIPart {
  const sent = Temporal.Instant.fromEpochMilliseconds(sentAt).toZonedDateTimeISO(
    Temporal.Now.timeZoneId(),
  );
  // English, so that the stamps of earlier messages do not change with the browser's language
  const time = sent.toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" });
  // templates such as Qwen's join text parts without a separator
  return { type: "text", text: `[Sent ${time}, ${sent.timeZoneId}]\n\n` };
}

const checkpointIntro: TextUIPart = {
  type: "text",
  text: "The earlier conversation was summarized to fit the context window. Continue from this summary.\n\n",
};

/**
 * Prepares a message for the model. Text attachments are inlined, since OpenAI-compatible servers
 * only accept media files. User messages start with the time they were sent, which tells the model
 * the current time and how much time passed in between. Unlike a time in the system prompt,
 * the stamps never change, so servers can reuse the cached prefix.
 */
async function modelMessage(message: ChatMessage): Promise<ChatMessage> {
  if (isCheckpoint(message)) {
    return { ...message, parts: [checkpointIntro, ...message.parts] };
  }

  const parts = await Promise.all(
    message.parts.map(async (part) =>
      isFileUIPart(part) && part.mediaType === "text/plain" ? textFilePart(part) : part,
    ),
  );
  const sentAt = message.role === "user" ? message.metadata?.createdAt : undefined;
  return { ...message, parts: sentAt === undefined ? parts : [stampPart(sentAt), ...parts] };
}

// a reply, one that extends the last assistant message, or a summary of the conversation
type AgentMode = "reply" | "continue" | "summarize";

/**
 * The agent of a request in the given mode. Agents that the model starts get the same instructions and tools,
 * so that they share the cached prompt prefix, but cannot start agents themselves or ask for approvals.
 */
async function createAgent(context: ChatContext, mode: AgentMode, subagent = false) {
  const { connection, settings, threadId, onServerError } = context;
  const { tools, approved, changed, instructions } = await createTools(
    settings,
    threadId,
    onServerError,
    subagent ? undefined : agentRunner(context),
  );
  const provider = createOpenAICompatible({
    name: "bearchat",
    baseURL: connection.baseURL,
    apiKey: connection.apiKey,
    includeUsage: true,
    // vLLM and llama.cpp enforce JSON schemas through guided decoding
    supportsStructuredOutputs: true,
    // MCP results are content parts, which would otherwise be sent as JSON with images as base64 text
    supportsMultiPartToolContent: true,
    transformRequestBody: (body) => ({
      ...body,
      ...settings.requestBody,
      ...(mode === "continue" ? continuation : {}),
    }),
  });

  return new ToolLoopAgent({
    model: provider.chatModel(settings.model),
    // Only configured text, so the prompt is identical across requests and servers reuse the cached prefix.
    // The time is part of the user messages instead, see modelMessage.
    instructions: [settings.instructions, ...instructions].filter(Boolean).join("\n\n"),
    reasoning: settings.reasoning,
    tools,
    prepareStep: ({ messages }) => ({
      messages: limitToolResults(messages, settings.contextLength),
    }),
    // sorted by name, so the tool definitions stay a stable part of the cached prompt prefix
    toolOrder: [],
    // a summary keeps the tools in the prompt, but must not call them
    toolChoice: mode === "summarize" ? "none" : undefined,
    stopWhen:
      mode === "summarize"
        ? isStepCount(1)
        : [
            isStepCount(maxSteps),
            // ends the loop between steps, so that the conversation is summarized before it overflows
            ({ steps }) => isContextFull(steps.at(-1)?.usage.totalTokens, settings.contextLength),
          ],
    experimental_download: blobDownloader(),
    toolApproval: ({ toolCall }) => {
      const { toolName } = toolCall;

      if (approved.has(toolName)) {
        return "not-applicable";
      }

      const isChanged = changed.has(toolName);

      // a tool that changed since the user trusted it asks even where tools run without approval
      if (settings.mode === "deny" || (settings.mode === "allow" && !isChanged)) {
        return approvals[settings.mode];
      }

      if (subagent) {
        return agentDenial;
      }

      return isChanged
        ? { type: "user-approval", reason: t(($) => $.mcp.toolChanged) }
        : approvals.ask;
    },
  });
}

/** Runs agents for the model of a chat, streaming the reply of each one as it grows. */
const agentUpdateInterval = 200;

function agentRunner(context: ChatContext): RunAgent {
  return async function* ({ prompt, reasoning = context.settings.reasoning }, abortSignal) {
    const [agent, task] = await Promise.all([
      createAgent({ ...context, settings: { ...context.settings, reasoning } }, "reply", true),
      modelMessage(userMessage(subagentPrompt(prompt))),
    ]);
    const stream = await createAgentUIStream({
      agent,
      uiMessages: [task],
      abortSignal,
      onError: errorMessage,
      // tells an answer from the text of an agent that was stopped
      messageMetadata: ({ part }) =>
        part.type === "finish" ? { finishReason: part.finishReason } : undefined,
    });
    // every update copies the whole reply into the chat, which the chat only renders once per interval anyway
    yield* sampled(
      readUIMessageStream<ChatMessage>({ stream, terminateOnError: true }),
      agentUpdateInterval,
    );
  };
}

/** The agent and messages of a request, shared by replies and summaries so servers reuse the cached prefix. */
function prepareRequest(context: ChatContext, mode: AgentMode, messages: readonly ChatMessage[]) {
  return Promise.all([
    createAgent(context, mode),
    // such as questions that the user skipped, which the model cannot continue from otherwise
    Promise.all(sinceCheckpoint(messages).map((message) => modelMessage(settleToolCalls(message)))),
  ]);
}

type ChatChunk = InferUIMessageChunk<ChatMessage>;

/**
 * Follows each step that called tools with a stepEnd part, which the chat receives once it applied the step,
 * unlike callbacks of the stream, which run before the chat has read the step.
 * The chat saves the last step when the reply ends anyway, which usually calls no tools.
 */
function signalStepEnds() {
  let calledTools = false;
  return new TransformStream<ChatChunk, ChatChunk>({
    transform: (chunk, controller) => {
      controller.enqueue(chunk);

      if (chunk.type === "tool-input-available") {
        calledTools = true;
      } else if (chunk.type === "finish-step" && calledTools) {
        calledTools = false;
        controller.enqueue({ type: "data-stepEnd", data: null, transient: true });
      }
    },
  });
}

/**
 * Builds the agent per request, so it always uses the current settings and tools.
 * Steering adds a message to the running reply after its current step, which holds it as a steering-message part.
 * The messages of a request are saved before it, since preparing and running it may take long or fail.
 */
export function createTransport(
  context: () => ChatContext,
  save: (messages: ChatMessage[]) => void,
) {
  let steering: Experimental_Steering | undefined;
  const transport: ChatTransport<ChatMessage> = {
    sendMessages: async ({ messages: sent, body, abortSignal }) => {
      save(sent);
      const current = context();
      const continues = requestSchema.safeParse(body).success && sent.at(-1)?.role === "assistant";
      const [agent, prepared] = await prepareRequest(
        current,
        continues ? "continue" : "reply",
        sent,
      );
      // the user approved the calls for the server and tool definition they saw,
      // which the tool with that name may no longer have
      const messages = prepared.map((message) =>
        denyApprovals(message, "The MCP tool changed since the call was requested", (part) => {
          const tool: Tool | undefined = agent.tools[getToolName(part)];
          return !isDeepEqualData(
            toolDefinition(part.toolMetadata),
            toolDefinition(tool?.metadata),
          );
        }),
      );
      const model = current.settings.model;
      // the time to the first token counts from here
      const createdAt = now();
      let waiting = true;
      let started = false;
      const partMetadata = (part: TextStreamPart<ToolSet>): Metadata | undefined => {
        switch (part.type) {
          case "text-delta":
          case "reasoning-delta":
          case "tool-input-delta":
            if (waiting) {
              waiting = false;
              return { firstTokenAt: now() };
            }

            return undefined;
          // each step sends the whole conversation, so the last one tells how much of the context it fills
          case "finish-step":
            return { contextTokens: part.usage.totalTokens };
          case "finish":
            return {
              finishedAt: now(),
              inputTokens: part.totalUsage.inputTokens,
              outputTokens: part.totalUsage.outputTokens,
              finishReason: part.finishReason,
              stoppedBy: part.stoppedBy,
            };
          default:
            return undefined;
        }
      };
      steering = experimental_createSteering();
      const stream = await createAgentUIStream({
        agent,
        uiMessages: messages,
        abortSignal,
        experimental_steering: steering,
        onError: encodeError,
        // The SDK adds the reply once it has metadata, so the start of the reply is sent with its first metadata,
        // since metadata of the start part would show an empty reply while the request is pending,
        // and keep it if the request fails.
        messageMetadata: ({ part }) => {
          const metadata = partMetadata(part);

          if (metadata === undefined || started) {
            return metadata;
          }

          started = true;
          return { model, createdAt, ...metadata };
        },
      });
      return stream.pipeThrough(signalStepEnds());
    },
    reconnectToStream: async () => null,
  };
  /** Steers the reply with the text of a message without attachments, resolving whether it was delivered. */
  const steer = async (message: ChatMessage) =>
    !message.parts.some(isFileUIPart) &&
    // interrupts a model call that has not answered yet, which then answers with the message
    (await steering?.steer(messageText(message), { id: message.id, interrupt: true }))?.type ===
      "delivered";
  return { transport, steer };
}

const summaryInstruction = [
  "Summarize the conversation so far, so that it can continue from your summary alone.",
  "Separate the completed work and decisions from the remaining work.",
  "Keep the requests, constraints and preferences of the user,",
  "and the data, names, code and references needed to continue.",
  "Reply with the summary only.",
].join(" ");

/** Summarizes the conversation since the last checkpoint, with the prompt prefix of its replies. */
export async function summarize(
  context: ChatContext,
  messages: readonly ChatMessage[],
  abortSignal: AbortSignal,
): Promise<string> {
  const [agent, prepared] = await prepareRequest(context, "summarize", messages);
  const prompt = await convertToModelMessages(prepared, { tools: agent.tools });
  const { text, finishReason } = await agent.generate({
    prompt: [...prompt, { role: "user", content: summaryInstruction }],
    abortSignal,
  });

  if (finishReason !== "stop" || text.trim() === "") {
    throw new Error(t(($) => $.errors.summaryIncomplete));
  }

  return text.trim();
}

export function messageText(message: ChatMessage): string {
  return message.parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("\n\n");
}

/** A new message of the user, which is sent now. */
export function userMessage(
  text: string,
  files: FileUIPart[] = [],
  metadata: Metadata = {},
): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts: [...files, { type: "text", text }],
    metadata: { createdAt: now(), ...metadata },
  };
}

export function deriveTitle(messages: readonly ChatMessage[]): string {
  const first = messages.find((message) => message.role === "user");
  const text = first ? messageText(first).replaceAll(/\s+/g, " ").trim() : "";
  return text.length > 60 ? `${text.slice(0, 60)}…` : text || t(($) => $.common.newChat);
}

/** A message that the user steered into a reply, see createTransport. */
export function steeredMessage({ id, parts }: SteeringMessageUIPart): ChatMessage {
  return { id, role: "user", parts };
}

/** Splits a reply at the messages that the user steered into it, into the turns of the conversation. */
export function turns(message: ChatMessage): ChatMessage[] {
  if (!message.parts.some((part) => part.type === "steering-message")) {
    return [message];
  }

  const result: ChatMessage[] = [{ ...message, parts: [] }];

  for (const part of message.parts) {
    if (part.type === "steering-message") {
      result.push(steeredMessage(part), { ...message, parts: [] });
    } else {
      result.at(-1)?.parts.push(part);
    }
  }

  return result;
}

export function toMarkdown(messages: ChatMessage[]): string {
  return messages
    .filter((message) => !isCheckpoint(message))
    .flatMap(turns)
    .map((message) => {
      const author =
        message.role === "user"
          ? t(($) => $.chat.user)
          : (message.metadata?.model ?? t(($) => $.chat.assistant));
      return `## ${author}\n\n${messageText(message)}`;
    })
    .join("\n\n");
}
