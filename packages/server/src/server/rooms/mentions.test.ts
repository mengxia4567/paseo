import { describe, expect, test } from "vitest";
import { parseRoomMentions } from "./mentions.js";

const members = [
  { agentId: "agent-impl", handle: "impl" },
  { agentId: "agent-cn", handle: "实现工程师" },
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
});
