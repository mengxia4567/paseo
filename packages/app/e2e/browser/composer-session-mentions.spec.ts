import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect } from "../support/fixtures";
import { sessionUiTest as test, sessionUiUsesElectron } from "../support/session-ui-runtime";
import {
  composerLocator,
  expectComposerText,
  submitMessageWithButton,
} from "../support/helpers/composer";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { decodeWsTextFrame } from "../support/helpers/ws-frames";

test.use({ hasTouch: true });

test("mentions sessions by project and workspace on the current host", async ({
  page,
}, testInfo) => {
  const current = await seedWorkspace({ repoPrefix: "mention-current-", title: "Main chat" });
  try {
    const other = await seedWorkspace({ repoPrefix: "mention-other-", title: "Other chat" });
    try {
      const { client } = current;
      await client.renameProject(current.projectId, "Current project");
      await client.renameProject(other.projectId, "Other project");
      const sibling = await client.createWorkspace({
        source: { kind: "directory", path: current.repoPath, projectId: current.projectId },
        title: "Sibling chat",
      });
      if (!sibling.workspace)
        throw new Error(sibling.error ?? "Could not create sibling workspace");

      const create = (options: Parameters<typeof client.createAgent>[0]) =>
        client.createAgent({ modeId: "load-test", model: "e2e-fast-stream", ...options });
      const local = { provider: "mock", cwd: current.repoPath, workspaceId: current.workspaceId };
      const open = await create({ ...local, title: "Open session" });
      const history = Array.from(
        { length: 10 },
        (_, index) => `History paragraph ${index}: previous context from this conversation.`,
      ).join("\n\n");
      await client.sendAgentMessage(open.id, history);
      await client.waitForFinish(open.id, 15_000);
      await create({
        ...local,
        title: "Delegated session",
        labels: { [PARENT_AGENT_ID_LABEL]: open.id },
      });
      for (let index = 1; index <= 9; index++) {
        await create({ ...local, title: `Local session ${index}` });
      }
      const recent = await create({
        ...local,
        title: "Recently used",
        initialPrompt: "Local context",
      });
      await create({ ...local, workspaceId: sibling.workspace.id, title: "Sibling session" });
      const source = await create({
        provider: "mock",
        cwd: other.repoPath,
        workspaceId: other.workspaceId,
        title: "Other session",
        initialPrompt: "Context from the other project",
      });
      await Promise.all([
        client.waitForFinish(recent.id, 15_000),
        client.waitForFinish(source.id, 15_000),
      ]);

      const sent: string[] = [];
      await page.routeWebSocket(daemonWsRoutePattern(), (route) => {
        const server = route.connectToServer();
        route.onMessage((message) => {
          const decoded = decodeWsTextFrame(message);
          if (decoded) sent.push(decoded);
          server.send(message);
        });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await openAgentRoute(page, { workspaceId: current.workspaceId, agentId: open.id });
      const input = composerLocator(page);
      const menu = page.getByTestId("composer-autocomplete-popover");
      const surface = menu.getByTestId("composer-autocomplete-surface");
      const historyMessage = page
        .getByTestId("user-message")
        .filter({ hasText: "History paragraph 9" });
      await expect(historyMessage).toBeInViewport();
      await input.fill("Use this @");
      await expect(menu.getByTestId("composer-session-mention-project")).toContainText(
        "Current project",
      );
      await expect(menu.getByTestId("composer-session-mention-workspace")).toContainText(
        "Main chat",
      );
      await expect(menu.getByText("Delegated session", { exact: true })).toHaveCount(0);
      await expect(menu.getByText("Other session", { exact: true })).toHaveCount(0);
      const recentRow = menu.getByText("Recently used", { exact: true });
      const firstLocalRow = menu.getByText("Local session 1", { exact: true });
      const ninthLocalRow = menu.getByText("Local session 9", { exact: true });
      await expect(recentRow).toBeInViewport();
      await expect(surface.getByText("Recently used", { exact: true })).toBeVisible();
      await expect(surface.getByTestId("composer-session-mention-close")).toBeVisible();
      await expect(surface.getByTestId("composer-session-mention-project")).toBeVisible();
      await expect(surface.getByTestId("composer-session-mention-workspace")).toBeVisible();
      await expect(surface.getByTestId("composer-session-mention-search")).toBeVisible();
      expect(
        await surface.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
      await testInfo.attach("session-mentions-desktop", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      const bottom = (await surface.boundingBox())!;
      await menu.getByRole("button", { name: "Files", exact: true }).click();
      await expect(surface).toHaveCount(0);
      await expect(menu.getByText("README.md", { exact: true })).toBeVisible();
      const filesBounds = (await menu.boundingBox())!;
      expect(
        Math.abs(filesBounds.y + filesBounds.height - (bottom.y + bottom.height)),
      ).toBeLessThan(2);
      await menu.getByRole("button", { name: "Sessions", exact: true }).click();
      await expect(firstLocalRow).toBeVisible();
      expect((await recentRow.boundingBox())!.y).toBeLessThan(
        (await firstLocalRow.boundingBox())!.y,
      );
      await recentRow.hover();
      await page.mouse.wheel(0, 850);
      await expect(ninthLocalRow).toBeInViewport();

      const search = menu.getByTestId("composer-session-mention-search");
      await search.fill("Local session 9");
      await expect(firstLocalRow).toHaveCount(0);
      await expect(ninthLocalRow).toBeInViewport();
      await expectComposerText(input, "Use this @");
      await search.fill(recent.id.slice(0, 8));
      await expect(recentRow).toBeVisible();
      await expect(ninthLocalRow).toHaveCount(0);
      await search.fill("");
      await menu.getByTestId("composer-session-mention-workspace").click();
      await expect(search).toHaveValue("");
      await search.fill("no such workspace");
      await expect(surface.getByText("No matching workspaces", { exact: true })).toBeVisible();
      await search.press("Escape");
      await expect(menu.getByTestId("composer-session-mention-workspace")).toBeVisible();
      await menu.getByTestId("composer-session-mention-workspace").click();
      await menu.getByText("Sibling chat", { exact: true }).click();
      await expect(menu.getByText("Sibling session", { exact: true })).toBeVisible();
      await expect(recentRow).toHaveCount(0);
      await menu.getByTestId("composer-session-mention-project").click();
      await search.fill("Other project");
      await expect(menu.getByText("Current project", { exact: true })).toHaveCount(0);
      await menu.getByText("Other project", { exact: true }).click();
      await expect(search).toHaveValue("");
      await menu.getByText("Other chat", { exact: true }).click();
      await expectComposerText(input, "Use this @");
      expect(page.url()).toContain(current.workspaceId);
      await menu.getByText("Other session", { exact: true }).click();
      await expect(page.getByTestId("composer-session-reference")).toContainText("@Other session");
      await expectComposerText(input, "Use this ");

      await input.fill("Use this source @");
      await expect(menu.getByTestId("composer-session-mention-project")).toContainText(
        "Current project",
      );
      await menu.getByTestId("composer-session-mention-close").click();
      await expect(menu).toBeHidden();
      await expectComposerText(input, "Use this source @");
      await submitMessageWithButton(page, "Use this source");
      await expect
        .poll(() =>
          sent.some(
            (frame) =>
              frame.includes("Use this source") && frame.includes("Context from the other project"),
          ),
        )
        .toBe(true);

      await page.setViewportSize({ width: 390, height: 844 });
      await input.fill("@");
      await expect(surface).toBeInViewport({ ratio: 1 });
      await testInfo.attach("session-mentions-narrow", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      const press = sessionUiUsesElectron ? "click" : "tap";
      await menu.getByTestId("composer-session-mention-project")[press]();
      await menu.getByText("Other project", { exact: true })[press]();
      await menu.getByText("Other chat", { exact: true })[press]();
      await menu.getByText("Other session", { exact: true })[press]();
      const reference = page.getByTestId("composer-session-reference");
      await expect(reference).toContainText("Other project / Other chat");
      await reference.getByRole("button", { name: "@Other session", exact: true })[press]();
      await expect(page).toHaveURL(new RegExp(`/workspace/${other.workspaceId}`));
      await expect(
        page.getByTestId("user-message").getByText("Context from the other project"),
      ).toBeVisible();
    } finally {
      await other.cleanup();
    }
  } finally {
    await current.cleanup();
  }
});
