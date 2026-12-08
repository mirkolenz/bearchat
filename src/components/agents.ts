import { useChat } from "@ai-sdk/react";
import { getToolName, isTextUIPart, type ToolSet } from "ai";
import { useEffect } from "react";

import {
  deliverMessage,
  getOpenChat,
  holdChat,
  openChat,
  type OpenChat,
  persistChat,
  renderInterval,
  stopChat,
  useChatBusy,
  useOpenChat,
  whenIdle,
} from "@/components/open-chats";
import { countTasks, dropTasks, findTask, startTask } from "@/components/tasks";
import {
  awaitedInput,
  type ChatMessage,
  isCheckpoint,
  partsText,
  stopReason,
  replyToolCalls,
  turnParts,
  userMessage,
} from "@/lib/chat";
import { reasoningLevels } from "@/lib/schemas";
import { currentChatSettings, lockedSettings } from "@/lib/settings";
import { createStore } from "@/lib/store";
import { type TaskOutput, taskOutputSchema, type TaskResult, type TaskStatus } from "@/lib/tasks";
import { loadThread } from "@/lib/threads";
import {
  agentCallSchema,
  type AgentRequest,
  agentToolName,
  createAgentTools,
} from "@/lib/tools/agents";
import { toolCall } from "@/lib/tools/calls";

// subagents that run at once across all chats, since each one takes a share of the server
const maxRunningAgents = 4;

// the subagent shown in the side panel
export const shownAgent = createStore<string | undefined>(undefined);

/** The open chat of a subagent of the chat, undefined if it is not open or belongs to another chat. */
function openAgentChat(id: string, parent: OpenChat): OpenChat | undefined {
  const open = getOpenChat(id);
  return open?.parentId === parent.chat.id ? open : undefined;
}

/** The chat of a subagent of the chat, opened with its session, undefined if it is not stored or belongs to another chat. */
async function openAgent(id: string, parent: OpenChat): Promise<OpenChat | undefined> {
  const open = openAgentChat(id, parent);

  if (open !== undefined) {
    return open;
  }

  const loaded = await loadThread(id);
  return loaded.parentId === parent.chat.id
    ? openChat(id, false, loaded, parent.session)
    : undefined;
}

/** The chat of a subagent of the chat, opened if needed, undefined while it opens or if it is not one of the chat. */
export function useAgentChat(id: string, parent: OpenChat): OpenChat | undefined {
  const open = useOpenChat(id);

  useEffect(() => {
    if (open === undefined) {
      void openAgent(id, parent);
    }
  }, [id, parent, open]);

  return open?.parentId === parent.chat.id ? open : undefined;
}

// a running agent, one that waits for an approval or for input of the user, or how it ended
export type AgentStatus = "running" | "approval" | "input" | TaskStatus;

interface AgentState {
  status: AgentStatus;
  // the tool that the running agent calls
  tool?: string;
  startedAt?: number;
  finishedAt?: number;
}

/** The last reply of a subagent, which a summary may follow. */
function lastReply(messages: readonly ChatMessage[]): ChatMessage | undefined {
  const last = messages.findLast((message) => !isCheckpoint(message));
  return last?.role === "assistant" ? last : undefined;
}

/**
 * How the last reply of a subagent ended, where one that neither runs nor finished was stopped, also by a reload,
 * and one that ended early, such as at the output limit, is incomplete.
 */
function taskStatus(reply: ChatMessage | undefined, failed: boolean): TaskStatus {
  const finishReason = reply?.metadata?.finishReason;

  if (failed || finishReason === "error") {
    return "failed";
  }

  if (reply === undefined || finishReason === undefined || finishReason === "interrupted") {
    return "stopped";
  }

  return stopReason(reply) === undefined ? "done" : "incomplete";
}

/** The state of a subagent from its chat. */
function agentState(messages: readonly ChatMessage[], busy: boolean, failed: boolean): AgentState {
  const reply = lastReply(messages);
  const startedAt = messages.findLast(
    (message) => message.role === "user" && !isCheckpoint(message),
  )?.metadata?.createdAt;

  if (busy) {
    const tool = replyToolCalls(reply).findLast(
      (part) => part.state === "input-streaming" || part.state === "input-available",
    );
    return { status: "running", tool: tool && getToolName(tool), startedAt };
  }

  const awaited = awaitedInput(reply);

  if (awaited !== undefined) {
    return { status: awaited, startedAt };
  }

  return {
    status: taskStatus(reply, failed),
    startedAt,
    finishedAt: reply?.metadata?.finishedAt,
  };
}

export function useAgentState(open: OpenChat): AgentState {
  const { messages, status } = useChat({ chat: open.chat, throttle: renderInterval });
  return agentState(messages, useChatBusy(open), status === "error");
}

/** The text of the last step with text, which is the answer of a turn. */
function answerText(parts: ChatMessage["parts"]): string {
  const end = parts.findLastIndex(isTextUIPart) + 1;
  const start = parts.slice(0, end).findLastIndex((part) => part.type === "step-start") + 1;
  return partsText(parts.slice(start, end));
}

/**
 * The final answer of a subagent in the messages since its task started, which are the answers of its turns,
 * since a message that reaches it while it runs starts a turn that answers it.
 */
function finalAnswer(messages: readonly ChatMessage[]): string {
  return messages
    .filter((message) => message.role === "assistant")
    .flatMap(turnParts)
    .filter((turn) => turn.role === "assistant")
    .map(({ parts }) => answerText(parts))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Sends the prompt to the subagent and resolves its result once it is idle, stopping it if the signal aborts.
 * The subagent stays open meanwhile, also while it waits for the user.
 */
async function runAgent(child: OpenChat, prompt: string, signal: AbortSignal): Promise<TaskResult> {
  const release = holdChat(child);
  const stop = () => void stopChat(child);
  signal.addEventListener("abort", stop);
  const start = child.chat.messages.length;

  try {
    const idle = whenIdle(child, signal);
    await deliverMessage(child, userMessage(prompt));
    await idle;
  } finally {
    signal.removeEventListener("abort", stop);
    release();
  }

  const { messages, error } = child.chat;
  const output = finalAnswer(messages.slice(start));

  if (signal.aborted) {
    return { status: "stopped", output };
  }

  const status = taskStatus(lastReply(messages), error !== undefined);
  return { status, output: status === "failed" ? (error?.message ?? output) : output };
}

/** A new subagent of the chat, with its settings, which is temporary if the chat is. */
function createAgentChat(parent: OpenChat): OpenChat {
  return openChat(
    crypto.randomUUID(),
    parent.save === undefined,
    {
      messages: [],
      revision: undefined,
      settings: parent.settings.get(),
      skipped: 0,
      parentId: parent.chat.id,
    },
    parent.session,
  );
}

/** Starts a subagent of the chat, or continues one, which a prompt reaches while it runs. */
async function startAgent(
  parent: OpenChat,
  { description, prompt, foreground = false, id, model, reasoning }: AgentRequest,
  signal?: AbortSignal,
): Promise<{ id: string; result: Promise<TaskOutput> }> {
  const existing = id === undefined ? undefined : await openAgent(id, parent);

  if (id !== undefined && existing === undefined) {
    throw new Error(`This chat has no agent with the id ${id}`);
  }

  if (existing !== undefined && findTask(existing.chat.id) !== undefined) {
    void deliverMessage(existing, userMessage(prompt));
    return {
      id: existing.chat.id,
      result: Promise.resolve({ id: existing.chat.id, status: "running" }),
    };
  }

  const settings = {
    ...(existing ?? parent).settings.get(),
    ...(model !== undefined && { model }),
    ...(reasoning !== undefined && { reasoning }),
  };
  // a level that the agent's model rejects would fall back to another one
  const resolved = currentChatSettings(settings, parent.session.models);

  if (reasoning !== undefined && resolved.reasoning !== reasoning) {
    throw new Error(
      `The model ${resolved.model} accepts the reasoning levels ${resolved.reasoningLevels.join(", ")}`,
    );
  }

  if (countTasks() >= maxRunningAgents) {
    throw new Error(
      `${maxRunningAgents} agents are running, which is the limit. Wait for the result of one before starting another.`,
    );
  }

  // the chat is stored before the agents it starts, see writeThread
  if (existing === undefined) {
    persistChat(parent, parent.chat.messages);
  }

  const child = existing ?? createAgentChat(parent);

  if (model !== undefined || reasoning !== undefined) {
    child.settings.set(settings);
  }

  const result = startTask(
    parent,
    {
      id: child.chat.id,
      description,
      background: !foreground,
      run: (taskSignal) => runAgent(child, prompt, taskSignal),
    },
    signal,
  );
  return { id: child.chat.id, result };
}

/** Stops a subagent, which ends the tool call that waits for it, or reports its end if it runs in the background. */
export function stopAgent(open: OpenChat) {
  const task = findTask(open.chat.id);

  if (task === undefined) {
    void stopChat(open);
  } else {
    task.stop();
  }
}

/** The tools that start and stop the subagents of the chat. */
export function agentTools(parent: OpenChat): ToolSet {
  return createAgentTools(
    {
      start: (request, signal) => startAgent(parent, request, signal),
      stop: async (id) => {
        const task = findTask(id);

        if (task === undefined || task.parent.chat.id !== parent.chat.id) {
          throw new Error(`No agent of this chat with the id ${id} is running`);
        }

        // the result of the tool reports the end, so no message does
        dropTasks((other) => other.id === id);
        return { id, ...(await task.result) };
      },
    },
    agentChoices(parent),
  );
}

/** The models that agents of the chat may pick, and the reasoning levels that any of them accepts. */
function agentChoices(parent: OpenChat) {
  const { models } = parent.session;
  // a locked model is the model of every chat
  const usable = lockedSettings.has("model")
    ? [currentChatSettings(parent.settings.get(), models)]
    : models;
  return {
    models: lockedSettings.has("model") ? [] : models.map((model) => model.id),
    reasoningLevels: lockedSettings.has("reasoning")
      ? []
      : reasoningLevels.filter((level) =>
          usable.some((model) => model.reasoningLevels.includes(level)),
        ),
  };
}

export interface AgentCall {
  description: string;
  // the output of the call once the agent started, which holds its id
  output?: TaskOutput;
}

/** The subagent that a call of the agent tool starts or continues, once its input is complete. */
export function agentCall(part: ChatMessage["parts"][number]): AgentCall | undefined {
  const call = toolCall(part, agentToolName, agentCallSchema);

  if (call === undefined) {
    return undefined;
  }

  const { part: tool, input } = call;
  const output =
    tool.state === "output-available" ? taskOutputSchema.safeParse(tool.output).data : undefined;
  return { description: input.description, output };
}

/** The descriptions of the first calls of the subagents of a chat by their ids, in the order they started. */
export function agentCalls(messages: readonly ChatMessage[]): ReadonlyMap<string, string> {
  const calls = new Map<string, string>();

  for (const part of messages.flatMap((message) => message.parts)) {
    const call = agentCall(part);

    if (call?.output !== undefined && !calls.has(call.output.id)) {
      calls.set(call.output.id, call.description);
    }
  }

  return calls;
}
