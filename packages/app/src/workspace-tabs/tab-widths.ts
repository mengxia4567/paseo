export const WORKSPACE_TAB_WIDTH_MIN = 64;
export const WORKSPACE_TAB_WIDTH_AUTO_MAX = 160;
export const WORKSPACE_TAB_WIDTH_MANUAL_MAX = 420;
const WORKSPACE_TAB_WIDTH_SNAP = 4;

/** `full` sizes the chip to its measured title. A number is a manual pixel width. */
export type WorkspaceTabWidthPreference = number | "full";

export function clampWorkspaceTabManualWidth(width: number): number {
  if (!Number.isFinite(width)) return WORKSPACE_TAB_WIDTH_MIN;
  return Math.min(
    WORKSPACE_TAB_WIDTH_MANUAL_MAX,
    Math.max(WORKSPACE_TAB_WIDTH_MIN, Math.round(width)),
  );
}

export function snapWorkspaceTabWidth(width: number): number {
  return Math.round(width / WORKSPACE_TAB_WIDTH_SNAP) * WORKSPACE_TAB_WIDTH_SNAP;
}

export function clampWorkspaceTabLiveWidth(
  width: number,
  minWidth: number,
  naturalFullWidth: number,
): number {
  const maxWidth = Math.min(naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
  return Math.min(maxWidth, Math.max(minWidth, snapWorkspaceTabWidth(width)));
}

export function workspaceTabWidthAfterResize(
  width: number,
  naturalFullWidth: number,
): WorkspaceTabWidthPreference {
  return width >= naturalFullWidth - 1 ? "full" : width;
}
