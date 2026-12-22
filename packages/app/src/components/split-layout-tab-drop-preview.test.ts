import { describe, expect, it } from "vitest";
import {
  computeDisplayTabDropPreview,
  computeTabDropPreview,
} from "@/components/split-layout-tab-drop-preview";
import { evaluateWorkspaceTabDrop } from "@/components/workspace-tab-drag-policy";
import type {
  WorkspaceTabDragData,
  WorkspaceTabGroupDragData,
} from "@/components/workspace-tab-drag-data";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

function tab(tabId: string): WorkspaceTabDescriptor {
  return {
    key: tabId,
    tabId,
    kind: "draft",
    target: {
      kind: "draft",
      draftId: tabId,
    },
  };
}

describe("computeTabDropPreview", () => {
  const targetTabs = [tab("a"), tab("b"), tab("c"), tab("d")];

  it("returns a before-target insertion index for cross-pane drops on the left half", () => {
    expect(
      computeTabDropPreview({
        activePaneId: "source",
        activeTabId: "x",
        overPaneId: "target",
        overTabId: "c",
        targetTabs,
        activeRect: { left: 180, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toEqual({
      paneId: "target",
      insertionIndex: 2,
      indicatorIndex: 2,
    });
  });

  it("returns an after-target insertion index for cross-pane drops on the right half", () => {
    expect(
      computeTabDropPreview({
        activePaneId: "source",
        activeTabId: "x",
        overPaneId: "target",
        overTabId: "c",
        targetTabs,
        activeRect: { left: 280, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toEqual({
      paneId: "target",
      insertionIndex: 3,
      indicatorIndex: 3,
    });
  });

  it("adjusts same-pane drops so insertion indexes match arrayMove semantics", () => {
    expect(
      computeTabDropPreview({
        activePaneId: "pane",
        activeTabId: "b",
        overPaneId: "pane",
        overTabId: "d",
        targetTabs,
        activeRect: { left: 460, width: 40 },
        overRect: { left: 400, width: 100 },
      }),
    ).toEqual({
      paneId: "pane",
      insertionIndex: 3,
      indicatorIndex: 4,
    });
  });
});

describe("computeDisplayTabDropPreview", () => {
  it("places the indicator before the hovered displayed item", () => {
    expect(
      computeDisplayTabDropPreview({
        activePaneId: "pane",
        activeDisplayIndex: 4,
        overPaneId: "pane",
        overDisplayIndex: 2,
        displayCount: 7,
        activeRect: { left: 200, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toEqual({
      paneId: "pane",
      insertionIndex: 2,
      indicatorIndex: 2,
    });
  });

  it("adjusts insertion indexes in displayed sequence space, including groups and placeholders", () => {
    expect(
      computeDisplayTabDropPreview({
        activePaneId: "pane",
        activeDisplayIndex: 1,
        overPaneId: "pane",
        overDisplayIndex: 4,
        displayCount: 7,
        activeRect: { left: 280, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toEqual({
      paneId: "pane",
      insertionIndex: 4,
      indicatorIndex: 5,
    });
  });

  it("rejects previews outside the displayed item sequence", () => {
    expect(
      computeDisplayTabDropPreview({
        activePaneId: "pane",
        activeDisplayIndex: 1,
        overPaneId: "pane",
        overDisplayIndex: 7,
        displayCount: 7,
        activeRect: { left: 280, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toBeNull();
    expect(
      computeDisplayTabDropPreview({
        activePaneId: "pane",
        activeDisplayIndex: 7,
        overPaneId: "pane",
        overDisplayIndex: 2,
        displayCount: 7,
        activeRect: { left: 280, width: 40 },
        overRect: { left: 200, width: 100 },
      }),
    ).toBeNull();
  });
});

function normalTab(overrides: Partial<WorkspaceTabDragData> = {}): WorkspaceTabDragData {
  return {
    kind: "workspace-tab",
    paneId: "pane-a",
    tabId: "tab-a",
    ...overrides,
  };
}

function group(overrides: Partial<WorkspaceTabGroupDragData> = {}): WorkspaceTabGroupDragData {
  return {
    kind: "workspace-tab-group",
    paneId: "pane-a",
    groupId: "group-a",
    organizationKey: "group:group-a",
    memberTabIds: ["tab-a", "tab-b"],
    displayIndex: 0,
    displayCount: 3,
    pinned: false,
    ...overrides,
  };
}

describe("evaluateWorkspaceTabDrop", () => {
  it("keeps normal-tab cross-pane and split drops behind allowCrossPane", () => {
    const active = normalTab();
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active,
        over: { kind: "workspace-tab", paneId: "pane-b", pinned: false },
      }),
    ).toEqual({ accepted: true });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: false,
        active,
        over: { kind: "workspace-tab", paneId: "pane-b", pinned: false },
      }),
    ).toEqual({ accepted: false });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active,
        over: { kind: "split-pane-drop", paneId: "pane-b" },
      }),
    ).toEqual({ accepted: true });
  });

  it("keeps group drags same-pane and rejects cross-pane drops onto groups", () => {
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: group(),
        over: { kind: "workspace-tab", paneId: "pane-a", pinned: false },
      }),
    ).toEqual({ accepted: true });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: group(),
        over: { kind: "workspace-tab", paneId: "pane-b", pinned: false },
      }),
    ).toEqual({ accepted: false });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: group(),
        over: { kind: "split-pane-drop", paneId: "pane-a" },
      }),
    ).toEqual({ accepted: false });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: normalTab({ paneId: "pane-a", pinned: false }),
        over: { kind: "workspace-tab-group", paneId: "pane-b", pinned: false },
      }),
    ).toEqual({ accepted: false });
  });

  it("blocks pinned and unpinned items from crossing zones in the same pane", () => {
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: false,
        active: normalTab({ organizationKey: "agent:a", pinned: true }),
        over: { kind: "workspace-tab", paneId: "pane-a", pinned: false },
      }),
    ).toEqual({ accepted: false, blockedReason: "pinned" });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: false,
        active: normalTab({ organizationKey: "agent:a", pinned: false }),
        over: { kind: "workspace-tab-group", paneId: "pane-a", pinned: true },
      }),
    ).toEqual({ accepted: false, blockedReason: "unpinned" });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: false,
        active: group({ pinned: true }),
        over: { kind: "workspace-tab", paneId: "pane-a", pinned: true },
      }),
    ).toEqual({ accepted: true });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: normalTab({ organizationKey: "agent:a", pinned: true }),
        over: { kind: "workspace-tab", paneId: "pane-b", pinned: false },
      }),
    ).toEqual({ accepted: false });
    expect(
      evaluateWorkspaceTabDrop({
        allowCrossPane: true,
        active: normalTab({ organizationKey: "agent:a", pinned: true }),
        over: { kind: "split-pane-drop", paneId: "pane-b" },
      }),
    ).toEqual({ accepted: false });
  });
});
