import { useCallback, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Text, View } from "react-native";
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
import { WorkspaceTabDragContext } from "./workspace-tab-drag-context";
import { WorkspaceTabDragGhost } from "./workspace-tab-drag-ghost";
import {
  useWorkspaceTabDragSession,
  type WorkspaceTabDragContextInput,
  type WorkspaceTabDropRects,
} from "./workspace-tab-drag-session";
import type { WorkspaceRef } from "@/workspace/ref";
import { suspendBrowserSurfacePointerEvents } from "@/desktop/browser/resident-webviews";
import { getOverlayRoot } from "@/lib/overlay-root";
import { useSessionOrganization } from "@/workspace-tabs/use-session-organization";
import type { SessionOrganization } from "@/workspace-tabs/session-organization";
import type { Theme } from "@/styles/theme";

function resolveDragMoveRects(
  event: Pick<DragMoveEvent, "active" | "over"> | Pick<DragOverEvent, "active" | "over">,
): WorkspaceTabDropRects | null {
  const activeRect = event.active.rect.current.translated;
  const overRect = event.over?.rect;
  return activeRect && overRect ? { activeRect, overRect } : null;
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

// The overlay root ignores the pointer; the dragged tab keeps it so nothing under it hovers.
const DRAG_OVERLAY_STYLE = { pointerEvents: "auto" } as const;
const ThemedGroupIcon = withUnistyles(Layers);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface WorkspaceTabDragScopeProps extends WorkspaceTabDragContextInput {
  children: ReactNode;
  workspace: WorkspaceRef;
}
export function WorkspaceTabDragScope({ children, ...input }: WorkspaceTabDragScopeProps) {
  const { context, session } = useWorkspaceTabDragSession(input);
  const { workspace, uiTabs } = input;
  const { activeDragTabId } = context;
  const organization = useSessionOrganization(workspace.serverId, workspace.workspaceId);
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

  const isDraggingTab = activeDragTabId !== null;
  useEffect(() => {
    if (!isDraggingTab) return undefined;
    return suspendBrowserSurfacePointerEvents();
  }, [isDraggingTab]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => session.start(event.active.data.current),
    [session],
  );
  const handleDragMove = useCallback(
    (event: Pick<DragMoveEvent, "active" | "over"> | Pick<DragOverEvent, "active" | "over">) => {
      session.hover(event.over?.data.current, resolveDragMoveRects(event));
    },
    [session],
  );
  const handleDragEnd = useCallback(
    (event: DragEndEvent) =>
      session.release(event.over?.data.current, resolveDragMoveRects(event) ?? undefined),
    [session],
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={dropCollisionDetection}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragOver={handleDragMove}
      onDragCancel={session.cancel}
      onDragEnd={handleDragEnd}
    >
      <WorkspaceTabDragContext value={context}>{children}</WorkspaceTabDragContext>
      {/* Keep pointer moves and release in the document that owns the drag. */}
      {isDraggingTab && <style>{"iframe { pointer-events: none !important; }"}</style>}
      {createPortal(
        <DragOverlay dropAnimation={null} style={DRAG_OVERLAY_STYLE}>
          {activeDragTabId ? (
            <DragOverlayContent
              activeDragTabId={activeDragTabId}
              uiTabs={uiTabs}
              workspace={workspace}
              organizationState={organization.state}
            />
          ) : null}
        </DragOverlay>,
        getOverlayRoot(),
      )}
    </DndContext>
  );
}

function DragOverlayContent({
  activeDragTabId,
  uiTabs,
  workspace,
  organizationState,
}: {
  activeDragTabId: string;
  uiTabs: WorkspaceTabDragContextInput["uiTabs"];
  workspace: WorkspaceRef;
  organizationState: SessionOrganization;
}) {
  const group = organizationState.groups.find((candidate) => candidate.id === activeDragTabId);
  if (group) {
    return (
      <View testID="workspace-tab-group-drag-ghost" style={styles.dragOverlayChip}>
        <ThemedGroupIcon size={14} uniProps={mutedColorMapping} />
        <Text numberOfLines={1} style={styles.dragOverlayLabel}>
          {group.name}
        </Text>
        <Text style={styles.dragOverlayCount}>{group.members.length}</Text>
      </View>
    );
  }
  return <WorkspaceTabDragGhost tabId={activeDragTabId} uiTabs={uiTabs} workspace={workspace} />;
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
