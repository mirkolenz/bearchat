import { z } from "zod";

import { config } from "@/lib/config";
import type { Model } from "@/lib/connection";
import {
  chatSettingsSchema,
  jsonCodec,
  type ReasoningLevel,
  type SettingKey,
  settingsSchema,
} from "@/lib/schemas";
import { createStore, useStoreValue } from "@/lib/store";

// Settings are resolved from these layers, later ones take precedence:
// built-in, deployment (`defaults` in config.json), user (this browser), chat (stored with each chat),
// and finally the deployment's locked keys, which the UI hides.

const builtinSettings = {
  reasoning: "provider-default",
  mode: "ask",
  instructions: "",
  requestBody: {},
  pythonTool: true,
  fileTools: true,
  chatTools: true,
  agentTools: true,
  skillTools: true,
  mcpServers: {},
} as const satisfies Partial<z.infer<typeof settingsSchema>>;
const base = { ...builtinSettings, ...config.defaults };

export const lockedSettings: ReadonlySet<SettingKey> = new Set(
  settingsSchema.keyof().options.filter((key) => config.locked[key] !== undefined),
);

// User and chat values that no longer validate fall back to the deployment or built-in value field by field.
const resolvedSchema = z.object({
  model: settingsSchema.shape.model.optional().catch(base.model),
  reasoning: settingsSchema.shape.reasoning.catch(base.reasoning),
  mode: settingsSchema.shape.mode.catch(base.mode),
  instructions: settingsSchema.shape.instructions.catch(base.instructions),
  requestBody: settingsSchema.shape.requestBody.catch(base.requestBody),
  pythonTool: settingsSchema.shape.pythonTool.catch(base.pythonTool),
  fileTools: settingsSchema.shape.fileTools.catch(base.fileTools),
  chatTools: settingsSchema.shape.chatTools.catch(base.chatTools),
  agentTools: settingsSchema.shape.agentTools.catch(base.agentTools),
  skillTools: settingsSchema.shape.skillTools.catch(base.skillTools),
  mcpServers: settingsSchema.shape.mcpServers.catch(base.mcpServers),
});

export type Settings = z.infer<typeof resolvedSchema>;
// settings once the model has been resolved against the models the server offers
export type ResolvedSettings = Settings & Omit<Model, "id"> & { model: string };
export type ChatSettings = z.infer<typeof chatSettingsSchema>;
// stored as written and validated when resolved, so one outdated field does not discard the others
type UserLayer = Record<string, unknown>;

export function resolveSettings(user: UserLayer, chat: ChatSettings = {}): Settings {
  return resolvedSchema.parse({ ...base, ...user, ...chat, ...config.locked });
}

// Only the user's changes are stored, so later deployment or built-in changes still apply.
const storageKey = "bearchat:settings";
const storedUserLayer = jsonCodec(z.record(z.string(), z.unknown()));

function readUserLayer(): UserLayer {
  const value = localStorage.getItem(storageKey);
  return (value === null ? undefined : storedUserLayer.safeParse(value).data) ?? {};
}

let userLayer = readUserLayer();
const userSettings = createStore(resolveSettings(userLayer));

function publish() {
  userSettings.set(resolveSettings(userLayer));
}

// keeps open tabs in sync
window.addEventListener("storage", (event) => {
  if (event.key === storageKey) {
    userLayer = readUserLayer();
    publish();
  }
});

/** The settings of this browser without a chat layer, which new chats start from. */
export function useUserSettings(): Settings {
  return useStoreValue(userSettings);
}

/**
 * Falls back to the first model served if the chat's or user's is not,
 * and to the default or the first reasoning level the model accepts.
 */
function withServedModel(settings: Settings, models: Model[]): ResolvedSettings {
  const { id, ...served } = models.find((model) => model.id === settings.model) ?? models[0];
  const accepted = (level: ReasoningLevel) => served.reasoningLevels.includes(level);
  const reasoning =
    [settings.reasoning, base.reasoning].find(accepted) ?? served.reasoningLevels[0];
  return { ...settings, ...served, model: id, reasoning };
}

/**
 * The settings of a chat.
 * The React Compiler keeps the result the same object until an input changes,
 * which it only does if no hook is called within the expression.
 */
export function useChatSettings(chat: ChatSettings, models: Model[]): ResolvedSettings {
  const user = useUserSettings();
  return withServedModel(resolveSettings(user, chat), models);
}

/** The current settings of a chat outside of React, such as for a reply that runs in the background. */
export function currentChatSettings(chat: ChatSettings, models: Model[]): ResolvedSettings {
  return withServedModel(resolveSettings(userSettings.get(), chat), models);
}

export function updateUserSettings(patch: Partial<Settings>) {
  userLayer = { ...userLayer, ...patch };
  localStorage.setItem(storageKey, storedUserLayer.encode(userLayer));
  publish();
}

export function resetUserSettings() {
  userLayer = {};
  localStorage.removeItem(storageKey);
  publish();
}
