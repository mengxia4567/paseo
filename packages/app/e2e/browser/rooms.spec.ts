import { expect, type Dialog, type Locator, type Page } from "@playwright/test";
import { sessionUiTest as test } from "../support/session-ui-runtime";
import { seedWorkspace } from "../support/helpers/seed-client";

function acceptNextDialog(page: Page): () => string | null {
  let message: string | null = null;
  page.once("dialog", (dialog: Dialog) => {
    message = dialog.message();
    void dialog.accept();
  });
  return () => message;
}

async function expectWithinViewport(locator: Locator, width: number, height: number) {
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      if (!box) return false;
      return (
        box.x >= -1 &&
        box.y >= -1 &&
        box.x + box.width <= width + 1 &&
        box.y + box.height <= height + 1
      );
    })
    .toBe(true);
}

test.describe.configure({ timeout: 90_000 });

test("creates, chats in, manages members, pauses, reloads, and deletes a native room", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  const workspace = await seedWorkspace({
    repoPrefix: "native-rooms-",
    title: "Rooms project",
  });

  try {
    const createAgent = (title: string) =>
      workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title,
        modeId: "load-test",
        model: "e2e-fast-stream",
      });
    const alpha = await createAgent("Alpha implementer");
    const beta = await createAgent("Beta reviewer");
    const gamma = await createAgent("Gamma validator");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/rooms", { waitUntil: "commit" });
    await expect(page.getByTestId("rooms-screen")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("sidebar-rooms")).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);

    await page.getByTestId("rooms-new").click();
    const newRoomSheet = page.getByTestId("rooms-new-sheet");
    await expect(newRoomSheet).toBeVisible();
    await page.getByTestId("rooms-new-name").fill("Feature 1 · dependency sync");
    await page.getByTestId("rooms-new-purpose").fill("Sync implementation and interface changes");
    await expect(page.getByTestId(`rooms-new-member-${alpha.id}`)).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId(`rooms-new-member-${alpha.id}`).click();
    await page.getByTestId(`rooms-new-member-${beta.id}`).click();
    await page.getByTestId("rooms-create-submit").click();
    await expect(newRoomSheet).toHaveCount(0);

    const roomRow = (name: string) =>
      page.locator('[data-testid^="room-row-"]').filter({ hasText: name });
    const composer = page.getByTestId("rooms-composer-input");
    const transcript = page.getByTestId("rooms-transcript");
    await expect(transcript).toContainText("Room created with");
    await expect(page.locator('[data-testid^="room-row-"]').first()).toContainText(
      "Feature 1 · dependency sync",
    );

    await page.getByTestId("rooms-new").click();
    await expect(newRoomSheet).toBeVisible();
    await page.getByTestId("rooms-new-name").fill("Feature 2 · scratch");
    await page.getByTestId("rooms-create-submit").click();
    await expect(newRoomSheet).toHaveCount(0);
    await expect(page.locator('[data-testid^="room-row-"]')).toHaveCount(2);

    await roomRow("Feature 1 · dependency sync").click();
    await composer.fill("Unsent draft only for Feature 1");
    await roomRow("Feature 2 · scratch").click();
    await expect(composer).toHaveValue("");
    await composer.fill("Message for room B");
    await page.getByTestId("rooms-send").click();
    await expect(transcript).toContainText("Message for room B");
    await expect(transcript).not.toContainText("Unsent draft only for Feature 1");

    await roomRow("Feature 1 · dependency sync").click();
    await expect(composer).toHaveValue("Unsent draft only for Feature 1");
    await page.getByTestId("rooms-send").click();
    await expect(transcript).toContainText("Unsent draft only for Feature 1");

    await roomRow("Feature 2 · scratch").click();
    const readScratchDeleteDialog = acceptNextDialog(page);
    await page.getByTestId("rooms-delete").click();
    await expect.poll(readScratchDeleteDialog).not.toBeNull();
    await expect(page.locator('[data-testid^="room-row-"]')).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(roomRow("Feature 1 · dependency sync")).toBeVisible();

    await composer.fill("Status check: please share your current progress.");
    await page.getByTestId("rooms-send").click();
    await expect(transcript).toContainText("Status check: please share your current progress.");

    await composer.fill("Line one");
    await composer.press("Shift+Enter");
    await composer.type("Line two");
    await composer.press("Enter");
    const multilineMessage = page
      .locator('[data-testid^="room-message-"]')
      .filter({ hasText: "Line one" });
    await expect(multilineMessage).toContainText("Line two");

    await composer.fill("Next step @");
    await expect(page.getByTestId("rooms-mention-menu")).toBeVisible();
    await expect(page.getByTestId("rooms-mention-all")).toBeVisible();
    await page.getByTestId("rooms-mention-all").click();
    await expect(composer).toHaveValue(/@all/);
    await page.getByTestId("rooms-send").click();
    await expect(transcript).toContainText("@all");

    await page.getByTestId("rooms-add-members").click();
    const membersSheet = page.getByTestId("rooms-members-sheet");
    await expect(membersSheet).toBeVisible();
    await expectWithinViewport(membersSheet, 1440, 900);
    await expect(page.getByTestId(`rooms-available-${gamma.id}`)).toBeVisible();
    await page
      .getByTestId(`rooms-available-${gamma.id}`)
      .getByTestId(`rooms-add-${gamma.id}`)
      .click();
    await expect(page.getByTestId(`rooms-member-${gamma.id}`)).toBeVisible();
    await page.getByTestId("rooms-members-done").click();
    await expect(membersSheet).toHaveCount(0);

    await page.getByTestId("rooms-pause").click();
    await expect(page.getByTestId("rooms-pause-banner")).toBeVisible();
    await expect(transcript).toContainText("Room paused.");
    await page.getByTestId("rooms-pause").click();
    await expect(page.getByTestId("rooms-pause-banner")).toHaveCount(0);
    await expect(transcript).toContainText("Room resumed.");
    await expect(page.locator('[data-testid^="room-row-"]').first()).toContainText(
      "Next step @all",
    );

    await testInfo.attach("native-rooms-desktop", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    await page.reload({ waitUntil: "commit" });
    await expect(page.getByTestId("rooms-screen")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-testid^="room-row-"]').first()).toContainText(
      "Feature 1 · dependency sync",
    );
    await expect(page.getByTestId("rooms-transcript")).toContainText("@all", {
      timeout: 30_000,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("rooms-screen")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
    await testInfo.attach("native-rooms-compact-list", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    await page.locator('[data-testid^="room-row-"]').first().click();
    await expect(page.getByTestId("rooms-transcript")).toBeVisible();
    await expect(page.getByTestId("rooms-delete")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(1);
    await page.getByTestId("rooms-add-members").click();
    await expect(membersSheet).toBeVisible();
    await expectWithinViewport(membersSheet, 390, 844);
    await page.getByTestId("rooms-members-done").click();
    await expect(membersSheet).toHaveCount(0);
    await testInfo.attach("native-rooms-compact-detail", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    const readDeleteDialog = acceptNextDialog(page);
    await page.getByTestId("rooms-delete").click();
    await expect.poll(readDeleteDialog).not.toBeNull();
    expect(readDeleteDialog()).toContain("Feature 1 · dependency sync");
    await expect(page.locator('[data-testid^="room-row-"]')).toHaveCount(0, { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  } finally {
    await workspace.cleanup();
  }
});
