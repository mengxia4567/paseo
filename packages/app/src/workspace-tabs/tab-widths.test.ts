import { describe, expect, it } from "vitest";
import {
  clampWorkspaceTabLiveWidth,
  snapWorkspaceTabWidth,
  workspaceTabWidthAfterResize,
} from "./tab-widths";

describe("workspace tab width helpers", () => {
  it("snaps and clamps live resizing to the tab minimum, full title and manual maximum", () => {
    expect(snapWorkspaceTabWidth(131)).toBe(132);
    expect(clampWorkspaceTabLiveWidth(500, 64, 394)).toBe(394);
    expect(clampWorkspaceTabLiveWidth(500, 64, 500)).toBe(420);
    expect(clampWorkspaceTabLiveWidth(10, 100, 394)).toBe(100);
  });

  it("stores full-title mode when the drag reaches the measured title width", () => {
    expect(workspaceTabWidthAfterResize(393, 394)).toBe("full");
    expect(workspaceTabWidthAfterResize(392, 394)).toBe(392);
  });
});
