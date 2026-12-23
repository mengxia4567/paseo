import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CoreActionsProvider } from "@/core-actions";
import { i18n } from "@/i18n/i18next";
import {
  SessionOrganizationButton,
  type ActiveTabWidthControl,
} from "@/workspace-tabs/session-organization-controls";
import type { SessionOrganizationController } from "@/workspace-tabs/use-session-organization";
import type { SessionOrganization } from "@/workspace-tabs/session-organization";
import type { WorkspaceTabWidthPreference } from "@/workspace-tabs/tab-widths";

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
  } as unknown as SessionOrganizationController;
}

function WidthHarness({ controller }: { controller: SessionOrganizationController }) {
  const [preference, setPreference] = useState<WorkspaceTabWidthPreference | undefined>();
  const setWidth = useCallback((next: WorkspaceTabWidthPreference | null) => {
    setPreference(next ?? undefined);
  }, []);
  const control = useMemo<ActiveTabWidthControl>(() => {
    let width = 160;
    if (preference === "full") width = 680;
    else if (typeof preference === "number") width = preference;
    return {
      name: "Long session",
      width,
      minWidth: 64,
      naturalFullWidth: 680,
      preference,
      setWidth,
    };
  }, [preference, setWidth]);
  return <SessionOrganizationButton controller={controller} activeTabWidth={control} />;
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
  it("exposes the three width states, readout, hints, and steps through manual widths", async () => {
    const controller = makeController();
    await render(<WidthHarness controller={controller} />);

    await page.getByTestId("workspace-manage-sessions").click();
    await expect.element(page.getByTestId("session-organization-width-panel")).toBeVisible();
    await expect
      .element(page.getByTestId("session-organization-width-readout"))
      .toHaveTextContent("Auto · 160px");
    await expect
      .element(page.getByTestId("session-organization-width-hint"))
      .toHaveTextContent("Auto width fits the available tab strip");
    await expect
      .element(page.getByRole("button", { name: "Auto" }))
      .toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("session-organization-width-manual").click();
    await expect
      .element(page.getByTestId("session-organization-width-readout"))
      .toHaveTextContent("Manual (≤420px) · 420px");
    await expect
      .element(page.getByTestId("session-organization-width-hint"))
      .toHaveTextContent("Manual width, capped at 420px");

    await page.getByTestId("session-organization-width-shorten").click();
    await expect
      .element(page.getByTestId("session-organization-width-readout"))
      .toHaveTextContent("Manual (≤420px) · 388px");

    await page.getByTestId("session-organization-width-full").click();
    await expect
      .element(page.getByTestId("session-organization-width-readout"))
      .toHaveTextContent("Full title · 680px");
    await expect
      .element(page.getByTestId("session-organization-width-hint"))
      .toHaveTextContent("Full title uses the natural width");

    await page.getByTestId("session-organization-width-auto").click();
    await expect
      .element(page.getByTestId("session-organization-width-readout"))
      .toHaveTextContent("Auto · 160px");
    expect(document.body.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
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
