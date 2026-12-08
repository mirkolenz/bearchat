import { z } from "zod";

import { type noticeSchema, taskStatuses } from "@/lib/schemas";

export type TaskStatus = (typeof taskStatuses)[number];
export type Notice = z.infer<typeof noticeSchema>;

/** How a task ended, with its output for the model, such as the final answer of an agent. */
export interface TaskResult {
  status: TaskStatus;
  output: string;
}

/** The output of a tool that starts a task, which also tells whether it still runs or moved to the background. */
export const taskOutputSchema = z.object({
  id: z.string(),
  status: z.enum([...taskStatuses, "running", "background"]),
  output: z.string().optional(),
});

export type TaskOutput = z.infer<typeof taskOutputSchema>;

// what the model reads for a task without output
const fallbacks: Record<TaskOutput["status"], string> = {
  running: "It received the message while running, and its result follows when it ends.",
  background: "It runs in the background, and its result arrives in a message when it ends.",
  done: "It ended without output.",
  failed: "It failed without an error message.",
  stopped: "It was stopped before it ended.",
  incomplete: "It ended early, such as at the output limit, without output.",
};

/** The result of a task as the model reads it, in a tool result or in the message that reports its end. */
export function frameResult(tag: string, { id, status, output }: TaskOutput): string {
  return `<${tag} id="${id}" status="${status}">\n${output || fallbacks[status]}\n</${tag}>`;
}
