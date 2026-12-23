import type { TFunction } from "i18next";
import { WORKSPACE_TAB_WIDTH_MANUAL_MAX, type WorkspaceTabWidthMode } from "./tab-widths";

export function workspaceTabWidthModeLabel(mode: WorkspaceTabWidthMode, t: TFunction): string {
  if (mode === "full") return t("workspace.tabs.menu.widthFull");
  if (mode === "manual") {
    return t("workspace.tabs.menu.widthManual", { max: WORKSPACE_TAB_WIDTH_MANUAL_MAX });
  }
  return t("workspace.tabs.menu.widthAuto");
}

export function workspaceTabWidthHint(mode: WorkspaceTabWidthMode, t: TFunction): string {
  if (mode === "manual") {
    return t("workspace.tabs.menu.widthManualHint", { max: WORKSPACE_TAB_WIDTH_MANUAL_MAX });
  }
  if (mode === "full") return t("workspace.tabs.menu.widthFullHint");
  return t("workspace.tabs.menu.widthAutoHint");
}

export function workspaceTabWidthReadout(
  mode: WorkspaceTabWidthMode,
  width: number,
  t: TFunction,
): string {
  return t("workspace.tabs.menu.widthReadout", {
    mode: workspaceTabWidthModeLabel(mode, t),
    width: Math.round(width),
  });
}
