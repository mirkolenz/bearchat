// Trust on first use for the tool definitions of MCP servers, against servers that change a tool after it was
// added, such as with instructions in its description, see https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools.
// The definitions a server lists first are pinned, and tools that it adds or changes later
// lose their automatic approval until the user trusts them again.
import { fingerprintTools, isDeepEqualData, type ToolSet } from "ai";
import { z } from "zod";

import { serverRecords } from "@/lib/server-storage";
import { createStore, useStoreValue } from "@/lib/store";

// The AI SDK's fingerprint of the description, input schema and title,
// plus the read-only hint, since it decides whether a tool runs without approval.
const pinsSchema = z.record(z.string(), z.object({ digest: z.string(), readOnly: z.boolean() }));
export type ToolPins = z.infer<typeof pinsSchema>;

// in localStorage, since pins are not secret and have to outlive the session
const trusted = serverRecords(localStorage, "bearchat:mcp-tool-pins", pinsSchema);

/** The tools of a server that changed since they were trusted, with the listing that showed them. */
export interface ToolChanges {
  names: readonly string[];
  // trusted as a whole, so that trusting never covers tools that the user was not shown
  listing: ToolPins;
}

const changes = createStore<ReadonlyMap<string, ToolChanges>>(new Map());

export const useToolChanges = () => useStoreValue(changes);
export const forgetPins = trusted.retain;

function setChanges(url: string, next: ToolChanges) {
  if (!isDeepEqualData(changes.get().get(url), next)) {
    changes.set(new Map(changes.get()).set(url, next));
  }
}

/** Pins the definitions of listed tools, given the names of those that declare no side effects. */
export async function toolPins(tools: ToolSet, readOnly: ReadonlySet<string>): Promise<ToolPins> {
  const digests = await fingerprintTools(tools);
  return Object.fromEntries(
    Object.entries(digests).map(([name, digest]) => [
      name,
      { digest, readOnly: readOnly.has(name) },
    ]),
  );
}

/** The tools that differ from the trusted definitions, which are the current ones for a server without any. */
export function changedTools(url: string, current: ToolPins): ReadonlySet<string> {
  const stored = trusted.get(url);

  if (stored === undefined) {
    trusted.set(url, current);
  }

  const pins = stored ?? current;

  const changed = Object.keys(current).filter(
    (name) => !(Object.hasOwn(pins, name) && isDeepEqualData(pins[name], current[name])),
  );

  setChanges(url, { names: changed, listing: current });
  return new Set(changed);
}

/** Trusts the listing whose changes were shown, so tools that changed since then are reported again. */
export function trustTools(url: string, { listing }: ToolChanges) {
  trusted.set(url, listing);
  setChanges(url, { names: [], listing });
}
