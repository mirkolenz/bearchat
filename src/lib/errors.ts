import { APICallError, RetryError } from "ai";
import { z } from "zod";

import { t } from "@/i18n";
import type { en } from "@/i18n/locales/en";
import { jsonSchema } from "@/lib/schemas";
import { errorMessage } from "@/lib/utils";

/** A failed request, described for people, with its raw details for bug reports. */
const reportSchema = z.object({
  title: z.string(),
  // the server's explanation, undefined if the title says all there is
  message: z.string().optional(),
  details: z.string(),
});
const encodedReportSchema = jsonSchema.pipe(reportSchema);

export type ErrorReport = z.infer<typeof reportSchema>;

/** The error and its causes, outermost first, where retried requests continue with their last error. */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];

  for (let current = error; current !== undefined && !chain.includes(current);) {
    chain.push(current);
    current = RetryError.isInstance(current)
      ? current.lastError
      : current instanceof Error
        ? current.cause
        : undefined;
  }

  return chain;
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}: ${errorMessage(cause)}` : String(cause);
}

type Kind = keyof typeof en.chat.requestErrors;

function kindOf(call: APICallError | undefined, chain: unknown[]): Kind {
  const status = call?.statusCode;

  // fetch fails with a TypeError when the connection fails or breaks, which the AI SDK wraps
  if (call !== undefined && chain.some((cause) => cause instanceof TypeError)) {
    return status === undefined ? "unreachable" : "disconnected";
  }

  if (status === undefined) {
    return "failed";
  }

  if (status === 401 || status === 403) {
    return "unauthorized";
  }

  if (status === 429) {
    return "busy";
  }

  if (status >= 500) {
    return "server";
  }

  return status >= 400 ? "rejected" : "failed";
}

/** Describes a failed request by the structure of the AI SDK's errors, without matching their messages. */
function describeError(error: unknown): ErrorReport {
  const chain = causes(error);
  const call = chain.find((cause) => APICallError.isInstance(cause));
  const kind = kindOf(call, chain);
  const details = chain.map(describeCause);

  if (call !== undefined) {
    details.push(`${call.statusCode ?? "-"} ${call.url}`);

    if (call.responseBody) {
      details.push(call.responseBody);
    }
  }

  return {
    title: t(($) => $.chat.requestErrors[kind]),
    // a broken connection has no explanation beyond its title
    message:
      kind === "unreachable" || kind === "disconnected" ? undefined : errorMessage(call ?? error),
    details: details.join("\n\n"),
  };
}

/** Encodes the report of an error as the error text of a UI message stream, which carries only a string. */
export function encodeError(error: unknown): string {
  return JSON.stringify(describeError(error));
}

/** The report of an error, where the errors of a chat's stream arrive as their encoded text. */
export function errorReport(error: unknown): ErrorReport {
  const encoded = error instanceof Error ? encodedReportSchema.safeParse(error.message) : undefined;
  return encoded?.data ?? describeError(error);
}
