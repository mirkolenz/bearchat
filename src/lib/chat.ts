import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  type ChatTransport,
  convertToModelMessages,
  createAgentUIStream,
  type Experimental_DownloadFunction,
  type Experimental_Steering,
  type Experimental_SteeringMessageUIPart,
  experimental_createSteering,
  type FileUIPart,
  getToolName,
  type InferUIMessageChunk,
  isFileUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isStepCount,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
  ToolLoopAgent,
  type UIMessage,
  type TextUIPart,
  type Tool,
  type ToolSet,
  type UITools,
} from "ai";
import { z } from "zod";

import { t } from "@/i18n";
import { blobHash, loadBlob } from "@/lib/blobs";
import { metadataSchema } from "@/lib/schemas";
import type { Connection } from "@/lib/connection";
import { encodeError } from "@/lib/errors";
import { type ServerErrorHandler, toolServer } from "@/lib/mcp";
import type { ResolvedSettings } from "@/lib/settings";
import { enabledSkillCatalog, skillContent } from "@/lib/skills";
import type { Notice } from "@/lib/tasks";
import { createTools } from "@/lib/tools";
import type { ToolPart } from "@/lib/tools/calls";
import { limitToolResults } from "@/lib/tools/limits";
import { loadedSkills } from "@/lib/tools/skills";
import { memoize, now } from "@/lib/utils";

export type ChatMessage = UIMessage<z.infer<typeof metadataSchema>, never, UITools>;
type Metadata = NonNullable<ChatMessage["metadata"]>;

/** Maps the tool calls of a message, which stays the same object if none changed, so saves skip it. */
function mapToolCalls(
  message: ChatMessage,
  map: (part: ToolPart) => ToolPart | undefined,
): ChatMessage {
  const parts = message.parts.flatMap((part) => (isToolUIPart(part) ? (map(part) ?? []) : part));
  return parts.length === message.parts.length &&
    parts.every((part, index) => part === message.parts[index])
    ? message
    : { ...message, parts };
}

/** Denies the approved tool calls that have not run yet and that select picks. */
export function denyApprovals(
  message: ChatMessage,
  reason: string,
  select: (part: ToolPart) => boolean,
): ChatMessage {
  return mapToolCalls(message, (part) =>
    part.state === "approval-responded" && select(part)
      ? {
          ...part,
          state: "output-denied",
          approval: { ...part.approval, approved: false, reason },
        }
      : part,
  );
}

/**
 * Ends the tool calls that a stopped or failed reply left unfinished, or the questions that the user did not answer,
 * which the next request could not continue otherwise.
 */
export function settleToolCalls(
  message: ChatMessage,
  reason = "The reply stopped before the tool finished",
): ChatMessage {
  return mapToolCalls(message, (part) => {
    switch (part.state) {
      // the call is incomplete, so there is nothing to report
      case "input-streaming":
        return undefined;
      case "input-available":
        return { ...part, state: "output-error", errorText: reason };
      // tools yield preliminary outputs that hold as results if the reply stops, see createAgentTools
      case "output-available":
        return part.preliminary === true ? { ...part, preliminary: false } : part;
      default:
        return part;
    }
  });
}

/**
 * What the tool calls of a reply that ended wait for: approvals, or answers to questions,
 * which tools without an execute function such as ask_user expect from the user.
 */
export function awaitedInput(message: ChatMessage | undefined): "approval" | "input" | undefined {
  if (
    replyToolCalls(message).some(
      (part) => part.state === "approval-requested" || part.state === "approval-responded",
    )
  ) {
    return "approval";
  }

  return awaitsAnswers(message) ? "input" : undefined;
}

/** Whether the tool calls of a reply that ended wait for answers to questions, also if others wait for approvals. */
export function awaitsAnswers(message: ChatMessage | undefined): boolean {
  return replyToolCalls(message).some((part) => part.state === "input-available");
}

/** The tool calls of a reply, none for other messages. */
export function replyToolCalls(message: ChatMessage | undefined): ToolPart[] {
  return message?.role === "assistant" ? message.parts.filter(isToolUIPart) : [];
}

/**
 * Whether the reply continues on its own, since the user approved, denied or answered all of its pending tool calls.
 * Replies that a stop condition ended also end with complete tool calls, so answers only count after questions.
 */
export function isResolvedByUser(messages: ChatMessage[]): boolean {
  return (
    lastAssistantMessageIsCompleteWithApprovalResponses({ messages }) ||
    (messages.at(-1)?.metadata?.stoppedBy === "tool-without-execute" &&
      lastAssistantMessageIsCompleteWithToolCalls({ messages }))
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
// automatic summaries that a reply may continue after, so a task that keeps filling the context ends
const maxCompactionsPerTurn = 3;
// how often a summary is tried again without the last part of the conversation when it does not fit
const summaryRetries = 3;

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

/** The messages since the last message of the user, which start with it. */
function currentTurn(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.slice(
    Math.max(
      messages.findLastIndex((message) => message.role === "user" && !isCheckpoint(message)),
      0,
    ),
  );
}

/** The steps that the replies of the current turn took, which share the step limit once a summary continues them. */
function turnSteps(messages: readonly ChatMessage[]): number {
  return currentTurn(messages).reduce((sum, message) => sum + (message.metadata?.steps ?? 0), 0);
}

/** Whether to summarize after the last reply, and whether that reply continues since the context limit stopped it. */
export function compactionAfter(
  messages: readonly ChatMessage[],
  settings: ResolvedSettings,
): { resume: boolean } | undefined {
  const reply = messages.at(-1);
  const { contextTokens, stoppedBy } = reply?.metadata ?? {};

  if (
    reply?.role !== "assistant" ||
    // the reply waits for the user, which a summary after it would cut off
    awaitedInput(reply) !== undefined ||
    !isContextFull(contextTokens, settings.contextLength)
  ) {
    return undefined;
  }

  return currentTurn(messages).filter(isCheckpoint).length < maxCompactionsPerTurn
    ? { resume: stoppedBy === "stop-condition" && turnSteps(messages) < maxSteps }
    : undefined;
}

/** The summary of the messages, which carries the skills they loaded, see modelMessage. */
export function checkpointMessage(
  summary: string,
  summarized: readonly ChatMessage[],
): ChatMessage {
  const skills = loadedSkills(sinceCheckpoint(summarized));
  return userMessage(summary, [], { checkpoint: true, ...(skills.length > 0 ? { skills } : {}) });
}

const approvals = {
  allow: "approved",
  ask: "user-approval",
  deny: { type: "denied", reason: "MCP tools with side effects are disabled in this chat" },
} as const;

// lets vLLM extend the last assistant message when a reply is continued
const continuation = { continue_final_message: true, add_generation_prompt: false };
// requests that extend the last assistant message, or that summarize the conversation instead of replying
export const continueRequest = { body: { mode: "continue" } };
export const summarizeRequest = { body: { mode: "summarize" } };
const requestSchema = z.object({ mode: z.enum(["continue", "summarize"]) });

/**
 * Takes only configured text, so the prompt is identical across requests and servers reuse
 * the cached prefix. The time is part of the user messages instead, see modelMessage.
 */
function systemPrompt(instructions: readonly string[]): string {
  return instructions.filter(Boolean).join("\n\n");
}

/** How a chat takes part in subagents: the tools that start them, and for a subagent, the preamble of its instructions. */
export interface AgentContext {
  tools: ToolSet;
  preamble?: string;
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
  return {
    type: "text",
    text: `<file name=${JSON.stringify(part.filename ?? "file")}>\n${text}\n</file>`,
  };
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

/**
 * Prepares a message for the model. Text attachments are inlined, since OpenAI-compatible servers
 * only accept media files. User messages start with the time they were sent, which tells the model
 * the current time and how much time passed in between. Unlike a time in the system prompt,
 * the stamps never change, so servers can reuse the cached prefix.
 */
async function modelMessage(
  message: ChatMessage,
  settings: ResolvedSettings,
): Promise<ChatMessage> {
  if (isCheckpoint(message)) {
    const intro: TextUIPart = {
      type: "text",
      text: "The earlier conversation was summarized to fit the context window. Continue from this summary.\n\n",
    };
    // the skills loaded before the summary stay loaded, as far as they still exist and are enabled
    const names = message.metadata?.skills ?? [];
    const skills = names.length > 0 ? (await enabledSkillCatalog(settings))?.skills : undefined;
    const loaded = names.flatMap((name) => {
      const skill = skills?.get(name);
      return skill === undefined
        ? []
        : [{ type: "text" as const, text: `\n\n${skillContent(skill)}` }];
    });
    return { ...message, parts: [intro, ...message.parts, ...loaded] };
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

/** The agent of a request in the given mode, given the skills that the conversation loaded and the steps it may take. */
async function createAgent(
  connection: Connection,
  settings: ResolvedSettings,
  threadId: string,
  mode: AgentMode,
  onServerError: ServerErrorHandler,
  skills: readonly string[],
  steps: number,
  agents: AgentContext,
) {
  const { tools, approved, instructions } = await createTools(
    settings,
    threadId,
    onServerError,
    skills,
    agents,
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
    instructions: systemPrompt([agents.preamble ?? "", settings.instructions, ...instructions]),
    reasoning: settings.reasoning,
    tools,
    // built from the step's messages, which keeps the messages steered into the reply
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
            isStepCount(steps),
            // ends the loop between steps, so that the conversation is summarized and the reply continues
            ({ steps }) => isContextFull(steps.at(-1)?.usage.totalTokens, settings.contextLength),
          ],
    experimental_download: blobDownloader(),
    toolApproval: ({ toolCall }) =>
      approved.has(toolCall.toolName) ? "not-applicable" : approvals[settings.mode],
  });
}

/** A function that steers a message into a running reply, which resolves whether the model received it. */
export type Steer = (message: ChatMessage, interrupt: boolean) => Promise<boolean>;

/**
 * Steers the text of messages into the reply of the steering, keeping the notices among them,
 * which the reply adds to its metadata, see createTransport.
 * They are stamped like user messages, since the SDK treats a message that changes later as removed.
 */
function steerer(steering: Experimental_Steering, notices: Map<string, Notice>): Steer {
  return async (message, interrupt) => {
    const notice = message.metadata?.notice;

    if (notice !== undefined) {
      notices.set(message.id, notice);
    }

    // the part of the reply that keeps the message has no metadata, so the stamp is one of its parts
    const parts = [
      stampPart(message.metadata?.createdAt ?? now()),
      ...message.parts.filter(isTextUIPart),
    ];
    const outcome = await steering.steer(
      { role: "user", content: parts.map(({ text }) => ({ type: "text", text })) },
      { id: message.id, interrupt },
    );
    return outcome.type === "delivered";
  };
}

/** The agent and messages of a request, shared by replies and summaries so servers reuse the cached prefix. */
function prepareRequest(
  connection: Connection,
  settings: ResolvedSettings,
  threadId: string,
  mode: AgentMode,
  messages: readonly ChatMessage[],
  onServerError: ServerErrorHandler,
  agents: AgentContext,
) {
  const sent = sinceCheckpoint(messages);
  const last = messages.at(-1);
  // a reply that continues after a summary takes the steps that its turn has left
  const steps =
    last !== undefined && isCheckpoint(last)
      ? Math.max(maxSteps - turnSteps(messages), 1)
      : maxSteps;
  return Promise.all([
    createAgent(
      connection,
      settings,
      threadId,
      mode,
      onServerError,
      loadedSkills(sent),
      steps,
      agents,
    ),
    Promise.all(sent.map((message) => modelMessage(message, settings))),
  ]);
}

/** What a chat does around its requests, see createTransport. */
interface TransportHooks {
  settings: () => ResolvedSettings;
  agents: () => AgentContext;
  onServerError: ServerErrorHandler;
  // called when a request starts
  onRequest: () => void;
  // receives the steering of a reply once it runs, which other messages join
  onSteer: (steer: Steer) => void;
  // summarizes the conversation for a request that asks for it, see summarizeRequest
  onSummarize: (signal?: AbortSignal) => Promise<unknown>;
}

/** Builds the agent per request, so it always uses the current settings and tools. */
export function createTransport(
  connection: Connection,
  threadId: string,
  hooks: TransportHooks,
): ChatTransport<ChatMessage> {
  return {
    sendMessages: async ({ messages: sent, body, abortSignal }) => {
      hooks.onRequest();
      const settings = hooks.settings();
      const requested = requestSchema.safeParse(body).data?.mode;

      const last = sent.at(-1);

      // automatic requests repeat the body, so one after a summary replies instead
      if (requested === "summarize" && last !== undefined && !isCheckpoint(last)) {
        await hooks.onSummarize(abortSignal);
        // the summary is a message of its own, so the request streams nothing
        return new ReadableStream<InferUIMessageChunk<ChatMessage>>({
          start: (controller) => controller.close(),
        });
      }

      const mode = requested === "continue" && last?.role === "assistant" ? "continue" : "reply";
      const [agent, prepared] = await prepareRequest(
        connection,
        settings,
        threadId,
        mode,
        sent,
        hooks.onServerError,
        hooks.agents(),
      );
      // the user approved the calls for the server that requested them,
      // which may no longer be the server of the tool with that name
      const messages = prepared.map((message) =>
        denyApprovals(message, "The MCP server changed since the call was requested", (part) => {
          const tool: Tool | undefined = agent.tools[getToolName(part)];
          return toolServer(part.toolMetadata) !== toolServer(tool?.metadata);
        }),
      );
      const steering = experimental_createSteering();
      // the steered messages that report the end of a task, which the reply keeps in its metadata
      const notices = new Map<string, Notice>();
      let waiting = true;
      let steps = 0;
      const stream = await createAgentUIStream({
        agent,
        uiMessages: messages,
        abortSignal,
        experimental_steering: steering,
        onError: encodeError,
        messageMetadata: ({ part }) => {
          switch (part.type) {
            case "start":
              return { model: settings.model, createdAt: now() };
            case "text-delta":
            case "reasoning-delta":
              if (waiting) {
                waiting = false;
                return { firstTokenAt: now() };
              }

              return undefined;
            case "steering-message": {
              const notice = notices.get(part.id);
              return notice === undefined ? undefined : { notices: { [part.id]: notice } };
            }
            // each step sends the whole conversation, so the last one tells how much of the context it fills
            case "finish-step":
              steps += 1;
              return { contextTokens: part.usage.totalTokens, steps };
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
        },
      });

      // Published once the reply runs, since a message steered before could wait for a run that never starts.
      // The continued message has to stay the last one, so other messages wait for the reply.
      if (mode === "reply") {
        hooks.onSteer(steerer(steering, notices));
      }

      return stream;
    },
    reconnectToStream: async () => null,
  };
}

const summaryInstruction = [
  "Summarize the conversation so far, so that it can continue from your summary alone.",
  "Separate the completed work and decisions from the remaining work.",
  "Keep the requests, constraints and preferences of the user,",
  "and the data, names, code and references needed to continue.",
  "Reply with the summary only.",
].join(" ");

/**
 * Splits the conversation before its last parts, which step boundaries do not count as, since they hold no content.
 * A message that the split cuts continues in the omitted ones.
 */
function splitLastParts(
  messages: readonly ChatMessage[],
  count: number,
): [kept: ChatMessage[], omitted: ChatMessage[]] {
  const starts = messages.flatMap(({ parts }, index) =>
    parts.flatMap((part, cut) => (part.type === "step-start" ? [] : [{ index, cut }])),
  );
  const start = starts.at(Math.max(starts.length - count, 0));

  if (start === undefined) {
    return [[...messages], []];
  }

  const { index, cut } = start;
  const message = messages[index];
  return [
    [
      ...messages.slice(0, index),
      ...(cut > 0 ? [{ ...message, parts: message.parts.slice(0, cut) }] : []),
    ],
    [{ ...message, parts: message.parts.slice(cut) }, ...messages.slice(index + 1)],
  ];
}

/**
 * Summarizes the conversation since the last checkpoint, retrying without its last parts if it does not fit,
 * which a second request then folds into the summary, so that it covers the whole conversation.
 */
export async function summarize(
  connection: Connection,
  settings: ResolvedSettings,
  threadId: string,
  messages: readonly ChatMessage[],
  onServerError: ServerErrorHandler,
  abortSignal: AbortSignal,
  agents: AgentContext,
): Promise<string> {
  const [agent, prepared] = await prepareRequest(
    connection,
    settings,
    threadId,
    "summarize",
    messages,
    onServerError,
    agents,
  );

  const incomplete = () => new Error(t(($) => $.errors.summaryIncomplete));
  // the summary, or undefined if it was cut off at the token limit
  const generate = async (messages: ChatMessage[]): Promise<string | undefined> => {
    const prompt = await convertToModelMessages(messages, { tools: agent.tools });
    const { text, finishReason } = await agent.generate({
      prompt: [...prompt, { role: "user", content: summaryInstruction }],
      abortSignal,
    });

    if (finishReason === "stop" && text.trim() !== "") {
      return text.trim();
    }

    if (finishReason === "length") {
      return undefined;
    }

    throw incomplete();
  };

  for (let dropped = 0; dropped <= summaryRetries; dropped += 1) {
    const [kept, omitted] = splitLastParts(prepared, dropped);

    if (kept.length === 0) {
      throw incomplete();
    }

    // a summary cut off at the token limit, or a prompt that vLLM rejects with this status
    // since it exceeds the context window, is tried again with less
    const summary = await generate(kept).catch((error: unknown) => {
      if (APICallError.isInstance(error) && error.statusCode === 400 && dropped < summaryRetries) {
        return undefined;
      }

      throw error;
    });

    if (summary === undefined) {
      continue;
    }

    const folded =
      omitted.length === 0
        ? summary
        : await generate([
            await modelMessage(checkpointMessage(summary, messages), settings),
            ...omitted,
          ]);

    if (folded === undefined) {
      throw incomplete();
    }

    return folded;
  }

  throw incomplete();
}

/** The text of a message steered into a reply, without the stamp that starts it, see steerer. */
export function steeredText(part: Experimental_SteeringMessageUIPart): string {
  return partsText(part.parts.slice(1));
}

export function partsText(parts: readonly ChatMessage["parts"][number][]): string {
  return parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("\n\n");
}

/** How a message that reports the end of a task reads, instead of the result that the model reads. */
function noticeText(notice: Notice): string {
  return t(($) => $.agents.notice, {
    description: notice.description,
    status: t(($) => $.agents.status[notice.status]),
  });
}

/** The parts of a message by author, where each message steered into a reply is a turn of the user. */
export function turnParts(
  message: ChatMessage,
): { role: ChatMessage["role"]; parts: ChatMessage["parts"] }[] {
  const turns: ReturnType<typeof turnParts> = [{ role: message.role, parts: [] }];

  for (const part of message.parts) {
    if (part.type === "steering-message") {
      turns.push({ role: "user", parts: [part] }, { role: message.role, parts: [] });
    } else {
      turns.at(-1)?.parts.push(part);
    }
  }

  return turns.filter(({ parts }) => parts.length > 0);
}

/**
 * The text of a message by author as users read it, where each message steered into a reply is a turn of the user,
 * and a message that reports the end of a task reads as its status.
 */
export function messageTurns(message: ChatMessage): { role: ChatMessage["role"]; text: string }[] {
  const { notice, notices } = message.metadata ?? {};

  if (notice !== undefined) {
    return [{ role: message.role, text: noticeText(notice) }];
  }

  return turnParts(message)
    .map(({ role, parts }) => {
      const [first] = parts;

      if (first?.type !== "steering-message") {
        return { role, text: partsText(parts) };
      }

      const steered = notices?.[first.id];
      return { role, text: steered === undefined ? steeredText(first) : noticeText(steered) };
    })
    .filter(({ text }) => text !== "");
}

/** The text of a message as users read it, see messageTurns. */
export function messageText(message: ChatMessage): string {
  return messageTurns(message)
    .map(({ text }) => text)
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

export function toMarkdown(messages: ChatMessage[]): string {
  return messages
    .filter((message) => !isCheckpoint(message))
    .flatMap((message) =>
      messageTurns(message).map(({ role, text }) => {
        const author =
          role === "user"
            ? t(($) => $.chat.user)
            : (message.metadata?.model ?? t(($) => $.chat.assistant));
        return `## ${author}\n\n${text}`;
      }),
    )
    .join("\n\n");
}
