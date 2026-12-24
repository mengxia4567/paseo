import { fromMarkdown } from "mdast-util-from-markdown";
import type { Definition, RootContent } from "mdast";

export type PreviewSegmentKind = "markdown" | "mermaid" | "html";

export interface PreviewSegment {
  kind: PreviewSegmentKind;
  id: string;
  source: string;
}

const HTML_LANGS = new Set(["html", "htm", "html-preview"]);

function fenceKind(lang: string | null | undefined): PreviewSegmentKind | null {
  const normalized = lang?.toLowerCase();
  if (normalized === "mermaid") return "mermaid";
  if (normalized && HTML_LANGS.has(normalized)) return "html";
  return null;
}

/** Native enriched-markdown has no fenced-block override. Diagrams and HTML previews leave its engine. */
export function splitPreviewFences(markdown: string): PreviewSegment[] {
  if (!/mermaid|html/i.test(markdown)) return [{ kind: "markdown", id: "0", source: markdown }];
  const segments: PreviewSegment[] = [];
  const definitions = new Map<string, Definition>();
  let cursor = 0;
  function visit(node: RootContent): void {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    const kind = node.type === "code" ? fenceKind(node.lang) : null;
    if (kind && node.type === "code" && node.position) {
      const start = node.position.start.offset!;
      const end = node.position.end.offset!;
      if (start > cursor)
        segments.push({
          kind: "markdown",
          id: String(segments.length),
          source: markdown.slice(cursor, start),
        });
      segments.push({ kind, id: String(segments.length), source: node.value });
      cursor = end;
    } else if ("children" in node) node.children.forEach(visit);
  }
  const tree = fromMarkdown(markdown);
  tree.children.forEach(visit);
  if (cursor < markdown.length || segments.length === 0)
    segments.push({
      kind: "markdown",
      id: String(segments.length),
      source: markdown.slice(cursor),
    });
  if (segments.some((segment) => segment.kind !== "markdown")) {
    const referenceSource = [...definitions.values()]
      .map((node) => {
        const label = node.identifier.replace(/[\\[\]]/g, "\\$&");
        const url = node.url.replace(/[\\<>]/g, "\\$&");
        const title = node.title ? ` "${node.title.replace(/[\\"]/g, "\\$&")}"` : "";
        return `[${label}]: <${url}>${title}`;
      })
      .join("\n");
    if (referenceSource)
      for (const segment of segments) {
        if (segment.kind === "markdown") segment.source = `${referenceSource}\n\n${segment.source}`;
      }
  }
  return segments;
}

export function isHtmlPreviewLanguage(language: string | null | undefined): boolean {
  return Boolean(language && HTML_LANGS.has(language.toLowerCase()));
}
