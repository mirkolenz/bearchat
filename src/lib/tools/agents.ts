import { tool } from "ai";
import { z } from "zod";

import type { ReasoningLevel } from "@/lib/schemas";
import { frameResult, type TaskOutput } from "@/lib/tasks";

export const agentToolName = "agent";

const requestSchema = z.object({
  description: z.string().describe("Short label of the task, 3 to 5 words"),
  prompt: z.string().describe("The complete task with all context it needs"),
  foreground: z.boolean().optional().describe("Wait for the report, default false"),
  id: z.string().optional().describe("Id of an earlier agent to continue"),
});

// the part of a call that the interface shows
export const agentCallSchema = requestSchema.pick({ description: true });

/** The models and reasoning levels that agents may use, where fewer than two leave out the parameter. */
interface AgentChoices {
  models: readonly string[];
  reasoningLevels: readonly ReasoningLevel[];
}

/** The input of the agent tool, whose model and reasoning level are limited to the choices. */
function agentInputSchema({ models, reasoningLevels: levels }: AgentChoices) {
  return requestSchema.extend({
    model: z
      .enum(models)
      .optional()
      .describe("Model of the agent, default yours or its current one"),
    reasoning: z
      .enum(levels)
      .optional()
      .describe("Reasoning effort of the agent, default yours or its current one"),
  });
}

/** A call of the agent tool, see createAgentTools. */
export type AgentRequest = z.infer<ReturnType<typeof agentInputSchema>>;

/** Starts and stops the subagents of a chat. */
interface AgentHost {
  // resolves the agent's id, and its result once it ends or moves to the background
  start: (
    request: AgentRequest,
    signal?: AbortSignal,
  ) => Promise<{ id: string; result: Promise<TaskOutput> }>;
  stop: (id: string) => Promise<TaskOutput>;
}

/** Precedes the instructions of a subagent, which never changes, so servers reuse the cached prefix. */
export const subagentPreamble = [
  "You are an agent that works on a task for another agent.",
  "Work on your own, and only ask the user when a decision that only the user can make blocks you.",
  "The other agent only receives your final answer, so end with a complete report of your results.",
].join(" ");

// The agent tools report like the messages that report the end of an agent in the background.
// Generic in the input, so that each tool still infers its input from its schema.
const toModelOutput = <Input>({ output }: { input: Input; output: TaskOutput }) => ({
  type: "text" as const,
  value: frameResult(agentToolName, output),
});

/** Tools that start, continue and stop subagents, which work on a task with the same tools and model in a chat of their own. */
export function createAgentTools(host: AgentHost, choices: AgentChoices) {
  const inputSchema = agentInputSchema(choices).omit({
    ...(choices.models.length < 2 && { model: true }),
    ...(choices.reasoningLevels.length < 2 && { reasoning: true }),
  });
  return {
    [agentToolName]: tool({
      description:
        "Start an agent that works on a task on its own with your tools and returns its final report. " +
        "It starts without your context, so the prompt must contain everything it needs. " +
        "Call this tool several times at once to run independent tasks in parallel. " +
        "It runs in the background, so the call returns at once and the report arrives later in a message. " +
        "With foreground, the call waits for the report instead. " +
        "With the id of an earlier agent, the prompt continues that agent, or reaches it while it runs.",
      inputSchema,
      async *execute(request, { abortSignal }): AsyncGenerator<TaskOutput> {
        const { id, result } = await host.start(request, abortSignal);
        // holds as the result if the reply stops before the agent ends, which stops the agent
        yield { id, status: "stopped" };
        yield await result;
      },
      toModelOutput,
    }),
    stop_agent: tool({
      description: "Stop a running agent by its id.",
      inputSchema: z.object({ id: z.string().describe("Id of the agent") }),
      execute: ({ id }) => host.stop(id),
      toModelOutput,
    }),
  };
}
