import { z } from "zod";

import { t } from "@/i18n";
import { config } from "@/lib/config";
import { jsonCodec, reasoningLevels } from "@/lib/schemas";
import { removeKeys } from "@/lib/storage-keys";
import { errorMessage } from "@/lib/utils";

const connectionSchema = z.object({ baseURL: z.string(), apiKey: z.string().optional() });
// vLLM reports max_model_len and OpenRouter context_length, other servers neither
const modelsSchema = z.object({
  data: z.array(
    z
      .object({
        id: z.string(),
        max_model_len: z.number().optional(),
        context_length: z.number().optional(),
      })
      .transform((model) => ({
        id: model.id,
        contextLength: model.max_model_len ?? model.context_length,
        // the levels its chat template accepts, all unless the deployment limits them
        // own keys only, so that model ids such as constructor cannot hit the prototype
        reasoningLevels: Object.hasOwn(config.reasoningLevels, model.id)
          ? config.reasoningLevels[model.id]
          : reasoningLevels,
      })),
  ),
});

export type Connection = z.infer<typeof connectionSchema>;
export type Model = z.infer<typeof modelsSchema>["data"][number];

export interface Session {
  connection: Connection;
  models: Model[];
}

// In token mode, the token lives in sessionStorage only and is bound to the server it was entered for.
const credentialsKey = "bearchat:credentials";
// The server URL is not secret and is remembered across sessions for convenience.
const baseURLKey = "bearchat:baseURL";
// Endpoints of the reverse proxy that manages the HttpOnly session cookie.
const loginPath = "auth/login";
const logoutPath = "auth/logout";

const connectionCodec = jsonCodec(connectionSchema);

class UnauthorizedError extends Error {
  override message = t(($) => $.errors.tokenRejected);
}

/** Resolves a server URL relative to the page, since the AI SDK requires absolute URLs. */
function parseBaseURL(value: string): string {
  const url = new URL(value.trim(), document.baseURI);

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(t(($) => $.errors.urlProtocol));
  }

  // the AI SDK appends endpoint paths to the URL as text, which would end up in these
  if (url.search !== "" || url.hash !== "") {
    throw new Error(t(($) => $.errors.urlQuery));
  }

  // a directory URL, so that endpoints such as `models` resolve below it
  if (!url.pathname.endsWith("/")) {
    url.pathname += "/";
  }

  return url.href;
}

const fixedBaseURL = config.baseURL === undefined ? undefined : parseBaseURL(config.baseURL);

export function rememberedBaseURL(): string {
  return localStorage.getItem(baseURLKey) ?? "";
}

function storedConnection(): Connection | undefined {
  // in cookie mode, only the proxy can read the token
  const value = config.auth === "cookie" ? null : sessionStorage.getItem(credentialsKey);
  const credentials = value === null ? undefined : connectionCodec.safeParse(value).data;

  if (fixedBaseURL === undefined) {
    return credentials;
  }

  // a fixed server is tried without a token since it may not require one
  return credentials?.baseURL === fixedBaseURL ? credentials : { baseURL: fixedBaseURL };
}

/** Whether signing out has an effect, since resuming falls back to a fixed server without a token. */
export function canSignOut(connection: Connection): boolean {
  // in cookie mode, signing out clears the proxy's cookie
  return config.auth === "cookie" || fixedBaseURL === undefined || connection.apiKey !== undefined;
}

/** Fails on redirects instead of following them, which could forward chats to another server than the entered one. */
export const inferenceFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, { ...init, redirect: "manual" });

  if (response.type === "opaqueredirect") {
    throw new Error(t(($) => $.errors.redirected));
  }

  return response;
};

/** Names the possible causes of a failed connection, which browsers do not tell apart. */
const connectionFetch: typeof fetch = async (input, init) => {
  try {
    return await inferenceFetch(input, init);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        t(($) => $.errors.unreachable),
        { cause: error },
      );
    }

    throw error;
  }
};

// also used for the login, since servers such as Caddy redact this header in their logs
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function openSession(connection: Connection): Promise<Session> {
  const response = await connectionFetch(new URL("models", connection.baseURL), {
    headers: connection.apiKey ? bearer(connection.apiKey) : {},
    // bounded, so that a server that never answers cannot stall the startup
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 401 || response.status === 403) {
    throw new UnauthorizedError();
  }

  if (!response.ok) {
    throw new Error(t(($) => $.errors.listModels, { status: response.status }));
  }

  const available = modelsSchema.parse(await response.json()).data;
  const models = config.models
    ? config.models.flatMap((id) => available.filter((model) => model.id === id))
    : available.toSorted((a, b) => a.id.localeCompare(b.id));

  if (models.length === 0) {
    throw new Error(t(($) => $.errors.noModels));
  }

  // a lock must never be ignored, so a locked model that is not served blocks the session
  const locked = config.locked.model;

  if (locked !== undefined && !models.some((model) => model.id === locked)) {
    throw new Error(t(($) => $.errors.lockedModel, { model: locked }));
  }

  return { connection, models };
}

/** Resumes the stored session, without a session if the user has to sign in. */
export async function resumeSession(): Promise<{ session?: Session; error?: string }> {
  const connection = storedConnection();

  try {
    return connection ? { session: await openSession(connection) } : {};
  } catch (error) {
    return error instanceof UnauthorizedError ? {} : { error: errorMessage(error) };
  }
}

/** Validates the token against the server before keeping it. */
export async function signIn(serverURL: string, token: string): Promise<Session> {
  if (config.auth === "cookie" && fixedBaseURL !== undefined) {
    // The proxy validates the token before setting the cookie.
    // The header forces a CORS preflight, which prevents cross-site login requests.
    const response = await connectionFetch(loginPath, { method: "POST", headers: bearer(token) });

    if (response.status === 401) {
      throw new UnauthorizedError();
    }

    if (!response.ok) {
      throw new Error(t(($) => $.errors.signIn, { status: response.status }));
    }

    return openSession({ baseURL: fixedBaseURL });
  }

  const connection = {
    baseURL: fixedBaseURL ?? parseBaseURL(serverURL),
    apiKey: token || undefined,
  };
  const session = await openSession(connection);
  sessionStorage.setItem(credentialsKey, connectionCodec.encode(connection));

  if (fixedBaseURL === undefined) {
    localStorage.setItem(baseURLKey, connection.baseURL);
  }

  return session;
}

export async function signOut(): Promise<void> {
  // the tab's secrets, the token as well as the keys of MCP servers
  removeKeys(sessionStorage);

  if (config.auth === "cookie") {
    const response = await fetch(logoutPath, { method: "POST" });

    if (!response.ok) {
      throw new Error(t(($) => $.errors.signOut, { status: response.status }));
    }
  }
}
