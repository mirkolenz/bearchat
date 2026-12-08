import type { ModelMessage, ToolResultPart } from "ai";

import { skillToolName } from "@/lib/tools/skills";

// the share of the context window that a single tool result may fill
const outputShare = 0.1;
// few enough that code and languages other than English rarely take more tokens
const charsPerToken = 3;
// assumed for servers that do not report the context length
const defaultContextLength = 32_768;

/**
 * Keeps the head and the tail of a text, with a note in between on what was cut and how to read it.
 * The result fits the limit, so a text that was cut once is not cut again by the next step.
 */
function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }

  const note = (omitted: number) =>
    `\n\n[${omitted} of ${text.length} characters omitted to save context. ` +
    "Request less at once to read them, such as a narrower range or a search.]\n\n";
  // the note with the most omitted characters is the longest
  const half = Math.max(Math.floor((limit - note(text.length).length) / 2), 0);
  return `${text.slice(0, half)}${note(text.length - 2 * half)}${text.slice(text.length - half)}`;
}

function limitOutput(output: ToolResultPart["output"], limit: number): ToolResultPart["output"] {
  switch (output.type) {
    case "text":
    case "error-text":
      return { ...output, value: truncate(output.value, limit) };
    case "json":
    case "error-json": {
      const text = JSON.stringify(output.value);
      const type = output.type === "json" ? "text" : "error-text";
      return text.length <= limit ? output : { type, value: truncate(text, limit) };
    }
    // the text parts share the limit, while files such as images pass
    case "content": {
      const share = Math.floor(limit / output.value.filter((part) => part.type === "text").length);
      return {
        ...output,
        value: output.value.map((part) =>
          part.type === "text" ? { ...part, text: truncate(part.text, share) } : part,
        ),
      };
    }
    default:
      return output;
  }
}

/**
 * Limits what the model reads of each tool result to a share of the context window,
 * so that a large result does not flood the context of small models.
 * The chat keeps the whole result, since the limit only applies to the messages of a step.
 * Skills are exempt, since a skill counts as loaded once, so the model must read all of its instructions.
 */
export function limitToolResults(
  messages: ModelMessage[],
  contextLength = defaultContextLength,
): ModelMessage[] {
  const limit = Math.floor(contextLength * outputShare * charsPerToken);
  return messages.map((message) =>
    message.role === "tool"
      ? {
          ...message,
          content: message.content.map((part) =>
            part.type === "tool-result" && part.toolName !== skillToolName
              ? { ...part, output: limitOutput(part.output, limit) }
              : part,
          ),
        }
      : message,
  );
}
