import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CoreActionsProvider } from "@/core-actions";
import { i18n } from "@/i18n/i18next";
import {
  SessionGroupChip,
  SessionOrganizationButton,
} from "@/workspace-tabs/session-organization-controls";
import type { SessionOrganizationController } from "@/workspace-tabs/use-session-organization";
import type { SessionGroup, SessionOrganization } from "@/workspace-tabs/session-organization";
import type { SessionOrganizationUpdate } from "@/workspace-tabs/session-organization-queue";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOOP = () => {};
const queryClient = new QueryClient();
const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
});

function makeController(
  input: {
    state?: SessionOrganization;
    agents?: Array<{ id: string; title: string }>;
    repairRequired?: boolean;
    save?: SessionOrganizationController["save"];
    closeAgent?: SessionOrganizationController["closeAgent"];
  } = {},
): SessionOrganizationController {
  const agents = input.agents ?? [
    { id: "12345678-aaaa", title: "Server B" },
    { id: "abcdef12-bbbb", title: "Android C" },
    { id: "99887766-cccc", title: "Zeta D" },
  ];
  return {
    supported: true,
    state: input.state ?? { groups: [], pinned: [] },
    raw: null,
    pending: false,
    repairRequired: input.repairRequired ?? false,
    agents,
    agentsById: new Map(agents.map((agent) => [agent.id, agent])),
    save: input.save ?? vi.fn(async () => true),
    openAgent: NOOP,
    renameGroup: vi.fn(async () => true),
    dissolveGroup: vi.fn(async () => true),
    addToGroup: vi.fn(async () => true),
    renameAgent: vi.fn(async () => true),
    closeAgent: input.closeAgent ?? vi.fn(async () => true),
  } as unknown as SessionOrganizationController;
}

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreActionsProvider>
            <PortalProvider>{node}</PortalProvider>
          </CoreActionsProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

describe("SessionOrganizationButton", () => {
  it("has no title-width controls in Manage Sessions", async () => {
    const controller = makeController();
    await render(<SessionOrganizationButton controller={controller} />);

    await page.getByTestId("workspace-manage-sessions").click();
    await expect.element(page.getByRole("button", { name: "New session group" })).toBeVisible();
    expect(document.querySelector('[data-testid*="session-organization-width"]')).toBeNull();
    expect(page.getByRole("button", { name: "Auto" }).query()).toBeNull();
    expect(document.body.textContent).not.toContain("Tab width");
    expect(document.body.textContent).not.toContain("Full title");
    expect(document.body.textContent).not.toContain("Shorten");
    expect(document.body.textContent).not.toContain("Lengthen");
    expect(document.body.textContent).not.toContain("Reset tab widths");
  });

  it("filters group members by title and short id, keeps focus, and toggles from the keyboard", async () => {
    const controller = makeController();
    await render(<SessionOrganizationButton controller={controller} />);

    await page.getByTestId("workspace-manage-sessions").click();
    await page.getByRole("button", { name: "New session group" }).click();

    const groupName = page.getByRole("textbox", { name: "Group name" });
    const search = page.getByRole("textbox", { name: "Search sessions" });
    await expect.element(groupName).toBeVisible();
    await expect
      .element(page.getByRole("checkbox", { name: "Select Server B (12345678)" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("checkbox", { name: "Select Android C (abcdef12)" }))
      .toBeVisible();

    await search.click();
    await userEvent.keyboard("12345678");
    await expect
      .element(page.getByRole("checkbox", { name: "Select Server B (12345678)" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("checkbox", { name: "Select Android C (abcdef12)" }))
      .not.toBeInTheDocument();
    expect(document.activeElement).toBe(search.element());

    await userEvent.clear(search.element());
    await userEvent.keyboard("no such session");
    await expect
      .element(page.getByTestId("session-group-editor-empty"))
      .toHaveTextContent("No sessions match your search");
    expect(document.activeElement).toBe(search.element());

    await userEvent.clear(search.element());
    const android = page.getByRole("checkbox", { name: "Select Android C (abcdef12)" });
    await android.click();
    await expect.element(android).toHaveAttribute("aria-checked", "true");

    const zeta = page.getByRole("checkbox", { name: "Select Zeta D (99887766)" });
    (zeta.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.element(zeta).toHaveAttribute("aria-checked", "true");
  });

  it("shows a read-only repair notice and disables group creation", async () => {
    const save = vi.fn(async () => true);
    const controller = makeController({ repairRequired: true, save });
    await render(<SessionOrganizationButton controller={controller} />);

    await page.getByTestId("workspace-manage-sessions").click();
    const notice = page.getByTestId("session-organization-repair-notice");
    await expect.element(notice).toBeVisible();
    await expect.element(notice).toHaveTextContent("Session organization needs repair");
    await expect.element(page.getByRole("button", { name: "New session group" })).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
  });
});

const GROUP_AGENTS = [
  { id: "agent-a", title: "Alpha session" },
  { id: "agent-b", title: "Bravo session" },
];
const GROUP: SessionGroup = { id: "g1", name: "Builds", members: ["agent-a", "agent-b"] };

async function openMemberMenu(id: string) {
  await page.getByRole("button", { name: "Open Builds sessions, 2 total, 0 running" }).click();
  const member = page.getByTestId(`session-group-member-${id}`);
  await expect.element(member).toBeVisible();
  await userEvent.click(member.element() as HTMLElement, { button: "right" });
  await expect
    .poll(() => document.querySelector(`[data-testid="session-group-member-close-${id}"]`))
    .not.toBeNull();
}

describe("SessionGroupChip", () => {
  it("closes a member from its row and removes it from the group after success", async () => {
    let current: SessionOrganization = { groups: [GROUP], pinned: [] };
    const saved: SessionOrganization[] = [];
    const save = vi.fn(async (update: SessionOrganizationUpdate) => {
      current = typeof update === "function" ? update(current) : update;
      saved.push(current);
      return true;
    });
    const closeAgent = vi.fn(async () => true);
    const controller = makeController({
      state: current,
      agents: GROUP_AGENTS,
      save,
      closeAgent,
    });
    await render(
      <SessionGroupChip group={GROUP} controller={controller} serverId="server" fixed={false} />,
    );

    await openMemberMenu("agent-a");
    await page.getByTestId("session-group-member-close-agent-a").click();

    await expect.poll(() => closeAgent.mock.calls).toEqual([["agent-a"]]);
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]?.groups).toEqual([{ id: "g1", name: "Builds", members: ["agent-b"] }]);
  });

  it("keeps the group member when the close is not completed", async () => {
    const save = vi.fn(async () => true);
    const closeAgent = vi.fn(async () => false);
    const controller = makeController({
      state: { groups: [GROUP], pinned: [] },
      agents: GROUP_AGENTS,
      save,
      closeAgent,
    });
    await render(
      <SessionGroupChip group={GROUP} controller={controller} serverId="server" fixed={false} />,
    );

    await openMemberMenu("agent-a");
    await page.getByTestId("session-group-member-close-agent-a").click();

    await expect.poll(() => closeAgent.mock.calls).toEqual([["agent-a"]]);
    expect(save).not.toHaveBeenCalled();
  });

  it("offers no title-width controls in the group menu", async () => {
    const controller = makeController({
      state: { groups: [GROUP], pinned: [] },
      agents: GROUP_AGENTS,
    });
    await render(
      <SessionGroupChip group={GROUP} controller={controller} serverId="server" fixed={false} />,
    );

    const groupLabel = page
      .getByRole("button", { name: "Builds", exact: true })
      .element() as HTMLElement;
    await userEvent.click(groupLabel, { button: "right" });
    await expect.poll(() => document.body.textContent?.includes("Rename group")).toBe(true);

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Auto");
    expect(text).not.toContain("Manual");
    expect(text).not.toContain("Full title");
    expect(text).not.toContain("Shorten");
    expect(text).not.toContain("Lengthen");
    expect(text).not.toContain("Tab width");
  });
});
