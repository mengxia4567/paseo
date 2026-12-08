import { describe, expect, it } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  arrangeSessionTabs,
  groupKey,
  isFixedSession,
  missingOrganizedTabs,
  moveSessionItem,
  readSessionOrganization,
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
});
