import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import {
  extractPinnedPlan,
  mergePartialWorkflow,
  parseDevWorkflowStage,
  readDevWorkflow,
  workflowNeedsYou,
} from "./dev-workflow";

function assistant(text: string, id = "a1"): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: new Date("2026-12-24T00:00:00Z") };
}

function user(text: string, id = "u1"): StreamItem {
  return { kind: "user_message", id, text, timestamp: new Date("2026-12-24T00:00:01Z") };
}

function planToolCall(
  text: string,
  options: { id?: string; approved?: boolean; status?: "running" | "completed" } = {},
): StreamItem {
  return {
    kind: "tool_call",
    id: options.id ?? "plan-tool",
    timestamp: new Date("2026-12-24T00:00:02Z"),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: "plan-call",
        name: "plan",
        status: options.status ?? "completed",
        error: null,
        detail: { type: "plan", text },
        ...(options.approved === undefined ? {} : { metadata: { approved: options.approved } }),
      },
    },
  };
}

function pendingPlan(planText: string): PendingPermission {
  return {
    key: "p1",
    agentId: "agent",
    request: {
      id: "p1",
      provider: "codex",
      name: "plan",
      kind: "plan",
      metadata: { planText },
    },
  };
}

describe("dev workflow markers", () => {
  it("reads the latest Chinese stage and pinned plan", () => {
    const items = [
      assistant("阶段：整理需求\n先写目标。", "a1"),
      assistant("阶段：方案规划\n\n## 计划\n先改配置，再补预览。\n\n## 验收\n网页和手机。", "a2"),
    ];
    expect(readDevWorkflow(items)).toEqual({
      stage: "plan",
      plan: "先改配置，再补预览。",
      pendingPlan: false,
      needsYou: true,
      skipped: [],
      notes: {
        requirements: "先写目标。",
        plan: "## 计划\n先改配置，再补预览。\n\n## 验收\n网页和手机。",
      },
    });
  });

  it("stays hidden for everyday replies without a stage line", () => {
    expect(readDevWorkflow([assistant("这个报错是空指针。")])).toBeNull();
  });

  it("keeps pending plan approval separate from chat confirmation", () => {
    const workflow = readDevWorkflow(
      [assistant("阶段：方案规划\n\n## 计划\n旧计划")],
      [pendingPlan("用计划模式写出的方案")],
    );
    expect(workflow).toMatchObject({
      plan: "用计划模式写出的方案",
      pendingPlan: true,
      needsYou: false,
    });
    expect(workflowNeedsYou("plan", true)).toBe(false);
  });

  it("keeps the approved timeline plan after the approval card disappears", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：方案规划\n请确认计划。"),
      planToolCall("审批后的正式计划", { approved: true }),
    ]);
    expect(workflow).toMatchObject({
      stage: "plan",
      plan: "审批后的正式计划",
      pendingPlan: false,
      needsYou: false,
    });
  });

  it("parses English aliases, markdown wrappers, and inline punctuation", () => {
    expect(parseDevWorkflowStage("Stage: mockup\nSee the page.")).toBe("mockup");
    expect(parseDevWorkflowStage("Stage: Plan\nWait.")).toBe("plan");
    expect(parseDevWorkflowStage("**阶段**：整理需求\n先写范围。")).toBe("requirements");
    expect(parseDevWorkflowStage("- 阶段：方案规划\n先写计划。")).toBe("plan");
    expect(parseDevWorkflowStage("> 阶段：评审（请确认）\n看清单。")).toBe("review");
    expect(parseDevWorkflowStage("### 阶段：验收\n看结果。")).toBe("accept");
    expect(parseDevWorkflowStage("阶段：部署验证\n只提示。")).toBe("deploy");
    expect(parseDevWorkflowStage("阶段：验收（请确认）\n看清单。")).toBe("accept");
    expect(parseDevWorkflowStage("阶段：方案规划：\n先写计划。")).toBe("plan");
    expect(extractPinnedPlan("## Plan\nKeep the rail.\n\n## Notes\nSkip.")).toBe("Keep the rail.");
    expect(extractPinnedPlan("##计划\n只改脚本。\n\n##验收\n通过。")).toBe("只改脚本。");
  });

  it("ignores examples inside fenced code and malformed stage lines", () => {
    const fencedText = "```md\n阶段：验收\n## 计划\n示例计划\n```\n普通说明。";
    expect(parseDevWorkflowStage(fencedText)).toBeNull();
    expect(extractPinnedPlan(fencedText)).toBeNull();
    expect(readDevWorkflow([assistant(fencedText)])).toBeNull();
    expect(parseDevWorkflowStage("阶段：\n验收")).toBeNull();
    expect(parseDevWorkflowStage("Stage: constructor")).toBeNull();
  });

  it("asks for confirmation until the user replies, then resets on a new marker", () => {
    expect(readDevWorkflow([assistant("阶段：整理需求\n先写范围。")])?.needsYou).toBe(true);
    expect(
      readDevWorkflow([assistant("阶段：整理需求\n先写范围。"), user("就按这个范围。")])?.needsYou,
    ).toBe(false);
    expect(
      readDevWorkflow([
        assistant("阶段：整理需求\n先写范围。"),
        user("就按这个范围。"),
        assistant("阶段：评审\n只读看过了。"),
      ])?.needsYou,
    ).toBe(true);
    expect(
      readDevWorkflow([assistant("阶段：评审\n只读看过了。"), user("评审通过。")])?.needsYou,
    ).toBe(false);
    expect(readDevWorkflow([assistant("阶段：部署验证\n只提示。")])?.needsYou).toBe(false);
  });

  it("marks mockup skipped when planning jumps to dispatch", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n只改脚本。", "a1"),
      assistant("阶段：分派干活\n当前会话做完。", "a2"),
    ]);
    expect(workflow?.stage).toBe("dispatch");
    expect(workflow?.skipped).toEqual(["mockup"]);
  });

  it("keeps the last stage when a later reply omits the marker", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：验收\n请勾清单。", "a1"),
      assistant("清单还在，继续看空值。", "a2"),
    ]);
    expect(workflow?.stage).toBe("accept");
  });

  it("merges a partial tail without dropping earlier plan, notes, or skipped state", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n只改脚本。", "a1"),
      assistant("阶段：分派干活\n当前会话做完。", "a2"),
    ]);
    const live = readDevWorkflow([assistant("阶段：分派干活\n当前会话做完。", "a2")]);
    expect(live).not.toBeNull();
    expect(mergePartialWorkflow(remembered, live!)).toMatchObject({
      stage: "dispatch",
      plan: "只改脚本。",
      skipped: ["mockup"],
      notes: {
        plan: "## 计划\n只改脚本。",
        dispatch: "当前会话做完。",
      },
    });
  });

  it("does not revive a pending-only plan in a partial merge", () => {
    const remembered = readDevWorkflow(
      [assistant("阶段：方案规划\n请确认。")],
      [pendingPlan("待审批计划")],
    );
    const live = readDevWorkflow([assistant("阶段：方案规划\n请确认。")]);
    expect(mergePartialWorkflow(remembered, live!)).toMatchObject({
      plan: null,
      pendingPlan: false,
    });
  });

  it("starts clean when requirements begins again in the same session", () => {
    const remembered = readDevWorkflow([assistant("阶段：验收\n旧任务。", "a1")])!;
    const live = readDevWorkflow([assistant("阶段：整理需求\n新任务。", "a2")])!;
    expect(mergePartialWorkflow(remembered, live)).toEqual(live);
  });
});
