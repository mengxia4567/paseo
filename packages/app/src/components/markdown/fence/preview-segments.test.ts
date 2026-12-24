import { describe, expect, it } from "vitest";
import { splitPreviewFences } from "./preview-segments";

describe("splitPreviewFences", () => {
  it("extracts Mermaid and HTML fences for the native hosts", () => {
    const source =
      "Before.\n\n```mermaid\ngraph TD\nA-->B\n```\n\n```html\n<h1>Plan</h1>\n```\n\nAfter.";
    expect(splitPreviewFences(source)).toEqual([
      { kind: "markdown", id: "0", source: "Before.\n\n" },
      { kind: "mermaid", id: "1", source: "graph TD\nA-->B" },
      { kind: "markdown", id: "2", source: "\n\n" },
      { kind: "html", id: "3", source: "<h1>Plan</h1>" },
      { kind: "markdown", id: "4", source: "\n\nAfter." },
    ]);
  });

  it("leaves ordinary HTML mentions inside Markdown", () => {
    expect(splitPreviewFences("Open `index.html` next.")).toEqual([
      { kind: "markdown", id: "0", source: "Open `index.html` next." },
    ]);
  });
});
