import { describe, expect, it } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  addAgentToSessionGroup,
  arrangeSessionTabs,
  dissolveSessionGroup,
  groupKey,
  isFixedSession,
  matchesSessionGroupQuery,
  missingOrganizedTabs,
  moveSessionItem,
  organizedAgentIds,
  parseSessionOrganization,
  readSessionOrganization,
  reorderPinnedKeys,
  reorderSessionTabBlock,
  removeOrganizedAgents,
  renameSessionGroup,
  sessionKey,
  sessionTabsForBulkClose,
  writeSessionGroup,
} from "./session-organization";

const tab = (id: string): WorkspaceTabDescriptor => ({
  key: id,
  tabId: id,
  kind: "agent",
  target: { kind: "agent", agentId: id },
});

describe("workspace session organization", () => {
  it("collapses a group and keeps fixed order while selecting another member", () => {
    const state = {
      groups: [{ id: "group", name: "Builds", members: ["b", "c"] }],
      pinned: [sessionKey("e"), groupKey("group")],
    };
    const tabs = [tab("a"), tab("b"), tab("c"), tab("e")];
    const arrange = (activeKey: string) =>
      arrangeSessionTabs({ tabs, descriptor: (item) => item, activeKey, state });
    expect(arrange("b").map(({ key, item }) => [key, item.key])).toEqual([
      ["agent:e", "e"],
      ["group:group", "b"],
      ["tab:a", "a"],
    ]);
    expect(arrange("c").map(({ key, item }) => [key, item.key])).toEqual([
      ["agent:e", "e"],
      ["group:group", "c"],
      ["tab:a", "a"],
    ]);
    expect(isFixedSession(state, "c")).toBe(true);
  });

  it("renames, joins, dissolves, and forgets deleted members", () => {
    const state = {
      groups: [{ id: "old", name: "Old", members: ["live", "archived"] }],
      pinned: [groupKey("old"), sessionKey("solo")],
    };
    const renamed = renameSessionGroup(state, "old", "Builds");
    expect(renamed.groups[0]).toEqual({ id: "old", name: "Builds", members: ["live", "archived"] });
    const joined = addAgentToSessionGroup(renamed, "old", "solo");
    expect(joined.groups[0]?.members).toEqual(["live", "archived", "solo"]);
    expect(joined.pinned).toEqual([groupKey("old")]);
    const forgotten = removeOrganizedAgents(joined, ["archived"]);
    expect(forgotten.groups[0]?.members).toEqual(["live", "solo"]);
    expect(dissolveSessionGroup(forgotten, "old")).toEqual({ groups: [], pinned: [] });
  });

  it("moves members between groups and removes stale group pins", () => {
    const state = {
      groups: [{ id: "old", name: "Old", members: ["b"] }],
      pinned: [groupKey("old"), sessionKey("c"), sessionKey("e")],
    };
    const next = writeSessionGroup(state, { id: "new", name: "New", members: ["b", "c", "b"] });
    expect(next.groups).toEqual([{ id: "new", name: "New", members: ["b", "c"] }]);
    expect(moveSessionItem(next.pinned, groupKey("new"), 1)).toEqual([
      sessionKey("e"),
      groupKey("new"),
    ]);
    expect(writeSessionGroup(next, { ...next.groups[0]!, members: [] }).pinned).toEqual([
      sessionKey("e"),
    ]);
  });

  it("keeps closed groups and pins accessible while hiding unavailable members", () => {
    const state = {
      groups: [{ id: "b", name: "Builds", members: ["archived", "c", "d"] }],
      pinned: [sessionKey("e")],
    };
    const available = new Map([
      ["c", {}],
      ["d", {}],
      ["e", {}],
    ]);
    expect(missingOrganizedTabs(state, available, new Set()).map(({ target }) => target)).toEqual([
      tab("c").target,
      tab("e").target,
    ]);
    expect(missingOrganizedTabs(state, available, new Set(["d", "e"]))).toEqual([]);
    expect(readSessionOrganization({ groups: {}, pinned: [] })).toEqual({ groups: [], pinned: [] });
  });

  it("bulk closes displayed neighbors without touching fixed sessions or the active group", () => {
    const tabs = [tab("a"), tab("b"), tab("e"), tab("c"), tab("d")];
    const state = {
      groups: [{ id: "build", name: "Builds", members: ["b", "c"] }],
      pinned: [sessionKey("e")],
    };
    expect(sessionTabsForBulkClose(tabs, "c", state, "others").map(({ key }) => key)).toEqual([
      "a",
      "d",
    ]);
    expect(sessionTabsForBulkClose(tabs, "d", state, "left").map(({ key }) => key)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("moves an open group as one block around a normal tab", () => {
    expect(
      reorderSessionTabBlock(["pinned", "a", "x", "b", "y"], ["a", "b"], ["y"], false),
    ).toEqual(["pinned", "x", "a", "b", "y"]);
    expect(reorderSessionTabBlock(["pinned", "a", "x", "b", "y"], ["a", "b"], ["x"], true)).toEqual(
      ["pinned", "x", "a", "b", "y"],
    );
    expect(reorderSessionTabBlock(["pinned", "a", "b", "x"], ["x"], ["a", "b"], true)).toEqual([
      "pinned",
      "a",
      "b",
      "x",
    ]);
  });

  it("inserts after the visible group run without jumping unrelated tabs", () => {
    expect(
      reorderSessionTabBlock(["x", "group-a", "y", "group-b"], ["x"], ["group-a", "group-b"], true),
    ).toEqual(["group-a", "x", "y", "group-b"]);
    expect(
      reorderSessionTabBlock(
        ["group-a", "target-a", "x", "target-b", "group-b"],
        ["group-a", "group-b"],
        ["target-a", "target-b"],
        true,
      ),
    ).toEqual(["target-a", "group-a", "group-b", "x", "target-b"]);
  });

  it("keeps unrelated pins and tab order when a reorder target is invalid", () => {
    const tabs = ["a", "b", "c"];
    expect(reorderSessionTabBlock(tabs, ["a"], ["missing"], false)).toEqual(tabs);
    expect(reorderSessionTabBlock(tabs, ["a"], ["a"], false)).toEqual(tabs);
    expect(
      reorderPinnedKeys(["agent:a", "group:g", "agent:b"], "group:g", "agent:a", true),
    ).toEqual(["agent:a", "group:g", "agent:b"]);
    expect(
      reorderPinnedKeys(["agent:a", "group:g", "agent:b"], "group:g", "agent:b", false),
    ).toEqual(["agent:a", "group:g", "agent:b"]);
    expect(
      reorderPinnedKeys(["agent:a", "group:g", "agent:b"], "group:g", "agent:b", true),
    ).toEqual(["agent:a", "agent:b", "group:g"]);
  });

  it("round-trips unknown metadata fields through reads and group edits", () => {
    const stored = {
      groups: [{ id: "g1", name: "Builds", members: ["a"], color: "amber", nested: { order: 2 } }],
      pinned: [groupKey("g1")],
      layoutVersion: 3,
      owner: { deviceId: "dev-1" },
    };
    const parsed = parseSessionOrganization(stored);
    expect(parsed.status).toBe("ok");
    expect(parsed.state).toEqual(stored);

    const renamed = renameSessionGroup(parsed.state, "g1", "Reviews");
    expect(renamed.groups[0]).toEqual({
      id: "g1",
      name: "Reviews",
      members: ["a"],
      color: "amber",
      nested: { order: 2 },
    });
    expect(renamed).toMatchObject({ layoutVersion: 3, owner: { deviceId: "dev-1" } });

    const pruned = removeOrganizedAgents(renamed, ["a"]);
    expect(pruned.groups).toEqual([]);
    expect(pruned).toMatchObject({ layoutVersion: 3, owner: { deviceId: "dev-1" } });
  });

  it("enters repair state instead of returning an overwritable empty value for corrupt metadata", () => {
    const parsed = parseSessionOrganization({ groups: {}, pinned: [] });
    expect(parsed.status).toBe("repair");
    expect(parsed.state).toEqual({ groups: [], pinned: [] });
    expect(parseSessionOrganization(null).status).toBe("ok");
    expect(parseSessionOrganization(undefined).status).toBe("ok");
    expect(parseSessionOrganization("not-an-object").status).toBe("repair");
  });

  it("collects organized agent ids and matches title, full id, or short id", () => {
    expect(
      organizedAgentIds({
        groups: [{ id: "g", name: "G", members: ["a", "b"] }],
        pinned: [sessionKey("c"), groupKey("g"), "unknown:value"],
      }),
    ).toEqual(["a", "b", "c"]);
    expect(
      matchesSessionGroupQuery({ id: "12345678-abcdef", title: "Server B", query: "server" }),
    ).toBe(true);
    expect(
      matchesSessionGroupQuery({ id: "12345678-abcdef", title: "Server B", query: "cdef" }),
    ).toBe(true);
    expect(
      matchesSessionGroupQuery({ id: "12345678-abcdef", title: "Server B", query: "2345" }),
    ).toBe(true);
    expect(
      matchesSessionGroupQuery({ id: "12345678-abcdef", title: "Server B", query: "missing" }),
    ).toBe(false);
  });
});
