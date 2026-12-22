import type { WorkspaceTabDragItemData } from "./workspace-tab-drag-data";

export type WorkspaceTabDropDestinationKind =
  | "workspace-tab"
  | "workspace-tab-group"
  | "split-pane-drop";

export interface WorkspaceTabDropDestination {
  kind: WorkspaceTabDropDestinationKind;
  paneId: string;
  pinned?: boolean;
}

export type WorkspaceTabDropBlockReason = "pinned" | "unpinned";

export interface WorkspaceTabDropEvaluation {
  accepted: boolean;
  blockedReason?: WorkspaceTabDropBlockReason;
}

/** Backwards-compatible pane-level check. Prefer evaluateWorkspaceTabDrop for drag data. */
export function acceptsWorkspaceTabDrop(
  allowCrossPane: boolean,
  sourcePaneId: string,
  destination: Pick<WorkspaceTabDropDestination, "kind" | "paneId">,
): boolean {
  if (destination.kind === "split-pane-drop") {
    return allowCrossPane;
  }
  return allowCrossPane || sourcePaneId === destination.paneId;
}

export function evaluateWorkspaceTabDrop(input: {
  allowCrossPane: boolean;
  active: WorkspaceTabDragItemData;
  over: WorkspaceTabDropDestination;
}): WorkspaceTabDropEvaluation {
  const { active, allowCrossPane, over } = input;
  const samePane = active.paneId === over.paneId;
  const activePinned = active.pinned === true;

  if (over.kind === "split-pane-drop") {
    return { accepted: active.kind === "workspace-tab" && !activePinned && allowCrossPane };
  }

  const overPinned = over.pinned === true;
  if (samePane && activePinned !== overPinned) {
    return {
      accepted: false,
      blockedReason: activePinned ? "pinned" : "unpinned",
    };
  }

  if (active.kind === "workspace-tab-group") {
    return { accepted: samePane };
  }

  if (!samePane) {
    if (activePinned || overPinned) {
      return { accepted: false };
    }
    // Groups are not cross-pane targets until cross-pane membership is defined.
    return { accepted: over.kind !== "workspace-tab-group" && allowCrossPane };
  }

  return { accepted: true };
}
