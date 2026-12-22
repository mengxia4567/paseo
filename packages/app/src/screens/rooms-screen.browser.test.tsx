import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomSummary } from "@getpaseo/protocol/rooms/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { replaceHostRooms, setHostRoomsStatus } from "@/rooms/store";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { RoomsScreen } from "./rooms-screen";

const runtime = vi.hoisted(() => ({
  compact: false,
  connected: true,
  supportsRooms: true,
  client: {
    createRoom: vi.fn(),
    setRoomPaused: vi.fn(),
    deleteRoom: vi.fn(),
    postRoomMessage: vi.fn(),
    addRoomMember: vi.fn(),
    removeRoomMember: vi.fn(),
    inspectRoom: vi.fn(),
    markRoomSeen: vi.fn(),
    listRooms: vi.fn(),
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
  useHosts: () => [{ serverId: "host", label: "Dev machine" }],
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
  HostFilter: () => null,
}));

vi.mock("@/rooms/room-transcript", () => ({
  RoomTranscript: () => <div data-testid="rooms-transcript" />,
}));

vi.mock("@/rooms/room-composer", () => ({
  RoomComposer: () => <div data-testid="rooms-composer" />,
}));

vi.mock("@/rooms/members-sheet", () => ({
  MembersSheet: () => null,
}));

vi.mock("@/rooms/new-room-sheet", () => ({
  NewRoomSheet: () => null,
}));

vi.mock("@/rooms/sync", () => ({
  openRoomDetail: vi.fn(),
  loadEarlierRoomMessages: vi.fn(),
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
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  runtime.compact = false;
  runtime.connected = true;
  runtime.supportsRooms = true;
  runtime.client.setRoomPaused.mockResolvedValue({ ...room, paused: "manual" });
  runtime.client.deleteRoom.mockResolvedValue("room_1");
  runtime.client.inspectRoom.mockResolvedValue({
    ...room,
    messages: [],
    hasEarlierMessages: false,
  });
  runtime.client.markRoomSeen.mockResolvedValue(room);
  replaceHostRooms("host", [room]);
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
});
