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
  TabStrip,
  buildWorkspaceTabStripDragData,
  type TabStripItem,
  type TabStripProps,
} from "@/screens/workspace/tabs/tab-strip";
import { TabMenu } from "@/screens/workspace/tabs/tab-menu";
import { AgentTabTooltipBody } from "@/screens/workspace/tabs/agent-tab-tooltip";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceScreenModel } from "@/workspace/screen-model";
import type { WorkspaceTabWidthController } from "@/workspace-tabs/tab-width-store";
import type { WorkspaceTabWidthPreference } from "@/workspace-tabs/tab-widths";
import type { SessionGroup } from "@/workspace-tabs/session-organization";
import type { SessionOrganizationController } from "@/workspace-tabs/use-session-organization";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOOP = () => {};
const RELOAD_AGENT = async () => {};
const NO_MEASUREMENTS: TabStripProps["measurements"] = { read: () => new Map(), record: NOOP };
const NO_MENU = () => null;
// The strip reads no data; the shortcut hints on its buttons need the app keybindings.
const queryClient = new QueryClient();

function EmptyIcon() {
  return null;
}

function item(id: string, activeId: string): TabStripItem {
  return {
    tab: { key: id, tabId: id, kind: "new_tab", target: { kind: "new_tab" } },
    presentation: {
      key: id,
      kind: "new_tab",
      label: `Tab ${id}`,
      subtitle: "",
      tooltip: `Tab ${id}`,
      modified: false,
      showCloseButton: true,
      titleState: "ready",
      icon: EmptyIcon,
      statusBucket: null,
    },
    name: `Tab ${id}`,
    isActive: id === activeId,
    isClosing: false,
  };
}

function agentItem(id: string, activeId: string, label = `Agent ${id}`): TabStripItem {
  return {
    tab: { key: id, tabId: id, kind: "agent", target: { kind: "agent", agentId: id } },
    presentation: {
      key: id,
      kind: "agent",
      label,
      subtitle: "",
      tooltip: label,
      modified: false,
      showCloseButton: true,
      titleState: "ready",
      icon: EmptyIcon,
      statusBucket: null,
    },
    name: label,
    isActive: id === activeId,
    isClosing: false,
  };
}

function memoryTabWidths(
  initial: Record<string, WorkspaceTabWidthPreference> = {},
): WorkspaceTabWidthController & { snapshot: () => Record<string, WorkspaceTabWidthPreference> } {
  let widths = { ...initial };
  return {
    get widths() {
      return widths;
    },
    setWidth(tabKey, preference) {
      if (preference === null) {
        const { [tabKey]: _removed, ...remaining } = widths;
        widths = remaining;
        return;
      }
      widths = { ...widths, [tabKey]: preference };
    },
    prune(tabKeys) {
      const keep = new Set(tabKeys);
      widths = Object.fromEntries(
        Object.entries(widths).filter(([key]) => keep.has(key)),
      ) as Record<string, WorkspaceTabWidthPreference>;
    },
    resetAll() {
      widths = {};
    },
    snapshot: () => widths,
  };
}

function groupOrganization(group: SessionGroup, title: string) {
  const agent = { id: group.members[0]!, title };
  const controller = {
    supported: true,
    state: { groups: [group], pinned: [] },
    raw: null,
    pending: false,
    agents: [agent],
    agentsById: new Map([[agent.id, agent]]),
    save: vi.fn(async () => true),
    openAgent: NOOP,
    renameGroup: vi.fn(async () => true),
    dissolveGroup: vi.fn(async () => true),
    addToGroup: vi.fn(async () => true),
    renameAgent: vi.fn(async () => true),
  } as unknown as SessionOrganizationController;
  return { controller, serverId: "server" };
}

const container = document.createElement("div");
container.style.width = "600px";
document.body.appendChild(container);
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
});

const WORKSPACE = workspaceRef("server", "workspace");
const SCREEN_MODEL = {
  commands: {
    copy: { resumeCommand: NOOP, agentId: NOOP, terminalId: NOOP },
    tabs: { close: NOOP, closeToLeft: NOOP, closeToRight: NOOP, closeOthers: NOOP },
  },
  dialogs: { openRenameTab: NOOP },
} as unknown as WorkspaceScreenModel;

async function renderStrip(ids: string[], overrides: Partial<TabStripProps> = {}) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreActionsProvider>
            <PortalProvider>
              <WorkspaceProvider workspace={WORKSPACE}>
                <WorkspaceScreenModelProvider model={SCREEN_MODEL}>
                  <TabStrip
                    tabs={overrides.tabs ?? ids.map((id) => item(id, "c"))}
                    measurements={NO_MEASUREMENTS}
                    availableWidth={600}
                    onSelect={NOOP}
                    onClose={NOOP}
                    onReorder={NOOP}
                    renderMenu={NO_MENU}
                    renderNewTabMenu={NO_MENU}
                    focusModeEnabled={false}
                    onExitFocusMode={NOOP}
                    {...overrides}
                  />
                </WorkspaceScreenModelProvider>
              </WorkspaceProvider>
            </PortalProvider>
          </CoreActionsProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  const first = overrides.tabs?.[0];
  let firstTestId = `workspace-tab-${ids[0] ?? first?.tab.tabId}`;
  if (first?.group) {
    firstTestId = `session-group-resize-${first.group.id}`;
  } else if (first?.tab.target.kind === "agent") {
    firstTestId = `workspace-tab-agent_${first.tab.target.agentId}`;
  }
  await expect.element(page.getByTestId(firstTestId)).toBeVisible();
}

const chip = (id: string) => page.getByTestId(`workspace-tab-${id}`);
const closeButton = (id: string) => page.getByTestId(`workspace-new-tab-close-${id}`);
/** Whether the close button is drawn and takes the pointer; it stays mounted while hidden. */
function isCloseShown(id: string): boolean {
  const button = closeButton(id).element();
  const { x, y, width, height } = button.getBoundingClientRect();
  return (
    button.checkVisibility({ opacityProperty: true }) &&
    button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  );
}

describe("TabStrip", () => {
  it("draws the tabs it is given and reports selection and close by tab id", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await renderStrip(["a", "b", "c"], { onSelect, onClose });

    await expect.element(chip("b")).toHaveTextContent("Tab b");
    await expect.element(chip("b")).toHaveAttribute("aria-selected", "false");
    await expect.element(chip("c")).toHaveAttribute("aria-selected", "true");

    await chip("b").click();
    expect(onSelect.mock.calls).toEqual([["b"]]);

    await userEvent.hover(chip("a"));
    await closeButton("a").click();
    expect(onClose.mock.calls).toEqual([["a"]]);
    expect(onSelect.mock.calls).toEqual([["b"]]);
  });

  it("shows the close control of the hovered tab, including while the pointer is on it", async () => {
    await renderStrip(["a", "b", "c"]);
    await userEvent.hover(chip("a"));
    await expect.poll(() => isCloseShown("a")).toBe(true);
    expect(isCloseShown("b")).toBe(false);

    await userEvent.hover(closeButton("a"));
    await expect.poll(() => isCloseShown("a")).toBe(true);

    await userEvent.hover(chip("b"));
    await expect.poll(() => isCloseShown("b")).toBe(true);
    expect(isCloseShown("a")).toBe(false);
  });

  it("omits title-width controls from a session tab's context menu", async () => {
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", "A long session title")],
      tabWidths: memoryTabWidths(),
      paneId: "pane-1",
      renderMenu: (tab, context) => (
        <TabMenu {...context} tab={tab} paneId="pane-1" onReloadAgent={RELOAD_AGENT} />
      ),
    });

    const chipElement = page.getByTestId("workspace-tab-agent_agent-a").element() as HTMLElement;
    await userEvent.click(chipElement, { button: "right" });
    await expect
      .poll(() => document.querySelector('[data-testid="workspace-tab-context-agent-a"]'))
      .not.toBeNull();
    const menu = document.querySelector<HTMLElement>(
      '[data-testid="workspace-tab-context-agent-a"]',
    )!;
    const text = menu.textContent ?? "";
    expect(text).not.toContain("Auto");
    expect(text).not.toContain("Manual");
    expect(text).not.toContain("Full title");
    expect(text).not.toContain("Shorten");
    expect(text).not.toContain("Lengthen");
    expect(text).not.toContain("Tab width");
    expect(
      menu.querySelector(
        '[data-testid*="width"], [data-testid*="shorten"], [data-testid*="lengthen"]',
      ),
    ).toBeNull();
    expect(text).toContain("Rename");
    expect(text).toContain("Close");
  });

  it("resizes a session tab from the grip keyboard without selecting it", async () => {
    const tabWidths = memoryTabWidths();
    const onSelect = vi.fn();
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", "Keyboard resize session title")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
    });
    const grip = page.getByTestId("workspace-resize-grip-agent-a");
    await expect
      .element(grip)
      .toHaveAttribute("aria-label", "Resize Keyboard resize session title");
    (grip.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(tabWidths.snapshot()["agent-a"]).toEqual(expect.any(Number));
    expect(onSelect.mock.calls).toEqual([]);
  });

  it("commits a pointer drag, ignores a click, and toggles full title on double click", async () => {
    const tabWidths = memoryTabWidths();
    const onSelect = vi.fn();
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", "Pointer resize session title long enough to grow")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
    });
    const grip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    const rect = grip.getBoundingClientRect();
    const clientY = rect.top + rect.height / 2;
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
      });

    await act(async () => {
      grip.dispatchEvent(pointer("pointerdown", rect.left + 4));
      window.dispatchEvent(pointer("pointerup", rect.left + 4));
    });
    expect(tabWidths.snapshot()).toEqual({});

    await act(async () => {
      grip.dispatchEvent(pointer("pointerdown", rect.left + 4));
      window.dispatchEvent(pointer("pointermove", rect.left + 100));
      window.dispatchEvent(pointer("pointerup", rect.left + 100));
    });
    expect(tabWidths.snapshot()["agent-a"]).toEqual(expect.any(Number));
    expect(onSelect.mock.calls).toEqual([]);

    const nextGrip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    await act(async () => {
      nextGrip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(tabWidths.snapshot()).toEqual({ "agent-a": "full" });

    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", "Pointer resize session title long enough to grow")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
    });
    const fullGrip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    await act(async () => {
      fullGrip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(tabWidths.snapshot()).toEqual({});
  });

  it("previews a full-title drag smoothly and commits it under the 420px manual cap", async () => {
    const tabWidths = memoryTabWidths({ "agent-a": "full" });
    const longLabel =
      "A very long session title that stays wider than the manual cap while dragging from full title mode";
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", longLabel)],
      tabWidths,
      paneId: "pane-1",
    });
    const chipEl = page.getByTestId("workspace-tab-agent_agent-a");
    await expect.poll(() => chipEl.element().getBoundingClientRect().width).toBeGreaterThan(500);
    const fullWidth = chipEl.element().getBoundingClientRect().width;
    const grip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    const rect = grip.getBoundingClientRect();
    const clientY = rect.top + rect.height / 2;
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
      });

    // The first pointer move tracks the pointer instead of snapping to the 420px manual cap.
    await act(async () => {
      grip.dispatchEvent(pointer("pointerdown", rect.left + 4));
      window.dispatchEvent(pointer("pointermove", rect.left + 4 - 40));
    });
    await expect.poll(() => chipEl.element().getBoundingClientRect().width).toBeGreaterThan(420);
    const previewWidth = chipEl.element().getBoundingClientRect().width;
    expect(previewWidth).toBeLessThan(fullWidth);
    expect(previewWidth).toBeGreaterThan(420);

    await act(async () => {
      window.dispatchEvent(pointer("pointerup", rect.left + 4 - 40));
    });
    expect(tabWidths.snapshot()).toEqual({ "agent-a": 420 });

    // Keyboard stepping from full lands on the same manual cap.
    const keyboardWidths = memoryTabWidths({ "agent-a": "full" });
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", longLabel)],
      tabWidths: keyboardWidths,
      paneId: "pane-1",
    });
    await expect
      .poll(
        () =>
          page.getByTestId("workspace-tab-agent_agent-a").element().getBoundingClientRect().width,
      )
      .toBeGreaterThan(500);
    const keyboardGrip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    keyboardGrip.focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(keyboardWidths.snapshot()).toEqual({ "agent-a": 420 });
  });

  it("does not clamp a short full title to a larger manual value while dragging", async () => {
    const tabWidths = memoryTabWidths({ "agent-a": "full" });
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a", "Tiny")],
      tabWidths,
      paneId: "pane-1",
    });
    const chipEl = page.getByTestId("workspace-tab-agent_agent-a");
    await expect.poll(() => chipEl.element().getBoundingClientRect().width).toBeLessThan(420);
    const fullWidth = chipEl.element().getBoundingClientRect().width;
    const grip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    const rect = grip.getBoundingClientRect();
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY: rect.top + rect.height / 2,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
      });
    await act(async () => {
      grip.dispatchEvent(pointer("pointerdown", rect.left + 4));
      window.dispatchEvent(pointer("pointermove", rect.left + 4 - 24));
      window.dispatchEvent(pointer("pointerup", rect.left + 4 - 24));
    });
    expect(tabWidths.snapshot()).toEqual({ "agent-a": expect.any(Number) });
    expect(tabWidths.snapshot()["agent-a"]).toBeLessThan(fullWidth);
    expect(tabWidths.snapshot()["agent-a"]).not.toBe(420);
  });

  it("expands a session group to the full title without clipping its resize grip", async () => {
    const groupName =
      "A long session group title that should remain completely visible when full width is selected";
    const group: SessionGroup = { id: "g1", name: groupName, members: ["agent-a"] };
    const groupItem: TabStripItem = {
      ...agentItem("agent-a", "agent-a", groupName),
      group,
      groupMemberTabIds: ["agent-a"],
    };
    const tabWidths = memoryTabWidths({ "group:g1": "full" });
    await renderStrip(["agent-a"], {
      tabs: [groupItem],
      tabWidths,
      paneId: "pane-1",
      organization: groupOrganization(group, groupName),
    });

    const grip = page.getByTestId("session-group-resize-g1").element() as HTMLElement;
    const groupChip = grip.parentElement as HTMLElement;
    const label = [...groupChip.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.childElementCount === 0 && element.textContent === groupName,
    );
    expect(label).toBeDefined();
    await expect.poll(() => label!.scrollWidth - label!.clientWidth).toBeLessThanOrEqual(1);
  });
});

describe("workspace tab drag data", () => {
  it("marks a pinned group as one draggable block and leaves closed placeholders inert", () => {
    const groupItem: TabStripItem = {
      ...agentItem("agent-a", "agent-a"),
      group: { id: "g1", name: "Review", members: ["agent-a", "agent-b"] },
      groupMemberTabIds: ["tab-a", "tab-b"],
      fixed: true,
    };
    expect(buildWorkspaceTabStripDragData(groupItem, 0, "pane-1", 3)).toEqual({
      kind: "workspace-tab-group",
      paneId: "pane-1",
      groupId: "g1",
      organizationKey: "group:g1",
      memberTabIds: ["tab-a", "tab-b"],
      displayIndex: 0,
      displayCount: 3,
      pinned: true,
    });
    expect(
      buildWorkspaceTabStripDragData(
        { ...agentItem("agent-c", "agent-a"), closed: true, fixed: true },
        2,
        "pane-1",
        3,
      ),
    ).toEqual({});
    expect(
      buildWorkspaceTabStripDragData(
        {
          ...groupItem,
          closed: true,
          groupMemberTabIds: ["tab-a"],
        },
        2,
        "pane-1",
        3,
      ),
    ).toEqual({});
  });
});

describe("AgentTabTooltipBody", () => {
  it("shows the complete session title without truncating or forcing one line", async () => {
    const title =
      "Complete session title that used to be cut at eighty characters and kept on a single line for the tooltip body";
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <AgentTabTooltipBody serverId="server" agentId="agent-123456" title={title} />
        </I18nextProvider>,
      );
    });
    await expect.element(page.getByText(title)).toBeVisible();
    expect(page.getByText(title).element().textContent).toBe(title);
  });
});
