import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  type ChatTransport,
  convertToModelMessages,
  type DynamicToolUIPart,
  type Experimental_DownloadFunction,
  type FileUIPart,
  DirectChatTransport,
  getToolName,
  isFileUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isStepCount,
  isToolUIPart,
  ToolLoopAgent,
  type ToolUIPart,
  type UIMessage,
  type TextUIPart,
  type Tool,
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
import { createTools } from "@/lib/tools";
import { memoize, now } from "@/lib/utils";

export type ChatMessage = UIMessage<z.infer<typeof metadataSchema>, never, UITools>;
type ToolPart = ToolUIPart<UITools> | DynamicToolUIPart;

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
 * Ends the tool calls that a stopped or failed reply left unfinished,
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
          errorText: "The reply stopped before the tool finished",
        };
      default:
        return part;
    }
  });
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

/** Whether to summarize after the last reply, and whether that reply continues since the context limit stopped it. */
export function compactionAfter(
  messages: readonly ChatMessage[],
  settings: ResolvedSettings,
): { resume: boolean } | undefined {
  const reply = messages.at(-1);
  const { contextTokens, stoppedBy } = reply?.metadata ?? {};

  if (
    reply?.role !== "assistant" ||
    stoppedBy === "approval" ||
    !isContextFull(contextTokens, settings.contextLength)
  ) {
    return undefined;
  }

  const turn = messages.slice(
    messages.findLastIndex((message) => message.role === "user" && !isCheckpoint(message)),
  );
  return turn.filter(isCheckpoint).length < maxCompactionsPerTurn
    ? { resume: stoppedBy === "stop-condition" }
    : undefined;
}

export function checkpointMessage(summary: string): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text: summary }],
    metadata: { createdAt: now(), checkpoint: true },
  };
}

const approvals = {
  allow: "approved",
  ask: "user-approval",
  deny: { type: "denied", reason: "MCP tools with side effects are disabled in this chat" },
} as const;

// lets vLLM extend the last assistant message when a reply is continued
const continuation = { continue_final_message: true, add_generation_prompt: false };
export const continueRequest = { body: { continue: true } };
const continueSchema = z.object({ continue: z.literal(true) });

/**
 * Takes only configured text, so the prompt is identical across requests and servers reuse
 * the cached prefix. The time is part of the user messages instead, see modelMessage.
 */
function systemPrompt(instructions: string, serverInstructions: string[]): string {
  return [instructions, ...serverInstructions].filter(Boolean).join("\n\n");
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

/**
 * Prepares a message for the model. Text attachments are inlined, since OpenAI-compatible servers
 * only accept media files. User messages start with the time they were sent, which tells the model
 * the current time and how much time passed in between. Unlike a time in the system prompt,
 * the stamps never change, so servers can reuse the cached prefix.
 */
async function modelMessage(message: ChatMessage): Promise<ChatMessage> {
  if (isCheckpoint(message)) {
    const intro: TextUIPart = {
      type: "text",
      text: "The earlier conversation was summarized to fit the context window. Continue from this summary.\n\n",
    };
    return { ...message, parts: [intro, ...message.parts] };
  }

  const parts = await Promise.all(
    message.parts.map(async (part) =>
      isFileUIPart(part) && part.mediaType === "text/plain" ? textFilePart(part) : part,
    ),
  );
  const sentAt = message.role === "user" ? message.metadata?.createdAt : undefined;

  if (sentAt === undefined) {
    return { ...message, parts };
  }

  const sent = Temporal.Instant.fromEpochMilliseconds(sentAt).toZonedDateTimeISO(
    Temporal.Now.timeZoneId(),
  );
  // English, so that the stamps of earlier messages do not change with the browser's language
  const time = sent.toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" });
  // templates such as Qwen's join text parts without a separator
  const stamp: TextUIPart = { type: "text", text: `[Sent ${time}, ${sent.timeZoneId}]\n\n` };
  return { ...message, parts: [stamp, ...parts] };
}

// a reply, one that extends the last assistant message, or a summary of the conversation
type AgentMode = "reply" | "continue" | "summarize";

/** The agent of a request in the given mode. */
async function createAgent(
  connection: Connection,
  settings: ResolvedSettings,
  threadId: string,
  mode: AgentMode,
  onServerError: ServerErrorHandler,
) {
  const { tools, approved, instructions } = await createTools(settings, threadId, onServerError);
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
    instructions: systemPrompt(settings.instructions, instructions),
    reasoning: settings.reasoning,
    tools,
    // sorted by name, so the tool definitions stay a stable part of the cached prompt prefix
    toolOrder: [],
    // a summary keeps the tools in the prompt, but must not call them
    toolChoice: mode === "summarize" ? "none" : undefined,
    stopWhen:
      mode === "summarize"
        ? isStepCount(1)
        : [
            isStepCount(maxSteps),
            // ends the loop between steps, so that the conversation is summarized and the reply continues
            ({ steps }) => isContextFull(steps.at(-1)?.usage.totalTokens, settings.contextLength),
          ],
    experimental_download: blobDownloader(),
    toolApproval: ({ toolCall }) =>
      approved.has(toolCall.toolName) ? "approved" : approvals[settings.mode],
  });
}

/** The agent and messages of a request, shared by replies and summaries so servers reuse the cached prefix. */
function prepareRequest(
  connection: Connection,
  settings: ResolvedSettings,
  threadId: string,
  mode: AgentMode,
  messages: readonly ChatMessage[],
  onServerError: ServerErrorHandler,
) {
  return Promise.all([
    createAgent(connection, settings, threadId, mode, onServerError),
    Promise.all(sinceCheckpoint(messages).map(modelMessage)),
  ]);
}

/** Builds the agent per request, so it always uses the current settings and tools. */
export function createTransport(
  connection: Connection,
  currentSettings: () => ResolvedSettings,
  threadId: string,
  onServerError: ServerErrorHandler,
): ChatTransport<ChatMessage> {
  return {
    sendMessages: async (options) => {
      const settings = currentSettings();
      let waiting = true;
      const [agent, prepared] = await prepareRequest(
        connection,
        settings,
        threadId,
        continueSchema.safeParse(options.body).success ? "continue" : "reply",
        options.messages,
        onServerError,
      );
      // the user approved the calls for the server that requested them,
      // which may no longer be the server of the tool with that name
      const messages = prepared.map((message) =>
        denyApprovals(message, "The MCP server changed since the call was requested", (part) => {
          const tool: Tool | undefined = agent.tools[getToolName(part)];
          return toolServer(part.toolMetadata) !== toolServer(tool?.metadata);
        }),
      );
      const transport = new DirectChatTransport({
        agent,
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
        },
      });
      return transport.sendMessages({ ...options, messages });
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
): Promise<string> {
  const [agent, prepared] = await prepareRequest(
    connection,
    settings,
    threadId,
    "summarize",
    messages,
    onServerError,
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
        : await generate([await modelMessage(checkpointMessage(summary)), ...omitted]);

    if (folded === undefined) {
      throw incomplete();
    }

    return folded;
  }

  throw incomplete();
}

export function messageText(message: ChatMessage): string {
  return message.parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("\n\n");
}

export function deriveTitle(messages: readonly ChatMessage[]): string {
  const first = messages.find((message) => message.role === "user");
  const text = first ? messageText(first).replaceAll(/\s+/g, " ").trim() : "";
  return text.length > 60 ? `${text.slice(0, 60)}…` : text || t(($) => $.common.newChat);
}

export function toMarkdown(messages: ChatMessage[]): string {
  return messages
    .filter((message) => !isCheckpoint(message))
    .map((message) => {
      const author =
        message.role === "user"
          ? t(($) => $.chat.user)
          : (message.metadata?.model ?? t(($) => $.chat.assistant));
      return `## ${author}\n\n${messageText(message)}`;
    })
    .join("\n\n");
}
