import { describe, expect, it } from "vitest";
import {
  clampWorkspaceTabLiveWidth,
  snapWorkspaceTabWidth,
  stepWorkspaceTabWidth,
  workspaceTabManualWidth,
  workspaceTabWidthMode,
  workspaceTabWidthAfterResize,
} from "./tab-widths";

describe("workspace tab width helpers", () => {
  it("snaps and clamps live resizing to the tab minimum, full title and manual maximum", () => {
    expect(snapWorkspaceTabWidth(131)).toBe(132);
    expect(clampWorkspaceTabLiveWidth(500, 64, 394)).toBe(394);
    expect(clampWorkspaceTabLiveWidth(500, 64, 500)).toBe(420);
    expect(clampWorkspaceTabLiveWidth(10, 100, 394)).toBe(100);
  });

  it("keeps a full-title tab's preview above 420px instead of jumping to the manual cap", () => {
    expect(clampWorkspaceTabLiveWidth(670, 64, 680, "full")).toBe(672);
    expect(clampWorkspaceTabLiveWidth(500, 64, 680, 384)).toBe(420);
  });

  it("stores full-title mode when the drag reaches the measured title width", () => {
    expect(workspaceTabWidthAfterResize(393, 394)).toBe("full");
    expect(workspaceTabWidthAfterResize(392, 394)).toBe(392);
  });

  it("lands long full-title drags under the 420px cap without clamping short titles", () => {
    expect(workspaceTabWidthAfterResize(668, 680)).toBe(420);
    expect(workspaceTabWidthAfterResize(300, 680)).toBe(300);
    expect(workspaceTabWidthAfterResize(120, 120)).toBe("full");
    expect(workspaceTabWidthAfterResize(220, 120)).toBe("full");
    expect(workspaceTabWidthAfterResize(100, 300, 88)).toBe(100);
    expect(workspaceTabWidthAfterResize(70, 300, 88)).toBe(88);
  });

  it("selects the manual cap but never beyond a short title's natural width", () => {
    expect(workspaceTabManualWidth(680)).toBe(420);
    expect(workspaceTabManualWidth(180)).toBe(180);
    expect(workspaceTabWidthMode(undefined)).toBe("auto");
    expect(workspaceTabWidthMode(300)).toBe("manual");
    expect(workspaceTabWidthMode("full")).toBe("full");
  });

  it("routes keyboard and menu steps through the same full-title conversion", () => {
    expect(
      stepWorkspaceTabWidth({
        width: 680,
        delta: -4,
        minWidth: 64,
        naturalFullWidth: 680,
        preference: "full",
      }),
    ).toBe(420);
    expect(
      stepWorkspaceTabWidth({
        width: 680,
        delta: 4,
        minWidth: 64,
        naturalFullWidth: 680,
        preference: "full",
      }),
    ).toBe("full");
    expect(
      stepWorkspaceTabWidth({
        width: 200,
        delta: -32,
        minWidth: 64,
        naturalFullWidth: 200,
        preference: "full",
      }),
    ).toBe(168);
    expect(
      stepWorkspaceTabWidth({
        width: 416,
        delta: 32,
        minWidth: 64,
        naturalFullWidth: 680,
        preference: 416,
      }),
    ).toBe(420);
  });
});
