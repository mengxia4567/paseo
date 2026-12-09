import { expect, test } from "../support/fixtures";
import { composerLocator, submitMessageWithButton } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { decodeWsTextFrame, parseWsJsonFrame } from "../support/helpers/ws-frames";
import { runWorkspaceActionFromCommandCenter } from "../support/helpers/command-center-workspace-actions";

test("organizes sessions across layouts and sends selected source context", async ({ page }) => {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "session-organization-",
    title: "Summary E",
  });
  const { client, workspaceId, cwd } = workspace;
  const create = (title: string, initialPrompt: string) =>
    client.createAgent({
      provider: "mock",
      cwd,
      workspaceId,
      title,
      initialPrompt,
      modeId: "load-test",
      model: "e2e-fast-stream",
    });
  try {
    const b = await create("Server B", "Source B shared finding");
    const c = await create("Android C", "Source C shared finding");
    await client.waitForFinish(b.id, 15_000);
    await client.waitForFinish(c.id, 15_000);
    await expect(
      client.buildAgentForkContext(b.id, { referenceWorkspaceId: "other-workspace" }),
    ).rejects.toThrow("unavailable in this workspace");
    const key = "paseo.sessionOrganization";
    const empty = { groups: [], pinned: [] };
    await client.setWorkspaceMetadata(workspaceId, { [key]: empty }, undefined, { [key]: null });
    await expect(
      client.setWorkspaceMetadata(workspaceId, { [key]: null }, undefined, { [key]: null }),
    ).rejects.toThrow("Workspace metadata changed");
    await client.setWorkspaceMetadata(workspaceId, { [key]: null }, undefined, { [key]: empty });
    await page.addInitScript(() => {
      localStorage.setItem(
        "@paseo:create-agent-preferences",
        JSON.stringify({
          provider: "mock",
          providerPreferences: { mock: { mode: "load-test", model: "e2e-fast-stream" } },
        }),
      );
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    const sent: string[] = [];
    await page.routeWebSocket(daemonWsRoutePattern(), (route) => {
      const server = route.connectToServer();
      route.onMessage((message) => {
        const decoded = decodeWsTextFrame(message);
        if (decoded && parseWsJsonFrame(decoded)) sent.push(decoded);
        server.send(message);
      });
    });
    await openAgentRoute(page, workspace);
    await page.getByTestId("workspace-manage-sessions").first().click();
    await page.getByRole("button", { name: "New session group" }).click();
    await page.getByRole("textbox", { name: "Group name" }).fill("Builds");
    await page.getByRole("checkbox", { name: /Server B/ }).click();
    await page.getByRole("checkbox", { name: /Android C/ }).click();
    await page.getByRole("button", { name: "Save group" }).click();
    await page.getByRole("button", { name: "Pin Builds", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unpin Builds", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const groupLabel = page.getByRole("button", { name: "Builds", exact: true });
    await expect(groupLabel).toBeVisible();
    await expect
      .poll(() =>
        groupLabel.getByText("Builds", { exact: true }).evaluate((label) => {
          const range = document.createRange();
          range.selectNodeContents(label);
          return range.getBoundingClientRect().width <= label.getBoundingClientRect().width + 1;
        }),
      )
      .toBe(true);
    await page.getByRole("button", { name: "Open Builds sessions" }).click();
    const search = page.getByRole("combobox", { name: "Search sessions" });
    await search.fill("Android");
    const list = page.getByRole("listbox", { name: "Search sessions" });
    await expect(list.getByText("Android C", { exact: true })).toBeVisible();
    await expect(list.getByText("Server B", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    const input = composerLocator(page);
    for (const [query, title] of [
      ["Server", "Server B"],
      ["Android", "Android C"],
    ]) {
      await input.fill(`@${query}`);
      await page
        .getByTestId("composer-autocomplete-popover")
        .getByText(title!, { exact: true })
        .click();
    }
    await expect(page.getByTestId("composer-session-reference")).toHaveCount(2);
    await submitMessageWithButton(page, "Combine these findings");
    await expect
      .poll(() =>
        sent.some(
          (frame) =>
            frame.includes("Combine these findings") &&
            frame.includes("Source B shared finding") &&
            frame.includes("Source C shared finding"),
        ),
      )
      .toBe(true);

    await input.fill("@Server");
    await page
      .getByTestId("composer-autocomplete-popover")
      .getByText("Server B", { exact: true })
      .click();
    await client.archiveAgent(b.id);
    await submitMessageWithButton(page, "Source now archived");
    await expect(page.getByText(/Could not read.*Server B/)).toBeVisible();
    await expect(page.getByTestId("composer-session-reference")).toHaveCount(1);

    await runWorkspaceActionFromCommandCenter(page, "New agent");
    await expect(composerLocator(page)).toHaveValue("");
    await composerLocator(page).fill("@Android");
    await page
      .getByTestId("composer-autocomplete-popover")
      .getByText("Android C", { exact: true })
      .click();
    await expect(page.getByRole("button", { name: "@Android C", exact: true })).toBeVisible();
    await submitMessageWithButton(page, "First message with a reference");
    await expect
      .poll(() =>
        sent.some(
          (frame) =>
            frame.includes("First message with a reference") &&
            frame.includes("Source C shared finding"),
        ),
      )
      .toBe(true);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("workspace-tab-switcher-trigger").click();
    await page.getByRole("button", { name: "Open Builds sessions" }).click();
    await page.getByRole("textbox", { name: "Search sessions" }).fill("Android");
    await page.getByRole("button", { name: /^Android C/ }).click();
    await expect(
      page.getByTestId("user-message").getByText("Source C shared finding"),
    ).toBeVisible();
    await openAgentRoute(page, workspace);
    await page.getByTestId("workspace-tab-switcher-trigger").click();
    await expect(page.getByRole("button", { name: "Open Builds sessions" })).toBeVisible();
  } finally {
    await workspace.cleanup();
  }
});

test("creates a single-member group from the tab menu, renames it, and dissolves it", async ({
  page,
}) => {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "session-organization-tab-actions-",
    title: "Solo session",
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAgentRoute(page, workspace);
    const soloTab = page.getByTestId(`workspace-tab-agent_${workspace.agentId}`);
    await soloTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add to group" }).click();
    await page.getByRole("textbox", { name: "Group name" }).fill("Solo group");
    await page.getByRole("button", { name: "Save group", exact: true }).click();
    await expect(page.getByTestId("session-join-group")).toBeHidden();

    const tabs = page.getByTestId("workspace-tabs-row");
    await tabs.getByRole("button", { name: "Solo group", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename group" }).click();
    const renameDialog = page.getByRole("dialog");
    await renameDialog.getByRole("textbox").fill("Renamed group");
    await renameDialog.getByRole("button", { name: "Rename", exact: true }).click();

    await tabs
      .getByRole("button", { name: "Renamed group", exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Ungroup" }).click();
    await expect(tabs.getByRole("button", { name: "Renamed group", exact: true })).toHaveCount(0);
    await expect(soloTab).toBeVisible();
  } finally {
    await workspace.cleanup();
  }
});
