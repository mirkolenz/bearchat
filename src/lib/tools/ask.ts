import { tool } from "ai";
import { z } from "zod";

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
 * The tool that asks the user questions, which has no execute function,
 * so the reply ends with the call and continues once the user answered it.
 */
export const askTools = {
  [askToolName]: tool({
    description:
      "Ask the user questions and wait for the answers. " +
      "Only ask when you need a decision or information that only the user has. " +
      "Offer options when the likely answers are known, the user can always write another answer.",
    inputSchema: questionsSchema,
  }),
};
