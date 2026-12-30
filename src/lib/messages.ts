// Chat messages and the helpers that inspect or change them, apart from the agent that writes the replies.
import {
  type FileUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isToolUIPart,
  type Experimental_SteeringMessageUIPart as SteeringMessageUIPart,
  type UIMessage,
  type UITools,
} from "ai";
import { z } from "zod";

import { t } from "@/i18n";
import type { MessageRow } from "@/lib/db";
import { metadataSchema } from "@/lib/schemas";
import type { ResolvedSettings } from "@/lib/settings";
import { agentReply } from "@/lib/tools/agents";
import type { ToolPart } from "@/lib/tools/calls";
import { now } from "@/lib/utils";

type DataParts = {
  // a transient part, which only signals the chat to save its reply, see createTransport
  stepEnd: null;
  // the only part of a message that stands in for a stored one, see unreadableMessage
  unreadable: MessageRow;
};

export type ChatMessage = UIMessage<z.infer<typeof metadataSchema>, DataParts, UITools>;
export type Metadata = NonNullable<ChatMessage["metadata"]>;

/**
 * Stands in for a stored message that this version cannot read, so that it keeps its place in the chat.
 * It holds the stored row, which saves write back unchanged, so a later version may read it again.
 */
export function unreadableMessage(row: MessageRow): ChatMessage {
  return { id: row.id, role: row.role, parts: [{ type: "data-unreadable", data: row }] };
}

/** The stored row that the message stands in for, undefined for all messages that can be read. */
export function unreadableRow(message: ChatMessage): MessageRow | undefined {
  return message.parts.find((part) => part.type === "data-unreadable")?.data;
}

export function isReadable(message: ChatMessage): boolean {
  return unreadableRow(message) === undefined;
}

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

/** Denies the tool calls that wait for approval or were approved but have not run yet, and that select picks. */
export function denyApprovals(
  message: ChatMessage,
  reason: string,
  select: (part: ToolPart) => boolean,
): ChatMessage {
  return mapToolCalls(message, (part) =>
    (part.state === "approval-requested" || part.state === "approval-responded") && select(part)
      ? deny(part, reason)
      : part,
  );
}

/** Drops the metadata of the tool calls, which holds the URL of their MCP server, where some servers take a key. */
export function withoutToolMetadata(message: ChatMessage): ChatMessage {
  return mapToolCalls(message, (part) => ({ ...part, toolMetadata: undefined }));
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

// the share of the context window at which the conversation is summarized,
// which leaves the rest for the summary
const compactionThreshold = 0.9;

/** Whether a request of this many tokens fills the context window up to the point of summarizing it. */
export function isContextFull(
  tokens: number | undefined,
  contextLength: number | undefined,
): boolean {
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
export function sinceCheckpoint(messages: readonly ChatMessage[]): ChatMessage[] {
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
      const text = isReadable(message) ? messageText(message) : t(($) => $.message.unreadable);
      return `## ${author}\n\n${text}`;
    })
    .join("\n\n");
}
