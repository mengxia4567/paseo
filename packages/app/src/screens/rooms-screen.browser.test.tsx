import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { RoomSummary } from "@getpaseo/protocol/rooms/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import {
  getHostRoomsState,
  replaceHostRooms,
  setHostRoomsStatus,
  setRoomDetailError,
  storeRoomDeleted,
  storeRoomDetail,
} from "@/rooms/store";
import { resetRoomsUiState } from "@/rooms/ui-store";
import { loadMoreHostRooms, openRoomDetail } from "@/rooms/sync";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useSessionStore } from "@/stores/session-store";
import { RoomsScreen } from "./rooms-screen";

const runtime = vi.hoisted(() => ({
  compact: false,
  connected: true,
  supportsRooms: true,
  hosts: [{ serverId: "host", label: "Dev machine" }],
  client: {
    createRoom: vi.fn(),
    updateRoom: vi.fn(),
    supportsRoomsDispatch: vi.fn(() => true),
    setRoomPaused: vi.fn(),
    deleteRoom: vi.fn(),
    postRoomMessage: vi.fn(),
    addRoomMember: vi.fn(),
    removeRoomMember: vi.fn(),
    inspectRoom: vi.fn(),
    markRoomSeen: vi.fn(),
    listRooms: vi.fn(),
    supportsRoomsPagination: vi.fn(() => true),
  },
}));

vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return {
    ...actual,
    useIsCompactFormFactor: () => runtime.compact,
  };
});

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  router: { push: vi.fn(), navigate: vi.fn() },
}));

vi.mock("expo-router/react-navigation", () => ({
  useIsFocused: () => true,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => runtime.hosts,
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
  useHostRuntimeConnectionStatus: () => (runtime.connected ? "online" : "offline"),
  useHostRuntimeSnapshot: () => null,
  getHostRuntimeStore: () => ({
    getHosts: () => [{ serverId: "host", label: "Dev machine" }],
  }),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => runtime.supportsRooms,
}));

vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    hosts,
    onSelectHost,
  }: {
    hosts: Array<{ serverId: string }>;
    onSelectHost: (serverId: string) => void;
  }) => {
    const selectNextHost = React.useCallback(() => {
      const next = hosts[1] ?? hosts[0];
      if (next) onSelectHost(next.serverId);
    }, [hosts, onSelectHost]);
    return <button type="button" data-testid="host-filter" onClick={selectNextHost} />;
  },
}));

vi.mock("@/rooms/room-transcript", () => ({
  RoomTranscript: ({ room }: { room: { name: string } }) => (
    <div data-testid="rooms-transcript">{room.name}</div>
  ),
}));

vi.mock("@/rooms/room-composer", () => ({
  RoomComposer: ({
    draft,
    onDraftChange,
  }: {
    draft: string;
    onDraftChange: (value: string) => void;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLTextAreaElement>) => onDraftChange(event.currentTarget.value),
      [onDraftChange],
    );
    return <textarea data-testid="rooms-composer-input" value={draft} onChange={handleChange} />;
  },
}));

vi.mock("@/rooms/members-sheet", () => ({
  MembersSheet: ({
    visible,
    roomName,
    focusAgentId,
    onClose,
  }: {
    visible: boolean;
    roomName: string;
    focusAgentId?: string | null;
    onClose: () => void;
  }) =>
    visible ? (
      <div data-testid="rooms-members-sheet">
        <span>{roomName}</span>
        <span data-testid="rooms-members-focus">{focusAgentId ?? ""}</span>
        <button type="button" data-testid="rooms-members-mock-close" onClick={onClose}>
          close
        </button>
      </div>
    ) : null,
}));

vi.mock("@/rooms/new-room-sheet", () => ({
  NewRoomSheet: function MockNewRoomSheet({
    visible,
    dispatchSupported,
    onCreate,
  }: {
    visible: boolean;
    dispatchSupported?: boolean;
    onCreate: (input: { name: string; memberAgentIds: string[] }) => Promise<void>;
  }) {
    const createSelected = React.useCallback(() => {
      void onCreate({ name: "Created", memberAgentIds: ["agent_a"] });
    }, [onCreate]);
    const createEmpty = React.useCallback(() => {
      void onCreate({ name: "Created", memberAgentIds: [] });
    }, [onCreate]);
    return visible ? (
      <div data-testid="rooms-new-sheet">
        <span data-testid="rooms-new-dispatch-supported">{String(dispatchSupported === true)}</span>
        <button type="button" data-testid="rooms-new-mock-create-selected" onClick={createSelected}>
          create with session
        </button>
        <button type="button" data-testid="rooms-new-mock-create-empty" onClick={createEmpty}>
          create empty
        </button>
      </div>
    ) : null;
  },
}));

vi.mock("@/rooms/sync", () => ({
  openRoomDetail: vi.fn(),
  loadEarlierRoomMessages: vi.fn(),
  loadMoreHostRooms: vi.fn(),
  refreshHostRooms: vi.fn(),
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: vi.fn(async () => true),
}));

vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: vi.fn(),
}));

vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ title, rightContent }: { title?: string; rightContent?: React.ReactNode }) => (
    <div data-testid="rooms-menu-header">
      <span>{title}</span>
      {rightContent}
    </div>
  ),
}));

vi.mock("@/components/headers/compact-header", () => ({
  CompactHeader: ({
    title,
    onBack,
    actions,
  }: {
    title?: string;
    onBack?: () => void;
    actions?: React.ReactNode;
  }) => (
    <div data-testid="rooms-compact-header">
      <button type="button" data-testid="rooms-back" onClick={onBack}>
        Back
      </button>
      <span>{title}</span>
      {actions}
    </div>
  ),
}));

const room: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: "Wait for feature 2",
  paused: "none",
  members: [],
  unreadMentionCount: 0,
  lastMessage: null,
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:01:00.000Z",
  revision: 3,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  runtime.compact = false;
  runtime.connected = true;
  runtime.supportsRooms = true;
  runtime.hosts = [{ serverId: "host", label: "Dev machine" }];
  vi.clearAllMocks();
  resetRoomsUiState();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  runtime.client.supportsRoomsDispatch.mockReturnValue(true);
  runtime.client.createRoom.mockResolvedValue({
    ...room,
    id: "room_created",
    messages: [],
    hasEarlierMessages: false,
  });
  runtime.client.updateRoom.mockResolvedValue({
    ...room,
    description: "Edited description",
  });
  runtime.client.setRoomPaused.mockResolvedValue({ ...room, paused: "manual" });
  runtime.client.deleteRoom.mockResolvedValue("room_1");
  runtime.client.inspectRoom.mockResolvedValue({
    ...room,
    messages: [],
    hasEarlierMessages: false,
  });
  runtime.client.markRoomSeen.mockResolvedValue(room);
  replaceHostRooms("host", [room]);
  vi.mocked(openRoomDetail).mockImplementation(async ({ serverId, roomId }) => {
    const summary = getHostRoomsState(serverId).rooms.find((entry) => entry.id === roomId);
    if (!summary) return;
    storeRoomDetail(serverId, {
      ...summary,
      messages: [],
      hasEarlierMessages: false,
    });
  });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function OverlayProviders({ children }: { children: React.ReactNode }) {
  return (
    <KeyboardRoot>
      <PortalProvider>
        <BottomSheetModalProvider>
          {children}
          <PortalHost name="modal" />
        </BottomSheetModalProvider>
      </PortalProvider>
    </KeyboardRoot>
  );
}

const DESKTOP_METRICS = {
  frame: { x: 0, y: 0, width: 1200, height: 800 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const COMPACT_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 800 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

function TestProviders({
  queryClient,
  children,
}: {
  queryClient: QueryClient;
  children: React.ReactNode;
}) {
  const metrics = runtime.compact ? COMPACT_METRICS : DESKTOP_METRICS;
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={metrics}>
        <ViewportProvider>
          <CoreRegistriesProvider>
            <QueryClientProvider client={queryClient}>
              <OverlayProviders>{children}</OverlayProviders>
            </QueryClientProvider>
          </CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

function mount(): HTMLDivElement {
  container = document.createElement("div");
  container.style.width = runtime.compact ? "390px" : "1200px";
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root?.render(
      <TestProviders queryClient={queryClient}>
        <RoomsScreen />
      </TestProviders>,
    );
  });
  return container;
}

function unmount(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

describe("RoomsScreen", () => {
  it("shows the split list and detail on desktop", () => {
    const view = mount();
    expect(view.querySelector('[data-testid="rooms-screen"]')).not.toBeNull();
    expect(view.textContent).toContain("Rooms");
    expect(view.textContent).toContain("Feature 1");
    expect(view.querySelector('[data-testid="rooms-pause"]')).not.toBeNull();
  });

  it("pauses and deletes the selected room", async () => {
    const view = mount();
    await act(async () => {
      view.querySelector<HTMLElement>('[data-testid="rooms-pause"]')?.click();
    });
    expect(runtime.client.setRoomPaused).toHaveBeenCalledWith({ roomId: "room_1", paused: true });

    await act(async () => {
      view.querySelector<HTMLElement>('[data-testid="rooms-delete"]')?.click();
    });
    expect(runtime.client.deleteRoom).toHaveBeenCalledWith("room_1");
  });

  it("shows unsupported and empty states", () => {
    runtime.supportsRooms = false;
    let view = mount();
    expect(view.querySelector('[data-testid="rooms-unsupported"]')).not.toBeNull();

    act(() => root?.unmount());
    container?.remove();
    runtime.supportsRooms = true;
    replaceHostRooms("host", []);
    view = mount();
    expect(view.querySelector('[data-testid="rooms-empty-detail"]')).not.toBeNull();
  });

  it("uses list to detail navigation on a compact layout", () => {
    runtime.compact = true;
    const view = mount();
    expect(view.querySelector('[data-testid="rooms-search-compact"]')).not.toBeNull();
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).toBeNull();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_1"]')?.click();
    });
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).not.toBeNull();
    expect(view.textContent).toContain("Feature 1");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-back"]')?.click();
    });
    expect(view.querySelector('[data-testid="rooms-search-compact"]')).not.toBeNull();
  });

  it("shows a loading state before rooms arrive", () => {
    setHostRoomsStatus("host", "loading");
    const view = mount();
    expect(view.querySelector('[data-testid="rooms-loading"]')).not.toBeNull();
  });

  it("previews the first room without marking it seen until the user opens it", async () => {
    const view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(openRoomDetail).toHaveBeenCalledWith({
      client: runtime.client,
      serverId: "host",
      roomId: "room_1",
      markSeen: false,
    });
    expect(runtime.client.markRoomSeen).not.toHaveBeenCalled();

    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_1"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(openRoomDetail).toHaveBeenLastCalledWith({
      client: runtime.client,
      serverId: "host",
      roomId: "room_1",
      markSeen: true,
    });
  });

  it("moves wide selection to the next room and exits compact detail on remote deletion", async () => {
    const second = { ...room, id: "room_2", name: "Feature 2" };
    replaceHostRooms("host", [room, second]);
    let view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      storeRoomDeleted("host", "room_1");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(openRoomDetail).toHaveBeenLastCalledWith({
      client: runtime.client,
      serverId: "host",
      roomId: "room_2",
      markSeen: false,
    });

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    resetRoomsUiState();
    runtime.compact = true;
    replaceHostRooms("host", [room]);
    view = mount();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_1"]')?.click();
    });
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).not.toBeNull();
    act(() => {
      storeRoomDeleted("host", "room_1");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).toBeNull();
    expect(view.querySelector('[data-testid="rooms-search-compact"]')).not.toBeNull();
  });

  it("keeps cached detail visible through a refresh failure and retries the same room", async () => {
    vi.mocked(openRoomDetail).mockResolvedValue(undefined);
    storeRoomDetail("host", {
      ...room,
      messages: [],
      hasEarlierMessages: false,
    });
    setRoomDetailError("host", "room_1", "Connection timed out");
    const view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-transcript"]')).not.toBeNull();
    expect(view.querySelector('[data-testid="rooms-detail-cached-error"]')?.textContent).toContain(
      "Connection timed out",
    );
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-detail-retry"]')?.click();
    });
    expect(openRoomDetail).toHaveBeenLastCalledWith({
      client: runtime.client,
      serverId: "host",
      roomId: "room_1",
      markSeen: false,
    });
  });

  it("disables New Room while offline and keeps a single compact host filter", () => {
    runtime.connected = false;
    const view = mount();
    const newRoom = view.querySelector<HTMLElement>('[data-testid="rooms-new"]');
    expect(
      newRoom?.getAttribute("aria-disabled") === "true" || newRoom?.hasAttribute("disabled"),
    ).toBe(true);
    expect(view.querySelector('[data-testid="rooms-offline"]')?.textContent).toContain(
      "Reconnect to this host",
    );

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    runtime.connected = true;
    runtime.compact = true;
    runtime.hosts = [
      { serverId: "host", label: "Dev machine" },
      { serverId: "host_2", label: "Build machine" },
    ];
    const compactView = mount();
    expect(compactView.querySelectorAll('[data-testid="host-filter"]')).toHaveLength(1);
  });

  it("restores host, room, search, compact detail, and drafts after leaving Rooms", async () => {
    runtime.compact = true;
    let view = mount();
    const search = view.querySelector<HTMLInputElement>('[data-testid="rooms-search-compact"]');
    await userEvent.click(search!);
    await userEvent.keyboard("Feature");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_1"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).not.toBeNull();
    const draft = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(draft!);
    await userEvent.keyboard("unsent draft");
    expect(draft?.value).toBe("unsent draft");

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-compact-header"]')).not.toBeNull();
    expect(
      view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]')?.value,
    ).toBe("unsent draft");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-back"]')?.click();
    });
    expect(
      view.querySelector<HTMLInputElement>('[data-testid="rooms-search-compact"]')?.value,
    ).toBe("Feature");
  });

  it("shows actionable page alerts and clears them after a successful retry", async () => {
    runtime.client.setRoomPaused
      .mockRejectedValueOnce(Object.assign(new Error("archived"), { errorCode: "agent_archived" }))
      .mockResolvedValue({ ...room, paused: "manual" });
    const view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-pause"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-action-error"]')?.textContent).toContain(
      "Archived sessions cannot join rooms.",
    );
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-pause"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-action-error"]')).toBeNull();
  });

  it("clears page action errors when the room or host changes", async () => {
    const second = { ...room, id: "room_2", name: "Feature 2" };
    replaceHostRooms("host", [room, second]);
    runtime.client.setRoomPaused.mockRejectedValueOnce(
      Object.assign(new Error("archived"), { errorCode: "agent_archived" }),
    );
    const view = mount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-pause"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-action-error"]')).not.toBeNull();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_2"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.querySelector('[data-testid="rooms-action-error"]')).toBeNull();

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    resetRoomsUiState();
    runtime.hosts = [
      { serverId: "host", label: "Dev machine" },
      { serverId: "host_2", label: "Build machine" },
    ];
    replaceHostRooms("host", [room]);
    replaceHostRooms("host_2", []);
    runtime.client.setRoomPaused.mockRejectedValueOnce(
      Object.assign(new Error("archived"), { errorCode: "agent_archived" }),
    );
    const hostView = mount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      hostView.querySelector<HTMLElement>('[data-testid="rooms-pause"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hostView.querySelector('[data-testid="rooms-action-error"]')).not.toBeNull();
    act(() => {
      hostView.querySelector<HTMLElement>('[data-testid="host-filter"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(hostView.querySelector('[data-testid="rooms-action-error"]')).toBeNull();
  });

  it("opens the members sheet from a member chip and loads more list pages", () => {
    const member = {
      agentId: "agent_impl",
      handle: "impl",
      title: "Implementer",
      joinedAt: "2026-12-22T06:00:00.000Z",
    };
    replaceHostRooms("host", [{ ...room, members: [member] }], "cursor_2");
    const view = mount();
    expect(view.querySelectorAll('[data-testid="rooms-member-chip-agent_impl"]')).toHaveLength(1);
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-member-chip-agent_impl"]')?.click();
    });
    expect(view.querySelector('[data-testid="rooms-members-focus"]')?.textContent).toBe(
      "agent_impl",
    );
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-members-mock-close"]')?.click();
      view.querySelector<HTMLElement>('[data-testid="rooms-load-more"]')?.click();
    });
    expect(loadMoreHostRooms).toHaveBeenCalledWith({
      client: runtime.client,
      serverId: "host",
    });
  });

  it("passes dispatcher launch context from the first selected session only when supported", async () => {
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        host: {
          agents: new Map([
            [
              "dispatch_old",
              {
                id: "dispatch_old",
                provider: "codex",
                status: "idle",
                turn: { active: false },
                createdAt: new Date("2026-12-22T05:00:00.000Z"),
                updatedAt: new Date("2026-12-22T05:00:00.000Z"),
                lastUserMessageAt: null,
                lastActivityAt: new Date("2026-12-22T05:00:00.000Z"),
                capabilities: {},
                currentModeId: null,
                availableModes: [],
                pendingPermissions: [],
                persistence: null,
                title: "A dispatch session",
                cwd: "/repo/old",
                workspaceId: "ws_old",
                model: null,
                parentAgentId: null,
                labels: { "paseo.room.dispatch": "room_old" },
              },
            ],
            [
              "agent_a",
              {
                id: "agent_a",
                provider: "codex",
                status: "idle",
                turn: { active: false },
                createdAt: new Date("2026-12-22T06:00:00.000Z"),
                updatedAt: new Date("2026-12-22T06:00:00.000Z"),
                lastUserMessageAt: null,
                lastActivityAt: new Date("2026-12-22T06:00:00.000Z"),
                capabilities: {},
                currentModeId: null,
                availableModes: [],
                pendingPermissions: [],
                persistence: null,
                title: "Alpha",
                cwd: "/repo/core",
                workspaceId: "ws_1",
                model: null,
                parentAgentId: null,
                labels: {},
              },
            ],
          ]),
          workspaces: new Map(),
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    let view = mount();
    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-new"]')?.click());
    expect(view.querySelector('[data-testid="rooms-new-dispatch-supported"]')?.textContent).toBe(
      "true",
    );
    expect(view.querySelector('[data-testid="rooms-new-member-dispatch_old"]')).toBeNull();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-new-mock-create-selected"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(runtime.client.createRoom).toHaveBeenNthCalledWith(1, {
      name: "Created",
      memberAgentIds: ["agent_a"],
      dispatch: { workspaceId: "ws_1", cwd: "/repo/core" },
    });

    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-new"]')?.click());
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-new-mock-create-empty"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(runtime.client.createRoom).toHaveBeenNthCalledWith(2, {
      name: "Created",
      memberAgentIds: [],
      dispatch: { workspaceId: "ws_1", cwd: "/repo/core" },
    });

    unmount();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    runtime.client.createRoom.mockClear();
    view = mount();
    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-new"]')?.click());
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-new-mock-create-empty"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(runtime.client.createRoom).toHaveBeenCalledWith({
      name: "Created",
      memberAgentIds: [],
      dispatch: {},
    });

    unmount();
    runtime.client.supportsRoomsDispatch.mockReturnValue(false);
    runtime.client.createRoom.mockClear();
    view = mount();
    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-new"]')?.click());
    expect(view.querySelector('[data-testid="rooms-new-dispatch-supported"]')?.textContent).toBe(
      "false",
    );
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-new-mock-create-selected"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(runtime.client.createRoom).toHaveBeenCalledWith({
      name: "Created",
      memberAgentIds: ["agent_a"],
    });
  });

  it("edits a room with the current revision and surfaces revision conflicts", async () => {
    const view = mount();
    expect(view.querySelector('[data-testid="rooms-edit"]')).not.toBeNull();
    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-edit"]')?.click());
    await expect
      .poll(() => document.querySelector('[data-testid="rooms-edit-sheet"]') !== null)
      .toBe(true);
    const description = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="rooms-edit-description"]',
    );
    expect(description?.value).toBe("Wait for feature 2");
    await userEvent.fill(description!, "Edited description");
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-edit-save"]')?.click();
    });
    await expect.poll(() => runtime.client.updateRoom.mock.calls.length).toBe(1);
    expect(runtime.client.updateRoom).toHaveBeenCalledWith({
      roomId: "room_1",
      name: "Feature 1",
      description: "Edited description",
      expectedRevision: 3,
    });
    await expect
      .poll(() => document.querySelector('[data-testid="rooms-edit-sheet"]') === null)
      .toBe(true);

    runtime.client.updateRoom.mockRejectedValueOnce(
      Object.assign(new Error("Stale"), { errorCode: "room_revision_conflict" }),
    );
    act(() => view.querySelector<HTMLElement>('[data-testid="rooms-edit"]')?.click());
    await expect
      .poll(() => document.querySelector('[data-testid="rooms-edit-sheet"]') !== null)
      .toBe(true);
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-edit-save"]')?.click();
    });
    await expect
      .poll(
        () => document.querySelector('[data-testid="rooms-edit-error"]')?.textContent ?? "missing",
      )
      .toContain("This room changed while you were editing. Reopen it and try again.");
    expect(document.querySelector('[data-testid="rooms-edit-sheet"]')).not.toBeNull();
  });

  it("hides room editing when the host does not support dispatch", () => {
    runtime.client.supportsRoomsDispatch.mockReturnValue(false);
    const view = mount();
    expect(view.querySelector('[data-testid="rooms-edit"]')).toBeNull();
  });

  it("searches by canonical description with purpose fallback and shows dispatch as @dispatch", async () => {
    replaceHostRooms("host", [
      {
        ...room,
        id: "room_desc",
        name: "Described",
        description: "Canonical unique",
        purpose: "Legacy only",
      },
      {
        ...room,
        id: "room_legacy",
        name: "Legacy",
        description: undefined,
        purpose: "Legacy search",
        members: [
          {
            agentId: "agent_dispatch",
            handle: "dispatch",
            title: "dispatch · Legacy",
            role: "dispatch",
            joinedAt: "2026-12-22T06:00:00.000Z",
          },
        ],
      },
    ]);
    const view = mount();
    const search = view.querySelector<HTMLInputElement>('[data-testid="rooms-search"]');
    await userEvent.click(search!);
    await userEvent.keyboard("Canonical");
    expect(view.querySelector('[data-testid="room-row-room_desc"]')).not.toBeNull();
    expect(view.querySelector('[data-testid="room-row-room_legacy"]')).toBeNull();

    await userEvent.clear(search!);
    await userEvent.keyboard("Legacy only");
    expect(view.querySelector('[data-testid="room-row-room_desc"]')).toBeNull();
    expect(view.querySelector('[data-testid="rooms-no-search"]')).not.toBeNull();

    await userEvent.clear(search!);
    await userEvent.keyboard("Legacy search");
    expect(view.querySelector('[data-testid="room-row-room_legacy"]')).not.toBeNull();
    expect(view.querySelector('[data-testid="room-row-room_desc"]')).toBeNull();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_legacy"]')?.click();
    });
    expect(
      view.querySelector('[data-testid="rooms-member-chip-agent_dispatch"]')?.textContent,
    ).toContain("@dispatch");
  });
});
