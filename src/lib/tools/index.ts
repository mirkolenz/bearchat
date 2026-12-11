import type { ToolSet } from "ai";

import { type ServerErrorHandler, serverTools } from "@/lib/mcp";
import type { ResolvedSettings, Settings } from "@/lib/settings";
import { skillInstructions } from "@/lib/skills";
import { createAgentTools, type RunAgent } from "@/lib/tools/agents";
import { createAskTools } from "@/lib/tools/ask";
import { createChatTools } from "@/lib/tools/chats";
import { fileTools } from "@/lib/tools/files";
import { preloadPython, pythonFileTools, pythonTools } from "@/lib/tools/python";
import { todoTools } from "@/lib/tools/todo";

/** Starts loading the large tools that new chats offer, so that their first use does not wait for them. */
export function preloadTools(settings: Settings) {
  if (settings.pythonTool) {
    preloadPython();
  }
}

/**
 * Collects the enabled tools, the names of those that run without approval and of the MCP tools
 * that changed since the user trusted them, and the instructions of the skills and servers. Agents start with runAgent, see createAgentTools.
 * Agents themselves get none, so their tools fail where they would start agents or need the user.
 */
export async function createTools(
  settings: ResolvedSettings,
  threadId: string,
  onServerError: ServerErrorHandler,
  runAgent: RunAgent | undefined,
) {
  const agent = runAgent === undefined;
  const [servers, skills] = await Promise.all([
    serverTools(settings, onServerError),
    skillInstructions(settings),
  ]);
  // Built-in tools only read or touch the app's own browser storage, so they always run.
  const builtIn: ToolSet = {
    ...todoTools,
    ...createAskTools(agent),
    ...(settings.fileTools ? fileTools : {}),
    ...(settings.chatTools ? createChatTools(threadId) : {}),
    ...(settings.pythonTool ? (settings.fileTools ? pythonFileTools : pythonTools) : {}),
    ...(settings.agentTools ? createAgentTools(runAgent, settings.reasoningLevels) : {}),
  };

  return {
    tools: Object.assign(
      {},
      builtIn,
      Object.fromEntries(servers.tools.map((tool) => [tool.name, tool.value])),
    ),
    approved: new Set([
      ...Object.keys(builtIn),
      ...servers.tools.filter((tool) => tool.approved).map((tool) => tool.name),
    ]),
    changed: new Set(servers.tools.filter((tool) => tool.changed).map((tool) => tool.name)),
    instructions: [skills, ...servers.instructions],
  };
}
