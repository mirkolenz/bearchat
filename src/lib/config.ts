import type { z } from "zod";

import { configSchema } from "@/lib/schemas";
import { errorMessage } from "@/lib/utils";

type Config = z.infer<typeof configSchema>;

/** Loads the optional config.json next to index.html, see the README for its options. */
async function loadConfig(): Promise<Config> {
  // Accepting only JSON keeps the dev server from answering with index.html.
  const response = await fetch("config.json", {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });

  // translations are loaded on failure only, so that the request does not wait for them
  if (!response.ok && response.status !== 404) {
    const { t } = await import("@/i18n");
    throw new Error(t(($) => $.errors.configLoad, { status: response.status }));
  }

  const result = configSchema.safeParse(response.ok ? await response.json() : {});

  if (!result.success) {
    const { t } = await import("@/i18n");
    throw new Error(t(($) => $.errors.configInvalid, { details: errorMessage(result.error) }));
  }

  return result.data;
}

export const config = await loadConfig();
