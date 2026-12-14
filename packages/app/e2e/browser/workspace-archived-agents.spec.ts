import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient } from "../support/helpers/seed-client";
import { createTempGitRepo } from "../support/helpers/workspace";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { ARCHIVED_AGENTS_PREVIEW_LIMIT } from "@/archived-agents/limits";
import {
  archiveAgentFromDaemon,
  closeActiveAgentWithShortcut,
  createMockIdleAgent,
  expectArchivedAgentFocused,
  expectWorkspaceTabHidden,
  fetchAgentArchivedAt,
  openWorkspaceWithAgents,
  selectWorkspaceAgentTab,
} from "../support/helpers/archive-tab";
import {
  closeHeaderMenu,
  expandArchivedAgents,
  expectArchivedAgentsList,
  expectArchivedAgentsMenu,
  expectArchivedAgentsMenuEmpty,
  openArchivedAgentFromList,
  openArchivedAgentFromMenu,
  openArchivedAgentsFromCommandCenter,
  openArchivedAgentsMenu,
  scrollArchivedAgentsUntil,
  searchArchivedAgents,
  seedArchivedAgents,
  seedArchivedParentWithSubagents,
  showAllArchivedAgents,
} from "../support/helpers/archived-agents";

/** More archived agents than one page of the list holds. */
function fillerTitles(count: number, nonce: string): string[] {
  return Array.from({ length: count }, (_, index) => `Filler ${index} ${nonce}`);
}

test.describe("Workspace archived agents", () => {
  let client: Awaited<ReturnType<typeof connectSeedClient>>;
  let repo: { path: string; cleanup: () => Promise<void> };
  let projectId: string;
  let workspaceId: string;

  test.describe.configure({ timeout: 300_000 });

  test.beforeEach(async () => {
    repo = await createTempGitRepo("archived-agents-");
    client = await connectSeedClient();
    const created = await client.createWorkspace({
      source: { kind: "directory", path: repo.path },
    });
    if (!created.workspace) {
      throw new Error(created.error ?? `Failed to create workspace ${repo.path}`);
    }
    projectId = created.workspace.projectId;
    workspaceId = created.workspace.id;
  });

  test.afterEach(async () => {
    await client?.removeProject(projectId).catch(() => undefined);
    await client?.close().catch(() => undefined);
    await repo?.cleanup();
  });

  test("closed agents come back from the header menu and Command Center", async ({ page }) => {
    const nonce = randomUUID().slice(0, 6);
    const workspace = { cwd: repo.path, workspaceId };
    const quokka = await createMockIdleAgent(client, { ...workspace, title: `Quokka ${nonce}` });
    const pelican = await createMockIdleAgent(client, { ...workspace, title: `Pelican ${nonce}` });
    const marmot = await createMockIdleAgent(client, { ...workspace, title: `Marmot ${nonce}` });

    await test.step("a workspace with no archived agents says so", async () => {
      await openWorkspaceWithAgents(page, [quokka, pelican]);
      await openArchivedAgentsMenu(page);
      await expectArchivedAgentsMenuEmpty(page);
      await closeHeaderMenu(page);
    });

    await test.step("closed tabs are listed latest first", async () => {
      await closeActiveAgentWithShortcut(page, pelican.id);
      await selectWorkspaceAgentTab(page, quokka.id);
      await closeActiveAgentWithShortcut(page, quokka.id);
      await openArchivedAgentsMenu(page);
      await expectArchivedAgentsMenu(page, [quokka.title, pelican.title]);
    });

    await test.step("an agent archived while the menu is open joins it", async () => {
      await archiveAgentFromDaemon(client, marmot.id);
      await expectArchivedAgentsMenu(page, [marmot.title, quokka.title, pelican.title]);
    });

    await test.step("opening one brings back its tab, still archived", async () => {
      await openArchivedAgentFromMenu(page, pelican.title);
      await expectArchivedAgentFocused(page, pelican.id);
      expect(await fetchAgentArchivedAt(client, pelican.id)).not.toBeNull();
    });

    await test.step("Show all opens the Archived tab, lists archived agents first, and searches by title", async () => {
      await openArchivedAgentsMenu(page);
      const panel = await showAllArchivedAgents(page);
      await expect(panel.getByText("Archived agents", { exact: true })).toBeVisible();
      await expectArchivedAgentsList(panel, [marmot.title, quokka.title, pelican.title]);
      await searchArchivedAgents(panel, "Quokka");
      await expectArchivedAgentsList(panel, [quokka.title]);
      await openArchivedAgentFromList(panel, quokka.id);
      await expectArchivedAgentFocused(page, quokka.id);
    });

    await test.step("Show all lists every archived agent, reaching past its first page", async () => {
      await seedArchivedAgents(client, {
        ...workspace,
        titles: fillerTitles(50, nonce),
      });
      await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));
      const panel = await openArchivedAgentsFromCommandCenter(page);
      await expandArchivedAgents(panel, ARCHIVED_AGENTS_PREVIEW_LIMIT);
      await scrollArchivedAgentsUntil(panel, pelican.id);
    });
  });

  test("subagents archived with their parent stay out of the list", async ({ page }) => {
    const nonce = randomUUID().slice(0, 6);
    const workspace = { cwd: repo.path, workspaceId };
    const standalone = await seedArchivedAgents(client, {
      ...workspace,
      titles: ["Write release notes", "Triage issues", "Bump deps", "Fix flaky test"].map(
        (title) => `${title} ${nonce}`,
      ),
    });
    const { parent, subagents } = await seedArchivedParentWithSubagents(client, {
      ...workspace,
      title: `Orchestrator ${nonce}`,
      subagentTitles: ["Write tests", "Review diff", "Update docs"].map(
        (title) => `${title} ${nonce}`,
      ),
    });
    expect(await fetchAgentArchivedAt(client, subagents[0].id)).not.toBeNull();
    const roots = [parent, ...standalone.toReversed()].map((agent) => agent.title);

    await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));

    await test.step("the menu fills its rows with agents that have no parent", async () => {
      await openArchivedAgentsMenu(page);
      await expectArchivedAgentsMenu(page, roots.slice(0, 5));
    });

    await test.step("Show all lists only them, with and without a search", async () => {
      const panel = await showAllArchivedAgents(page);
      await expectArchivedAgentsList(panel, roots);
      await searchArchivedAgents(panel, "Write");
      await expectArchivedAgentsList(panel, [standalone[0].title]);
    });
  });

  test("the phone header menu leads to the same list", async ({ page }) => {
    const nonce = randomUUID().slice(0, 6);
    const [heron, otter] = await seedArchivedAgents(client, {
      cwd: repo.path,
      workspaceId,
      titles: [`Heron ${nonce}`, `Otter ${nonce}`],
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));

    await test.step("the menu page lists them and opens one", async () => {
      await openArchivedAgentsMenu(page);
      await expectArchivedAgentsMenu(page, [otter.title, heron.title]);
      await openArchivedAgentFromMenu(page, heron.title);
      await expect(page.getByText("This agent is archived").filter({ visible: true })).toBeVisible({
        timeout: 30_000,
      });
    });

    await test.step("Show all opens the full list", async () => {
      await openArchivedAgentsMenu(page);
      const panel = await showAllArchivedAgents(page);
      await expectArchivedAgentsList(panel, [otter.title, heron.title]);
    });
  });

  test("permanently deletes confirmed archived agents from the menu and in bulk", async ({
    page,
  }) => {
    const [single, first, second] = await seedArchivedAgents(client, {
      cwd: repo.path,
      workspaceId,
      titles: ["Single delete", "First batch delete", "Second batch delete"],
    });
    const key = "paseo.sessionOrganization";
    await client.setWorkspaceMetadata(workspaceId, {
      [key]: {
        groups: [{ id: "batch", name: "Batch", members: [first.id, second.id] }],
        pinned: ["group:batch", `agent:${single.id}`],
      },
    });
    await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));
    await openArchivedAgentsMenu(page);
    const singleDelete = page.getByTestId(`archived-agents-menu-delete-${single.id}`);

    page.once("dialog", (dialog) => dialog.dismiss());
    await singleDelete.click();
    await expect(singleDelete).toBeEnabled();
    expect(await client.fetchAgent({ agentId: single.id })).not.toBeNull();

    page.once("dialog", (dialog) => dialog.accept());
    await singleDelete.click();
    await expect(singleDelete).toHaveCount(0);
    await expect.poll(() => client.fetchAgent({ agentId: single.id })).toBeNull();

    const panel = await showAllArchivedAgents(page);
    await panel.getByTestId("command-center-archived-select").click();
    await panel.getByTestId(`command-center-archived-agent-${first.id}`).click();
    await panel.getByTestId(`command-center-archived-agent-${second.id}`).click();
    await expect(panel.getByText("2 selected")).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await panel.getByTestId("command-center-archived-delete-selected").click();

    await expectArchivedAgentsList(panel, []);
    await expect.poll(() => client.fetchAgent({ agentId: first.id })).toBeNull();
    await expect.poll(() => client.fetchAgent({ agentId: second.id })).toBeNull();
    await expect
      .poll(async () => (await client.fetchWorkspace(workspaceId))?.metadata?.[key])
      .toEqual({ groups: [], pinned: [] });
  });

  for (const width of [390, 1440]) {
    test(`deletes from the archived conversation after confirmation at width ${width}`, async ({
      page,
    }) => {
      const title = "Archived conversation to delete";
      const [archived] = await seedArchivedAgents(client, {
        cwd: repo.path,
        workspaceId,
        titles: [title],
      });
      await page.setViewportSize({ width, height: 844 });
      await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));
      await openArchivedAgentsMenu(page);
      await openArchivedAgentFromMenu(page, title);

      const callout = page.getByTestId("agent-archived-callout").filter({ visible: true });
      const remove = callout.getByRole("button", { name: "Delete permanently" });
      const restore = callout.getByRole("button", { name: "Unarchive" });
      await expect(restore).toBeEnabled();
      page.once("dialog", (dialog) => {
        expect(dialog.message()).toContain(title);
        return dialog.dismiss();
      });
      await remove.click();
      await expect(remove).toBeEnabled();
      expect(await fetchAgentArchivedAt(client, archived.id)).not.toBeNull();

      page.once("dialog", (dialog) => dialog.accept());
      await remove.click();
      await expect(callout).toHaveCount(0);
      await expectWorkspaceTabHidden(page, archived.id);
      await expect.poll(() => client.fetchAgent({ agentId: archived.id })).toBeNull();
      await openArchivedAgentsMenu(page);
      await expectArchivedAgentsMenuEmpty(page);
    });
  }
});
