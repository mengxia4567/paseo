import { COMPACT_CONTENT_WIDTH } from "@/constants/layout";
import {
  WORKSPACE_TAB_WIDTH_MANUAL_MAX,
  type WorkspaceTabWidthPreference,
} from "@/workspace-tabs/tab-widths";

export function shouldUseCompactWorkspaceHeader(width: number): boolean {
  return width < COMPACT_CONTENT_WIDTH;
}

export type WorkspaceTabCloseButtonPolicy = "all" | "none";

export interface WorkspaceTabLayoutMetrics {
  rowHorizontalInset: number;
  actionsReservedWidth: number;
  rowPaddingHorizontal: number;
  tabGap: number;
  minTabWidth: number;
  maxTabWidth?: number;
  tabIconWidth?: number;
  tabContentGap?: number;
  tabHorizontalPadding?: number;
  closeButtonWidth?: number;
}

export interface WorkspaceTabLayoutInput {
  viewportWidth: number;
  /** Official Flexbox path uses the tab count. Personal measured widths take precedence when set. */
  tabCount?: number;
  tabLabelWidths?: number[];
  tabMinWidths?: number[];
  /** Device-local per-tab width choices. Missing entries keep the automatic width. */
  tabWidthPreferences?: readonly (WorkspaceTabWidthPreference | undefined)[];
  /** Transient drag previews. A full-title tab may preview above the 420px manual cap. */
  tabWidthPreviews?: readonly (number | undefined)[];
  metrics: WorkspaceTabLayoutMetrics;
  /**
   * Compact layouts are touch-first. Tabs keep their natural width and the row scrolls as soon as
   * they overflow, so a label is never squeezed to make room; chips carry no inline close because a
   * narrow X beside the label is easy to hit by accident and the tab's long-press menu closes it.
   */
  compact: boolean;
}

export interface WorkspaceTabLayoutItem {
  width: number;
  showLabel: boolean;
}

export interface WorkspaceTabLayoutResult {
  items: WorkspaceTabLayoutItem[];
  closeButtonPolicy: WorkspaceTabCloseButtonPolicy;
  requiresHorizontalScrollFallback: boolean;
}

export function retainWorkspaceTabMeasuredWidth(
  currentWidth: number,
  measuredWidth: number,
): number {
  if (measuredWidth <= 0 || Math.abs(currentWidth - measuredWidth) <= 1) {
    return currentWidth;
  }
  return measuredWidth;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export function computeWorkspaceTabChromeWidth(
  metrics: Pick<
    WorkspaceTabLayoutMetrics,
    "tabIconWidth" | "tabContentGap" | "tabHorizontalPadding" | "closeButtonWidth"
  >,
): number {
  return (
    (metrics.tabIconWidth ?? 0) +
    (metrics.tabContentGap ?? 0) +
    (metrics.tabHorizontalPadding ?? 0) * 2 +
    (metrics.closeButtonWidth ?? 0)
  );
}

export function computeWorkspaceTabMinimumWidth(
  tabMinWidth: number | undefined,
  metrics: Pick<WorkspaceTabLayoutMetrics, "minTabWidth" | "maxTabWidth">,
): number {
  return clamp(
    tabMinWidth ?? metrics.minTabWidth,
    metrics.minTabWidth,
    metrics.maxTabWidth ?? metrics.minTabWidth,
  );
}

/** Unclamped title width: `max(minimumWidth, tabChromeWidth + tabLabelWidth)`. */
export function computeWorkspaceTabFullWidth(
  tabLabelWidth: number,
  minimumWidth: number,
  tabChromeWidth: number,
): number {
  return Math.max(minimumWidth, tabChromeWidth + tabLabelWidth);
}

function computeOfficialWorkspaceTabLayout(
  input: WorkspaceTabLayoutInput,
  tabCount: number,
): WorkspaceTabLayoutResult {
  const closeButtonPolicy: WorkspaceTabCloseButtonPolicy = input.compact ? "none" : "all";
  if (tabCount === 0) {
    return {
      items: [],
      closeButtonPolicy,
      requiresHorizontalScrollFallback: false,
    };
  }

  // Compact layouts keep tabs at their natural width inside the horizontal scroll view so touch
  // labels are never squeezed.
  if (input.compact) {
    return {
      items: [],
      closeButtonPolicy,
      requiresHorizontalScrollFallback: true,
    };
  }

  const availableWidth = Math.max(
    0,
    input.viewportWidth - input.metrics.rowHorizontalInset * 2 - input.metrics.actionsReservedWidth,
  );
  // Every tab slot carries tabGap/2 horizontal margin on each side.
  const rowOverhead = input.metrics.rowPaddingHorizontal * 2 + tabCount * input.metrics.tabGap;
  const availableTabsWidth = Math.max(0, availableWidth - rowOverhead);
  const minimumTotalWidth = input.metrics.minTabWidth * tabCount;

  // Pointer layouts let Flexbox/Yoga shrink chips down to the clickable minimum and switch to
  // horizontal scrolling once even the minimums do not fit.
  return {
    items: [],
    closeButtonPolicy,
    requiresHorizontalScrollFallback: availableTabsWidth < minimumTotalWidth,
  };
}

export function computeWorkspaceTabLayout(
  input: WorkspaceTabLayoutInput,
): WorkspaceTabLayoutResult {
  if (!input.tabLabelWidths) {
    return computeOfficialWorkspaceTabLayout(input, input.tabCount ?? 0);
  }

  const tabLabelWidths = input.tabLabelWidths;
  const tabCount = tabLabelWidths.length;
  const closeButtonPolicy: WorkspaceTabCloseButtonPolicy = input.compact ? "none" : "all";
  if (tabCount === 0) {
    return {
      items: [],
      closeButtonPolicy,
      requiresHorizontalScrollFallback: false,
    };
  }

  const availableWidth = Math.max(
    0,
    input.viewportWidth - input.metrics.rowHorizontalInset * 2 - input.metrics.actionsReservedWidth,
  );
  const rowOverhead =
    input.metrics.rowPaddingHorizontal * 2 + Math.max(tabCount - 1, 0) * input.metrics.tabGap;
  const availableTabsWidth = Math.max(0, availableWidth - rowOverhead);
  const tabChromeWidth = computeWorkspaceTabChromeWidth(input.metrics);
  const maxTabWidth = input.metrics.maxTabWidth ?? Number.POSITIVE_INFINITY;
  const minimumWidths = tabLabelWidths.map((_, index) =>
    computeWorkspaceTabMinimumWidth(input.tabMinWidths?.[index], input.metrics),
  );
  const naturalWidths = tabLabelWidths.map((labelWidth, index) =>
    clamp(tabChromeWidth + labelWidth, minimumWidths[index]!, maxTabWidth),
  );
  const fullWidths = tabLabelWidths.map((labelWidth, index) =>
    computeWorkspaceTabFullWidth(labelWidth, minimumWidths[index]!, tabChromeWidth),
  );
  const resolvedMaxWidths = tabLabelWidths.map((_, index) => {
    if (typeof input.tabWidthPreviews?.[index] === "number") return fullWidths[index]!;
    const preference = input.tabWidthPreferences?.[index];
    if (preference === "full") return fullWidths[index]!;
    if (typeof preference === "number") {
      return Math.max(
        minimumWidths[index]!,
        Math.min(fullWidths[index]!, WORKSPACE_TAB_WIDTH_MANUAL_MAX),
      );
    }
    return maxTabWidth;
  });
  const fixedWidths = tabLabelWidths.map((_, index) => {
    const preview = input.tabWidthPreviews?.[index];
    if (typeof preview === "number") {
      return clamp(preview, minimumWidths[index]!, fullWidths[index]!);
    }
    const preference = input.tabWidthPreferences?.[index];
    if (preference === "full") return fullWidths[index]!;
    if (typeof preference === "number") {
      return clamp(preference, minimumWidths[index]!, resolvedMaxWidths[index]!);
    }
    return null;
  });
  const fixedTotalWidth = fixedWidths.reduce<number>((total, width) => total + (width ?? 0), 0);
  const autoNaturalTotalWidth = naturalWidths.reduce(
    (total, width, index) => total + (fixedWidths[index] === null ? width : 0),
    0,
  );
  const autoMinimumTotalWidth = minimumWidths.reduce(
    (total, width, index) => total + (fixedWidths[index] === null ? width : 0),
    0,
  );
  const naturalTotalWidth = fixedTotalWidth + autoNaturalTotalWidth;
  const minimumTotalWidth = fixedTotalWidth + autoMinimumTotalWidth;
  // A row that scrolls has no reason to truncate: the tabs keep their natural widths and the
  // viewport pans over them. Pointer layouts first shrink toward the clickable minimum and scroll
  // only once even that does not fit; compact layouts skip the shrink.
  const requiresHorizontalScrollFallback = input.compact
    ? naturalTotalWidth > availableTabsWidth
    : availableTabsWidth < minimumTotalWidth;

  let resolvedWidths = naturalWidths.map((width, index) => fixedWidths[index] ?? width);
  if (
    !requiresHorizontalScrollFallback &&
    !input.compact &&
    naturalTotalWidth > availableTabsWidth
  ) {
    const widthToRemove = naturalTotalWidth - availableTabsWidth;
    const shrinkCapacity = autoNaturalTotalWidth - autoMinimumTotalWidth;
    if (shrinkCapacity > 0) {
      const shrinkRatio = widthToRemove / shrinkCapacity;
      resolvedWidths = naturalWidths.map((width, index) => {
        const fixed = fixedWidths[index];
        if (fixed !== null) return fixed;
        return width - (width - minimumWidths[index]!) * shrinkRatio;
      });
    }
  }

  const roundedWidths = resolvedWidths.map((width, index) =>
    Math.round(clamp(width, minimumWidths[index]!, resolvedMaxWidths[index]!)),
  );

  return {
    items: roundedWidths.map((width) => ({
      width,
      showLabel: width > tabChromeWidth,
    })),
    closeButtonPolicy,
    requiresHorizontalScrollFallback,
  };
}

export function selectWorkspaceChrome<Compact, Full>(input: {
  width: number | null;
  compact: Compact;
  full: Full;
}): Compact | Full {
  const compact = input.width !== null && shouldUseCompactWorkspaceHeader(input.width);
  return compact ? input.compact : input.full;
}

// A count badge is only 16pt wide. Native popovers need a content width floor
// because their scrolling tab list does not contribute an intrinsic width.
export const workspaceTabSwitcherPopoverLayout = { desktopMinWidth: 320 } as const;
