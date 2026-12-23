import { describe, expect, it } from "vitest";
import {
  findMentionQuery,
  insertMention,
  maskRoomIgnoredMentionRegions,
  normalizeRoomHandleKey,
  splitMentionSegments,
} from "./mention";

describe("room mentions", () => {
  it("finds the active @ query at the cursor", () => {
    expect(findMentionQuery("hello @im", 9)).toEqual({ start: 6, query: "im" });
    expect(findMentionQuery("hello", 5)).toBeNull();
  });

  it("inserts a handle over the active query", () => {
    expect(insertMention("ping @im", 8, "impl")).toEqual({ text: "ping @impl ", cursor: 11 });
  });

  it("splits mention tokens for highlighting", () => {
    expect(splitMentionSegments("ask @impl and @all", { handles: ["impl", "all"] })).toEqual([
      { kind: "text", value: "ask ", start: 0 },
      { kind: "mention", value: "@impl", start: 4 },
      { kind: "text", value: " and ", start: 9 },
      { kind: "mention", value: "@all", start: 14 },
    ]);
  });

  it("matches the server handle charset, boundaries, and Unicode composition", () => {
    const composed = "e\u0301";
    expect(normalizeRoomHandleKey(composed)).toBe("é");
    expect(findMentionQuery(`hello @${composed}`, `hello @${composed}`.length)).toEqual({
      start: 6,
      query: composed,
    });
    expect(findMentionQuery("mail a@impl", 11)).toBeNull();
    expect(findMentionQuery("(@impl", 6)).toEqual({ start: 1, query: "impl" });
    expect(findMentionQuery("\\@impl", 6)).toEqual({ start: 1, query: "impl" });
    expect(findMentionQuery("`@impl`", 4)).toBeNull();
    expect(findMentionQuery('"@impl"', 4)).toBeNull();
  });

  it("only highlights recognized handles and ignores masked regions", () => {
    const text = [
      "@impl outside",
      "`@impl` inline",
      "```ts",
      "@impl fenced",
      "```",
      "> @impl blockquote",
      '"@impl" quoted',
      "'@impl' single quoted",
      "alice@impl.example.com",
      "@unknown",
    ].join("\n");
    const segments = splitMentionSegments(text, {
      handles: ["impl", "实现工程师", "all"],
    });
    expect(segments.filter((segment) => segment.kind === "mention")).toEqual([
      { kind: "mention", value: "@impl", start: 0 },
    ]);
  });

  it("handles curly quotes and long unmatched quote runs linearly", () => {
    expect(findMentionQuery("“@impl”", 6)).toBeNull();
    expect(
      splitMentionSegments("“a “@impl” c “@实现工程师”", {
        handles: ["impl", "实现工程师"],
      }).filter((segment) => segment.kind === "mention"),
    ).toEqual([]);
    const input = `${"“".repeat(200_000)} @impl`;
    const started = performance.now();
    const masked = maskRoomIgnoredMentionRegions(input);
    expect(masked.endsWith(" @impl")).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("replaces the active query and returns the caret after the inserted handle", () => {
    expect(insertMention("ping @im", 8, "impl")).toEqual({
      text: "ping @impl ",
      cursor: 11,
    });
    expect(insertMention("hello", 5, "impl")).toEqual({
      text: "hello @impl ",
      cursor: 12,
    });
  });
});
