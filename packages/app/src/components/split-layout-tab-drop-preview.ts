import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

export interface TabDropPreview {
  paneId: string;
  insertionIndex: number;
  indicatorIndex: number;
}

interface ComputeTabDropPreviewInput {
  activePaneId: string;
  activeTabId: string;
  overPaneId: string;
  overTabId: string;
  targetTabs: WorkspaceTabDescriptor[];
  activeRect: {
    left: number;
    width: number;
  };
  overRect: {
    left: number;
    width: number;
  };
}

interface ComputeDisplayTabDropPreviewInput {
  activePaneId: string;
  activeDisplayIndex?: number;
  overPaneId: string;
  overDisplayIndex: number;
  displayCount: number;
  activeRect: {
    left: number;
    width: number;
  };
  overRect: {
    left: number;
    width: number;
  };
}

export function computeTabDropPreview(input: ComputeTabDropPreviewInput): TabDropPreview | null {
  const targetIndex = input.targetTabs.findIndex((tab) => tab.tabId === input.overTabId);
  if (targetIndex < 0 || input.overRect.width <= 0) {
    return null;
  }

  const activeCenterX = input.activeRect.left + input.activeRect.width / 2;
  const overCenterX = input.overRect.left + input.overRect.width / 2;
  const insertAfterTarget = activeCenterX >= overCenterX;

  const indicatorIndex = targetIndex + (insertAfterTarget ? 1 : 0);
  let insertionIndex = indicatorIndex;
  if (input.activePaneId === input.overPaneId) {
    const sourceIndex = input.targetTabs.findIndex((tab) => tab.tabId === input.activeTabId);
    if (sourceIndex < 0) {
      return null;
    }
    if (sourceIndex < insertionIndex) {
      insertionIndex -= 1;
    }
    insertionIndex = Math.max(0, Math.min(input.targetTabs.length - 1, insertionIndex));
  }

  return {
    paneId: input.overPaneId,
    insertionIndex,
    indicatorIndex,
  };
}

/**
 * Computes a preview against the displayed item sequence, which includes groups and closed
 * placeholders. `indicatorIndex` is in display space; same-pane `insertionIndex` uses display-space
 * array-move semantics.
 */
export function computeDisplayTabDropPreview(
  input: ComputeDisplayTabDropPreviewInput,
): TabDropPreview | null {
  const { displayCount, overDisplayIndex, overRect } = input;
  if (
    !Number.isInteger(displayCount) ||
    displayCount <= 0 ||
    !Number.isInteger(overDisplayIndex) ||
    overDisplayIndex < 0 ||
    overDisplayIndex >= displayCount ||
    overRect.width <= 0
  ) {
    return null;
  }

  const samePane = input.activePaneId === input.overPaneId;
  if (
    samePane &&
    input.activeDisplayIndex !== undefined &&
    (!Number.isInteger(input.activeDisplayIndex) ||
      input.activeDisplayIndex < 0 ||
      input.activeDisplayIndex >= displayCount)
  ) {
    return null;
  }

  const activeCenterX = input.activeRect.left + input.activeRect.width / 2;
  const overCenterX = overRect.left + overRect.width / 2;
  const insertAfterTarget = activeCenterX >= overCenterX;
  const indicatorIndex = overDisplayIndex + (insertAfterTarget ? 1 : 0);

  let insertionIndex = indicatorIndex;
  if (samePane && input.activeDisplayIndex !== undefined) {
    if (input.activeDisplayIndex < insertionIndex) {
      insertionIndex -= 1;
    }
    insertionIndex = Math.max(0, Math.min(displayCount - 1, insertionIndex));
  } else if (samePane) {
    insertionIndex = Math.max(0, Math.min(displayCount - 1, insertionIndex));
  }

  return {
    paneId: input.overPaneId,
    insertionIndex,
    indicatorIndex,
  };
}
