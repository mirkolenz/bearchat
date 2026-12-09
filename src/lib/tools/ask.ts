import { tool } from "ai";
import { z } from "zod";

import { createStore } from "@/lib/store";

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

type Answer = (answers: Answers) => void;

// the calls that wait for answers, by their ids, with the functions that answer them
const waiting = createStore<ReadonlyMap<string, Answer>>(new Map());

function setWaiting(toolCallId: string, answer?: Answer) {
  const next = new Map(waiting.get());

  if (answer === undefined) {
    next.delete(toolCallId);
  } else {
    next.set(toolCallId, answer);
  }

  waiting.set(next);
}

/** The function that answers the questions of a call, undefined unless the call waits for answers. */
export function useAnswer(toolCallId: string): Answer | undefined {
  return waiting.useValue().get(toolCallId);
}

/**
 * The tool that asks the user questions, which waits for the answers in the chat like any running tool,
 * so stopping the reply ends it.
 */
export const askTools = {
  [askToolName]: tool({
    description:
      "Ask the user questions and wait for the answers. " +
      "Only ask when you need a decision or information that only the user has. " +
      "Offer options when the likely answers are known, the user can always write another answer.",
    inputSchema: questionsSchema,
    execute: (_input, { toolCallId, abortSignal }) =>
      new Promise<Answers>((resolve, reject) => {
        abortSignal?.throwIfAborted();
        const abort = () => {
          setWaiting(toolCallId);
          reject(abortSignal?.reason);
        };
        abortSignal?.addEventListener("abort", abort, { once: true });
        setWaiting(toolCallId, (answers) => {
          abortSignal?.removeEventListener("abort", abort);
          setWaiting(toolCallId);
          resolve(answers);
        });
      }),
  }),
};
