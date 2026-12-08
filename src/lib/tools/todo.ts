import { tool } from "ai";
import { z } from "zod";

import type { ChatMessage } from "@/lib/chat";
import { toolCall } from "@/lib/tools/calls";

export const todoToolName = "todo_write";

const todoStatuses = ["pending", "in_progress", "completed"] as const;

const todoListSchema = z.object({
  todos: z.array(
    z.object({
      content: z.string().describe("What to do, in a few words"),
      status: z.enum(todoStatuses),
    }),
  ),
});

export type Todo = z.infer<typeof todoListSchema>["todos"][number];

/** The list that a tool call wrote, once its input is complete. */
export function todoCall(part: ChatMessage["parts"][number]): Todo[] | undefined {
  return toolCall(part, todoToolName, todoListSchema)?.input.todos;
}

/** The current list of the chat, which the last successful call wrote, so it needs no storage of its own. */
export function currentTodos(messages: readonly ChatMessage[]): Todo[] {
  // scanned from the end, so that only the last call is parsed
  for (const part of messages.flatMap((message) => message.parts).toReversed()) {
    const call = toolCall(part, todoToolName, todoListSchema);

    if (call?.part.state === "output-available") {
      return call.input.todos;
    }
  }

  return [];
}

/** A list of the steps of a task, which the model plans and tracks. */
export const todoTools = {
  [todoToolName]: tool({
    description:
      "Write your todo list for a task with several steps, replacing the previous list. " +
      "Keep exactly one item in_progress while you work, and mark each item completed as soon as it is done.",
    inputSchema: todoListSchema,
    execute: ({ todos }) => {
      const done = todos.filter((todo) => todo.status === "completed").length;
      return `Saved the list, ${done} of ${todos.length} items are completed.`;
    },
  }),
};
