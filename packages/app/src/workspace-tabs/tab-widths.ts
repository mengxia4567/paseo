export const WORKSPACE_TAB_WIDTH_MIN = 64;
export const WORKSPACE_TAB_WIDTH_AUTO_MAX = 160;
export const WORKSPACE_TAB_WIDTH_MANUAL_MAX = 420;
const WORKSPACE_TAB_WIDTH_SNAP = 4;

/** `full` sizes the chip to its measured title. A number is a manual pixel width. */
export type WorkspaceTabWidthPreference = number | "full";
export type WorkspaceTabWidthMode = "auto" | "manual" | "full";

export function workspaceTabWidthMode(
  preference: WorkspaceTabWidthPreference | undefined,
): WorkspaceTabWidthMode {
  if (preference === "full") return "full";
  if (typeof preference === "number") return "manual";
  return "auto";
}

export function clampWorkspaceTabManualWidth(width: number): number {
  if (!Number.isFinite(width)) return WORKSPACE_TAB_WIDTH_MIN;
  return Math.min(
    WORKSPACE_TAB_WIDTH_MANUAL_MAX,
    Math.max(WORKSPACE_TAB_WIDTH_MIN, Math.round(width)),
  );
}

/** Clamps a manual width to the tab's own minimum and natural width, and to the 420px cap. */
export function clampWorkspaceTabManualWidthForTab(
  width: number,
  minWidth = WORKSPACE_TAB_WIDTH_MIN,
  naturalFullWidth = WORKSPACE_TAB_WIDTH_MANUAL_MAX,
): number {
  const maxWidth = Math.max(minWidth, Math.min(naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX));
  if (!Number.isFinite(width)) return minWidth;
  return Math.min(maxWidth, Math.max(minWidth, Math.round(width)));
}

export function snapWorkspaceTabWidth(width: number): number {
  return Math.round(width / WORKSPACE_TAB_WIDTH_SNAP) * WORKSPACE_TAB_WIDTH_SNAP;
}

/**
 * Clamps a live drag preview. A full-title tab keeps its natural range while previewing so the
 * first pointer move does not collapse to the 420px manual cap; commits go through
 * `workspaceTabWidthAfterResize`.
 */
export function clampWorkspaceTabLiveWidth(
  width: number,
  minWidth: number,
  naturalFullWidth: number,
  preference?: WorkspaceTabWidthPreference,
): number {
  const maxWidth =
    preference === "full"
      ? naturalFullWidth
      : Math.min(naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX);
  return Math.min(maxWidth, Math.max(minWidth, snapWorkspaceTabWidth(width)));
}

/** The width a manual mode switch selects: the 420px cap, clamped to the title's natural width. */
export function workspaceTabManualWidth(
  naturalFullWidth: number,
  minWidth = WORKSPACE_TAB_WIDTH_MIN,
): number {
  return clampWorkspaceTabManualWidthForTab(
    Math.min(naturalFullWidth, WORKSPACE_TAB_WIDTH_MANUAL_MAX),
    minWidth,
    naturalFullWidth,
  );
}

export function workspaceTabWidthAfterResize(
  width: number,
  naturalFullWidth: number,
  minWidth = WORKSPACE_TAB_WIDTH_MIN,
): WorkspaceTabWidthPreference {
  if (width >= naturalFullWidth - 1) return "full";
  return clampWorkspaceTabManualWidthForTab(width, minWidth, naturalFullWidth);
}

/**
 * The shared conversion for keyboard steps and menu actions. Live previews use
 * `clampWorkspaceTabLiveWidth`; the committed value always lands in auto/manual/full.
 */
export function stepWorkspaceTabWidth(input: {
  width: number;
  delta: number;
  minWidth: number;
  naturalFullWidth: number;
  preference: WorkspaceTabWidthPreference | undefined;
}): WorkspaceTabWidthPreference {
  const { width, delta, minWidth, naturalFullWidth, preference } = input;
  if (preference === "full" && delta > 0) return "full";
  const next = clampWorkspaceTabLiveWidth(width + delta, minWidth, naturalFullWidth, preference);
  return workspaceTabWidthAfterResize(next, naturalFullWidth, minWidth);
}
