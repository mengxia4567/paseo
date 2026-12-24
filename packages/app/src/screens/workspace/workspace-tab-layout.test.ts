import { buildDesktopFrameStyle } from "@/components/ui/combobox-frame-style";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceTabChipBackdrop } from "@/screens/workspace/workspace-tab-chip-backdrop";
import { darkPureBlackTheme, darkTheme, lightTheme } from "@/styles/theme";
import {
  workspaceTabSwitcherPopoverLayout,
  selectWorkspaceChrome,
  computeWorkspaceTabChromeWidth,
  computeWorkspaceTabFullWidth,
  computeWorkspaceTabLayout,
  computeWorkspaceTabMinimumWidth,
  retainWorkspaceTabMeasuredWidth,
} from "@/screens/workspace/workspace-tab-layout";

const metrics = {
  rowHorizontalInset: 0,
  actionsReservedWidth: 120,
  rowPaddingHorizontal: 8,
  tabGap: 4,
  minTabWidth: 64,
  maxTabWidth: 160,
  tabIconWidth: 14,
  tabContentGap: 4,
  tabHorizontalPadding: 8,
  closeButtonWidth: 0,
};

const officialMetrics = {
  rowHorizontalInset: 0,
  actionsReservedWidth: 120,
  rowPaddingHorizontal: 8,
  tabGap: 4,
  minTabWidth: 64,
};

describe("computeWorkspaceTabLayout", () => {
  it("fits pointer tabs without horizontal scrolling when space is available", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabCount: 3,
      metrics: officialMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("fits tabs at the exact clickable minimum boundary", () => {
    // 120 (actions) + 16 (row padding) + 4*4 (tab gaps) + 4*64 (min widths) = 408
    const result = computeWorkspaceTabLayout({
      viewportWidth: 408,
      tabCount: 4,
      metrics: officialMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("switches to horizontal scrolling once minimums no longer fit", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 407,
      tabCount: 4,
      metrics: officialMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
  });

  it("uses horizontal scrolling and no inline close on compact layouts", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 600,
      tabCount: 3,
      metrics: officialMetrics,
      compact: true,
    });

    expect(result.closeButtonPolicy).toBe("none");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
  });

  it("does not scroll when there are no tabs", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabCount: 0,
      metrics: officialMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("keeps each tab at its natural content width when space is available", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [56, 70, 49],
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items).toHaveLength(3);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([90, 104, 83]);
  });

  it("lets short labels use their content width below the old 96px floor", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 300,
      tabLabelWidths: [29, 52],
      metrics: { ...metrics, actionsReservedWidth: 36 },
      compact: false,
    });
    expect(result.items).toEqual([
      { width: 64, showLabel: true },
      { width: 86, showLabel: true },
    ]);
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("sizes a single tab between the minimum and maximum from its content", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [105],
      metrics,
      compact: false,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([139]);
  });

  it("shrinks natural widths proportionally without crossing the clickable minimum", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 460,
      tabLabelWidths: [168, 84, 56],
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([132, 102, 82]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("caps long tabs at the maximum width", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1004,
      tabLabelWidths: [280, 280, 280, 280],
      metrics: {
        ...metrics,
        actionsReservedWidth: 44,
        rowPaddingHorizontal: 0,
        tabGap: 0,
      },
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([160, 160, 160, 160]);
  });

  it("keeps every tab at the clickable minimum at the exact fit boundary", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 404,
      tabLabelWidths: [98, 98, 98, 98],
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([64, 64, 64, 64]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("scrolls at natural widths rather than shrinking below the clickable minimum", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 403,
      tabLabelWidths: [98, 98, 98, 98],
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([132, 132, 132, 132]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("keeps the group count and disclosure space when neighboring tabs shrink", () => {
    const input = {
      tabLabelWidths: [98, 98],
      tabMinWidths: [92, 64],
      metrics,
      compact: false,
    };
    const exactFit = computeWorkspaceTabLayout({ ...input, viewportWidth: 296 });
    expect(exactFit.requiresHorizontalScrollFallback).toBe(false);
    expect(exactFit.items.map(({ width }) => width)).toEqual([92, 64]);

    const tooNarrow = computeWorkspaceTabLayout({ ...input, viewportWidth: 295 });
    expect(tooNarrow.requiresHorizontalScrollFallback).toBe(true);
    expect(tooNarrow.items.map(({ width }) => width)).toEqual([132, 132]);
  });

  it("keeps natural widths and no inline close on compact layouts while the tabs fit", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 600,
      tabLabelWidths: [56, 70, 49],
      metrics,
      compact: true,
    });

    expect(result.closeButtonPolicy).toBe("none");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([90, 104, 83]);
  });

  it("scrolls compact layouts as soon as natural widths overflow instead of squeezing labels", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 460,
      tabLabelWidths: [168, 84, 56],
      metrics,
      compact: true,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([160, 118, 90]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("returns empty layout details when there are no tabs", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [],
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items).toEqual([]);
  });

  it("uses rendered label width rather than character count", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [68, 104],
      metrics,
      compact: false,
    });

    expect(result.items.map((item) => item.width)).toEqual([102, 138]);
  });

  it("lets a full-title tab exceed the automatic maximum and keep its measured width", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 900,
      tabLabelWidths: [360],
      tabWidthPreferences: ["full"],
      metrics,
      compact: false,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items).toEqual([{ width: 394, showLabel: true }]);
  });

  it("scrolls instead of clipping or shrinking a full-title tab", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 320,
      tabLabelWidths: [360],
      tabWidthPreferences: ["full"],
      metrics,
      compact: false,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items).toEqual([{ width: 394, showLabel: true }]);
  });

  it("keeps full-title widths past the manual maximum", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 900,
      tabLabelWidths: [600],
      tabWidthPreferences: ["full"],
      metrics,
      compact: false,
    });

    expect(result.items).toEqual([{ width: 634, showLabel: true }]);
  });

  it("lets a live full-title drag preview stay above 420 until it commits", () => {
    const preview = computeWorkspaceTabLayout({
      viewportWidth: 900,
      tabLabelWidths: [600],
      tabWidthPreferences: ["full"],
      tabWidthPreviews: [600],
      metrics,
      compact: false,
    });
    expect(preview.items).toEqual([{ width: 600, showLabel: true }]);

    const committed = computeWorkspaceTabLayout({
      viewportWidth: 900,
      tabLabelWidths: [600],
      tabWidthPreferences: [420],
      metrics,
      compact: false,
    });
    expect(committed.items).toEqual([{ width: 420, showLabel: true }]);
  });

  it("sizes a full title from the same chrome, minimum, and label formula TabStrip uses", () => {
    const chrome = computeWorkspaceTabChromeWidth(metrics);
    expect(chrome).toBe(34);
    expect(computeWorkspaceTabMinimumWidth(undefined, metrics)).toBe(64);
    expect(computeWorkspaceTabMinimumWidth(100, metrics)).toBe(100);
    expect(computeWorkspaceTabFullWidth(360, 64, chrome)).toBe(394);
    expect(computeWorkspaceTabFullWidth(10, 66, chrome)).toBe(66);
  });

  it("keeps manual widths fixed while only automatic tabs absorb shrinking", () => {
    const input = {
      viewportWidth: 460,
      tabLabelWidths: [300, 160],
      tabWidthPreferences: [260, undefined] as const,
      metrics,
      compact: false,
    };
    const result = computeWorkspaceTabLayout(input);

    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map(({ width }) => width)).toEqual([260, 160]);

    const fitting = computeWorkspaceTabLayout({ ...input, viewportWidth: 500 });
    expect(fitting.requiresHorizontalScrollFallback).toBe(false);
    expect(fitting.items.map(({ width }) => width)).toEqual([260, 100]);
  });

  it("clamps manual widths to each tab minimum and the practical manual maximum", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1600,
      tabLabelWidths: [500, 500],
      tabMinWidths: [100, 64],
      tabWidthPreferences: [40, 700],
      metrics,
      compact: false,
    });

    expect(result.items.map(({ width }) => width)).toEqual([100, 420]);
  });

  it("handles a row made entirely of fixed widths without dividing by zero", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 300,
      tabLabelWidths: [200, 200],
      tabWidthPreferences: [240, 240],
      metrics,
      compact: false,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map(({ width }) => width)).toEqual([234, 234]);
  });
});

describe("retainWorkspaceTabMeasuredWidth", () => {
  it("retains the last usable width while a retained panel is hidden", () => {
    expect(retainWorkspaceTabMeasuredWidth(720, 0)).toBe(720);
  });

  it("accepts the next usable layout width", () => {
    expect(retainWorkspaceTabMeasuredWidth(720, 640)).toBe(640);
  });
});

describe("resolveWorkspaceTabChipBackdrop", () => {
  const themes = { light: lightTheme, dark: darkTheme, pureBlack: darkPureBlackTheme };
  const rails = {
    sidebar: "surfaceSidebar",
    surface: "surface0",
  } as const;

  it("paints the active chip in a colour the rail does not already use, in every theme", () => {
    for (const [, theme] of Object.entries(themes)) {
      for (const [rail, resting] of Object.entries(rails) as Array<
        [keyof typeof rails, (typeof rails)[keyof typeof rails]]
      >) {
        const active = resolveWorkspaceTabChipBackdrop({
          rail,
          isActiveFocused: true,
          isFilled: true,
        });
        const filled = resolveWorkspaceTabChipBackdrop({
          rail,
          isActiveFocused: false,
          isFilled: true,
        });
        expect(theme.colors[active]).not.toBe(theme.colors[resting]);
        expect(theme.colors[filled]).not.toBe(theme.colors[resting]);
        expect(theme.colors[active]).not.toBe(theme.colors[filled]);
      }
    }
  });

  it("rests on the rail surface when the chip is neither active nor hovered", () => {
    expect(
      resolveWorkspaceTabChipBackdrop({ rail: "sidebar", isActiveFocused: false, isFilled: false }),
    ).toBe("surfaceSidebar");
    expect(
      resolveWorkspaceTabChipBackdrop({ rail: "surface", isActiveFocused: false, isFilled: false }),
    ).toBe("surface0");
  });
});

import { shouldUseCompactWorkspaceHeader } from "./workspace-tab-layout";
it.each([
  [349, true],
  [499, true],
  [500, false],
  [800, false],
])("workspace width %s selects compact=%s", (width, compact) => {
  expect(shouldUseCompactWorkspaceHeader(width)).toBe(compact);
});

describe("desktop pane chrome", () => {
  it("replaces the pane header and rail together at the pane width boundary", () => {
    const full = ["workspace header", "pane tab rail"];
    expect(selectWorkspaceChrome({ width: 440, compact: "pane dropdown", full })).toBe(
      "pane dropdown",
    );
    expect(selectWorkspaceChrome({ width: 500, compact: "pane dropdown", full })).toBe(full);
    expect(selectWorkspaceChrome({ width: null, compact: "pane dropdown", full })).toBe(full);
  });
});

it("gives the tab switcher a readable popover width independent of its 16pt count badge", () => {
  const frame = buildDesktopFrameStyle({
    desktopMinWidth: workspaceTabSwitcherPopoverLayout.desktopMinWidth,
    desktopLockWidth: false,
    referenceWidth: 16,
    desktopFixedHeight: undefined,
    desktopPositionStyle: {},
    shouldHideDesktopContent: false,
    availableHeight: 600,
  }) as Array<{ minWidth?: number }>;
  expect(frame[0].minWidth).toBeGreaterThanOrEqual(320);
});
