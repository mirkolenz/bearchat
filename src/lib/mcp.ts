import {
  type CompleteRequestParams,
  createMCPClient,
  ElicitationRequestSchema,
  type MCPClient,
  MCPClientError,
} from "@ai-sdk/mcp";
import type { FileUIPart, TextUIPart, Tool, ToolSet } from "ai";
import { z } from "zod";

import { t } from "@/i18n";
import { storeFile } from "@/lib/blobs";
import { convertFile } from "@/lib/convert";
import { requestInput } from "@/lib/elicitation";
import { serverRecords } from "@/lib/server-storage";
import type { Settings } from "@/lib/settings";
import { changedTools, forgetPins, type ToolPins, toolPins } from "@/lib/tool-pins";
import { embeddedFile, type McpContent, mcpContentTool } from "@/lib/tools/content";

/** Whether the browser can send the header, which it checks before any request. */
function isSendable({ name, value }: { name: string; value: string }): boolean {
  try {
    return value !== "" && new Headers([[name, value]]).has(name);
  } catch {
    return false;
  }
}

export const headerSchema = z.object({ name: z.string(), value: z.string() }).refine(isSendable);
type ServerHeader = z.infer<typeof headerSchema>;

// Headers with the key of servers that take one, in sessionStorage only like the inference token,
// so they end with the tab and never reach exports.
const headers = serverRecords(sessionStorage, "bearchat:mcp-headers", headerSchema);

export const serverHeader = headers.get;

// One client per URL, shared by every name the URL is listed under, so renaming or duplicating a server reuses it.
// A failed connection is retried on the next use.
const clients = new Map<string, Promise<MCPClient>>();

interface ToolListing {
  tools: ToolSet;
  // also tells which tools declare no side effects
  pins: ToolPins;
  expires: Temporal.Instant;
}

// Tool lists are cached for as long as the server's ttlMs hint allows.
// Servers of protocol revisions before 2026-07-28 give none and announce changes in notifications,
// which the AI SDK's client does not receive, so their tools are listed again after a while.
const toolListings = new Map<string, Promise<ToolListing>>();
const ttlSchema = z
  .int()
  .nonnegative()
  .catch(5 * 60_000);
// Bounds the requests that never wait for the user, so that a server that never answers cannot stall them.
// Tool calls, prompts and resource reads are unbounded, since they may wait for the user's input to a server.
const requestOptions = { timeout: 10_000 };

// The server's URL and the tool's fingerprint in the metadata of its tools, which their calls record.
const definitionKey = "bearchat/definition";
const definitionSchema = z.object({ url: z.string(), digest: z.string() });

/** The server and definition of an MCP tool or call, by its metadata, undefined for built-in tools. */
export function toolDefinition(metadata: Tool["metadata"]) {
  return definitionSchema.safeParse(metadata?.[definitionKey]).data;
}

// Servers may only ask for input while handling a tool call, prompt or resource read,
// so their input requests end with the last of these requests, such as when a chat is left.
// Older protocol revisions let servers ask at any time, which is declined without asking the user.
const runningRequests = new Map<string, { count: number; ended: AbortController }>();

/** Runs a request of the client while which the server may ask for input. */
async function whileRunning<T>(url: string, request: () => Promise<T>): Promise<T> {
  const running = runningRequests.get(url) ?? { count: 0, ended: new AbortController() };
  running.count += 1;
  runningRequests.set(url, running);

  try {
    return await request();
  } finally {
    running.count -= 1;

    if (running.count === 0) {
      runningRequests.delete(url);
      running.ended.abort();
    }
  }
}

function trackCalls(url: string, tool: Tool): Tool {
  const { execute } = tool;
  return {
    ...tool,
    execute:
      execute && ((input, options) => whileRunning(url, async () => execute(input, options))),
  };
}

async function connect(url: string): Promise<MCPClient> {
  const header = headers.get(url);
  const open = (protocolVersionDiscovery: boolean) =>
    createMCPClient({
      transport: {
        type: "http",
        url,
        headers: header && { [header.name]: header.value },
        // a restarted server of an older protocol revision forgets its sessions, so the next use connects again
        onSessionExpired: () => forget(url),
      },
      clientName: "BearChat",
      capabilities: { elicitation: {} },
      initializationOptions: requestOptions,
      protocolVersionDiscovery,
    });
  const client = await open(true).catch((error: unknown) => {
    // A server of an older revision that rejects discovery with the versions it supports is initialized
    // the old way, which the AI SDK leaves to the app.
    if (MCPClientError.isInstance(error) && error.code === -32022) {
      return open(false);
    }

    throw error;
  });
  client.onElicitationRequest(ElicitationRequestSchema, (request) => {
    const ended = runningRequests.get(url)?.ended.signal;
    return ended === undefined
      ? { action: "cancel" }
      : requestInput(new URL(url).host, request.params, ended);
  });
  return client;
}

/** Caches a pending value until it fails, unless another one replaced it meanwhile, such as after forget. */
function remember<T>(cache: Map<string, Promise<T>>, key: string, pending: Promise<T>): Promise<T> {
  cache.set(key, pending);
  pending.catch(() => cache.get(key) === pending && cache.delete(key));
  return pending;
}

function client(url: string): Promise<MCPClient> {
  return clients.get(url) ?? remember(clients, url, connect(url));
}

// the AI SDK's limit for listing tools, which also applies to prompts and resources
const maxPages = 100;

/** Collects every page of a paginated list, rejecting one whose cursors repeat or never end. */
async function allPages<T extends { nextCursor?: string }>(
  list: (cursor: string | undefined) => Promise<T>,
): Promise<T[]> {
  let page = await list(undefined);
  const pages = [page];
  const cursors = new Set<string>();

  while (page.nextCursor !== undefined) {
    if (cursors.has(page.nextCursor) || pages.length === maxPages) {
      throw new Error(t(($) => $.errors.endlessPages, { count: pages.length }));
    }

    cursors.add(page.nextCursor);
    page = await list(page.nextCursor);
    pages.push(page);
  }

  return pages;
}

async function listTools(url: string): Promise<ToolListing> {
  const mcp = await client(url);

  // servers that only offer prompts or resources reject listing tools
  if (!mcp.initializeResult.capabilities.tools) {
    return { tools: {}, pins: {}, expires: Temporal.Now.instant() };
  }

  const pages = await allPages((cursor) =>
    mcp.listTools({ params: { cursor }, options: requestOptions }),
  );
  const definitions = { ...pages[0], tools: pages.flatMap((page) => page.tools) };
  const tools = mcp.toolsFromDefinitions(definitions);
  const readOnly = new Set(
    definitions.tools
      .filter((definition) => definition.annotations?.readOnlyHint)
      .map((definition) => definition.name),
  );
  const pins = await toolPins(tools, readOnly);
  return {
    tools: Object.fromEntries(
      Object.entries(tools).map(([name, tool]) => {
        // the calls record the server and definition, which binds their approval to both
        const metadata = { ...tool.metadata, [definitionKey]: { url, digest: pins[name].digest } };
        return [name, mcpContentTool(trackCalls(url, { ...tool, metadata }))];
      }),
    ),
    pins,
    expires: Temporal.Now.instant().add({ milliseconds: ttlSchema.parse(pages[0].ttlMs) }),
  };
}

/** The server's tools, listed again once expired, since a tool may have gained side effects meanwhile. */
async function toolListing(url: string): Promise<ToolListing> {
  const cached = toolListings.get(url);

  if (cached === undefined) {
    return remember(toolListings, url, listTools(url));
  }

  const listing = await cached;

  if (Temporal.Instant.compare(Temporal.Now.instant(), listing.expires) < 0) {
    return listing;
  }

  // concurrent callers share one refresh
  if (toolListings.get(url) === cached) {
    toolListings.delete(url);
  }

  return toolListing(url);
}

/** Closes the server's client and drops its tools, so that the next use connects again. */
function forget(url: string) {
  const pending = clients.get(url);
  clients.delete(url);
  toolListings.delete(url);
  // a client that failed to connect has nothing to close
  pending?.then((open) => open.close()).catch(() => undefined);
}

/** Closes the clients of servers that were removed, disabled or moved to another URL. */
function closeUnused(urls: ReadonlySet<string>) {
  for (const url of clients.keys()) {
    if (!urls.has(url)) {
      forget(url);
    }
  }
}

export interface McpServer {
  name: string;
  url: string;
}

export function enabledServers(settings: Settings): McpServer[] {
  return Object.entries(settings.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({ name, url: server.url }));
}

/** Called for each enabled server that cannot be reached, whose tools, prompts or resources are then left out. */
export type ServerErrorHandler = (server: string, error: unknown) => void;

/**
 * Connects to the enabled servers and lists their tools as `name__tool`, with their instructions.
 * Built-in names never contain the separator and server names are unique,
 * so no tool can replace another one or inherit its approval.
 */
export async function serverTools(settings: Settings, onError: ServerErrorHandler) {
  const servers = enabledServers(settings);
  const configured = new Set(Object.values(settings.mcpServers).map((server) => server.url));
  closeUnused(new Set(servers.map((server) => server.url)));
  headers.retain(configured);
  forgetPins(configured);
  const listed = await Promise.all(
    servers.map(async ({ name, url }) => {
      try {
        const [{ tools, pins }, { instructions }] = await Promise.all([
          toolListing(url),
          client(url),
        ]);
        const changed = changedTools(url, pins);
        return {
          instructions: instructions && `Instructions of the MCP server ${name}:\n${instructions}`,
          tools: Object.entries(tools).map(([tool, value]) => ({
            name: `${name}__${tool}`,
            value,
            changed: changed.has(tool),
            approved: pins[tool].readOnly && !changed.has(tool),
          })),
        };
      } catch (error) {
        onError(name, error);
        return { instructions: undefined, tools: [] };
      }
    }),
  );
  return {
    tools: listed.flatMap((server) => server.tools),
    instructions: listed.flatMap((server) => server.instructions ?? []),
  };
}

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

/** Sends the header with the server's key from now on, or stops sending it. */
export function setServerHeader(url: string, header: ServerHeader | undefined) {
  headers.set(url, header);
  forget(url);
}
