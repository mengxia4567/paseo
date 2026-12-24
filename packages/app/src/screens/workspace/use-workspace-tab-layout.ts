import { useMemo } from "react";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import {
  computeWorkspaceTabLayout,
  type WorkspaceTabLayoutMetrics,
  type WorkspaceTabLayoutResult,
} from "@/screens/workspace/workspace-tab-layout";
import type { WorkspaceTabWidthPreference } from "@/workspace-tabs/tab-widths";

interface UseWorkspaceTabLayoutInput {
  tabCount?: number;
  tabLabelWidths?: number[];
  tabMinWidths?: number[];
  tabWidthPreferences?: readonly (WorkspaceTabWidthPreference | undefined)[];
  tabWidthPreviews?: readonly (number | undefined)[];
  viewportWidthOverride?: number | null;
  metrics: WorkspaceTabLayoutMetrics;
  compact: boolean;
}

interface UseWorkspaceTabLayoutResult {
  layout: WorkspaceTabLayoutResult;
}

export function useWorkspaceTabLayout(
  input: UseWorkspaceTabLayoutInput,
): UseWorkspaceTabLayoutResult {
  const { width: viewportWidth } = useViewportSnapshot();
  const resolvedViewportWidth =
    typeof input.viewportWidthOverride === "number" && input.viewportWidthOverride > 0
      ? input.viewportWidthOverride
      : viewportWidth;

  const layout = useMemo(
    () =>
      computeWorkspaceTabLayout({
        viewportWidth: resolvedViewportWidth,
        tabCount: input.tabCount,
        tabLabelWidths: input.tabLabelWidths,
        tabMinWidths: input.tabMinWidths,
        tabWidthPreferences: input.tabWidthPreferences,
        tabWidthPreviews: input.tabWidthPreviews,
        metrics: input.metrics,
        compact: input.compact,
      }),
    [
      input.compact,
      input.metrics,
      input.tabCount,
      input.tabLabelWidths,
      input.tabMinWidths,
      input.tabWidthPreferences,
      input.tabWidthPreviews,
      resolvedViewportWidth,
    ],
  );

  return {
    layout,
  };
}
