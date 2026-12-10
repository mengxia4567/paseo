import { describe, expect, it } from "vitest";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { collapseTurns, type CollapseTurnsInput } from "./model";
import { getChatAppearanceActivity } from "./chat-appearance";

const at = new Date("2026-01-01T00:00:00.000Z");

function user(id: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at };
}

function reply(id: string): StreamItem {
  return { kind: "assistant_message", id, text: id, timestamp: at };
}

function pluginReply(sourceId: string, part = "0"): StreamItem {
  return {
    kind: "plugin",
    id: `math/${sourceId}/${part}`,
    source: reply(sourceId),
    timestamp: at,
    pluginId: "math",
    pluginItemId: `${sourceId}/${part}`,
    itemKind: "formula",
    version: 1,
    data: { text: "$$x^2$$" },
  };
}

function thought(id: string): StreamItem {
  return { kind: "thought", id, text: id, timestamp: at, status: "ready" };
}

function shell(id: string): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "Bash",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "ls" },
      },
    },
  };
}

function tool(
  id: string,
  name: string,
  detail: ToolCallDetail,
  status: "running" | "completed" | "failed" | "canceled" = "completed",
): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name,
        status,
        error: status === "failed" ? { message: "failed" } : null,
        detail,
      },
    },
  };
}

function collapse(tail: StreamItem[], options: Partial<CollapseTurnsInput> = {}) {
  return collapseTurns({
    tail,
    isLatestTurnOpen: false,
    expandedHostIds: new Set(),
    getGroupedCalls: () => undefined,
    previousSummaryRowsByHostId: new Map(),
    ...options,
  });
}

const ids = (items: StreamItem[]) => items.map((item) => item.id);

describe("collapseTurns", () => {
  it("keeps every card of the final reply outside the folded turn", () => {
    const items = [
      user("prompt"),
      reply("acknowledgment"),
      shell("call"),
      pluginReply("final", "left"),
      pluginReply("final", "right"),
    ];
    const result = collapse(items);
    expect(ids(result.tail)).toEqual([
      "prompt",
      "turn-summary:prompt",
      "math/final/left",
      "math/final/right",
    ]);
    expect(result.hostIdByFoldedMessageId.get("acknowledgment")).toBe("prompt");
    expect(result.hostIdByFoldedMessageId.has("final")).toBe(false);
    const expanded = collapse(items, { expandedHostIds: new Set(["prompt"]) });
    expect(ids(expanded.tail)).toEqual([
      "prompt",
      "turn-summary:prompt",
      "acknowledgment",
      "call",
      "math/final/left",
      "math/final/right",
    ]);
    expect([...expanded.nestedItemIds]).toEqual(["acknowledgment", "call"]);
  });

  it("folds intermediate plugin replies even without tool calls", () => {
    const result = collapse([user("prompt"), pluginReply("intermediate"), pluginReply("final")]);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:prompt", "math/final/0"]);
    expect(result.hostIdByFoldedMessageId.get("intermediate")).toBe("prompt");
  });

  it.each([undefined, thought("card"), shell("card")])(
    "does not treat a plugin row replacing %o as a reply",
    (source) => {
      const card = { ...pluginReply("card"), source };
      const items = [user("prompt"), shell("call"), card];
      expect(collapse(items).tail).toEqual(items);
      expect(collapse(items).summaryRowsByHostId.size).toBe(0);
    },
  );

  it("keeps a plugin-rendered reply and its work unfolded while the turn is open", () => {
    const items = [user("prompt"), shell("call"), pluginReply("final")];
    expect(collapse(items, { isLatestTurnOpen: true }).tail).toEqual(items);
  });

  // A mounted row renders again only when its item changes, so a turn whose work and open state
  // are unchanged keeps its summary row object across folds of the same history.
  it("keeps a summary row until its turn's work or open state changes", () => {
    const first = collapse([user("u1"), shell("c1"), reply("r1"), user("u2"), shell("c2")], {
      isLatestTurnOpen: true,
    });
    const closed = collapse(
      [user("u1"), shell("c1"), reply("r1"), user("u2"), shell("c2"), reply("r2")],
      { previousSummaryRowsByHostId: first.summaryRowsByHostId },
    );
    expect(closed.summaryRowsByHostId.get("u1")).toBe(first.summaryRowsByHostId.get("u1"));
    const moreWork = collapse(
      [user("u1"), shell("c1"), reply("r1"), user("u2"), shell("c2"), shell("c3"), reply("r2")],
      { previousSummaryRowsByHostId: closed.summaryRowsByHostId },
    );
    expect(moreWork.summaryRowsByHostId.get("u1")).toBe(closed.summaryRowsByHostId.get("u1"));
    expect(moreWork.summaryRowsByHostId.get("u2")).not.toBe(closed.summaryRowsByHostId.get("u2"));
    const opened = collapse(moreWork.tail, {
      previousSummaryRowsByHostId: moreWork.summaryRowsByHostId,
      expandedHostIds: new Set(["u1"]),
    });
    expect(opened.summaryRowsByHostId.get("u1")).not.toBe(moreWork.summaryRowsByHostId.get("u1"));
  });
  it("stands at its host's timeline position, taking a new row when that position lands", () => {
    const live = collapse([user("u1"), shell("c1"), reply("r1")]);
    expect(live.summaryRowsByHostId.get("u1")).not.toHaveProperty("timelineCursor");
    const cursor = { epoch: "epoch-1", seq: 7, anchorSeq: 7 };
    const placed = [{ ...user("u1"), timelineCursor: cursor }, shell("c1"), reply("r1")];
    const canonical = collapse(placed, { previousSummaryRowsByHostId: live.summaryRowsByHostId });
    expect(canonical.summaryRowsByHostId.get("u1")).not.toBe(live.summaryRowsByHostId.get("u1"));
    expect(canonical.summaryRowsByHostId.get("u1")?.timelineCursor).toEqual(cursor);
    const again = collapse(placed, { previousSummaryRowsByHostId: canonical.summaryRowsByHostId });
    expect(again.summaryRowsByHostId.get("u1")).toBe(canonical.summaryRowsByHostId.get("u1"));
  });
  it("maps hidden rows to their turn's host only while the turn is closed", () => {
    const result = collapse([user("u1"), shell("c1"), reply("final")]);
    expect(result.hostIdByHiddenRowId.get("c1")).toBe("u1");
    const expanded = collapse([user("u1"), shell("c1"), reply("final")], {
      expandedHostIds: new Set(["u1"]),
    });
    expect(expanded.hostIdByHiddenRowId.size).toBe(0);
  });
  it("keeps lifecycle events and compaction recognizable beside a semantic action summary", () => {
    const create = shell("create");
    if (create.payload.source !== "agent") throw new Error("Expected agent tool");
    create.payload.data.name = "mcp__paseo__create_agent";
    create.payload.data.detail = { type: "unknown", input: { title: "Side fix" }, output: null };
    const finished = shell("finished");
    if (finished.payload.source !== "agent") throw new Error("Expected agent tool");
    finished.payload.data.name = "agent_finished";
    finished.payload.data.detail = {
      type: "plain_text",
      label: "PR helper",
      text: "Finished",
      icon: "bot",
    };
    const items: StreamItem[] = [
      user("u1"),
      create,
      finished,
      {
        kind: "compaction",
        id: "compaction",
        timestamp: at,
        status: "completed",
      } satisfies StreamItem,
      shell("bash"),
      reply("done"),
    ].map((item) => Object.assign(item, { turnId: "same-run" }));
    const result = collapse(items);
    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "finished", "compaction", "done"]);
    expect(result.summaryRowsByHostId.get("u1")?.tools).toMatchObject({
      commandCount: 1,
      otherToolCount: 0,
      paseoActions: { "Created agent": 1 },
    });
  });

  it("folds a finished turn's work into a summary row under its user message and keeps the reply", () => {
    const result = collapse([
      user("u1"),
      thought("t1"),
      reply("early"),
      shell("c1"),
      shell("c2"),
      reply("final"),
    ]);

    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "final"]);
    expect(result.tail[1]).toEqual({
      kind: "turn_summary",
      id: "turn-summary:u1",
      hostId: "u1",
      timestamp: at,
      expanded: false,
      tools: expect.objectContaining({ commandCount: 2 }),
    });
    expect(result.summaryRowsByHostId.get("u1")).toBe(result.tail[1]);
    expect(result.hostIdByFoldedMessageId.get("early")).toBe("u1");
  });

  it("shows an expanded turn's work as nested rows between the prompt and the reply", () => {
    const result = collapse([user("u1"), thought("t1"), shell("c1"), reply("final")], {
      expandedHostIds: new Set(["u1"]),
    });

    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "t1", "c1", "final"]);
    expect([...result.nestedItemIds]).toEqual(["t1", "c1"]);
    expect(result.summaryRowsByHostId.get("u1")?.expanded).toBe(true);
  });

  it("leaves the latest turn alone while it is still producing output", () => {
    const tail = [user("u1"), shell("c1"), reply("r1"), user("u2"), shell("c2"), reply("r2")];

    const result = collapse(tail, { isLatestTurnOpen: true });

    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "r1", "u2", "c2", "r2"]);
    expect([...result.summaryRowsByHostId.keys()]).toEqual(["u1"]);
  });

  it("keeps rows after the reply, and turns with no work before the reply, as they are", () => {
    const result = collapse([
      user("u1"),
      shell("c1"),
      reply("r1"),
      shell("after"),
      user("u2"),
      reply("r2"),
    ]);

    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "r1", "after", "u2", "r2"]);
    expect([...result.summaryRowsByHostId.keys()]).toEqual(["u1"]);
  });

  it("does not fold a turn that only thought before its reply", () => {
    const tail = [user("u1"), thought("t1"), reply("r1")];

    const result = collapse(tail);

    expect(result.tail).toBe(tail);
    expect(result.summaryRowsByHostId.size).toBe(0);
  });

  it("does not fold a turn without a reply or whose prompt is above the loaded history", () => {
    const tail = [shell("c0"), reply("r0"), user("u1"), shell("c1")];

    const result = collapse(tail);

    expect(result.tail).toBe(tail);
    expect(result.summaryRowsByHostId.size).toBe(0);
  });

  it("keeps a completed response folded when a promptless canonical turn starts", () => {
    const first = [user("u1"), shell("c1"), reply("r1")].map((item) =>
      Object.assign(item, { turnId: "first" }),
    );
    const next = { ...shell("heartbeat"), turnId: "second" };
    const result = collapse([...first, next], { isLatestTurnOpen: true });
    expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "r1", "heartbeat"]);
    expect(result.tail[1]).toMatchObject({ kind: "turn_summary", turnId: "first" });
  });

  it("keeps mid-turn messages visible when work is folded", () => {
    const tail = [user("prompt"), shell("work"), user("steer"), shell("more"), reply("done")];
    for (const item of tail) item.turnId = "same-turn";
    const result = collapse(tail);
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:prompt", "steer", "done"]);
    expect(result.hostIdByFoldedMessageId.has("steer")).toBe(false);
  });

  it("reveals every raw call inside an expanded turn", () => {
    const calls = [shell("one"), shell("two")];
    const result = collapse([user("prompt"), calls[0]!, reply("done")], {
      expandedHostIds: new Set(["prompt"]),
      getGroupedCalls: (id) => (id === "one" ? calls : undefined),
    });
    expect(ids(result.tail)).toEqual(["prompt", "turn-summary:prompt", "one", "two", "done"]);
    expect([...result.nestedItemIds]).toEqual(["one", "two"]);
  });

  it("counts every call a tool-call group row stands for", () => {
    const group = [shell("c1"), shell("c2"), shell("c3")];
    const result = collapse([user("u1"), group[0]!, reply("final")], {
      getGroupedCalls: (itemId) => (itemId === "c1" ? group : undefined),
    });

    expect(result.summaryRowsByHostId.get("u1")?.tools).toMatchObject({ commandCount: 3 });
  });

  describe("chat appearance", () => {
    it("counts original work by category and separates edit from write", () => {
      const items = [
        user("u1"),
        thought("t1"),
        tool("r1", "Read", { type: "read", filePath: "a.ts", content: "const a = 1;" }),
        tool("r2", "Read", { type: "read", filePath: "a.ts", content: "const a = 1;" }),
        tool("s1", "grep", { type: "search", query: "parse", filePaths: ["a.ts"] }),
        tool("e1", "Edit", { type: "edit", filePath: "a.ts", unifiedDiff: "+const b = 2;" }),
        tool("w1", "Write", { type: "write", filePath: "b.ts", content: "export {};" }),
        tool("c1", "Bash", { type: "shell", command: "npm test", output: "ok" }),
        tool("o1", "Task", { type: "plain_text", text: "done" }),
        reply("final"),
      ];
      const result = collapse(items, { chatAppearance: true });

      expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "final"]);
      expect(result.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toEqual({
        thought: 1,
        read: 2,
        search: 1,
        edit: 1,
        write: 1,
        command: 1,
        other: 1,
      });
    });

    it("folds a thought-only turn and keeps the final reply required", () => {
      const folded = collapse([user("u1"), thought("t1"), reply("r1")], {
        chatAppearance: true,
      });
      expect(ids(folded.tail)).toEqual(["u1", "turn-summary:u1", "r1"]);
      expect(folded.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toMatchObject({
        thought: 1,
      });

      const unanswered = collapse([user("u1"), thought("t1")], { chatAppearance: true });
      expect(ids(unanswered.tail)).toEqual(["u1", "t1"]);
      expect(unanswered.summaryRowsByHostId.size).toBe(0);
    });

    it("keeps failed work native and outside the summary while counting only completed work", () => {
      const items = [
        user("u1"),
        tool("r1", "Read", { type: "read", filePath: "a.ts", content: "a" }),
        tool("f1", "Bash", { type: "shell", command: "npm test", output: "failed" }, "failed"),
        reply("final"),
      ];
      const result = collapse(items, { chatAppearance: true });

      expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "f1", "final"]);
      expect(result.tail[2]).toBe(items[2]);
      expect(result.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toMatchObject({
        read: 1,
        command: 0,
      });
      expect(result.nestedItemIds.has("f1")).toBe(false);
      expect(result.hostIdByHiddenRowId.has("f1")).toBe(false);
    });

    it("keeps notifications native, visible and excluded from the counts", () => {
      const notification: StreamItem = {
        kind: "notification",
        sourceType: "notification",
        id: "notice",
        timestamp: at,
        level: "warning",
        message: "Command blocked",
      };
      const items = [
        user("u1"),
        notification,
        tool("c1", "Bash", { type: "shell", command: "npm test", output: "ok" }),
        reply("final"),
      ];
      const result = collapse(items, { chatAppearance: true });

      expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "notice", "final"]);
      expect(result.tail[2]).toBe(notification);
      expect(result.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toMatchObject({
        command: 1,
      });
    });

    it("opens a completed grouped run into its original calls in timeline order", () => {
      const calls = [
        tool("read", "Read", { type: "read", filePath: "a.ts", content: "a" }),
        tool("edit", "Edit", { type: "edit", filePath: "a.ts", newString: "b" }),
        tool("failed", "Bash", { type: "shell", command: "npm test", output: "no" }, "failed"),
      ];
      const tail: StreamItem[] = [user("u1"), { ...calls[0]!, id: "group" }, reply("final")];
      const getGroupedCalls = (id: string) => (id === "group" ? calls : undefined);
      const closed = collapse(tail, { chatAppearance: true, getGroupedCalls });

      expect(ids(closed.tail)).toEqual(["u1", "turn-summary:u1", "failed", "final"]);
      expect(closed.replacedGroupHostIds.has("group")).toBe(true);
      expect(closed.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toMatchObject({
        read: 1,
        edit: 1,
        command: 0,
      });

      const opened = collapse(tail, {
        chatAppearance: true,
        getGroupedCalls,
        expandedHostIds: new Set(["u1"]),
      });
      expect(ids(opened.tail)).toEqual([
        "u1",
        "turn-summary:u1",
        "read",
        "edit",
        "failed",
        "final",
      ]);
      expect(opened.replacedGroupHostIds.has("group")).toBe(true);
      expect(opened.nestedItemIds.has("read")).toBe(true);
      expect(opened.nestedItemIds.has("edit")).toBe(true);
      expect(opened.nestedItemIds.has("failed")).toBe(false);
    });

    it("does not add counts or change the fold when chat appearance is off", () => {
      const items = [user("u1"), shell("c1"), reply("final")];
      const result = collapse(items);
      expect(result.summaryRowsByHostId.get("u1")).not.toHaveProperty("chatAppearanceCounts");
    });

    it("counts one source once even when plugins render it as several cards", () => {
      const source = tool("read", "Read", {
        type: "read",
        filePath: "a.ts",
        content: "source",
      });
      const card = (part: string): StreamItem => ({
        kind: "plugin",
        id: `plugin/${part}`,
        source,
        timestamp: at,
        pluginId: "p",
        pluginItemId: part,
        itemKind: "card",
        version: 1,
        data: {},
      });
      const result = collapse([user("u1"), card("a"), card("b"), reply("final")], {
        chatAppearance: true,
      });

      expect(result.summaryRowsByHostId.get("u1")?.chatAppearanceCounts).toMatchObject({
        read: 1,
      });
      expect(ids(result.tail)).toEqual(["u1", "turn-summary:u1", "final"]);
    });

    it("reuses an unchanged summary row across folds", () => {
      const items = [user("u1"), shell("c1"), reply("final")];
      const first = collapse(items, { chatAppearance: true });
      const again = collapse(items, {
        chatAppearance: true,
        previousSummaryRowsByHostId: first.summaryRowsByHostId,
      });
      expect(again.summaryRowsByHostId.get("u1")).toBe(first.summaryRowsByHostId.get("u1"));
    });

    it("describes an eligible original card and refuses native-only rows", () => {
      expect(
        getChatAppearanceActivity(
          tool("read", "Read", { type: "read", filePath: "src/a.ts", content: "source" }),
        ),
      ).toEqual({ category: "read", title: "src/a.ts", detail: "source" });
      expect(
        getChatAppearanceActivity(
          tool("edit", "Edit", { type: "edit", filePath: "src/a.ts", unifiedDiff: "+line" }),
        ),
      ).toEqual({ category: "edit", title: "src/a.ts", detail: "+line" });
      expect(
        getChatAppearanceActivity(
          tool("cmd", "Bash", { type: "shell", command: "npm test", output: "ok" }),
        ),
      ).toEqual({ category: "command", title: "npm test", detail: "ok" });
      expect(getChatAppearanceActivity(thought("plan"))).toEqual({
        category: "thought",
        title: "",
        detail: "plan",
      });
      expect(
        getChatAppearanceActivity(
          tool("failed", "Bash", { type: "shell", command: "x" }, "failed"),
        ),
      ).toBeNull();
      expect(
        getChatAppearanceActivity(tool("plan", "ExitPlanMode", { type: "plan", text: "Do it" })),
      ).toBeNull();
      expect(
        getChatAppearanceActivity({
          kind: "notification",
          sourceType: "notification",
          id: "notice",
          timestamp: at,
          level: "info",
          message: "hi",
        }),
      ).toBeNull();
      expect(
        getChatAppearanceActivity({
          kind: "plugin",
          id: "plugin",
          timestamp: at,
          pluginId: "p",
          pluginItemId: "p/0",
          itemKind: "card",
          version: 1,
          data: {},
        }),
      ).toBeNull();
    });
  });
});
