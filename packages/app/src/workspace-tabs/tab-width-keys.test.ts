import { beforeEach, describe, expect, it } from "vitest";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { collectWorkspaceTabWidthKeys } from "./tab-width-keys";
import { groupKey, sessionKey } from "./session-organization";

const WORKSPACE_KEY = "server-1:workspace-1";

describe("workspace tab width key collection", () => {
  beforeEach(() => {
    useWorkspaceLayoutStore.setState({
      layoutByWorkspace: {},
      sheetsByWorkspace: {},
      pendingOpenByWorkspace: {},
    });
  });

  it("keeps open, grouped, pending, and visible closed chips while dropping closed tabs", () => {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "a" },
      intent: "reveal",
    });
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "b" },
      intent: "reveal",
    });
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "d" },
      intent: "reveal",
    });
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "terminal", terminalId: "t1" },
      intent: "reveal",
    });

    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]!;
    const tabs = collectAllTabs(layout.root);
    const tabFor = (agentId: string) =>
      tabs.find((tab) => tab.target.kind === "agent" && tab.target.agentId === agentId)!;
    const terminalTab = tabs.find((tab) => tab.target.kind === "terminal")!;

    const organization = {
      groups: [
        { id: "g1", name: "Open group", members: ["a", "b"] },
        { id: "g2", name: "Closed visible group", members: ["c"] },
        { id: "g3", name: "Closed hidden group", members: ["archived"] },
      ],
      pinned: [sessionKey("e")],
    };
    const keys = collectWorkspaceTabWidthKeys({
      layout,
      sheets: [],
      paneTabs: [],
      paneItems: [
        {
          tab: {
            key: tabFor("a").tabId,
            tabId: tabFor("a").tabId,
            kind: "agent",
            target: tabFor("a").target,
          },
          group: organization.groups[0],
        },
        {
          tab: {
            key: "organized:e",
            tabId: "organized:e",
            kind: "agent",
            target: { kind: "agent", agentId: "e" },
          },
        },
      ],
      pendingTabKeys: ["pending-tab"],
      organization,
      availableAgentIds: new Set(["a", "b", "c", "d", "e"]),
    });

    expect(keys.has(groupKey("g1"))).toBe(true);
    expect(keys.has(groupKey("g2"))).toBe(true);
    expect(keys.has(groupKey("g3"))).toBe(false);
    expect(keys.has(tabFor("d").tabId)).toBe(true);
    expect(keys.has(terminalTab.tabId)).toBe(true);
    expect(keys.has("organized:e")).toBe(true);
    expect(keys.has("pending-tab")).toBe(true);
    // Grouped agent tabs are rendered by their group chip, and closed tabs disappear.
    expect(keys.has(tabFor("a").tabId)).toBe(false);
    expect(keys.has("closed-tab")).toBe(false);
  });
});
