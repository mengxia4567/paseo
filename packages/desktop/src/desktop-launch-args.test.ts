import { describe, expect, it } from "vitest";
import { getDesktopLaunchArgs } from "./desktop-launch-args";

describe("getDesktopLaunchArgs", () => {
  it("returns everything after the executable for a packaged app", () => {
    expect(
      getDesktopLaunchArgs({ argv: ["/usr/bin/Paseo", "daemon", "status"], isDefaultApp: false }),
    ).toEqual(["daemon", "status"]);
  });

  it("strips personal Mac update handshake flags from GUI launches", () => {
    expect(
      getDesktopLaunchArgs({
        argv: [
          "/Applications/Paseo.app/Contents/MacOS/Paseo",
          "--paseo-update-nonce=0123456789abcdef0123456789abcdef",
          "--paseo-update-receipt=/Applications/.paseo-update-stage-38-0123456789abcdef0123456789abcdef/receipt-0123456789abcdef0123456789abcdef.json",
        ],
        isDefaultApp: false,
      }),
    ).toEqual([]);
  });

  it("strips Electron switches before, between and after CLI arguments", () => {
    expect(
      getDesktopLaunchArgs({
        argv: [
          "/usr/bin/Paseo",
          "--no-sandbox",
          "daemon",
          "start",
          "--remote-debugging-port=9",
          "--no-sandbox",
        ],
        isDefaultApp: false,
      }),
    ).toEqual(["daemon", "start"]);
  });

  it("keeps Electron-like values after the -- terminator", () => {
    expect(
      getDesktopLaunchArgs({
        argv: [
          "/usr/bin/Paseo",
          "--no-sandbox",
          "terminal",
          "send-keys",
          "--",
          "--disable-gpu",
          "Enter",
        ],
        isDefaultApp: false,
      }),
    ).toEqual(["terminal", "send-keys", "--", "--disable-gpu", "Enter"]);
  });

  it("skips the development entrypoint and the switches before it", () => {
    expect(
      getDesktopLaunchArgs({
        argv: [
          "/usr/bin/electron",
          "--inspect=0",
          "/checkout/packages/desktop",
          "daemon",
          "status",
        ],
        isDefaultApp: true,
      }),
    ).toEqual(["daemon", "status"]);
  });

  it("treats --app=<path> as the development entrypoint", () => {
    expect(
      getDesktopLaunchArgs({
        argv: ["/usr/bin/electron", "--app=/checkout/packages/desktop", "daemon", "status"],
        isDefaultApp: true,
      }),
    ).toEqual(["daemon", "status"]);
  });
});
