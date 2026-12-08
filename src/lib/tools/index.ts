import type { ToolSet } from "ai";

import type { AgentContext } from "@/lib/chat";
import { type ServerErrorHandler, serverTools } from "@/lib/mcp";
import type { Settings } from "@/lib/settings";
import { enabledSkillCatalog } from "@/lib/skills";
import { askTools } from "@/lib/tools/ask";
import { createChatTools } from "@/lib/tools/chats";
import { fileTools } from "@/lib/tools/files";
import { createPythonTools, preloadPython } from "@/lib/tools/python";
import { createSkillTools } from "@/lib/tools/skills";
import { todoTools } from "@/lib/tools/todo";

/** Starts loading the large tools that new chats offer, so that their first use does not wait for them. */
export function preloadTools(settings: Settings) {
  if (settings.pythonTool) {
    preloadPython();
  }
}

/**
 * Collects the enabled tools, the names of those that run without approval, and the servers' instructions.
 * The skills loaded since the last checkpoint are not loaded again.
 * The agent tools are those of the chat, see AgentContext.
 */
export async function createTools(
  settings: Settings,
  threadId: string,
  onServerError: ServerErrorHandler,
  loadedSkills: readonly string[],
  agents: AgentContext,
) {
  const [servers, catalog] = await Promise.all([
    serverTools(settings, onServerError),
    enabledSkillCatalog(settings),
  ]);
  // Built-in tools only read or touch the app's own browser storage, so they always run.
  const builtIn: ToolSet = {
    ...todoTools,
    ...askTools,
    ...(settings.fileTools ? fileTools : {}),
    ...(settings.chatTools ? createChatTools(threadId) : {}),
    ...(settings.pythonTool ? createPythonTools(settings.fileTools, threadId) : {}),
    ...(catalog ? createSkillTools(catalog.skills, loadedSkills) : {}),
    ...(settings.agentTools ? agents.tools : {}),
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
    instructions: servers.instructions,
  };
}
