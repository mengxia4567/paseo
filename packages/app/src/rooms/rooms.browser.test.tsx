import React, { act, useCallback, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type {
  RoomDetail,
  RoomMember,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";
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
    available: true,
  },
  {
    agentId: "agent_review",
    handle: "review",
    title: "Reviewer",
    provider: "claude",
    project: "Paseo",
    workspace: "dev",
    running: false,
    available: true,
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
  members: [
    ...members,
    {
      agentId: "agent_review",
      handle: "review",
      title: "Reviewer",
      joinedAt: "2026-12-22T06:00:00.000Z",
    },
  ],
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
  earlierCount: 12,
};
const RTL_ROOMS = [summary];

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

function ControlledComposer({
  members: roomMembers,
  directory: roomDirectory,
  onSend,
}: {
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
  onSend: (text: string) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <RoomComposer
      members={roomMembers}
      directory={roomDirectory}
      paused={false}
      draft={draft}
      onDraftChange={setDraft}
      onSend={onSend}
    />
  );
}

function DraftIsolationHarness() {
  const [selected, setSelected] = useState<"a" | "b">("a");
  const [drafts, setDrafts] = useState({ a: "Draft for A", b: "Draft for B" });
  const selectA = useCallback(() => setSelected("a"), []);
  const selectB = useCallback(() => setSelected("b"), []);
  const handleDraftChange = useCallback(
    (value: string) => {
      setDrafts((current) => ({ ...current, [selected]: value }));
    },
    [selected],
  );
  return (
    <div>
      <button type="button" data-testid="switch-a" onClick={selectA}>
        A
      </button>
      <button type="button" data-testid="switch-b" onClick={selectB}>
        B
      </button>
      <RoomComposer
        key={selected}
        members={members}
        directory={directory}
        paused={false}
        draft={drafts[selected]}
        onDraftChange={handleDraftChange}
        onSend={noop}
      />
    </div>
  );
}

const TRANSCRIPT_HARNESS_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: 320,
};
const TRANSCRIPT_HARNESS_SCROLL_STYLE: React.CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
};
const RTL_HARNESS_STYLE: React.CSSProperties = {
  width: 390,
  maxWidth: "100%",
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
};
const RTL_TRANSCRIPT_STYLE: React.CSSProperties = {
  height: 260,
  display: "flex",
  minHeight: 0,
};
const RTL_DRAFT_ROOM_IDS = new Set(["room_1"]);

function waitForFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function TranscriptScrollHarness({ initialMessages }: { initialMessages: RoomMessage[] }) {
  const [messages, setMessages] = useState(initialMessages);
  const prepend = useCallback(() => {
    setMessages((current) => [
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `older_${index}`,
        roomId: "room_1",
        seq: index + 1,
        author: { kind: "system" as const },
        text: `Older system row ${index}`,
        createdAt: "2026-12-22T06:00:00.000Z",
      })),
      ...current,
    ]);
  }, []);
  const append = useCallback(() => {
    setMessages((current) => {
      const nextSeq = (current.at(-1)?.seq ?? 0) + 1;
      return [
        ...current,
        {
          id: `tail_${nextSeq}`,
          roomId: "room_1",
          seq: nextSeq,
          author: { kind: "system" as const },
          text: `Tail row ${nextSeq}`,
          createdAt: "2026-12-23T06:00:00.000Z",
        },
      ];
    });
  }, []);
  const room = useMemo(
    () => ({
      ...detail,
      messages,
      hasEarlierMessages: true,
      earlierCount: 10,
    }),
    [messages],
  );
  return (
    <div style={TRANSCRIPT_HARNESS_STYLE}>
      <button type="button" data-testid="prepend-messages" onClick={prepend}>
        prepend
      </button>
      <button type="button" data-testid="append-message" onClick={append}>
        append
      </button>
      <div style={TRANSCRIPT_HARNESS_SCROLL_STYLE}>
        <RoomTranscript
          serverId="host"
          room={room}
          directory={directory}
          loadingEarlier={false}
          onLoadEarlier={noop}
          onAddMembers={noop}
        />
      </div>
    </div>
  );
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
    expect(
      view.querySelector('[data-testid="room-row-room_2"]')?.getAttribute("aria-label"),
    ).toContain("2 unread mentions");
    expect(
      view.querySelector('[data-testid="room-unread-room_2"]')?.getAttribute("aria-label"),
    ).toBe("2 unread mentions");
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
    expect(view.textContent).toContain("@impl");
    expect(view.textContent).toContain("Load earlier (12)");
    expect(view.querySelector('[data-testid^="room-date-"]')).not.toBeNull();
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-load-earlier"]')?.click();
    });
    expect(onLoadEarlier).toHaveBeenCalled();
  });

  it("opens the mention menu and inserts a member handle", async () => {
    const onSend = vi.fn();
    const view = mount(
      <ControlledComposer members={members} directory={directory} onSend={onSend} />,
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
    expect(
      view.querySelector('[data-testid="rooms-mention-impl"]')?.getAttribute("aria-label"),
    ).toContain("@impl");
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="rooms-mention-impl"]')?.click();
    });
    expect(input?.value ?? view.textContent).toContain("@impl");
  });

  it("manages members from the members sheet", () => {
    const onAdd = vi.fn(async () => undefined);
    const onRemove = vi.fn(async () => undefined);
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

  it("locates the focused member when opened from a member chip", () => {
    const reviewer: RoomMember = {
      agentId: "agent_review",
      handle: "review",
      title: "Reviewer",
      joinedAt: "2026-12-22T06:00:00.000Z",
    };
    mount(
      <MembersSheet
        visible
        serverId="host"
        hostLabel="Dev machine"
        roomName="Feature 1"
        focusAgentId="agent_impl"
        members={[reviewer, ...members]}
        directory={directory}
        onClose={noop}
        onAdd={vi.fn(async () => undefined)}
        onRemove={vi.fn(async () => undefined)}
      />,
    );
    const currentRows = document.querySelectorAll('[data-testid^="rooms-member-"]');
    expect(currentRows[0]?.getAttribute("data-testid")).toBe("rooms-member-agent_impl");
    expect(document.querySelector('[data-testid="rooms-member-agent_review"]')).not.toBeNull();
  });

  it("creates a room from the new room sheet", async () => {
    const onCreate = vi.fn(async () => undefined);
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

  it("keeps each room draft isolated when switching rooms", async () => {
    const view = mount(<DraftIsolationHarness />);
    const input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    expect(input?.value).toBe("Draft for A");
    await userEvent.click(input!);
    await userEvent.keyboard(" updated");
    expect(input?.value).toBe("Draft for A updated");

    act(() => {
      view.querySelector<HTMLElement>('[data-testid="switch-b"]')?.click();
    });
    expect(
      view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]')?.value,
    ).toBe("Draft for B");

    act(() => {
      view.querySelector<HTMLElement>('[data-testid="switch-a"]')?.click();
    });
    expect(
      view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]')?.value,
    ).toBe("Draft for A updated");
  });

  it("limits and scrolls the mention menu while keeping keyboard behavior", async () => {
    const manyMembers: RoomMember[] = Array.from({ length: 12 }, (_, index) => ({
      agentId: `agent_${index}`,
      handle: `member${index}`,
      title: `Member ${index}`,
      joinedAt: "2026-12-22T06:00:00.000Z",
    }));
    const manyDirectory: RoomDirectoryAgent[] = manyMembers.map((member) => ({
      agentId: member.agentId,
      handle: member.handle,
      title: member.title,
      provider: "codex",
      project: "Paseo",
      workspace: "dev",
      running: false,
      available: true,
    }));
    const view = mount(
      <ControlledComposer members={manyMembers} directory={manyDirectory} onSend={noop} />,
    );
    const input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(input!);
    await userEvent.keyboard("hello @");
    const menu = view.querySelector<HTMLElement>('[data-testid="rooms-mention-menu"]');
    const scroll = view.querySelector<HTMLElement>('[data-testid="rooms-mention-scroll"]');
    expect(menu).not.toBeNull();
    expect(scroll).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(menu!).maxHeight)).toBeLessThanOrEqual(300);
    for (let index = 0; index < 8; index += 1) {
      await userEvent.keyboard("{ArrowDown}");
    }
    expect(scroll!.scrollTop).toBeGreaterThan(0);
    const active = view.querySelector<HTMLElement>('[data-testid="rooms-mention-member7"]');
    const scrollRect = scroll!.getBoundingClientRect();
    const activeRect = active!.getBoundingClientRect();
    expect(activeRect.top).toBeGreaterThanOrEqual(scrollRect.top - 1);
    expect(activeRect.bottom).toBeLessThanOrEqual(scrollRect.bottom + 1);
  });

  it("does not swallow Enter with no mention matches and preserves Escape selection", async () => {
    const onSend = vi.fn();
    let view = mount(
      <ControlledComposer members={members} directory={directory} onSend={onSend} />,
    );
    let input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(input!);
    await userEvent.keyboard("@missing");
    expect(view.querySelector('[data-testid="rooms-mention-empty"]')).not.toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledWith("@missing");

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    view = mount(<ControlledComposer members={members} directory={directory} onSend={noop} />);
    input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(input!);
    await userEvent.keyboard("hello @im");
    await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
    await userEvent.keyboard("{Escape}");
    expect(view.querySelector('[data-testid="rooms-mention-menu"]')).toBeNull();
    expect(input?.value).toBe("hello @im");
    expect([input?.selectionStart, input?.selectionEnd]).toEqual([7, 9]);
  });

  it("replaces a mention with the caret at the end of the text", async () => {
    const view = mount(
      <ControlledComposer members={members} directory={directory} onSend={noop} />,
    );
    const input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(input!);
    await userEvent.keyboard("ping @im");
    await userEvent.keyboard("{Enter}");
    expect(input?.value).toBe("ping @impl ");
    expect([input?.selectionStart, input?.selectionEnd]).toEqual([
      "ping @impl ".length,
      "ping @impl ".length,
    ]);
  });

  it("keeps the caret position when completing a mention in the middle of a draft", async () => {
    const view = mount(
      <ControlledComposer members={members} directory={directory} onSend={noop} />,
    );
    const input = view.querySelector<HTMLTextAreaElement>('[data-testid="rooms-composer-input"]');
    await userEvent.click(input!);
    await userEvent.keyboard("hello world");
    await userEvent.keyboard("{ArrowLeft}".repeat(5));
    await userEvent.keyboard("@im");
    expect(view.querySelector('[data-testid="rooms-mention-impl"]')).not.toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(input?.value).toBe("hello @impl world");
  });

  it("shows unknown member state and keeps sheet operation errors inline", async () => {
    const unknown: RoomMember = {
      agentId: "agent_missing",
      handle: "ghost",
      title: "Ghost",
      joinedAt: "2026-12-22T06:00:00.000Z",
    };
    mount(
      <MembersSheet
        visible
        serverId="host"
        hostLabel="Dev machine"
        roomName="Feature 1"
        members={[...members, unknown]}
        directory={directory}
        onClose={noop}
        onAdd={vi.fn(async () => undefined)}
        onRemove={vi.fn(async () => undefined)}
      />,
    );
    expect(document.body.textContent).toContain("Status unknown");
    expect(document.body.textContent).toContain("Not deliverable");

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;

    let rejectAdd: ((error: unknown) => void) | null = null;
    const onAdd = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectAdd = reject;
        }),
    );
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
        onRemove={vi.fn(async () => undefined)}
      />,
    );
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-add-agent_review"]')?.click();
    });
    expect(document.body.textContent).toContain("Adding...");
    await act(async () => {
      rejectAdd?.(Object.assign(new Error("Archived"), { errorCode: "agent_archived" }));
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="rooms-members-error"]')?.textContent).toContain(
      "Archived sessions cannot join rooms.",
    );
    expect(document.body.textContent).toContain("Failed");
  });

  it("keeps new room input on failure and shows offline and empty states", async () => {
    const onCreate = vi.fn(async () => {
      throw Object.assign(new Error("Exists"), { errorCode: "room_name_conflict" });
    });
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
    await userEvent.click(name!);
    await userEvent.keyboard("Feature 1");
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="rooms-create-submit"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="rooms-new-error"]')?.textContent).toContain(
      "A room with this name already exists.",
    );
    expect(name?.value).toBe("Feature 1");

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    mount(
      <NewRoomSheet
        visible
        hostLabel="Dev machine"
        directory={[]}
        creating={false}
        offline
        onClose={noop}
        onCreate={vi.fn(async () => undefined)}
      />,
    );
    expect(document.body.textContent).toContain("No eligible sessions");
    expect(document.body.textContent).toContain("Host is offline");
    expect(
      document
        .querySelector<HTMLButtonElement>('[data-testid="rooms-create-submit"]')
        ?.hasAttribute("disabled"),
    ).toBe(true);
  });

  it("preserves the visible anchor for earlier messages and only auto-scrolls tails at bottom", async () => {
    const initialMessages: RoomMessage[] = Array.from({ length: 30 }, (_, index) => ({
      id: `row_${index + 11}`,
      roomId: "room_1",
      seq: index + 11,
      author: { kind: "system" },
      text: `System row ${index + 11}`,
      createdAt: "2026-12-23T06:00:00.000Z",
    }));
    const view = mount(<TranscriptScrollHarness initialMessages={initialMessages} />);
    await act(async () => {
      await waitForFrame();
    });
    const scroll = view.querySelector<HTMLElement>('[data-testid="rooms-transcript"]');
    expect(scroll).not.toBeNull();
    expect(scroll!.scrollHeight).toBeGreaterThan(scroll!.clientHeight);

    act(() => {
      scroll!.scrollTop = 80;
      scroll!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    const beforePrepend = scroll!.scrollTop;
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="prepend-messages"]')?.click();
    });
    await act(async () => {
      await waitForFrame();
      await waitForFrame();
    });
    expect(scroll!.scrollTop).toBeGreaterThan(beforePrepend + 80);

    act(() => {
      scroll!.scrollTop = 40;
      scroll!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    const beforeTail = scroll!.scrollTop;
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="append-message"]')?.click();
    });
    await act(async () => {
      await waitForFrame();
    });
    expect(Math.abs(scroll!.scrollTop - beforeTail)).toBeLessThanOrEqual(2);

    act(() => {
      scroll!.scrollTop = scroll!.scrollHeight - scroll!.clientHeight;
      scroll!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    act(() => {
      view.querySelector<HTMLElement>('[data-testid="append-message"]')?.click();
    });
    await act(async () => {
      await waitForFrame();
    });
    expect(scroll!.scrollHeight - scroll!.clientHeight - scroll!.scrollTop).toBeLessThanOrEqual(2);
  });

  it("keeps the compact RTL rooms surface within the viewport width", async () => {
    await i18n.changeLanguage("ar");
    try {
      const view = mount(
        <div dir="rtl" style={RTL_HARNESS_STYLE} data-testid="rooms-rtl-harness">
          <RoomList
            rooms={RTL_ROOMS}
            selectedRoomId="room_1"
            draftRoomIds={RTL_DRAFT_ROOM_IDS}
            emptyTitle="No rooms yet"
            emptyBody="Create a room"
            onSelect={noop}
          />
          <div style={RTL_TRANSCRIPT_STYLE}>
            <RoomTranscript
              serverId="host"
              room={detail}
              directory={directory}
              loadingEarlier={false}
              onLoadEarlier={noop}
              onAddMembers={noop}
            />
          </div>
          <RoomComposer
            members={members}
            directory={directory}
            paused={false}
            draft=""
            onDraftChange={noop}
            onSend={noop}
          />
        </div>,
      );
      const harness = view.querySelector<HTMLElement>('[data-testid="rooms-rtl-harness"]');
      expect(harness).not.toBeNull();
      expect(getComputedStyle(harness!).direction).toBe("rtl");
      expect(harness!.scrollWidth).toBeLessThanOrEqual(harness!.clientWidth);
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});
