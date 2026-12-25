import AsyncStorage from "@react-native-async-storage/async-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DevWorkflowState } from "./dev-workflow";
import {
  forgetWorkflow,
  readRememberedWorkflow,
  readWorkflowCollapsed,
  rememberWorkflow,
  rememberWorkflowCollapsed,
} from "./dev-workflow-memory";

vi.mock("@react-native-async-storage/async-storage", () => {
  const storage = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        storage.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        storage.delete(key);
      }),
    },
  };
});

const workflowKey = "@paseo:dev-workflow:server:agent";
const collapsedKey = "@paseo:dev-workflow-collapsed:server:agent";

const reviewWorkflow: DevWorkflowState = {
  stage: "review",
  plan: "只改脚本。",
  proposalPlan: null,
  pendingPlan: false,
  needsYou: true,
  skipped: ["mockup"],
  seen: ["requirements", "plan", "dispatch", "review"],
  notes: { review: "看清单。" },
  cursor: { epoch: "epoch-1", seq: 12, anchorSeq: 12 },
  taskStartCursor: { epoch: "epoch-1", seq: 2, anchorSeq: 2 },
  taskStartId: "req-1",
};

describe("workflow memory", () => {
  beforeEach(async () => {
    await AsyncStorage.removeItem(workflowKey);
    await AsyncStorage.removeItem(collapsedKey);
    vi.clearAllMocks();
  });

  it("starts collapsed until the user expands it", async () => {
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
    await rememberWorkflowCollapsed("server", "agent", false);
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(false);
    await rememberWorkflowCollapsed("server", "agent", true);
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
  });

  it("restores a workflow only while its rewind and history epoch remain valid", async () => {
    const history = { epoch: "epoch-1", rewindKey: "epoch-1:5" };
    await rememberWorkflow("server", "agent", reviewWorkflow, history);
    await expect(readRememberedWorkflow("server", "agent", history)).resolves.toEqual(
      reviewWorkflow,
    );
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: "epoch-1", rewindKey: "epoch-1:7" }),
    ).resolves.toBeNull();
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: "epoch-2", rewindKey: "epoch-1:5" }),
    ).resolves.toBeNull();
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: null, rewindKey: "epoch-1:5" }),
    ).resolves.toEqual(reviewWorkflow);
    await rememberWorkflow(
      "server",
      "agent",
      { ...reviewWorkflow, needsYou: false },
      { epoch: "epoch-1", rewindKey: "epoch-1:7" },
    );
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: "epoch-1", rewindKey: "epoch-1:7" }),
    ).resolves.toMatchObject({ needsYou: false });
  });

  it("stores only the formal plan and never a pending proposal", async () => {
    await rememberWorkflow(
      "server",
      "agent",
      {
        ...reviewWorkflow,
        stage: "plan",
        plan: "旧正式计划",
        proposalPlan: "待审批提案",
        pendingPlan: true,
        needsYou: true,
        skipped: [],
        seen: ["requirements", "plan"],
        cursor: { epoch: "epoch-1", seq: 20, anchorSeq: 20 },
      },
      { epoch: "epoch-1", rewindKey: null },
    );
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: "epoch-1", rewindKey: null }),
    ).resolves.toEqual({
      stage: "plan",
      plan: "旧正式计划",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
      skipped: [],
      seen: ["requirements", "plan"],
      notes: reviewWorkflow.notes,
      cursor: { epoch: "epoch-1", seq: 20, anchorSeq: 20 },
      taskStartCursor: reviewWorkflow.taskStartCursor,
      taskStartId: reviewWorkflow.taskStartId,
    });
  });

  it("sanitizes malformed cached fields and supports forgetting", async () => {
    await AsyncStorage.setItem(
      workflowKey,
      JSON.stringify({
        stage: "plan",
        plan: 123,
        skipped: ["bogus", "mockup"],
        notes: { plan: "有效记录", bad: 42 },
        cursor: { epoch: "epoch-1", seq: "bad" },
      }),
    );
    await expect(
      readRememberedWorkflow("server", "agent", { epoch: null, rewindKey: null }),
    ).resolves.toEqual({
      stage: "plan",
      plan: null,
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
      skipped: ["mockup"],
      seen: ["plan"],
      notes: { plan: "有效记录" },
      cursor: null,
      taskStartCursor: null,
      taskStartId: null,
    });
    await forgetWorkflow("server", "agent");
    await expect(readRememberedWorkflow("server", "agent")).resolves.toBeNull();
  });

  it("keeps the UI usable when storage rejects", async () => {
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("read failed"));
    await expect(readRememberedWorkflow("server", "agent")).resolves.toBeNull();
    vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("write failed"));
    await expect(rememberWorkflow("server", "agent", reviewWorkflow)).resolves.toBeUndefined();
    vi.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("read failed"));
    await expect(readWorkflowCollapsed("server", "agent")).resolves.toBe(true);
  });
});
