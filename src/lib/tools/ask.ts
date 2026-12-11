import { getToolName, isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls, tool } from "ai";
import { z } from "zod";

import type { ChatMessage } from "@/lib/messages";

export const askToolName = "ask_user";

const questionSchema = z.object({
  question: z.string().describe("The question"),
  options: z
    .array(z.string())
    .optional()
    .describe("Answers to choose from, the user can also write another one"),
  multiple: z.boolean().optional().describe("Allow choosing several options, default false"),
  optional: z.boolean().optional().describe("Allow skipping the question, default false"),
});

export const questionsSchema = z.object({ questions: z.array(questionSchema).min(1) });

export type Question = z.infer<typeof questionSchema>;

/** The answers to the questions in their order, where a skipped question has none. */
export const answersSchema = z.array(
  z.object({ question: z.string(), answers: z.array(z.string()) }),
);

export type Answers = z.infer<typeof answersSchema>;

/**
 * The tool that asks the user questions. Without an execute function, the reply ends with the questions,
 * and continues once the user answered them, see questionsAnswered.
 * Agents run inside a tool call, where nobody can answer, so for them it fails.
 */
export function createAskTools(agent: boolean) {
  const ask = {
    description:
      "Ask the user questions and wait for the answers. " +
      "Only ask when you need a decision or information that only the user has. " +
      "Offer options when the likely answers are known, the user can always write another answer.",
    inputSchema: questionsSchema,
  };
  const fail = async (): Promise<Answers> => {
    throw new Error("Agents cannot ask the user, report the open questions instead");
  };
  return { [askToolName]: agent ? tool({ ...ask, execute: fail }) : tool(ask) };
}

/** Whether the last step of the reply asked questions that the user answered, so that the reply continues. */
export function questionsAnswered({ messages }: { messages: ChatMessage[] }): boolean {
  const parts = messages.at(-1)?.parts ?? [];
  const step = parts.slice(parts.findLastIndex((part) => part.type === "step-start") + 1);
  return (
    lastAssistantMessageIsCompleteWithToolCalls({ messages }) &&
    step.some((part) => isToolUIPart(part) && getToolName(part) === askToolName)
  );
}
