// URI templates (RFC 6570), which MCP resource templates use.
import { parseTemplate } from "url-template";

/** The variable names of a template, in order of appearance. */
export function templateVariables(template: string): string[] {
  const names = new Set<string>();
  // url-template does not expose the variables, so an expansion records the ones it looks up
  const recorder = new Proxy<Record<string, undefined>>(
    {},
    {
      get: (_, name) => {
        names.add(String(name));
      },
    },
  );
  parseTemplate(template).expand(recorder);
  return [...names];
}

/** Fills a template, leaving out variables without a value. */
export function expandTemplate(template: string, values: Record<string, string>): string {
  return parseTemplate(template).expand(values);
}
