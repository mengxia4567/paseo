import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { RetainedPanelActivity } from "@/components/retained-panel";
import type { AgentToolCallStatus, StreamItem } from "@/types/stream";
import type { DevWorkflowState } from "./dev-workflow";
import { rememberWorkflow } from "./dev-workflow-memory";
import { DevWorkflowRail, useDevWorkflow } from "./dev-workflow-rail";

void testI18n;

const storage = vi.hoisted(() => new Map<string, string>());
const runtime = vi.hoisted(() => ({
  active: true,
  tail: undefined as StreamItem[] | undefined,
  head: undefined as StreamItem[] | undefined,
  timeline: {
    status: "synced" as "cold" | "painted" | "synced",
    older: "none" as "available" | "none",
    newer: "none" as "available" | "none",
  },
  epoch: "epoch-1" as string | null,
  rewind: undefined as { epoch: string; seq: number } | undefined,
  pendingPlan: null as string | null,
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
  },
}));

vi.mock("@/agent-stream/use-agent-stream-tail", () => ({
  useAgentStreamTail: () => runtime.tail,
}));

vi.mock("@/stores/session-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/session-store")>();
  const mockState = () => ({
    sessions: {
      server: {
        agentStreamTail: new Map([["agent", runtime.tail ?? []]]),
        agentStreamHead: new Map([["agent", runtime.head ?? []]]),
        pendingPermissions: runtime.pendingPlan
          ? new Map([
              [
                "p1",
                {
                  key: "p1",
                  agentId: "agent",
                  request: {
                    id: "p1",
                    provider: "codex",
                    name: "plan",
                    kind: "plan",
                    metadata: { planText: runtime.pendingPlan },
                  },
                },
              ],
            ])
          : new Map(),
        agentTimelineLatestRewind: runtime.rewind
          ? new Map([["agent", runtime.rewind]])
          : new Map(),
        agentTimelineCursor: runtime.epoch
          ? new Map([["agent", { epoch: runtime.epoch }]])
          : new Map(),
      },
    },
  });
  const useSessionStore = Object.assign(
    (selector: (state: unknown) => unknown) => selector(mockState()),
    {
      getState: mockState,
      setState: actual.useSessionStore.setState,
      subscribe: actual.useSessionStore.subscribe,
    },
  );
  return {
    ...actual,
    selectAgentTimelineState: () => ({
      status: runtime.timeline.status,
      items: [],
      range: null,
      older: runtime.timeline.older,
      newer: runtime.timeline.newer,
    }),
    useSessionStore,
  };
});

const workflowKey = "@paseo:dev-workflow:server:agent";

function cursor(seq: number) {
  return { epoch: "epoch-1", seq, anchorSeq: seq };
}

function assistant(text: string, seq?: number): StreamItem {
  return {
    kind: "assistant_message",
    id: `assistant-${seq ?? text.length}`,
    text,
    timestamp: new Date("2026-12-24T00:00:00Z"),
    ...(seq ? { timelineCursor: cursor(seq) } : {}),
  };
}

function user(text: string, seq?: number): StreamItem {
  return {
    kind: "user_message",
    id: `user-${seq ?? text.length}`,
    text,
    timestamp: new Date("2026-12-24T00:00:01Z"),
    ...(seq ? { timelineCursor: cursor(seq) } : {}),
  };
}

function planToolCall(
  text: string,
  options: { status?: AgentToolCallStatus; approved?: boolean; seq?: number } = {},
): StreamItem {
  return {
    kind: "tool_call",
    id: "plan-tool",
    timestamp: new Date("2026-12-24T00:00:02Z"),
    ...(options.seq ? { timelineCursor: cursor(options.seq) } : {}),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: "plan-call",
        name: "plan_approval",
        status: options.status ?? "completed",
        error: null,
        detail: { type: "plan", text },
        ...(options.approved === undefined ? {} : { metadata: { approved: options.approved } }),
      },
    },
  };
}

const reviewBase: DevWorkflowState = {
  stage: "review",
  plan: "正式计划",
  proposalPlan: null,
  pendingPlan: false,
  needsYou: true,
  skipped: [],
  seen: ["requirements", "plan", "dispatch", "review"],
  notes: { review: "看清单。" },
  cursor: { epoch: "epoch-1", seq: 10, anchorSeq: 10 },
  taskStartCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
  taskStartId: "req",
};

const acceptWorkflow: DevWorkflowState = {
  stage: "accept",
  plan: "正式计划",
  proposalPlan: null,
  pendingPlan: false,
  needsYou: true,
  skipped: [],
  seen: ["requirements", "plan", "mockup", "dispatch", "review", "accept"],
  notes: {},
  cursor: { epoch: "epoch-1", seq: 20, anchorSeq: 20 },
  taskStartCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
  taskStartId: "req",
};

const pendingPlanWorkflow: DevWorkflowState = {
  stage: "plan",
  plan: "旧正式计划",
  proposalPlan: "待审批提案",
  pendingPlan: true,
  needsYou: true,
  skipped: [],
  seen: ["requirements", "plan"],
  notes: {},
  cursor: { epoch: "epoch-1", seq: 20, anchorSeq: 20 },
  taskStartCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
  taskStartId: "req",
};

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let latest: DevWorkflowState | null = null;
let revision = 0;

function resetRuntime() {
  runtime.active = true;
  runtime.tail = undefined;
  runtime.head = undefined;
  runtime.timeline = { status: "synced", older: "none", newer: "none" };
  runtime.epoch = "epoch-1";
  runtime.rewind = undefined;
  runtime.pendingPlan = null;
  storage.clear();
  localStorage.clear();
  latest = null;
  revision = 0;
}

function HookProbe() {
  latest = useDevWorkflow("server", "agent");
  return <div data-testid="hook-probe" data-revision={revision} />;
}

function renderHookProbe() {
  revision += 1;
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RetainedPanelActivity active={runtime.active}>
          <HookProbe />
        </RetainedPanelActivity>
      </QueryClientProvider>,
    ),
  );
}

async function waitFor(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function waitForFrame() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function storedWorkflow() {
  const raw = storage.get(workflowKey);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

const view = () => within(container);

describe("development workflow rail", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    resetRuntime();
    container = document.createElement("div");
    container.style.width = "360px";
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient();
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
  });

  it("keeps the remembered workflow when the tab becomes hidden", async () => {
    runtime.tail = [assistant("阶段：方案规划\n请确认。", 10)];
    renderHookProbe();
    await waitFor(30);
    await waitFor(320);
    expect(latest).toMatchObject({ stage: "plan", needsYou: true });
    expect(storage.has(workflowKey)).toBe(true);

    runtime.active = false;
    runtime.tail = [assistant("阶段：验收\n不应覆盖已隐藏标签。", 12)];
    renderHookProbe();
    await waitFor(30);
    expect(latest).toMatchObject({ stage: "plan", needsYou: true });
    expect(storage.has(workflowKey)).toBe(true);
  });

  it("folds a newer reply into a remembered stage on a partial tail", async () => {
    await rememberWorkflow("server", "agent", reviewBase, {
      epoch: "epoch-1",
      rewindKey: null,
    });
    runtime.tail = [user("评审通过。", 11)];
    runtime.timeline = { status: "synced", older: "available", newer: "none" };
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({ stage: "review", needsYou: false });
    await waitFor(320);
    expect(storedWorkflow()).toMatchObject({
      stage: "review",
      needsYou: false,
      plan: "正式计划",
      cursor: { epoch: "epoch-1", seq: 11 },
    });
  });

  it("keeps a running plan approval transient instead of persisting it", async () => {
    runtime.tail = [
      assistant("阶段：方案规划\n\n## 计划\n旧正式计划。", 10),
      planToolCall("待审批提案", { status: "running", seq: 11 }),
    ];
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({
      stage: "plan",
      plan: "旧正式计划。",
      proposalPlan: "待审批提案",
      pendingPlan: true,
      needsYou: true,
    });
    await waitFor(320);
    expect(storedWorkflow()).toMatchObject({ plan: "旧正式计划。" });
    expect(JSON.stringify(storedWorkflow())).not.toContain("待审批提案");
    expect(storedWorkflow()).not.toHaveProperty("pendingPlan");
  });

  it("reads live head events before the timeline becomes authoritative", async () => {
    runtime.tail = undefined;
    runtime.head = [assistant("阶段：验收\n请确认。", 1)];
    runtime.timeline = { status: "painted", older: "available", newer: "none" };
    runtime.epoch = null;
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({ stage: "accept", needsYou: true });
  });

  it("waits for authoritative sync before rejecting a rewind-tagged cached snapshot", async () => {
    await rememberWorkflow("server", "agent", reviewBase, {
      epoch: "epoch-1",
      rewindKey: "epoch-1:5",
    });
    runtime.tail = [];
    runtime.timeline = { status: "painted", older: "available", newer: "none" };
    runtime.epoch = "epoch-1";
    runtime.rewind = undefined;
    renderHookProbe();
    await waitFor(50);
    expect(latest).toMatchObject({
      stage: "review",
      needsYou: true,
      cursor: { epoch: "epoch-1", seq: 10 },
    });
    expect(storage.has(workflowKey)).toBe(true);

    runtime.timeline = { status: "synced", older: "available", newer: "none" };
    renderHookProbe();
    await waitFor(50);
    expect(latest).toBeNull();
  });

  it("refreshes approval hints while an old history page is displayed", async () => {
    runtime.tail = [
      assistant("阶段：方案规划\n\n## 计划\n正式计划。", 10),
      planToolCall("待审批提案", { status: "running", seq: 11 }),
    ];
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({
      pendingPlan: true,
      proposalPlan: "待审批提案",
      needsYou: true,
    });
    await waitFor(320);

    runtime.timeline = { status: "synced", older: "available", newer: "available" };
    runtime.tail = [];
    runtime.head = undefined;
    runtime.pendingPlan = null;
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({
      plan: "正式计划。",
      pendingPlan: false,
      proposalPlan: null,
      needsYou: true,
    });

    runtime.pendingPlan = "远端待审批提案";
    renderHookProbe();
    await waitFor(40);
    expect(latest).toMatchObject({
      pendingPlan: true,
      proposalPlan: "远端待审批提案",
      needsYou: true,
    });
  });

  it("shows the pending-plan cue instead of chat confirmation when both apply", async () => {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <DevWorkflowRail serverId="server" agentId="agent" workflow={pendingPlanWorkflow} />
        </QueryClientProvider>,
      ),
    );
    await waitFor(30);
    expect(view().getByTestId("dev-workflow-needs-you").textContent).toBe("Review plan");
    expect(view().getByTestId("dev-workflow-toggle").textContent).not.toContain("Reply to confirm");
  });

  it("retains keyboard focus, keeps the pinned plan collapsed, and centers narrow rails", async () => {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <DevWorkflowRail serverId="server" agentId="agent" workflow={acceptWorkflow} />
        </QueryClientProvider>,
      ),
    );
    await waitFor(30);
    const collapsed = view().getByTestId("dev-workflow-toggle") as HTMLElement;
    expect(collapsed.textContent).toContain("6/6");
    expect(collapsed.textContent).toContain("Reply to confirm");
    expect(collapsed.getAttribute("aria-label")).toContain("Reply to confirm");

    collapsed.focus();
    act(() => collapsed.click());
    await waitForFrame();
    const expanded = view().getByTestId("dev-workflow-toggle") as HTMLElement;
    expect(document.activeElement).toBe(expanded);

    const pinned = view().getByTestId("dev-workflow-pinned-plan");
    const planHeader = within(pinned).getByRole("button", { name: "Pinned plan" });
    expect(planHeader.getAttribute("aria-expanded")).toBe("false");
    act(() => planHeader.click());
    expect(planHeader.getAttribute("aria-expanded")).toBe("true");

    const reviewChip = view().getByTestId("dev-workflow-stage-review") as HTMLElement;
    act(() => reviewChip.click());
    act(() => view().getByRole("button", { name: "Close" }).click());
    expect(document.activeElement).toBe(reviewChip);

    const rail = view().getByTestId("dev-workflow-rail-scroll") as HTMLElement;
    expect(rail.scrollLeft).toBeGreaterThan(0);

    act(() => expanded.click());
    expect(document.activeElement).toBe(view().getByTestId("dev-workflow-toggle"));
  });
});
