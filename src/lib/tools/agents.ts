import { getToolName, isTextUIPart, tool } from "ai";
import { z } from "zod";

import type { ChatMessage } from "@/lib/messages";
import type { ReasoningLevel } from "@/lib/schemas";
import { toolCall, type ToolPart } from "@/lib/tools/calls";

export const agentToolName = "agent";

export const agentInputSchema = z.object({
  description: z.string().describe("Short label of the task, 3 to 5 words"),
  prompt: z.string().describe("The complete task with all context it needs"),
});

export interface AgentRequest {
  prompt: string;
  // the chat's unless given
  reasoning?: ReasoningLevel;
}

/** Runs an agent on a task, yielding its reply whenever it grows. */
export type RunAgent = (
  request: AgentRequest,
  abortSignal?: AbortSignal,
) => AsyncIterable<ChatMessage>;

const partialAgentInputSchema = agentInputSchema.partial();

/** The label of an agent call, also while its input streams, undefined for other calls and malformed inputs. */
export function agentDescription(part: ToolPart): string | undefined {
  if (part.state !== "input-streaming") {
    return toolCall(part, agentToolName, agentInputSchema)?.input.description;
  }

  return getToolName(part) === agentToolName
    ? partialAgentInputSchema.safeParse(part.input).data?.description
    : undefined;
}

// the reply of an agent, which its tool call streams as its output
const replyShape = z.looseObject({
  role: z.literal("assistant"),
  parts: z.array(z.looseObject({ type: z.string() })),
});
const replySchema = z.custom<ChatMessage>((value) => replyShape.safeParse(value).success);

/** The reply of the agent that a tool call ran, undefined for other calls and before the agent started. */
export function agentReply(part: ToolPart): ChatMessage | undefined {
  return getToolName(part) === agentToolName && part.state === "output-available"
    ? replySchema.safeParse(part.output).data
    : undefined;
}

/** Whether an agent ended its reply on its own, rather than being stopped. */
export const agentFinished = (reply: ChatMessage): boolean =>
  reply.metadata?.finishReason === "stop";

/** The task of an agent, which starts its conversation, so that its instructions and tools match the chat's. */
export function subagentPrompt(prompt: string): string {
  return [
    "You are an agent that works on a task for another agent, which only receives your final answer.",
    "Work on your own, only ask the user when a decision that only the user can make blocks you,",
    "and end with a complete report of your results. Your task:",
    "",
    prompt,
  ].join("\n");
}

/** What the model reads of an agent's reply: its last text, and whether it was stopped before it finished. */
function agentResult(reply: ChatMessage): string {
  const answer = reply.parts.findLast(isTextUIPart)?.text.trim() ?? "";

  if (agentFinished(reply)) {
    return answer || "The agent ended without an answer.";
  }

  return ["The agent stopped before it finished.", answer && `Its last text:\n\n${answer}`]
    .filter(Boolean)
    .join(" ");
}

/**
 * The tool that delegates a task to an agent, which works with the same tools in a conversation of its own.
 * Without run, such as for agents themselves, the tool is listed, so the prompt prefix stays the same, but fails.
 * The reasoning effort is one of the levels that the model accepts.
 */
export function createAgentTools(run: RunAgent | undefined, levels: readonly ReasoningLevel[]) {
  return {
    [agentToolName]: tool({
      description:
        "Start an agent that works on a task on its own with your tools and returns its final answer. " +
        "It starts without your context, so the prompt must contain everything it needs. " +
        "Call this tool several times at once to run independent tasks in parallel.",
      inputSchema: agentInputSchema.extend({
        reasoning: z
          .enum(levels)
          .optional()
          // keeps calls with levels of an earlier model valid, which fall back to the default
          .catch(undefined)
          .describe("Reasoning effort of the agent, default yours"),
      }),
      async *execute({ prompt, reasoning }, { abortSignal }): AsyncGenerator<ChatMessage> {
        if (run === undefined) {
          throw new Error("Agents cannot start other agents");
        }

        yield* run({ prompt, reasoning }, abortSignal);
      },
      toModelOutput: ({ output }) => ({ type: "text", value: agentResult(output) }),
    }),
  };
}
