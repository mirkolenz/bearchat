import {
  type DynamicToolUIPart,
  getToolName,
  isToolUIPart,
  type ToolUIPart,
  type UIMessage,
  type UITools,
} from "ai";
import type { z } from "zod";

export type ToolPart = ToolUIPart<UITools> | DynamicToolUIPart;

/** A call of the named tool whose input is complete and matches the schema, with the parsed input. */
export function toolCall<Input>(
  part: UIMessage["parts"][number],
  name: string,
  schema: z.ZodType<Input>,
): { part: ToolPart; input: Input } | undefined {
  if (!isToolUIPart(part) || getToolName(part) !== name || part.state === "input-streaming") {
    return undefined;
  }

  const input = schema.safeParse(part.input);
  return input.success ? { part, input: input.data } : undefined;
}
