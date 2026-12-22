import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { View, Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Layers from "lucide-react-native/icons/layers";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import {
  computeDisplayTabDropPreview,
  computeTabDropPreview,
  type TabDropPreview,
} from "./split-layout-tab-drop-preview";
import { resolveSplitDropPosition, type SplitDropZoneHover } from "./split-drop-zone";
import { getWorkspacePaneDescriptors } from "@/screens/workspace/workspace-pane-state";
import {
  WorkspaceTabPresentationResolver,
  WorkspaceTabIcon,
} from "@/screens/workspace/workspace-tab-presentation";
import { useOptionalToast } from "@/contexts/toast-context";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  collectAllPanes,
  createWorkspaceLayoutWithExplorerSidebar,
  type WorkspaceLayout,
  type SplitPane,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { panelTargetSupportsHost } from "@/plugins/workspace-panels/locations";
import { evaluateWorkspaceTabDrop } from "./workspace-tab-drag-policy";
import { WorkspaceTabDragContext } from "./workspace-tab-drag-context";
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
import { useSessionOrganization } from "@/workspace-tabs/use-session-organization";
import { suspendBrowserSurfacePointerEvents } from "@/desktop/browser/resident-webviews";
import { getOverlayRoot } from "@/lib/overlay-root";

interface SplitPaneDropData {
  kind: "split-pane-drop";
  paneId: string;
}

function isSplitPaneDropData(data: unknown): data is SplitPaneDropData {
  return (
    typeof data === "object" && data !== null && Reflect.get(data, "kind") === "split-pane-drop"
  );
}

function asWorkspaceTabDragItemData(data: unknown): WorkspaceTabDragItemData | undefined {
  return isWorkspaceTabDragItemData(data) ? data : undefined;
}

function asDragOverData(data: unknown): WorkspaceTabDragItemData | SplitPaneDropData | undefined {
  if (isWorkspaceTabDragItemData(data)) return data;
  if (isSplitPaneDropData(data)) return data;
  return undefined;
}

interface DragMoveRects {
  translatedRect: { left: number; top: number; width: number; height: number };
  overRect: { left: number; top: number; width: number; height: number };
}

function resolveDragMoveRects(
  event: Pick<DragMoveEvent, "active" | "over"> | Pick<DragOverEvent, "active" | "over">,
): DragMoveRects | null {
  const translatedRect = event.active.rect.current.translated;
  const overRect = event.over?.rect;
  if (!translatedRect || !overRect || overRect.width <= 0 || overRect.height <= 0) {
    return null;
  }
  return { translatedRect, overRect };
}

function resolveHorizontalInsertAfter(rects: DragMoveRects): boolean {
  const activeCenterX = rects.translatedRect.left + rects.translatedRect.width / 2;
  const overCenterX = rects.overRect.left + rects.overRect.width / 2;
  return activeCenterX >= overCenterX;
}

function resolveTabDropInsertAfter(
  rects: DragMoveRects | null,
  preview: TabDropPreview | null,
  overDisplayIndex: number | undefined,
): boolean | null {
  if (rects) return resolveHorizontalInsertAfter(rects);
  if (preview && overDisplayIndex !== undefined) {
    return preview.indicatorIndex > overDisplayIndex;
  }
  return null;
}

function blockedDropMessageKey(reason: "pinned" | "unpinned"): string {
  return reason === "pinned"
    ? "workspace.sessionOrganization.pinnedDropBlocked"
    : "workspace.sessionOrganization.unpinnedDropBlocked";
}

function resolveActiveDragTabId(data: WorkspaceTabDragItemData | null): string | null {
  if (!data) return null;
  return data.kind === "workspace-tab" ? data.tabId : data.groupId;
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

function supportsDestinationHost(input: {
  activeData: WorkspaceTabDragItemData;
  overData: WorkspaceTabDragItemData | SplitPaneDropData;
  uiTabs: WorkspaceTab[];
  serverId: string;
  explorerSidebarPaneId: string | null;
}): boolean {
  if (input.activeData.kind !== "workspace-tab") {
    return true;
  }
  const activeTabId = input.activeData.tabId;
  const activeTab = input.uiTabs.find((tab) => tab.tabId === activeTabId);
  if (!activeTab) {
    return false;
  }
  const destinationHost =
    input.overData.paneId === input.explorerSidebarPaneId ? "explorer" : "main";
  return panelTargetSupportsHost(input.serverId, activeTab.target, destinationHost);
}

function computeTabOverDropPreview(input: {
  activeData: WorkspaceTabDragItemData;
  overData: WorkspaceTabDragData | WorkspaceTabGroupDragData;
  rects: DragMoveRects;
  panesById: Map<string, SplitPane>;
  uiTabs: WorkspaceTab[];
}): TabDropPreview | null {
  const { activeData, overData, rects, panesById, uiTabs } = input;
  const targetPane = panesById.get(overData.paneId) ?? null;
  if (!targetPane) {
    return null;
  }
  if (getDragBlockIds(activeData).length === 0 || getDragBlockIds(overData).length === 0) {
    return null;
  }
  const targetTabs = getWorkspacePaneDescriptors({ pane: targetPane, tabs: uiTabs });
  const activePosition = readDisplayPosition(activeData);
  const overPosition = readDisplayPosition(overData);
  const activeRect = {
    left: rects.translatedRect.left,
    width: rects.translatedRect.width,
  };
  const overRect = {
    left: rects.overRect.left,
    width: rects.overRect.width,
  };

  if (activeData.paneId === overData.paneId) {
    if (overPosition) {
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
    return computeTabDropPreview({
      activePaneId: activeData.paneId,
      activeTabId: activeData.tabId,
      overPaneId: overData.paneId,
      overTabId: overData.tabId,
      targetTabs,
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
    activeRect,
    overRect,
  });
  if (!physicalPreview || !overPosition) {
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
  rects: DragMoveRects;
}): SplitDropZoneHover | null {
  const { overData, rects } = input;
  const centerX = rects.translatedRect.left + rects.translatedRect.width / 2;
  const centerY = rects.translatedRect.top + rects.translatedRect.height / 2;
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

const dropCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  const tabHits = pointerHits.filter((entry) => {
    const kind = entry.data?.droppableContainer.data.current?.kind;
    return kind === "workspace-tab" || kind === "workspace-tab-group";
  });
  if (tabHits.length > 0) {
    return tabHits;
  }

  const activeKind = args.active.data.current?.kind;
  const paneHits =
    activeKind === "workspace-tab-group"
      ? []
      : pointerHits.filter(
          (entry) => entry.data?.droppableContainer.data.current?.kind === "split-pane-drop",
        );
  if (paneHits.length > 0) {
    return paneHits;
  }
  if (args.pointerCoordinates || pointerHits.length > 0) {
    return [];
  }

  const fallbackContainers = args.droppableContainers.filter((container) => {
    const kind = container.data.current?.kind;
    return (
      kind === "workspace-tab" ||
      kind === "workspace-tab-group" ||
      (activeKind !== "workspace-tab-group" && kind === "split-pane-drop")
    );
  });
  if (fallbackContainers.length === 0) {
    return [];
  }
  return closestCenter({ ...args, droppableContainers: fallbackContainers });
};

const EMPTY_LAYOUT = createWorkspaceLayoutWithExplorerSidebar();
// The overlay root ignores the pointer; the dragged tab keeps it so nothing under it hovers.
const DRAG_OVERLAY_STYLE = { pointerEvents: "auto" } as const;
const ThemedGroupIcon = withUnistyles(Layers, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

interface WorkspaceTabDragScopeProps {
  children: ReactNode;
  layout: WorkspaceLayout | null;
  explorerSidebarPaneId: string | null;
  allowCrossPane: boolean;
  workspace: WorkspaceRef;
  uiTabs: WorkspaceTab[];
  onMoveTabToPane: (tabId: string, paneId: string) => void;
  onReorderTabsInPane: (paneId: string, tabIds: string[]) => void;
  onSplitPane: (input: {
    tabId: string;
    targetPaneId: string;
    position: "left" | "right" | "top" | "bottom";
  }) => void;
}
export function WorkspaceTabDragScope({
  children,
  layout,
  explorerSidebarPaneId,
  allowCrossPane,
  workspace,
  uiTabs,
  onMoveTabToPane,
  onReorderTabsInPane,
  onSplitPane,
}: WorkspaceTabDragScopeProps) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const { state: organizationState, save: saveOrganization } = useSessionOrganization(
    workspace.serverId,
    workspace.workspaceId,
  );
  const [activeDragData, setActiveDragData] = useState<WorkspaceTabDragItemData | null>(null);
  const [dropPreview, setDropPreview] = useState<SplitDropZoneHover | null>(null);
  const [tabDropPreview, setTabDropPreview] = useState<TabDropPreview | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const isDraggingItem = activeDragData !== null;
  useEffect(() => {
    if (!isDraggingItem) return undefined;
    return suspendBrowserSurfacePointerEvents();
  }, [isDraggingItem]);

  const panesById = useMemo(
    () => new Map(collectAllPanes((layout ?? EMPTY_LAYOUT).root).map((pane) => [pane.id, pane])),
    [layout],
  );
  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragData(asWorkspaceTabDragItemData(event.active.data.current) ?? null);
    setDropPreview(null);
    setTabDropPreview(null);
  }, []);

  const handleDragCancel = useCallback(() => {
    setActiveDragData(null);
    setDropPreview(null);
    setTabDropPreview(null);
  }, []);

  const updateDropPreview = useCallback(
    (event: Pick<DragMoveEvent, "active" | "over"> | Pick<DragOverEvent, "active" | "over">) => {
      const activeData = asWorkspaceTabDragItemData(event.active.data.current);
      const overData = asDragOverData(event.over?.data.current);

      if (!activeData || !overData) {
        setDropPreview(null);
        setTabDropPreview(null);
        return;
      }
      const evaluation = evaluateWorkspaceTabDrop({
        allowCrossPane,
        active: activeData,
        over: overData,
      });
      if (!evaluation.accepted) {
        setDropPreview(null);
        setTabDropPreview(null);
        return;
      }

      const rects = resolveDragMoveRects(event);
      if (
        !rects ||
        !supportsDestinationHost({
          activeData,
          overData,
          uiTabs,
          serverId: workspace.serverId,
          explorerSidebarPaneId,
        })
      ) {
        setDropPreview(null);
        setTabDropPreview(null);
        return;
      }

      if (overData.kind === "split-pane-drop") {
        setTabDropPreview(null);
        setDropPreview(computePaneOverDropPreview({ overData, rects }));
        return;
      }

      setDropPreview(null);
      setTabDropPreview(
        computeTabOverDropPreview({
          activeData,
          overData,
          rects,
          panesById,
          uiTabs,
        }),
      );
    },
    [allowCrossPane, workspace.serverId, panesById, explorerSidebarPaneId, uiTabs],
  );

  const applyTabDropEnd = useCallback(
    (input: {
      activeData: WorkspaceTabDragItemData;
      overData: WorkspaceTabDragData | WorkspaceTabGroupDragData;
      preview: TabDropPreview | null;
      insertAfter: boolean | null;
    }): void => {
      const { activeData, insertAfter, overData, preview } = input;
      const sourcePane = panesById.get(activeData.paneId) ?? null;
      const targetPane = panesById.get(overData.paneId) ?? null;
      if (!sourcePane || !targetPane) {
        return;
      }

      const sourceTabs = getWorkspacePaneDescriptors({ pane: sourcePane, tabs: uiTabs });
      const resolvedTabDropPreview = preview?.paneId === overData.paneId ? preview : null;
      if (!resolvedTabDropPreview) {
        return;
      }

      if (activeData.paneId === overData.paneId) {
        if (insertAfter === null) {
          return;
        }
        const activePinned = activeData.pinned === true;
        const overPinned = overData.pinned === true;
        if (activePinned !== overPinned) {
          return;
        }
        if (activePinned) {
          const movedKey = getDragOrganizationKey(activeData, uiTabs);
          const targetKey = getDragOrganizationKey(overData, uiTabs);
          if (!movedKey || !targetKey || movedKey === targetKey) {
            return;
          }
          const nextPinned = reorderPinnedKeys(
            organizationState.pinned,
            movedKey,
            targetKey,
            insertAfter,
          );
          if (!sameIds(organizationState.pinned, nextPinned)) {
            void saveOrganization({ ...organizationState, pinned: nextPinned });
          }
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
          onReorderTabsInPane(activeData.paneId, nextIds);
        }
        return;
      }

      if (activeData.kind !== "workspace-tab" || overData.kind !== "workspace-tab") {
        return;
      }
      const targetTabs = getWorkspacePaneDescriptors({ pane: targetPane, tabs: uiTabs });
      const nextTargetTabIds = targetTabs.map((tab) => tab.tabId);
      nextTargetTabIds.splice(resolvedTabDropPreview.insertionIndex, 0, activeData.tabId);
      onMoveTabToPane(activeData.tabId, overData.paneId);
      onReorderTabsInPane(overData.paneId, nextTargetTabIds);
    },
    [onMoveTabToPane, onReorderTabsInPane, organizationState, panesById, saveOrganization, uiTabs],
  );

  const applyPaneDropEnd = useCallback(
    (input: {
      activeData: WorkspaceTabDragData;
      overData: SplitPaneDropData;
      preview: SplitDropZoneHover | null;
    }): void => {
      const { activeData, overData, preview } = input;
      if (preview?.paneId !== overData.paneId) {
        return;
      }
      if (preview.position === "center") {
        if (activeData.paneId !== overData.paneId) {
          onMoveTabToPane(activeData.tabId, overData.paneId);
        }
        return;
      }
      onSplitPane({
        tabId: activeData.tabId,
        targetPaneId: overData.paneId,
        position: preview.position,
      });
    },
    [onMoveTabToPane, onSplitPane],
  );

  const applyDragDrop = useCallback(
    (
      event: DragEndEvent,
      activeData: WorkspaceTabDragItemData,
      overData: WorkspaceTabDragItemData | SplitPaneDropData,
    ) => {
      const evaluation = evaluateWorkspaceTabDrop({
        allowCrossPane,
        active: activeData,
        over: overData,
      });
      if (!evaluation.accepted) {
        if (evaluation.blockedReason) {
          toast?.show(t(blockedDropMessageKey(evaluation.blockedReason)), { variant: "error" });
        }
        return;
      }
      if (
        !supportsDestinationHost({
          activeData,
          overData,
          uiTabs,
          serverId: workspace.serverId,
          explorerSidebarPaneId,
        })
      ) {
        return;
      }
      const rects = resolveDragMoveRects(event);
      if (overData.kind === "split-pane-drop") {
        if (activeData.kind !== "workspace-tab") return;
        const freshPreview = rects ? computePaneOverDropPreview({ overData, rects }) : null;
        applyPaneDropEnd({
          activeData,
          overData,
          preview: freshPreview ?? (dropPreview?.paneId === overData.paneId ? dropPreview : null),
        });
        return;
      }
      const freshPreview = rects
        ? computeTabOverDropPreview({
            activeData,
            overData,
            rects,
            panesById,
            uiTabs,
          })
        : null;
      const preview =
        freshPreview ?? (tabDropPreview?.paneId === overData.paneId ? tabDropPreview : null);
      applyTabDropEnd({
        activeData,
        overData,
        preview,
        insertAfter: resolveTabDropInsertAfter(rects, preview, overData.displayIndex),
      });
    },
    [
      allowCrossPane,
      applyPaneDropEnd,
      applyTabDropEnd,
      dropPreview,
      explorerSidebarPaneId,
      panesById,
      t,
      tabDropPreview,
      toast,
      uiTabs,
      workspace.serverId,
    ],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const activeData = asWorkspaceTabDragItemData(event.active.data.current);
      const overData = asDragOverData(event.over?.data.current);
      setActiveDragData(null);
      if (activeData && overData && event.over) {
        applyDragDrop(event, activeData, overData);
      }
      setDropPreview(null);
      setTabDropPreview(null);
    },
    [applyDragDrop],
  );

  const activeDragTabId = resolveActiveDragTabId(activeDragData);
  const context = useMemo(
    () => ({ activeDragTabId, dropPreview, tabDropPreview, externalDndContext: true }),
    [activeDragTabId, dropPreview, tabDropPreview],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={dropCollisionDetection}
      onDragStart={handleDragStart}
      onDragMove={updateDropPreview}
      onDragOver={updateDropPreview}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <WorkspaceTabDragContext value={context}>{children}</WorkspaceTabDragContext>
      {/* Keep pointer moves and release in the document that owns the drag. */}
      {isDraggingItem && <style>{"iframe { pointer-events: none !important; }"}</style>}
      {createPortal(
        <DragOverlay dropAnimation={null} style={DRAG_OVERLAY_STYLE}>
          <DragOverlayContent
            activeDragData={activeDragData}
            uiTabs={uiTabs}
            workspace={workspace}
            organizationState={organizationState}
          />
        </DragOverlay>,
        getOverlayRoot(),
      )}
    </DndContext>
  );
}

function DragOverlayContent({
  activeDragData,
  uiTabs,
  workspace,
  organizationState,
}: {
  activeDragData: WorkspaceTabDragItemData | null;
  uiTabs: WorkspaceTab[];
  workspace: WorkspaceRef;
  organizationState: SessionOrganization;
}) {
  if (activeDragData?.kind === "workspace-tab") {
    return (
      <DragOverlayTabChip tabId={activeDragData.tabId} uiTabs={uiTabs} workspace={workspace} />
    );
  }
  if (activeDragData?.kind === "workspace-tab-group") {
    return (
      <DragOverlayGroupChip
        groupId={activeDragData.groupId}
        memberTabIds={getDragBlockIds(activeDragData)}
        organizationState={organizationState}
      />
    );
  }
  return null;
}

function DragOverlayTabChip({
  tabId,
  uiTabs,
  workspace,
}: {
  tabId: string;
  uiTabs: WorkspaceTab[];
  workspace: WorkspaceRef;
}) {
  const tab = uiTabs.find((t) => t.tabId === tabId);
  const descriptor = useMemo<WorkspaceTabDescriptor | null>(
    () =>
      tab
        ? {
            key: tab.tabId,
            tabId: tab.tabId,
            kind: tab.target.kind,
            target: tab.target,
          }
        : null,
    [tab],
  );
  if (!descriptor) {
    return null;
  }
  return <DragOverlayTabChipInner tab={descriptor} workspace={workspace} />;
}

function DragOverlayTabChipInner({
  tab,
  workspace,
}: {
  tab: WorkspaceTabDescriptor;
  workspace: WorkspaceRef;
}) {
  const { t } = useTranslation();
  return (
    <WorkspaceTabPresentationResolver tab={tab} workspace={workspace}>
      {(presentation) => {
        const label =
          presentation.titleState === "loading" ? t("common.states.loading") : presentation.label;

        return (
          <View testID="workspace-tab-drag-ghost" style={styles.dragOverlayChip}>
            <WorkspaceTabIcon presentation={presentation} active size={14} backdrop="surface1" />
            <Text numberOfLines={1} style={styles.dragOverlayLabel}>
              {label}
            </Text>
          </View>
        );
      }}
    </WorkspaceTabPresentationResolver>
  );
}

function DragOverlayGroupChip({
  groupId,
  memberTabIds,
  organizationState,
}: {
  groupId: string;
  memberTabIds: readonly string[];
  organizationState: SessionOrganization;
}) {
  const group = organizationState.groups.find((candidate) => candidate.id === groupId);
  const name = group?.name ?? groupId;
  const memberCount = group?.members.length ?? memberTabIds.length;

  return (
    <View testID="workspace-tab-group-drag-ghost" style={styles.dragOverlayChip}>
      <ThemedGroupIcon size={14} />
      <Text numberOfLines={1} style={styles.dragOverlayLabel}>
        {name}
      </Text>
      <Text style={styles.dragOverlayCount}>{memberCount}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  dragOverlayChip: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    maxWidth: 200,
  },
  dragOverlayLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
  },
  dragOverlayCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
}));
