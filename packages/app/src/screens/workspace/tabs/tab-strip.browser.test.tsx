import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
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
import {
  createTestTabPresentationResolver,
  createTestTabStripItem,
  DEFAULT_TEST_TAB_STRIP_PROPS,
} from "@/screens/workspace/tabs/tab-strip-test-fixture";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceScreenModel } from "@/workspace/screen-model";
import type { WorkspaceTabWidthController } from "@/workspace-tabs/tab-width-store";
import type { WorkspaceTabWidthPreference } from "@/workspace-tabs/tab-widths";
import type { SessionGroup } from "@/workspace-tabs/session-organization";
import type { SessionOrganizationController } from "@/workspace-tabs/use-session-organization";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const queryClient = new QueryClient();
const resolveTestPresentation = createTestTabPresentationResolver();
const NOOP = () => {};
const RELOAD_AGENT = async () => {};

function agentItem(id: string, activeId: string): TabStripItem {
  return {
    tab: { key: id, tabId: id, kind: "agent", target: { kind: "agent", agentId: id } },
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
  container.style.width = "600px";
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

function TestStripTree({
  ids,
  overrides,
  events,
  width,
}: {
  ids: string[];
  overrides: Partial<TabStripProps>;
  events?: Pick<React.ComponentProps<typeof DndContext>, "onDragOver" | "onDragEnd">;
  width: number;
}) {
  const labels = Object.fromEntries(
    (overrides.tabs ?? []).map((item) => [item.tab.tabId, item.tab.key]),
  );
  return (
    <WorkspaceProvider workspace={WORKSPACE}>
      <WorkspaceScreenModelProvider model={SCREEN_MODEL}>
        <DragScope enabled={overrides.externalDndContext} {...events}>
          <TabStrip
            {...DEFAULT_TEST_TAB_STRIP_PROPS}
            tabs={overrides.tabs ?? ids.map((id) => createTestTabStripItem(id, id === "c"))}
            resolvePresentation={
              overrides.resolvePresentation ??
              createTestTabPresentationResolver({
                ...Object.fromEntries(ids.map((id) => [id, `Tab ${id}`])),
                ...labels,
              })
            }
            availableWidth={width}
            {...overrides}
          />
        </DragScope>
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  );
}

async function renderStrip(
  ids: string[],
  overrides: Partial<TabStripProps> = {},
  events?: Pick<React.ComponentProps<typeof DndContext>, "onDragOver" | "onDragEnd">,
) {
  const width = overrides.availableWidth ?? 600;
  container.style.width = `${width}px`;
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreActionsProvider>
            <PortalProvider>
              <TestStripTree ids={ids} overrides={overrides} events={events} width={width} />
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

  it("renders only the affected tabs when the active tab changes in a shared drag scope", async () => {
    const ids = ["a", "b", "c"];
    const tabs = ids.map((id) => createTestTabStripItem(id, false).tab);
    const withActive = (activeId: string) =>
      tabs.map((tab) => ({ tab, isActive: tab.tabId === activeId, isClosing: false }));
    const rendered: string[] = [];
    const resolvePresentation: TabStripProps["resolvePresentation"] = (tab, render) => {
      rendered.push(tab.tabId);
      return resolveTestPresentation(tab, render);
    };
    const overrides = { paneId: "pane", externalDndContext: true, resolvePresentation };
    await renderStrip(ids, { ...overrides, tabs: withActive("c") });

    rendered.length = 0;
    await renderStrip(ids, { ...overrides, tabs: withActive("b") });
    await expect.element(chip("b")).toHaveAttribute("aria-selected", "true");
    expect(rendered.sort()).toEqual(["b", "c"]);
  });

  it("caps long titles at 160px, shrinks mixed titles within a fitting pane, and scrolls below the minimum fit boundary", async () => {
    const resolvePresentation = createTestTabPresentationResolver({
      short: "Hi",
      longA: "Performance Lead workspace switching blank frame investigation",
      longB: "Security Lead workspace audit and verification notes",
    });
    const ids = ["short", "longA", "longB"];
    const row = () => page.getByTestId("workspace-tabs-row").element();
    const scroll = () => page.getByTestId("workspace-tabs-scroll").element();
    const addButton = () => page.getByTestId("workspace-new-tab-button").element();

    await renderStrip(ids, { resolvePresentation, availableWidth: 600 });
    const wideShort = chip("short").element().getBoundingClientRect().width;
    const wideLongA = chip("longA").element().getBoundingClientRect().width;
    const wideLongB = chip("longB").element().getBoundingClientRect().width;
    expect(wideShort).toBeGreaterThanOrEqual(63.5);
    expect(wideShort).toBeLessThan(120);
    expect(wideLongA).toBeLessThanOrEqual(160.5);
    expect(wideLongA).toBeGreaterThanOrEqual(155);
    expect(wideLongB).toBeLessThanOrEqual(160.5);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    expect(scroll().scrollWidth).toBeLessThanOrEqual(scroll().clientWidth + 1);

    await renderStrip(ids, { resolvePresentation, availableWidth: 320 });
    const tightShort = chip("short").element().getBoundingClientRect().width;
    const tightLongA = chip("longA").element().getBoundingClientRect().width;
    const tightLongB = chip("longB").element().getBoundingClientRect().width;
    expect(tightShort).toBeGreaterThanOrEqual(63.5);
    expect(tightLongA).toBeGreaterThanOrEqual(63.5);
    expect(tightLongA).toBeLessThan(150);
    expect(tightLongB).toBeGreaterThanOrEqual(63.5);
    expect(tightLongB).toBeLessThan(150);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    expect(scroll().scrollWidth).toBeLessThanOrEqual(scroll().clientWidth + 1);

    await renderStrip(ids, { resolvePresentation, availableWidth: 200 });
    expect(scroll().scrollWidth).toBeGreaterThan(scroll().clientWidth);
    expect(chip("longA").element().getBoundingClientRect().width).toBeGreaterThanOrEqual(155);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    await expect.element(page.getByTestId("workspace-new-tab-button")).toBeVisible();
  });

  it("omits title-width controls from a session tab's context menu", async () => {
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a")],
      tabWidths: memoryTabWidths(),
      paneId: "pane-1",
      resolvePresentation: createTestTabPresentationResolver({
        "agent-a": "A long session title",
      }),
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
      tabs: [agentItem("agent-a", "agent-a")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
      resolvePresentation: createTestTabPresentationResolver({
        "agent-a": "Keyboard resize session title",
      }),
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
    const resolvePresentation = createTestTabPresentationResolver({
      "agent-a": "Pointer resize session title long enough to grow",
    });
    await renderStrip(["agent-a"], {
      tabs: [agentItem("agent-a", "agent-a")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
      resolvePresentation,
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
      tabs: [agentItem("agent-a", "agent-a")],
      tabWidths,
      paneId: "pane-1",
      onSelect,
      resolvePresentation,
    });
    const fullGrip = page.getByTestId("workspace-resize-grip-agent-a").element() as HTMLElement;
    await act(async () => {
      fullGrip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(tabWidths.snapshot()).toEqual({});
  });

  it("expands a session group to the full title without clipping its resize grip", async () => {
    const groupName =
      "A long session group title that should remain completely visible when full width is selected";
    const group: SessionGroup = { id: "g1", name: groupName, members: ["agent-a"] };
    const groupItem: TabStripItem = {
      ...agentItem("agent-a", "agent-a"),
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

const tabCollision: CollisionDetection = (args) =>
  args.pointerCoordinates ? pointerWithin(args) : closestCenter(args);

function DragScope({
  enabled,
  children,
  ...events
}: React.ComponentProps<typeof DndContext> & { enabled?: boolean }) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  return enabled ? (
    <DndContext sensors={sensors} collisionDetection={tabCollision} {...events}>
      {children}
    </DndContext>
  ) : (
    children
  );
}

it("drops a dragged tab on its neighbor after resizing the rail", async () => {
  const ids = ["a", "b", "c"];
  const resolvePresentation = createTestTabPresentationResolver({
    a: "A long tab title to shrink",
    b: "Another long tab title to shrink",
  });
  const drops: string[] = [];
  let targetId: string | undefined;
  const events = {
    onDragOver: ({ over }: DragOverEvent) => {
      targetId = over?.data.current?.tabId;
    },
    onDragEnd: ({ over }: DragEndEvent) => drops.push(over?.data.current?.tabId),
  };
  const render = (availableWidth: number) =>
    renderStrip(
      ids,
      { paneId: "pane", externalDndContext: true, resolvePresentation, availableWidth },
      events,
    );
  await render(800);
  const pointer = (target: EventTarget, type: string, x: number) =>
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: chip("a").element().getBoundingClientRect().top + 10,
        }),
      );
    });
  pointer(chip("a").element(), "pointerdown", 10);
  await expect.poll(() => targetId).toBe("a");
  await new Promise<void>((resolve) => {
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(chip("b").element());
  });
  const left = () => chip("b").element().getBoundingClientRect().left;
  const before = left();
  await render(280);
  expect(left()).toBeLessThan(before);
  const target = left() + chip("b").element().getBoundingClientRect().width / 2;
  pointer(document, "pointermove", target);
  await expect.poll(() => targetId).toBe("b");
  pointer(document, "pointerup", target);
  await expect.poll(() => drops).toEqual(["b"]);
});

it("moves the keyboard drag target to the next tab on ArrowRight", async () => {
  let targetId: string | undefined;
  await renderStrip(
    ["a", "b", "c"],
    { externalDndContext: true, paneId: "pane", availableWidth: 800 },
    {
      onDragOver: ({ over }) => {
        targetId = over?.data.current?.tabId;
      },
    },
  );
  act(() => (chip("a").element() as HTMLElement).focus());
  await userEvent.keyboard("[Space]");
  await expect.poll(() => targetId).toBe("a");
  await userEvent.keyboard("[ArrowRight]");
  await expect.poll(() => targetId).toBe("b");
  await userEvent.keyboard("[Escape]");
});
