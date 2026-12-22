import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { RoomDetail, RoomMember, RoomSummary } from "@getpaseo/protocol/rooms/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { MembersSheet } from "./members-sheet";
import { NewRoomSheet } from "./new-room-sheet";
import { RoomComposer } from "./room-composer";
import { RoomList } from "./room-list";
import { RoomTranscript } from "./room-transcript";
import type { RoomDirectoryAgent } from "./directory";

vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: vi.fn(),
}));

const members: RoomMember[] = [
  {
    agentId: "agent_impl",
    handle: "impl",
    title: "Implementer",
    joinedAt: "2026-12-22T06:00:00.000Z",
  },
];

const directory: RoomDirectoryAgent[] = [
  {
    agentId: "agent_impl",
    handle: "impl",
    title: "Implementer",
    provider: "codex",
    project: "Paseo",
    workspace: "dev",
    running: true,
  },
  {
    agentId: "agent_review",
    handle: "review",
    title: "Reviewer",
    provider: "claude",
    project: "Paseo",
    workspace: "dev",
    running: false,
  },
];

const summary: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: "Wait for feature 2",
  paused: "manual",
  members,
  unreadMentionCount: 2,
  lastMessage: {
    id: "msg_1",
    roomId: "room_1",
    seq: 1,
    author: { kind: "human" },
    text: "Start here",
    createdAt: "2026-12-22T06:01:00.000Z",
  },
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:01:00.000Z",
};

const detail: RoomDetail = {
  ...summary,
  paused: "none",
  unreadMentionCount: 0,
  messages: [
    {
      id: "msg_1",
      roomId: "room_1",
      seq: 1,
      author: { kind: "agent", agentId: "agent_impl", handle: "impl", title: "Implementer" },
      text: "Need @review to check this",
      createdAt: "2026-12-22T06:01:00.000Z",
    },
  ],
  hasEarlierMessages: true,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const DESKTOP_METRICS = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

function noop() {
  return undefined;
}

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

function TestProviders({
  queryClient,
  children,
}: {
  queryClient: QueryClient;
  children: React.ReactNode;
}) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={DESKTOP_METRICS}>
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

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root?.render(<TestProviders queryClient={queryClient}>{element}</TestProviders>);
  });
  return container;
}

describe("rooms UI", () => {
  it("renders room rows with preview, paused tag, and unread badge", () => {
    const onSelect = vi.fn();
    const view = mount(
      <RoomList
        rooms={[summary, { ...summary, id: "room_2", name: "Feature 2", paused: "none" }]}
        selectedRoomId="room_1"
        emptyTitle="No rooms yet"
        emptyBody="Create a room"
        onSelect={onSelect}
      />,
    );
    expect(view.textContent).toContain("Feature 1");
    expect(view.textContent).toContain("Start here");
    expect(view.textContent).toContain("Paused");
    expect(view.querySelector('[data-testid="room-unread-room_2"]')?.textContent).toBe("2");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="room-row-room_1"]')?.click();
    });
    expect(onSelect).toHaveBeenCalledWith("room_1");
  });

  it("shows the empty room list state", () => {
    const view = mount(
      <RoomList
        rooms={[]}
        selectedRoomId={null}
        emptyTitle="No rooms yet"
        emptyBody="Create a room to keep related sessions in sync."
        onSelect={noop}
      />,
    );
    expect(view.querySelector('[data-testid="rooms-list-empty"]')?.textContent).toContain(
      "No rooms yet",
    );
  });

  it("renders transcript mentions, load earlier, and sender metadata", () => {
    const onLoadEarlier = vi.fn();
    const view = mount(
      <RoomTranscript
        serverId="host"
        room={detail}
        directory={directory}
        loadingEarlier={false}
        onLoadEarlier={onLoadEarlier}
        onAddMembers={noop}
      />,
    );
    expect(view.textContent).toContain("Implementer");
    expect(view.textContent).toContain("codex");
    expect(view.textContent).toContain("@review");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-load-earlier"]')?.click();
    });
    expect(onLoadEarlier).toHaveBeenCalled();
  });

  it("opens the mention menu and inserts a member handle", async () => {
    const onSend = vi.fn();
    const view = mount(
      <RoomComposer members={members} directory={directory} paused={false} onSend={onSend} />,
    );
    const input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    expect(input).not.toBeNull();
    await userEvent.click(input!);
    await userEvent.keyboard("@");
    if (!view.querySelector('[data-testid="rooms-mention-menu"]')) {
      act(() => {
        view.querySelector<HTMLElement>('[data-testid="rooms-mention-toggle"]')?.click();
      });
    }
    expect(view.querySelector('[data-testid="rooms-mention-menu"]')).not.toBeNull();
    expect(view.textContent).toContain("@all");
    expect(view.textContent).toContain("@impl");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-mention-impl"]')?.click();
    });
    expect(input?.value ?? view.textContent).toContain("@impl");
  });

  it("manages members from the members sheet", () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    mount(
      <MembersSheet
        visible
        serverId="host"
        hostLabel="Dev machine"
        roomName="Feature 1"
        members={members}
        directory={directory}
        onClose={noop}
        onAdd={onAdd}
        onRemove={onRemove}
      />,
    );
    expect(document.body.textContent).toContain("Room members");
    expect(document.body.textContent).toContain("Implementer");
    expect(document.body.textContent).toContain("Reviewer");
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-add-agent_review"]')?.click();
    });
    expect(onAdd).toHaveBeenCalledWith("agent_review");
  });

  it("creates a room from the new room sheet", async () => {
    const onCreate = vi.fn();
    mount(
      <NewRoomSheet
        visible
        hostLabel="Dev machine"
        directory={directory}
        creating={false}
        onClose={noop}
        onCreate={onCreate}
      />,
    );
    const name = document.querySelector<HTMLInputElement>('[data-testid="rooms-new-name"]');
    expect(name).not.toBeNull();
    await userEvent.click(name!);
    await userEvent.keyboard("Feature 1");
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-create-submit"]')?.click();
    });
    expect(onCreate).toHaveBeenCalledWith({
      name: "Feature 1",
      purpose: "",
      memberAgentIds: [],
    });
  });
});
