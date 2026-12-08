// Formats that are persisted or read from outside, kept free of other imports so the build can publish them as JSON Schema.
import { z } from "zod";

// Zod probes for eval to compile parsers, which the Content-Security-Policy blocks and reports.
// The setting is global, and the config loads this module before anything is parsed.
z.config({ jitless: true });

/** Parses a JSON string, so that it can be piped into a schema of the expected shape. */
export const jsonSchema = z.string().transform((text, context): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    context.addIssue({ code: "invalid_format", format: "json_string", input: text });
    return z.NEVER;
  }
});

// the reasons a reply can end for, see FinishReason of the AI SDK
const finishReasons = [
  "stop",
  "length",
  "content-filter",
  "tool-calls",
  "error",
  "interrupted",
  "other",
] as const;

// why the agent's loop ended, see StoppedBy of the AI SDK
const stopCauses = ["model", "stop-condition", "tool-without-execute", "approval"] as const;

const timestamp = z.int().nonnegative().describe("Milliseconds since the Unix epoch");
const tokens = z.int().nonnegative();

export const reasoningLevels = [
  "provider-default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type ReasoningLevel = (typeof reasoningLevels)[number];
// The name prefixes the server's tools as `name__tool`, so it cannot contain the separator.
export const mcpServerNameSchema = z.string().regex(/^[a-zA-Z0-9-]{1,16}$/);
export const mcpServerURLSchema = z.url({ protocol: /^https?$/ });
// how MCP tools with side effects are handled, built-in and read-only tools always run
export const executionModes = ["allow", "ask", "deny"] as const;
// how a subagent that runs beside the replies of a chat ended, see tasks.ts
export const taskStatuses = ["done", "failed", "stopped", "incomplete"] as const;

/** Settings shared by the deployment, user and chat layers, see settings.ts for how they are resolved. */
export const settingsSchema = z.object({
  model: z.string(),
  reasoning: z.enum(reasoningLevels),
  mode: z.enum(executionModes),
  instructions: z.string(),
  // merged into every request body, e.g. sampling parameters of the server
  requestBody: z.record(z.string(), z.json()),
  pythonTool: z.boolean(),
  fileTools: z.boolean(),
  chatTools: z.boolean(),
  agentTools: z.boolean(),
  skillTools: z.boolean(),
  mcpServers: z.record(
    mcpServerNameSchema,
    z.object({ url: mcpServerURLSchema, enabled: z.boolean().default(true) }),
  ),
});

export type SettingKey = keyof z.infer<typeof settingsSchema>;

// Keys that are also stored with each chat, moving a key between layers only changes this object.
const chatScope = { model: true, reasoning: true, mode: true } as const;
export const chatSettingsSchema = settingsSchema.pick(chatScope).partial();

/** config.json, written by the operator, so unknown keys are rejected instead of being ignored. */
export const configSchema = z
  .strictObject({
    $schema: z.string().optional(),
    title: z.string().default("BearChat"),
    baseURL: z.string().optional().describe("Inference endpoint, relative to the page or absolute"),
    auth: z.enum(["token", "cookie"]).default("token"),
    models: z.array(z.string()).optional().describe("Allowlist of model ids, in this order"),
    reasoningLevels: z
      .record(z.string(), z.array(z.enum(reasoningLevels)).min(1))
      .default({})
      .describe(
        "Allowlists of reasoning levels by model id, in this order, for models that reject others",
      ),
    defaults: z.strictObject(settingsSchema.shape).partial().default({}),
    locked: z
      .strictObject(settingsSchema.shape)
      .partial()
      .default({})
      .describe("Settings fixed to these values, whose controls are hidden"),
  })
  .check((context) => {
    const config = context.value;

    // a lock must never be ignored, while a default falls back per model
    const locked = config.locked.reasoning;

    for (const [model, levels] of Object.entries(config.reasoningLevels)) {
      if (config.models?.includes(model) === false) {
        context.issues.push({
          code: "custom",
          input: model,
          path: ["reasoningLevels", model],
          message: "The model is not in models",
        });
      }

      if (locked !== undefined && !levels.includes(locked)) {
        context.issues.push({
          code: "custom",
          input: locked,
          path: ["locked", "reasoning"],
          message: `The model ${model} does not accept the reasoning level`,
        });
      }
    }

    if (config.auth === "cookie" && config.baseURL === undefined) {
      context.issues.push({
        code: "custom",
        input: config.baseURL,
        path: ["baseURL"],
        message: "Cookie authentication requires a fixed baseURL",
      });
    }
  });

// the end of a subagent in the background, which a message reports to the chat
export const noticeSchema = z.object({
  id: z.string(),
  description: z.string(),
  status: z.enum(taskStatuses),
});

// Optional as a whole, since older user messages carry no metadata and the AI SDK validates it anyway.
export const metadataSchema = z
  .object({
    model: z.string().optional(),
    createdAt: timestamp.optional(),
    firstTokenAt: timestamp.optional(),
    finishedAt: timestamp.optional(),
    inputTokens: tokens.optional(),
    outputTokens: tokens.optional(),
    // the prompt and output of the reply's last step, which the next request starts from
    contextTokens: tokens.optional(),
    // the steps of the reply's last request, which replies continued after a summary share, see turnSteps
    steps: z.number().int().nonnegative().optional(),
    finishReason: z.enum(finishReasons).optional(),
    stoppedBy: z.enum(stopCauses).optional(),
    // a summary of the messages before it, which requests send in their place
    checkpoint: z.literal(true).optional(),
    // the message reports the end of a task
    notice: noticeSchema.optional(),
    // the messages steered into the reply that report the end of a task, by their ids,
    // since the reply keeps only their parts
    notices: z.record(z.string(), noticeSchema).optional(),
    // the skills loaded before a checkpoint, whose instructions requests send with it
    skills: z.array(z.string()).optional(),
  })
  .optional();

export const threadSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  settings: chatSettingsSchema,
  // the chat of a subagent, which is hidden and belongs to the chat that started it
  parentId: z.uuid().optional(),
});

/** Exported chats, whose messages are AI SDK UI messages with attachments embedded as data URLs. */
export const backupSchema = z.strictObject({
  app: z.literal("bearchat"),
  version: z.literal(1),
  threads: z.array(threadSchema.extend({ messages: z.array(z.unknown()) })),
});
