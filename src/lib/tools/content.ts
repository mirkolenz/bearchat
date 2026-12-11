import type { CallToolResult } from "@ai-sdk/mcp";
import { isDeepEqualData, type Tool } from "ai";
import { z } from "zod";

import { storeFile } from "@/lib/blobs";
import { convertFile, fileText, imageFormat } from "@/lib/convert";
import { jsonCodec } from "@/lib/schemas";
import { errorMessage } from "@/lib/utils";

const textPartSchema = z.object({ type: z.literal("text"), text: z.string() });
// how MCP references content without embedding it, used for stored images
const resourceLinkSchema = z.object({
  type: z.literal("resource_link"),
  uri: z.string(),
  name: z.string(),
  mimeType: z.string(),
});

/** Tool results in the form of MCP's CallToolResult, with images stored and linked instead of embedded. */
export const contentResultSchema = z.object({
  content: z.array(z.discriminatedUnion("type", [textPartSchema, resourceLinkSchema])),
}) satisfies z.ZodType<Pick<CallToolResult, "content">>;

export type ContentResult = z.infer<typeof contentResultSchema>;
type ContentPart = ContentResult["content"][number];
export type ModelOutput = Awaited<ReturnType<NonNullable<Tool["toModelOutput"]>>>;

// MCP results as upstream returns them, validated by the MCP client, or structured content
const mcpResultSchema = z.object({
  content: z.array(z.looseObject({ type: z.string() })),
  structuredContent: z.unknown(),
  isError: z.boolean().optional(),
});
/** A content part of an MCP tool result or prompt message. */
export type McpContent = z.infer<typeof mcpResultSchema>["content"][number];

const resourceFields = {
  uri: z.string(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
};
// content that MCP embeds as base64 data or as the text or data of a resource
const embeddedSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["image", "audio"]), data: z.base64(), mimeType: z.string() }),
  z.object({
    type: z.literal("resource"),
    resource: z.union([
      z.object({ ...resourceFields, text: z.string() }),
      z.object({ ...resourceFields, blob: z.base64() }),
    ]),
  }),
]);

/** The file of an image, audio or embedded resource, undefined for other content or one without data. */
export function embeddedFile(part: McpContent): File | undefined {
  const embedded = embeddedSchema.safeParse(part).data;

  if (embedded === undefined) {
    return undefined;
  }

  if (embedded.type !== "resource") {
    return new File([Uint8Array.fromBase64(embedded.data)], embedded.type, {
      type: embedded.mimeType,
    });
  }

  const { resource } = embedded;
  const content = "text" in resource ? resource.text : Uint8Array.fromBase64(resource.blob);
  return new File([content], resource.name ?? resource.uri, { type: resource.mimeType ?? "" });
}

/** Converts a file like an attachment, whose images are stored and linked and whose other content is inlined. */
async function filePart(file: File): Promise<ContentPart> {
  const converted = await convertFile(file);

  if (converted.type !== imageFormat.mediaType) {
    return { type: "text", text: fileText(converted.name, await converted.text()) };
  }

  const { url, mediaType, filename } = await storeFile(converted);
  return { type: "resource_link", uri: url, name: filename ?? converted.name, mimeType: mediaType };
}

// Other parts, such as links to resources of the server, reach the model as JSON, as upstream sends them.
function partText(part: McpContent): string {
  return textPartSchema.safeParse(part).data?.text ?? JSON.stringify(part);
}

async function mcpPart(part: McpContent): Promise<ContentPart> {
  const file = embeddedFile(part);

  if (file === undefined) {
    return { type: "text", text: partText(part) };
  }

  try {
    return await filePart(file);
  } catch (error) {
    // such as audio, which no conversion supports, so that the model learns why it is missing
    return { type: "text", text: errorMessage(error) };
  }
}

/** Sends stored images as file references, which the agent resolves when it sends the request. */
export function contentModelOutput({ content }: ContentResult): ModelOutput {
  return {
    type: "content",
    value: content.map((part) =>
      part.type === "text"
        ? part
        : { type: "file", mediaType: part.mimeType, data: { type: "url", url: new URL(part.uri) } },
    ),
  };
}

/**
 * An MCP tool whose results have their images stored instead of embedded,
 * and other results as JSON text. Structured content is added as JSON text,
 * unless a text part already holds it, as the MCP spec recommends.
 */
export function mcpContentTool(tool: Tool): Tool {
  const { execute } = tool;
  return {
    ...tool,
    execute:
      execute &&
      (async (input, options): Promise<ContentResult> => {
        const output: unknown = await execute(input, options);
        const result = mcpResultSchema.safeParse(output);

        if (!result.success) {
          return { content: [{ type: "text", text: JSON.stringify(output) }] };
        }

        const { structuredContent, isError } = result.data;

        // thrown, so that the call fails and the model receives the error as such
        if (isError) {
          throw new Error(result.data.content.map(partText).join("\n"));
        }

        const content = await Promise.all(result.data.content.map(mcpPart));
        const included =
          structuredContent === undefined ||
          content.some(
            (part) =>
              part.type === "text" &&
              isDeepEqualData(jsonCodec(z.unknown()).safeParse(part.text).data, structuredContent),
          );
        return {
          content: included
            ? content
            : [...content, { type: "text", text: JSON.stringify(structuredContent) }],
        };
      }),
    toModelOutput: ({ output }) => contentModelOutput(contentResultSchema.parse(output)),
  };
}
