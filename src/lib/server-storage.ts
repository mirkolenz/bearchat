import type { z } from "zod";

import { jsonCodec } from "@/lib/schemas";

/**
 * Records by MCP server URL in web storage, each under its own key, so tabs that update different servers
 * at the same time never overwrite each other. Outdated or invalid records read as missing.
 */
export function serverRecords<T>(storage: Storage, prefix: string, schema: z.ZodType<T>) {
  const record = jsonCodec(schema);
  const key = (url: string) => `${prefix}:${url}`;

  return {
    get: (url: string): T | undefined => record.safeParse(storage.getItem(key(url))).data,
    set: (url: string, value: T | undefined) =>
      value === undefined
        ? storage.removeItem(key(url))
        : storage.setItem(key(url), record.encode(value)),
    /** Drops the records of servers that were removed or moved to another URL. */
    retain: (urls: ReadonlySet<string>) => {
      for (const stored of Object.keys(storage)) {
        if (stored.startsWith(key("")) && !urls.has(stored.slice(key("").length))) {
          storage.removeItem(stored);
        }
      }
    },
  };
}
