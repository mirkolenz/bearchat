import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { type DiagramPlugin, Streamdown } from "streamdown";
import "katex/dist/katex.min.css";
import "streamdown/styles.css";

import type { MarkdownProps } from "@/components/markdown";
import { translations } from "@/i18n";
import { lazy } from "@/lib/utils";

// Mermaid is the largest part of the renderer, so it is only loaded once a diagram is shown.
const loadMermaid = lazy(
  async (): Promise<DiagramPlugin> => (await import("@streamdown/mermaid")).mermaid,
);
/** Drops the links of a diagram, which would open without the confirmation that other links of a reply ask for. */
function withoutLinks(svg: string): string {
  const { body } = new DOMParser().parseFromString(svg, "text/html");

  // HTML labels may also hold the areas of image maps
  for (const link of body.querySelectorAll("a, area")) {
    link.removeAttribute("href");
    link.removeAttribute("xlink:href");
  }

  return body.innerHTML;
}

const mermaid: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid: (config) => ({
    initialize: (options) => {
      config = options;
    },
    render: async (id, source) => {
      const { svg } = await (await loadMermaid()).getMermaid(config).render(id, source);

      return { svg: withoutLinks(svg) };
    },
  }),
};

const plugins = { cjk, code, math, mermaid };

// a render function rather than a component, so that the loader can call it once it is loaded
export function renderMarkdown({ children, streaming }: MarkdownProps) {
  return (
    <Streamdown
      plugins={plugins}
      translations={translations.markdown}
      isAnimating={streaming}
      animated
    >
      {children}
    </Streamdown>
  );
}
