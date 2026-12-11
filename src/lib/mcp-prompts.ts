// Prompts, resources and completions of MCP servers, which the user picks instead of the model.
import type { CompleteRequestParams, MCPClient } from "@ai-sdk/mcp";
import type { FileUIPart, TextUIPart } from "ai";

import { t } from "@/i18n";
import { storeFile } from "@/lib/blobs";
import { convertFile } from "@/lib/convert";
import { embeddedFile, type McpContent } from "@/lib/tools/content";
import {
  allPages,
  client,
  type McpServer,
  requestOptions,
  type ServerErrorHandler,
  whileRunning,
} from "@/lib/mcp";

type Capability = "prompts" | "resources";

/** Runs a request on every server that declares the capability, skipping and reporting servers that fail. */
async function eachServer<T>(
  servers: McpServer[],
  capability: Capability,
  request: (mcp: MCPClient, server: McpServer) => Promise<T>,
  onError: ServerErrorHandler,
): Promise<T[]> {
  const results = await Promise.all(
    servers.map(async (server) => {
      try {
        const mcp = await client(server.url);
        return mcp.initializeResult.capabilities[capability] ? [await request(mcp, server)] : [];
      } catch (error) {
        onError(server.name, error);
        return [];
      }
    }),
  );
  return results.flat();
}

export async function listPrompts(servers: McpServer[], onError: ServerErrorHandler) {
  const listed = await eachServer(
    servers,
    "prompts",
    async (mcp, server) =>
      (await allPages((cursor) => mcp.listPrompts({ params: { cursor }, options: requestOptions })))
        .flatMap((page) => page.prompts)
        .map((prompt) => ({ server, prompt })),
    onError,
  );
  return listed.flat();
}

export async function listResources(servers: McpServer[], onError: ServerErrorHandler) {
  const listed = await eachServer(
    servers,
    "resources",
    async (mcp, server) => {
      const [pages, templates] = await Promise.all([
        allPages((cursor) => mcp.listResources({ params: { cursor }, options: requestOptions })),
        // only the first page, since the AI SDK's client takes no cursor for templates
        mcp
          .listResourceTemplates({ options: requestOptions })
          .catch(() => ({ resourceTemplates: [] })),
      ]);
      return {
        resources: pages
          .flatMap((page) => page.resources)
          .map((resource) => ({ server, resource })),
        templates: templates.resourceTemplates.map((template) => ({ server, template })),
      };
    },
    onError,
  );
  return {
    resources: listed.flatMap((server) => server.resources),
    templates: listed.flatMap((server) => server.templates),
  };
}

export type CompletionRef = CompleteRequestParams["ref"];

/** Suggestions for an argument of a prompt or resource template, empty if the server offers none. */
export async function complete(
  server: McpServer,
  ref: CompletionRef,
  argument: string,
  value: string,
  context: Record<string, string>,
): Promise<string[]> {
  try {
    const mcp = await client(server.url);

    if (!mcp.initializeResult.capabilities.completions) {
      return [];
    }

    const result = await mcp.complete({
      ref,
      argument: { name: argument, value },
      context: { arguments: context },
      options: requestOptions,
    });
    return result.completion.values;
  } catch {
    // suggestions are optional, so a failure only leaves them out
    return [];
  }
}

type PromptMessage = Awaited<ReturnType<MCPClient["getPrompt"]>>["messages"][number];

/** Converts embedded MCP content the same way as an attached file. */
async function embeddedPart(content: McpContent, name: string): Promise<FileUIPart> {
  const file = embeddedFile(content);

  if (file === undefined) {
    throw new Error(t(($) => $.errors.noContent, { name }));
  }

  return storeFile(await convertFile(file));
}

export async function readResource(
  server: McpServer,
  uri: string,
  signal: AbortSignal,
): Promise<FileUIPart[]> {
  const mcp = await client(server.url);
  const result = await whileRunning(server.url, () =>
    mcp.readResource({ uri, options: { signal } }),
  );
  return Promise.all(
    result.contents.map((resource) =>
      embeddedPart({ type: "resource", resource }, resource.name ?? resource.uri),
    ),
  );
}

async function promptPart({ content }: PromptMessage): Promise<TextUIPart | FileUIPart> {
  switch (content.type) {
    case "text":
      return { type: "text", text: content.text };
    case "image":
      return embeddedPart(content, "image");
    case "resource":
      return embeddedPart(content, content.resource.name ?? content.resource.uri);
    case "resource_link":
      return { type: "text", text: content.uri };
  }
}

export type PromptMessages = { role: "user" | "assistant"; parts: (TextUIPart | FileUIPart)[] }[];

export async function getPrompt(
  server: McpServer,
  name: string,
  args: Record<string, string>,
  signal: AbortSignal,
): Promise<PromptMessages> {
  const mcp = await client(server.url);
  const result = await whileRunning(server.url, () =>
    mcp.getPrompt({ name, arguments: args, options: { signal } }),
  );
  return Promise.all(
    result.messages.map(async (message) => ({
      role: message.role,
      parts: [await promptPart(message)],
    })),
  );
}
