import { describe, expect, it } from "vitest";
import {
  buildMacUpdateInstallerScript,
  lipoArchForNodeArch,
  resolveMacBundlePath,
} from "./personal-mac-install";

describe("personal Mac install helpers", () => {
  it("resolves the app bundle from the executable path", () => {
    expect(resolveMacBundlePath("/Applications/Paseo.app/Contents/MacOS/Paseo")).toBe(
      "/Applications/Paseo.app",
    );
  });

  it("maps Electron architectures to lipo names", () => {
    expect(lipoArchForNodeArch("arm64")).toBe("arm64");
    expect(lipoArchForNodeArch("x64")).toBe("x86_64");
  });

  it("builds a helper that waits for quit and restores the old bundle on failure", () => {
    const script = buildMacUpdateInstallerScript();
    expect(script).toContain('while kill -0 "$app_pid"');
    expect(script).toContain('mv "$target" "$backup"');
    expect(script).toContain('mv "$staged_app" "$target"');
    expect(script).toContain('open "$target"');
  });
});
