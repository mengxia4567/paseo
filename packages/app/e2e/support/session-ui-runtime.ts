import { _electron as electron } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures";

export const sessionUiUsesElectron = process.env.E2E_SESSION_UI_ELECTRON === "1";

export const sessionUiTest = test.extend({
  page: async ({ page }, provide) => {
    if (!sessionUiUsesElectron) return provide(page);
    const userData = await mkdtemp(join(tmpdir(), "paseo-session-ui-electron-"));
    const origin = `http://localhost:${process.env.E2E_METRO_PORT}`;
    try {
      const desktop = await electron.launch({
        args: ["--no-sandbox", resolve("../desktop")],
        env: {
          ...process.env,
          EXPO_DEV_URL: origin,
          PASEO_HOME: process.env.E2E_PASEO_HOME!,
          PASEO_ELECTRON_USER_DATA_DIR: userData,
          PASEO_DISABLE_SINGLE_INSTANCE_LOCK: "1",
          PASEO_ELECTRON_FLAGS: "--disable-gpu",
        },
      });
      try {
        const window = await desktop.firstWindow();
        await window.waitForURL((url) => url.origin === origin, { waitUntil: "domcontentloaded" });
        await window.route(/:6768\b/, (route) => route.abort());
        await window.routeWebSocket(/:6768\b/, (socket) => socket.close());
        const nativeWindow = await desktop.browserWindow(window);
        const goto = window.goto.bind(window);
        window.goto = (url, options) => goto(new URL(url, origin).href, options);
        window.setViewportSize = async (size) => {
          await nativeWindow.evaluate(
            (win, { width, height }) => win.setContentSize(width, height),
            size,
          );
          await expect.poll(() => window.evaluate(() => innerWidth)).toBe(size.width);
        };
        await provide(window);
      } finally {
        await desktop.close();
      }
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  },
});
