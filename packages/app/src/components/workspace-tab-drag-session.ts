import { useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalToast } from "@/contexts/toast-context";
import { useSessionOrganization } from "@/workspace-tabs/use-session-organization";
import { arrayMove } from "@dnd-kit/sortable";
import { useStableEvent } from "@/hooks/use-stable-event";
import { panelTargetSupportsHost } from "@/plugins/workspace-panels/locations";
import { getWorkspacePaneDescriptors } from "@/screens/workspace/workspace-pane-state";
import {
  collectAllPanes,
  createWorkspaceLayoutWithExplorerSidebar,
  type SplitPane,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { resolveSplitDropPosition, type SplitDropZoneHover } from "./split-drop-position";
import {
  computeDisplayTabDropPreview,
  computeTabDropPreview,
  type TabDropPreview,
} from "./split-layout-tab-drop-preview";
import { acceptsWorkspaceTabDrop, evaluateWorkspaceTabDrop } from "./workspace-tab-drag-policy";
import {
  isWorkspaceTabDragItemData,
  type WorkspaceTabDragData,
  type WorkspaceTabDragItemData,
  type WorkspaceTabGroupDragData,
} from "./workspace-tab-drag-data";
import {
  groupKey,
  reorderPinnedKeys,
  reorderSessionTabBlock,
  sessionKey,
  type SessionOrganization,
} from "@/workspace-tabs/session-organization";

export type { WorkspaceTabDragData };

export interface SplitPaneDropData {
  kind: "split-pane-drop";
  paneId: string;
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The dragged item and the view under it, in one coordinate space. */
export interface WorkspaceTabDropRects {
  activeRect: Rect;
  overRect: Rect;
}

interface DropPreview {
  pane: SplitDropZoneHover | null;
  tab: TabDropPreview | null;
}

export interface WorkspaceTabDragContextInput {
  layout: WorkspaceLayout | null;
  explorerSidebarPaneId: string | null;
  allowCrossPane: boolean;
  workspace: Pick<WorkspaceRef, "serverId" | "workspaceId">;
  uiTabs: WorkspaceTab[];
  onMoveTabToPane: (tabId: string, paneId: string) => void;
  onReorderTabsInPane: (paneId: string, tabIds: string[]) => void;
  onSplitPane: (input: {
    tabId: string;
    targetPaneId: string;
    position: "left" | "right" | "top" | "bottom";
  }) => void;
  organization?: SessionOrganization;
  onSaveOrganization?: (next: SessionOrganization) => void;
  onBlockedDrop?: (reason: "pinned" | "unpinned") => void;
}

const NO_PREVIEW: DropPreview = { pane: null, tab: null };
const EMPTY_LAYOUT = createWorkspaceLayoutWithExplorerSidebar();

/** Drag data arrives untyped from each platform's drag and drop. */
function isDragData(data: unknown, kind: string, ids: string[]): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    Reflect.get(data, "kind") === kind &&
    ids.every((id) => typeof Reflect.get(data, id) === "string")
  );
}

function isSplitPaneDropData(data: unknown): data is SplitPaneDropData {
  return isDragData(data, "split-pane-drop", ["paneId"]);
}

function asWorkspaceTabDragItemData(data: unknown): WorkspaceTabDragItemData | undefined {
  return isWorkspaceTabDragItemData(data) ? data : undefined;
}

function asDragOverData(data: unknown): WorkspaceTabDragItemData | SplitPaneDropData | undefined {
  if (isWorkspaceTabDragItemData(data)) return data;
  if (isSplitPaneDropData(data)) return data;
  return undefined;
}

function readDisplayPosition(
  data: WorkspaceTabDragItemData,
): { displayIndex: number; displayCount: number } | null {
  const { displayCount, displayIndex } = data;
  if (
    typeof displayIndex !== "number" ||
    !Number.isInteger(displayIndex) ||
    typeof displayCount !== "number" ||
    !Number.isInteger(displayCount) ||
    displayCount <= 0
  ) {
    return null;
  }
  return { displayIndex, displayCount };
}

function getDragBlockIds(data: WorkspaceTabDragItemData): string[] {
  if (data.kind === "workspace-tab") {
    return [data.tabId];
  }
  return Array.isArray(data.memberTabIds) ? data.memberTabIds : [];
}

function getDragOrganizationKey(
  data: WorkspaceTabDragItemData,
  uiTabs: WorkspaceTab[],
): string | null {
  if (data.kind === "workspace-tab-group") {
    return data.organizationKey || groupKey(data.groupId);
  }
  if (data.organizationKey) {
    return data.organizationKey;
  }
  if (data.pinned !== true) {
    return null;
  }
  const tab = uiTabs.find((candidate) => candidate.tabId === data.tabId);
  return tab?.target.kind === "agent" ? sessionKey(tab.target.agentId) : null;
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function resolveActiveDragTabId(data: WorkspaceTabDragItemData | undefined): string | null {
  if (!data) return null;
  return data.kind === "workspace-tab" ? data.tabId : data.groupId;
}

function resolveHorizontalInsertAfter(rects: WorkspaceTabDropRects): boolean {
  const activeCenterX = rects.activeRect.left + rects.activeRect.width / 2;
  const overCenterX = rects.overRect.left + rects.overRect.width / 2;
  return activeCenterX >= overCenterX;
}

function resolveTabInsertAfter(
  rects: WorkspaceTabDropRects | null | undefined,
  preview: DropPreview,
  overData: WorkspaceTabDragData | WorkspaceTabGroupDragData,
): boolean | null {
  if (rects) {
    return resolveHorizontalInsertAfter(rects);
  }
  if (preview.tab && overData.displayIndex !== undefined) {
    return preview.tab.indicatorIndex > overData.displayIndex;
  }
  return null;
}

type PaneIndex = Map<string, SplitPane>;

function indexPanes(layout: WorkspaceLayout | null): PaneIndex {
  return new Map(collectAllPanes((layout ?? EMPTY_LAYOUT).root).map((pane) => [pane.id, pane]));
}

function computeTabOverDropPreview(input: {
  activeData: WorkspaceTabDragItemData;
  overData: WorkspaceTabDragData | WorkspaceTabGroupDragData;
  rects: WorkspaceTabDropRects;
  context: WorkspaceTabDragContextInput;
  panes: PaneIndex;
}): TabDropPreview | null {
  const { activeData, overData, rects, context, panes } = input;
  const targetPane = panes.get(overData.paneId) ?? null;
  if (!targetPane) {
    return null;
  }
  if (getDragBlockIds(activeData).length === 0 || getDragBlockIds(overData).length === 0) {
    return null;
  }
  const targetTabs = getWorkspacePaneDescriptors({ pane: targetPane, tabs: context.uiTabs });
  const activePosition = readDisplayPosition(activeData);
  const overPosition = readDisplayPosition(overData);
  const activeRect = {
    left: rects.activeRect.left,
    width: rects.activeRect.width,
  };
  const overRect = {
    left: rects.overRect.left,
    width: rects.overRect.width,
  };

  if (activeData.paneId === overData.paneId && overPosition) {
    return computeDisplayTabDropPreview({
      activePaneId: activeData.paneId,
      activeDisplayIndex: activePosition?.displayIndex,
      overPaneId: overData.paneId,
      overDisplayIndex: overPosition.displayIndex,
      displayCount: overPosition.displayCount,
      activeRect,
      overRect,
    });
  }

  if (activeData.kind !== "workspace-tab" || overData.kind !== "workspace-tab") {
    return null;
  }
  const physicalPreview = computeTabDropPreview({
    activePaneId: activeData.paneId,
    activeTabId: activeData.tabId,
    overPaneId: overData.paneId,
    overTabId: overData.tabId,
    targetTabs,
    activeRect: rects.activeRect,
    overRect: rects.overRect,
  });
  if (activeData.paneId === overData.paneId || !physicalPreview || !overPosition) {
    return physicalPreview;
  }
  const displayPreview = computeDisplayTabDropPreview({
    activePaneId: activeData.paneId,
    activeDisplayIndex: activePosition?.displayIndex,
    overPaneId: overData.paneId,
    overDisplayIndex: overPosition.displayIndex,
    displayCount: overPosition.displayCount,
    activeRect,
    overRect,
  });
  return displayPreview
    ? { ...physicalPreview, indicatorIndex: displayPreview.indicatorIndex }
    : physicalPreview;
}

function computePaneOverDropPreview(input: {
  overData: SplitPaneDropData;
  rects: WorkspaceTabDropRects;
}): SplitDropZoneHover | null {
  const { overData, rects } = input;
  const centerX = rects.activeRect.left + rects.activeRect.width / 2;
  const centerY = rects.activeRect.top + rects.activeRect.height / 2;
  const relativeX = centerX - rects.overRect.left;
  const relativeY = centerY - rects.overRect.top;
  if (
    Number.isNaN(relativeX) ||
    Number.isNaN(relativeY) ||
    relativeX < 0 ||
    relativeX > rects.overRect.width ||
    relativeY < 0 ||
    relativeY > rects.overRect.height
  ) {
    return null;
  }
  return {
    paneId: overData.paneId,
    position: resolveSplitDropPosition({
      width: rects.overRect.width,
      height: rects.overRect.height,
      x: relativeX,
      y: relativeY,
    }),
  };
}

function previewDrop(input: {
  context: WorkspaceTabDragContextInput;
  panes: PaneIndex;
  activeData: WorkspaceTabDragItemData;
  over: unknown;
  rects: WorkspaceTabDropRects;
}): DropPreview {
  const { context, panes, activeData, rects } = input;
  const overData = asDragOverData(input.over);
  if (!overData || rects.overRect.width <= 0 || rects.overRect.height <= 0) {
    return NO_PREVIEW;
  }
  const evaluation = evaluateWorkspaceTabDrop({
    allowCrossPane: context.allowCrossPane,
    active: activeData,
    over: overData,
  });
  if (
    !evaluation.accepted ||
    !acceptsWorkspaceTabDrop(context.allowCrossPane, activeData.paneId, overData)
  ) {
    return NO_PREVIEW;
  }

  if (activeData.kind === "workspace-tab") {
    const activeTab = context.uiTabs.find((tab) => tab.tabId === activeData.tabId) ?? null;
    const destinationHost = overData.paneId === context.explorerSidebarPaneId ? "explorer" : "main";
    if (
      !activeTab ||
      !panelTargetSupportsHost(context.workspace.serverId, activeTab.target, destinationHost)
    ) {
      return NO_PREVIEW;
    }
  }

  if (overData.kind === "workspace-tab" || overData.kind === "workspace-tab-group") {
    return {
      pane: null,
      tab: computeTabOverDropPreview({ activeData, overData, rects, context, panes }),
    };
  }
  if (activeData.kind !== "workspace-tab") {
    return NO_PREVIEW;
  }
  return { pane: computePaneOverDropPreview({ overData, rects }), tab: null };
}

function usesOrganizationDrop(
  context: WorkspaceTabDragContextInput,
  activeData: WorkspaceTabDragItemData,
  overData: WorkspaceTabDragData | WorkspaceTabGroupDragData,
): boolean {
  return (
    Boolean(context.organization) ||
    activeData.kind === "workspace-tab-group" ||
    overData.kind === "workspace-tab-group" ||
    activeData.pinned === true ||
    overData.pinned === true ||
    readDisplayPosition(activeData) !== null
  );
}

function applyPinnedOrganizationDrop(
  context: WorkspaceTabDragContextInput,
  activeData: WorkspaceTabDragItemData,
  overData: WorkspaceTabDragData | WorkspaceTabGroupDragData,
  insertAfter: boolean,
): void {
  const movedKey = getDragOrganizationKey(activeData, context.uiTabs);
  const targetKey = getDragOrganizationKey(overData, context.uiTabs);
  if (!movedKey || !targetKey || movedKey === targetKey || !context.organization) {
    return;
  }
  const nextPinned = reorderPinnedKeys(
    context.organization.pinned,
    movedKey,
    targetKey,
    insertAfter,
  );
  if (!sameIds(context.organization.pinned, nextPinned)) {
    context.onSaveOrganization?.({ ...context.organization, pinned: nextPinned });
  }
}

function applySamePaneOrganizationDrop(
  context: WorkspaceTabDragContextInput,
  input: {
    sourceTabs: ReturnType<typeof getWorkspacePaneDescriptors>;
    activeData: WorkspaceTabDragItemData;
    overData: WorkspaceTabDragData | WorkspaceTabGroupDragData;
    insertAfter: boolean | null;
  },
): void {
  const { sourceTabs, activeData, overData, insertAfter } = input;
  if (insertAfter === null) {
    return;
  }
  const activePinned = activeData.pinned === true;
  const overPinned = overData.pinned === true;
  if (activePinned !== overPinned) {
    return;
  }
  if (activePinned && context.organization && context.onSaveOrganization) {
    applyPinnedOrganizationDrop(context, activeData, overData, insertAfter);
    return;
  }
  const currentIds = sourceTabs.map((tab) => tab.tabId);
  const nextIds = reorderSessionTabBlock(
    currentIds,
    getDragBlockIds(activeData),
    getDragBlockIds(overData),
    insertAfter,
  );
  if (!sameIds(currentIds, nextIds)) {
    context.onReorderTabsInPane(activeData.paneId, nextIds);
  }
}

function applySamePaneOfficialDrop(
  context: WorkspaceTabDragContextInput,
  input: {
    sourceTabs: ReturnType<typeof getWorkspacePaneDescriptors>;
    activeData: WorkspaceTabDragItemData;
    preview: TabDropPreview;
  },
): void {
  const { sourceTabs, activeData, preview } = input;
  if (activeData.kind !== "workspace-tab") {
    return;
  }
  const sourceIndex = sourceTabs.findIndex((tab) => tab.tabId === activeData.tabId);
  if (sourceIndex < 0 || sourceIndex === preview.insertionIndex) {
    return;
  }
  const nextTabs = arrayMove(sourceTabs, sourceIndex, preview.insertionIndex);
  context.onReorderTabsInPane(
    activeData.paneId,
    nextTabs.map((tab) => tab.tabId),
  );
}

function applyTabDrop(
  context: WorkspaceTabDragContextInput,
  input: {
    panes: PaneIndex;
    activeData: WorkspaceTabDragItemData;
    overData: WorkspaceTabDragData | WorkspaceTabGroupDragData;
    preview: TabDropPreview | null;
    insertAfter: boolean | null;
  },
): void {
  const { panes, activeData, overData, preview, insertAfter } = input;
  const sourcePane = panes.get(activeData.paneId) ?? null;
  const targetPane = panes.get(overData.paneId) ?? null;
  if (!sourcePane || !targetPane || !preview || preview.paneId !== overData.paneId) {
    return;
  }

  const sourceTabs = getWorkspacePaneDescriptors({ pane: sourcePane, tabs: context.uiTabs });
  const targetTabs = getWorkspacePaneDescriptors({ pane: targetPane, tabs: context.uiTabs });

  if (activeData.paneId === overData.paneId) {
    if (usesOrganizationDrop(context, activeData, overData)) {
      applySamePaneOrganizationDrop(context, { sourceTabs, activeData, overData, insertAfter });
      return;
    }
    applySamePaneOfficialDrop(context, { sourceTabs, activeData, preview });
    return;
  }

  if (activeData.kind !== "workspace-tab" || overData.kind !== "workspace-tab") {
    return;
  }
  const nextTargetTabIds = targetTabs.map((tab) => tab.tabId);
  nextTargetTabIds.splice(preview.insertionIndex, 0, activeData.tabId);
  context.onMoveTabToPane(activeData.tabId, overData.paneId);
  context.onReorderTabsInPane(overData.paneId, nextTargetTabIds);
}

function applyPaneDrop(
  context: WorkspaceTabDragContextInput,
  input: {
    activeData: WorkspaceTabDragData;
    overData: SplitPaneDropData;
    preview: SplitDropZoneHover | null;
  },
): void {
  const { activeData, overData, preview } = input;
  if (preview?.paneId !== overData.paneId) {
    return;
  }
  if (preview.position === "center") {
    if (activeData.paneId !== overData.paneId) {
      context.onMoveTabToPane(activeData.tabId, overData.paneId);
    }
    return;
  }
  context.onSplitPane({
    tabId: activeData.tabId,
    targetPaneId: overData.paneId,
    position: preview.position,
  });
}

/** Reorders, moves or splits according to the preview. */
function applyDrop(input: {
  context: WorkspaceTabDragContextInput;
  panes: PaneIndex;
  activeData: WorkspaceTabDragItemData;
  over: unknown;
  preview: DropPreview;
  rects?: WorkspaceTabDropRects;
}): void {
  const { context, panes, activeData, preview, rects } = input;
  const overData = asDragOverData(input.over);
  if (!overData) {
    return;
  }
  const evaluation = evaluateWorkspaceTabDrop({
    allowCrossPane: context.allowCrossPane,
    active: activeData,
    over: overData,
  });
  if (!evaluation.accepted) {
    if (evaluation.blockedReason) {
      context.onBlockedDrop?.(evaluation.blockedReason);
    }
    return;
  }
  if (!acceptsWorkspaceTabDrop(context.allowCrossPane, activeData.paneId, overData)) {
    return;
  }
  if (overData.kind === "workspace-tab" || overData.kind === "workspace-tab-group") {
    const insertAfter = resolveTabInsertAfter(rects, preview, overData);
    applyTabDrop(context, {
      panes,
      activeData,
      overData,
      preview: preview.tab,
      insertAfter,
    });
  } else if (activeData.kind === "workspace-tab") {
    applyPaneDrop(context, { activeData, overData, preview: preview.pane });
  }
}

/** What a drag shows: the tab being dragged and where it would land. */
export interface WorkspaceTabDragSnapshot {
  activeDragTabId: string | null;
  dropPreview: SplitDropZoneHover | null;
  tabDropPreview: TabDropPreview | null;
}

const IDLE: WorkspaceTabDragSnapshot = {
  activeDragTabId: null,
  dropPreview: null,
  tabDropPreview: null,
};

/**
 * One tab drag at a time, for a platform's drag and drop to report into. `release` reorders, moves
 * or splits. Pass it `rects` when the release knows its own geometry; without them it takes the
 * last position hovered.
 */
export function createWorkspaceTabDragSession(readInput: () => WorkspaceTabDragContextInput) {
  let carried: WorkspaceTabDragItemData | undefined;
  let snapshot = IDLE;
  let index: { layout: WorkspaceLayout | null; panes: PaneIndex } | undefined;
  const listeners = new Set<() => void>();

  function panesOf(layout: WorkspaceLayout | null): PaneIndex {
    if (!index || index.layout !== layout) {
      index = { layout, panes: indexPanes(layout) };
    }
    return index.panes;
  }

  function publish(next: WorkspaceTabDragSnapshot) {
    if (
      next.activeDragTabId === snapshot.activeDragTabId &&
      next.dropPreview === snapshot.dropPreview &&
      next.tabDropPreview === snapshot.tabDropPreview
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function previewAt(over: unknown, rects: WorkspaceTabDropRects): DropPreview {
    if (!carried) return NO_PREVIEW;
    const context = readInput();
    const panes = panesOf(context.layout);
    return previewDrop({ context, panes, activeData: carried, over, rects });
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    start(active: unknown): void {
      carried = asWorkspaceTabDragItemData(active);
      publish({ ...IDLE, activeDragTabId: resolveActiveDragTabId(carried) });
    },
    hover(over: unknown, rects: WorkspaceTabDropRects | null): void {
      const preview = rects ? previewAt(over, rects) : NO_PREVIEW;
      publish({ ...snapshot, dropPreview: preview.pane, tabDropPreview: preview.tab });
    },
    release(over: unknown, rects?: WorkspaceTabDropRects): void {
      const activeData = carried;
      const preview = rects
        ? previewAt(over, rects)
        : { pane: snapshot.dropPreview, tab: snapshot.tabDropPreview };
      carried = undefined;
      publish(IDLE);
      if (!activeData) return;
      const context = readInput();
      const panes = panesOf(context.layout);
      applyDrop({ context, panes, activeData, over, preview, rects });
    },
    cancel(): void {
      carried = undefined;
      publish(IDLE);
    },
  };
}

export type WorkspaceTabDragSession = ReturnType<typeof createWorkspaceTabDragSession>;

export function useWorkspaceTabDragSession(input: WorkspaceTabDragContextInput) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const organization = useSessionOrganization(
    input.workspace.serverId,
    input.workspace.workspaceId,
  );
  const mergedInput = useMemo(
    () => ({
      ...input,
      organization: input.organization ?? organization.state,
      onSaveOrganization:
        input.onSaveOrganization ??
        ((next: SessionOrganization) => {
          void organization.save(next);
        }),
      onBlockedDrop:
        input.onBlockedDrop ??
        ((reason: "pinned" | "unpinned") => {
          toast?.show(
            t(
              reason === "pinned"
                ? "workspace.sessionOrganization.pinnedDropBlocked"
                : "workspace.sessionOrganization.unpinnedDropBlocked",
            ),
            { variant: "error" },
          );
        }),
    }),
    [input, organization, t, toast],
  );
  const readInput = useStableEvent(() => mergedInput);
  const [session] = useState(() => createWorkspaceTabDragSession(readInput));
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const context = useMemo(() => ({ ...snapshot, externalDndContext: true }), [snapshot]);
  return { context, session };
}
