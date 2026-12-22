import React, { act } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearResidentBrowserWebviewsForTests,
  presentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import { seedSessionWorkspaces } from "@/test/seed-session";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { groupKey, SESSION_ORGANIZATION_KEY } from "@/workspace-tabs/session-organization";
import { definePanel, registerPanel } from "@/panels/panel-registry";
import { WorkspaceTabDragScope } from "./workspace-tab-drag-scope.web";
import { workspaceRef } from "@/workspace/ref";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "server-a";
const WORKSPACE_ID = "workspace-a";
const TAB_DRAG_DATA = { kind: "workspace-tab", paneId: "pane-a", tabId: "tab-a" };
const GROUP_DRAG_DATA = {
  kind: "workspace-tab-group",
  paneId: "pane-a",
  groupId: "group-a",
  organizationKey: groupKey("group-a"),
  memberTabIds: ["tab-a", "tab-b"],
  displayIndex: 0,
  displayCount: 1,
  pinned: false,
};
const NO_TABS: never[] = [];
function noop() {}
const DROP_LAYOUT = {
  root: {
    kind: "pane" as const,
    pane: {
      id: "pane-a",
      tabIds: ["tab-a", "tab-b"],
      focusedTabId: "tab-a",
    },
  },
  focusedPaneId: "pane-a",
};
const DROP_TABS = [
  { tabId: "tab-a", target: { kind: "new_tab" as const }, createdAt: 1 },
  { tabId: "tab-b", target: { kind: "new_tab" as const }, createdAt: 2 },
];
const DRAGGABLE_TAB_STYLE = {
  position: "absolute",
  left: 0,
  top: 0,
  width: 60,
  height: 24,
} as const;
const DROPPABLE_TARGET_STYLE = {
  position: "absolute",
  top: 0,
  width: 60,
  height: 24,
} as const;
const EMPTY_DROP_DATA: Record<string, unknown> = {};
const VALID_TAB_DROP_DATA = {
  kind: "workspace-tab",
  paneId: "pane-a",
  tabId: "tab-b",
} as const;

registerPanel(
  definePanel("new_tab", {
    component: () => null,
    presentation: {
      label: () => "New tab",
      subtitle: () => "",
      tooltip: () => "New tab",
      icon: () => null,
    },
  }),
);

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function DraggableTab() {
  const { setNodeRef, listeners } = useDraggable({ id: "tab-a", data: TAB_DRAG_DATA });
  return (
    <button
      ref={setNodeRef}
      type="button"
      data-testid="tab"
      style={DRAGGABLE_TAB_STYLE}
      {...listeners}
    >
      Tab
    </button>
  );
}

function DroppableTarget({
  data,
  id,
  left,
  testId,
}: {
  data: Record<string, unknown>;
  id: string;
  left: number;
  testId: string;
}) {
  const { setNodeRef } = useDroppable({ id, data });
  const style = React.useMemo(() => ({ ...DROPPABLE_TARGET_STYLE, left }), [left]);
  return <div ref={setNodeRef} data-testid={testId} style={style} />;
}

function DraggableGroup({ onOpen }: { onOpen: () => void }) {
  const { setNodeRef, listeners } = useDraggable({ id: "group-a", data: GROUP_DRAG_DATA });
  return (
    <button ref={setNodeRef} type="button" data-testid="group" onClick={onOpen} {...listeners}>
      Builds
    </button>
  );
}

function renderScope(children: React.ReactNode) {
  act(() => {
    root?.render(
      <WorkspaceTabDragScope
        layout={null}
        explorerSidebarPaneId={null}
        allowCrossPane
        workspace={workspaceRef(SERVER_ID, WORKSPACE_ID)}
        uiTabs={NO_TABS}
        onMoveTabToPane={noop}
        onReorderTabsInPane={noop}
        onSplitPane={noop}
      >
        {children}
      </WorkspaceTabDragScope>,
    );
  });
}

function workspaceWithGroup(): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: WORKSPACE_ID,
    projectId: null,
    projectDisplayName: null,
    projectRootPath: null,
    workspaceDirectory: "/repo",
    projectKind: null,
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    diffStat: null,
    scripts: [],
    statusEnteredAt: null,
    archivingAt: null,
    metadata: {
      [SESSION_ORGANIZATION_KEY]: {
        groups: [{ id: "group-a", name: "Builds", members: ["agent-a", "agent-b"] }],
        pinned: [],
      },
    },
  };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  renderScope(<DraggableTab />);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  clearResidentBrowserWebviewsForTests();
  useSessionStore.getState().clearSession(SERVER_ID);
});

function presentBrowser(): HTMLElement {
  const anchor = document.createElement("div");
  Object.assign(anchor.style, {
    position: "fixed",
    left: "0",
    top: "100px",
    width: "400px",
    height: "300px",
  });
  document.body.appendChild(anchor);
  const webview = document.createElement("div");
  presentBrowserWebview("browser-a", webview, anchor, anchor, { mode: "responsive" });
  anchor.remove();
  if (!webview.parentElement) throw new Error("Expected a browser surface");
  return webview.parentElement;
}

function pointer(target: EventTarget, type: string, x: number) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, clientX: x, clientY: 5 }),
    );
  });
}

function startDrag(testId = "tab") {
  const draggable = container?.querySelector(`[data-testid="${testId}"]`);
  if (!draggable) throw new Error(`Expected draggable "${testId}"`);
  pointer(draggable, "pointerdown", 5);
  pointer(document, "pointermove", 40);
}

async function settleDragOver() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

describe("workspace tab drag over browser surfaces", () => {
  it("keeps the pointer until the tab is dropped", () => {
    const surface = presentBrowser();

    startDrag();
    expect(surface.style.pointerEvents).toBe("none");

    pointer(document, "pointerup", 40);
    expect(surface.style.pointerEvents).toBe("auto");
  });

  it("gives the pointer back when the drag is cancelled", () => {
    const surface = presentBrowser();

    startDrag();
    expect(surface.style.pointerEvents).toBe("none");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }));
    });

    expect(surface.style.pointerEvents).toBe("auto");
  });

  it("gives the pointer back when the workspace unmounts mid-drag", () => {
    const surface = presentBrowser();

    startDrag();
    expect(surface.style.pointerEvents).toBe("none");
    act(() => root?.render(null));

    expect(surface.style.pointerEvents).toBe("auto");
  });
});

describe("workspace group drag", () => {
  it("shows a non-interactive group ghost and restores the browser pointer", async () => {
    const onOpen = vi.fn();
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    seedSessionWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, workspaceWithGroup()]]));
    renderScope(<DraggableGroup onOpen={onOpen} />);
    const surface = presentBrowser();

    startDrag("group");
    expect(surface.style.pointerEvents).toBe("none");

    const ghost = document.querySelector('[data-testid="workspace-tab-group-drag-ghost"]');
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain("Builds");
    expect(ghost?.textContent).toContain("2");
    expect(ghost?.closest("button")).toBeNull();

    act(() => {
      ghost?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpen).not.toHaveBeenCalled();

    await act(async () => {
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          isPrimary: true,
          button: 0,
          clientX: 40,
          clientY: 5,
        }),
      );
      await Promise.resolve();
    });
    expect(surface.style.pointerEvents).toBe("auto");
    expect(document.querySelector('[data-testid="workspace-tab-group-drag-ghost"]')).toBeNull();
  });
});

describe("workspace tab drop targets", () => {
  it.each([
    { name: "a closed placeholder", pointerX: 80 },
    { name: "blank space", pointerX: 250 },
  ])("does not redirect a drop on $name to a nearby tab", async ({ pointerX }) => {
    const onMoveTabToPane = vi.fn();
    const onReorderTabsInPane = vi.fn();
    const onSplitPane = vi.fn();
    Object.assign(container!.style, { position: "relative", width: "300px", height: "24px" });
    act(() => {
      root?.render(
        <WorkspaceTabDragScope
          layout={DROP_LAYOUT}
          explorerSidebarPaneId={null}
          allowCrossPane
          workspace={workspaceRef(SERVER_ID, WORKSPACE_ID)}
          uiTabs={DROP_TABS}
          onMoveTabToPane={onMoveTabToPane}
          onReorderTabsInPane={onReorderTabsInPane}
          onSplitPane={onSplitPane}
        >
          <DraggableTab />
          <DroppableTarget
            id="closed-placeholder"
            data={EMPTY_DROP_DATA}
            left={70}
            testId="closed-placeholder"
          />
          <DroppableTarget
            id="tab-b-target"
            data={VALID_TAB_DROP_DATA}
            left={140}
            testId="valid-target"
          />
        </WorkspaceTabDragScope>,
      );
    });
    await settleDragOver();

    startDrag();
    pointer(document, "pointermove", pointerX);
    await settleDragOver();
    pointer(document, "pointerup", pointerX);
    await settleDragOver();

    expect(onMoveTabToPane).not.toHaveBeenCalled();
    expect(onReorderTabsInPane).not.toHaveBeenCalled();
    expect(onSplitPane).not.toHaveBeenCalled();
  });
});
