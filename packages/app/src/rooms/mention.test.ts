import { describe, expect, it } from "vitest";
import { findMentionQuery, insertMention, splitMentionSegments } from "./mention";

describe("room mentions", () => {
  it("finds the active @ query at the cursor", () => {
    expect(findMentionQuery("hello @im", 9)).toEqual({ start: 6, query: "im" });
    expect(findMentionQuery("hello", 5)).toBeNull();
  });

  it("inserts a handle over the active query", () => {
    expect(insertMention("ping @im", 8, "impl")).toEqual({ text: "ping @impl ", cursor: 11 });
  });

  it("splits mention tokens for highlighting", () => {
    expect(splitMentionSegments("ask @impl and @all")).toEqual([
      { kind: "text", value: "ask ", start: 0 },
      { kind: "mention", value: "@impl", start: 4 },
      { kind: "text", value: " and ", start: 9 },
      { kind: "mention", value: "@all", start: 14 },
    ]);
  });
});
