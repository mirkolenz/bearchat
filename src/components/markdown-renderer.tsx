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
const mermaid: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid: (config) => ({
    initialize: (options) => {
      config = options;
    },
    render: async (id, source) => (await loadMermaid()).getMermaid(config).render(id, source),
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
