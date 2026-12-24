import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { MarkdownRenderer } from "./renderer";

let root: Root;
let container: HTMLDivElement;
const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
});

describe("HTML fences in chat Markdown", () => {
  it("renders a completed html fence in the sandboxed preview", async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>
            <MarkdownRenderer text={"```html\n<h1>Task list</h1>\n```"} />
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
    await expect
      .poll(() => container.querySelector("[data-testid='markdown-html-preview-frame']"))
      .toBeTruthy();
    const frame = container.querySelector("[data-testid='markdown-html-preview-frame']");
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(decodeURIComponent(frame?.getAttribute("src") ?? "")).toContain("Task list");
  });
});
