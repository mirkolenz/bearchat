import { z } from "zod";

import { config } from "@/lib/config";
import type { Model } from "@/lib/connection";
import {
  chatSettingsSchema,
  jsonCodec,
  type ReasoningLevel,
  salvage,
  type SettingKey,
  settingsSchema,
} from "@/lib/schemas";
import { createStore, useStoreValue } from "@/lib/store";

// Settings are resolved from these layers, later ones take precedence:
// built-in, deployment (`defaults` in config.json), user (this browser), chat (stored with each chat),
// and finally the deployment's locked keys, which the UI hides.

// the model is unset until the user or the deployment chooses one
export type Settings = Omit<z.infer<typeof settingsSchema>, "model"> & { model?: string };
// settings once the model has been resolved against the models the server offers
export type ResolvedSettings = Settings & Omit<Model, "id"> & { model: string };
export type ChatSettings = z.infer<typeof chatSettingsSchema>;

const builtinSettings: Settings = {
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
};
const base: Settings = { ...builtinSettings, ...config.defaults };

export const lockedSettings: ReadonlySet<SettingKey> = new Set(
  settingsSchema.keyof().options.filter((key) => config.locked[key] !== undefined),
);

/** Puts a layer on top of the settings below it, except for the locked keys. */
function withLayer(below: Settings, layer: Partial<Settings>): Settings {
  return { ...below, ...layer, ...config.locked };
}

// Only the user's changes are stored, so later deployment or built-in changes still apply.
const storageKey = "bearchat:settings";
const userSchema = settingsSchema.partial();
// kept as written, so that another version can still read the values that this one cannot
const storedUserLayer = jsonCodec(z.record(z.string(), z.unknown()));

function readUserLayer(): Record<string, unknown> {
  const value = localStorage.getItem(storageKey);
  return (value === null ? undefined : storedUserLayer.safeParse(value).data) ?? {};
}

let userLayer = readUserLayer();
const resolveUserSettings = () => withLayer(base, salvage(userSchema, userLayer));
const userSettings = createStore(resolveUserSettings());

function publish() {
  userSettings.set(resolveUserSettings());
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
  return withServedModel(withLayer(user, chat), models);
}

/** The current settings of a chat outside of React, such as for a reply that runs in the background. */
export function currentChatSettings(chat: ChatSettings, models: Model[]): ResolvedSettings {
  return withServedModel(withLayer(userSettings.get(), chat), models);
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
