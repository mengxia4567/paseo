import { describe, expect, test } from "vitest";
import { parseRoomMentions } from "./mentions.js";

const members = [
  { agentId: "agent-impl", handle: "impl" },
  { agentId: "agent-cn", handle: "实现工程师" },
  { agentId: "agent-accent", handle: "café" },
];

describe("room mentions", () => {
  test("recognizes valid member handles plus @all and @human", () => {
    const mentions = parseRoomMentions("请 @实现工程师 和 @IMPL 看一下，@all，@human", members);
    expect([...mentions.memberAgentIds].sort()).toEqual(["agent-cn", "agent-impl"]);
    expect(mentions.all).toBe(true);
    expect(mentions.human).toBe(true);
  });

  test("ignores code, quotes, emails, invalid handles, and reserved system", () => {
    const mentions = parseRoomMentions(
      [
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
        "@system",
      ].join("\n"),
      members,
    );
    expect([...mentions.memberAgentIds]).toEqual(["agent-impl"]);
    expect(mentions.all).toBe(false);
    expect(mentions.human).toBe(false);
  });

  test("does not treat an email-local part as a mention", () => {
    const mentions = parseRoomMentions("mail ops@example.com about @all", members);
    expect([...mentions.memberAgentIds]).toEqual([]);
    expect(mentions.all).toBe(true);
  });

  test("handles Unicode, combining marks, Chinese handles, and mention boundaries", () => {
    expect(parseRoomMentions("@实现工程师，@cafe\u0301 以及 @CAFÉ", members)).toMatchObject({
      all: false,
      human: false,
      explicit: true,
    });
    const mentions = parseRoomMentions("@实现工程师，@cafe\u0301 以及 @CAFÉ", members);
    expect([...mentions.memberAgentIds].sort()).toEqual(["agent-accent", "agent-cn"]);
    expect(parseRoomMentions("前@impl 后 @impl", members).memberAgentIds).toEqual(
      new Set(["agent-impl"]),
    );
  });

  test("keeps code, quotes, blockquotes, and email masking rules", () => {
    const mentions = parseRoomMentions(
      [
        "text @实现工程师",
        "`@impl` and `@café`",
        "~~~",
        "@impl fenced tilde",
        "~~~",
        "````",
        "@impl fenced",
        "```",
        "@impl still fenced",
        "````",
        "> @impl quoted block",
        "   > @café indented block",
        '"@impl" “@café” ‘@实现工程师’',
        "用户@example.com and @impl after email",
      ].join("\n"),
      members,
    );
    expect([...mentions.memberAgentIds].sort()).toEqual(["agent-cn", "agent-impl"]);
  });

  test("records explicit mention tokens even when they resolve to no member", () => {
    expect(parseRoomMentions("@human", members).explicit).toBe(true);
    expect(parseRoomMentions("@unknown", members).explicit).toBe(true);
    expect(parseRoomMentions("`@human` and a@example.com", members).explicit).toBe(false);
    expect(parseRoomMentions("mail a@example.com", members).explicit).toBe(false);
  });

  test("keeps mentions masked in overlapping curly quote spans", () => {
    const parsed = parseRoomMentions("“a “@impl” c “@实现工程师”", members);
    expect([...parsed.memberAgentIds]).toEqual([]);
  });

  test("scans 200KB and 1MB continuous text in linear time", () => {
    const measure = (size: number): number => {
      const input = `${"a1._%+-".repeat(Math.ceil(size / 7)).slice(0, size)} @impl`;
      const started = performance.now();
      const mentions = parseRoomMentions(input, members);
      const elapsed = performance.now() - started;
      expect([...mentions.memberAgentIds]).toEqual(["agent-impl"]);
      return elapsed;
    };

    measure(200_000);
    const elapsed200k = measure(200_000);
    const elapsed1m = measure(1_000_000);
    expect(elapsed1m).toBeLessThan(1_000);
    expect(elapsed1m).toBeLessThan(Math.max(100, elapsed200k * 10));
  });

  test("scans long unmatched curly-quote runs without quadratic fallback", () => {
    const measure = (quote: string, size: number): number => {
      const input = `${quote.repeat(size)} @impl`;
      const started = performance.now();
      const mentions = parseRoomMentions(input, members);
      const elapsed = performance.now() - started;
      expect([...mentions.memberAgentIds]).toEqual(["agent-impl"]);
      return elapsed;
    };

    measure("“", 200_000);
    const doubleElapsed = measure("“", 1_000_000);
    measure("‘", 200_000);
    const singleElapsed = measure("‘", 1_000_000);
    expect(doubleElapsed).toBeLessThan(1_000);
    expect(singleElapsed).toBeLessThan(1_000);
  });
});
