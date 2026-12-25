import { describe, expect, it } from "vitest";
import type { AgentToolCallStatus, StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import {
  applyDevWorkflowUpdates,
  extractPinnedPlan,
  mergePartialWorkflow,
  parseDevWorkflowStage,
  readDevWorkflow,
  withLivePlanApproval,
  workflowNeedsYou,
} from "./dev-workflow";

interface CursorInput {
  seq: number;
  epoch?: string;
  anchorSeq?: number;
}

function timelineCursor(cursor?: CursorInput) {
  return cursor
    ? {
        epoch: cursor.epoch ?? "epoch-1",
        seq: cursor.seq,
        anchorSeq: cursor.anchorSeq ?? cursor.seq,
      }
    : undefined;
}

function assistant(
  text: string,
  options: string | { id?: string; cursor?: CursorInput } = {},
): StreamItem {
  const resolved = typeof options === "string" ? { id: options } : options;
  const cursor = timelineCursor(resolved.cursor);
  return {
    kind: "assistant_message",
    id: resolved.id ?? "a1",
    text,
    timestamp: new Date("2026-12-24T00:00:00Z"),
    ...(cursor ? { timelineCursor: cursor } : {}),
  };
}

function user(text: string, id = "u1", cursor?: CursorInput): StreamItem {
  const position = timelineCursor(cursor);
  return {
    kind: "user_message",
    id,
    text,
    timestamp: new Date("2026-12-24T00:00:01Z"),
    ...(position ? { timelineCursor: position } : {}),
  };
}

function planToolCall(
  text: string,
  options: {
    id?: string;
    name?: string;
    approved?: boolean;
    status?: AgentToolCallStatus;
    cursor?: CursorInput;
  } = {},
): StreamItem {
  const cursor = timelineCursor(options.cursor);
  const callId = options.id ?? "plan-call";
  return {
    kind: "tool_call",
    id: callId,
    timestamp: new Date("2026-12-24T00:00:02Z"),
    ...(cursor ? { timelineCursor: cursor } : {}),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId,
        name: options.name ?? "plan_approval",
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
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
      skipped: [],
      seen: ["requirements", "plan"],
      notes: {
        requirements: "先写目标。",
        plan: "## 计划\n先改配置，再补预览。\n\n## 验收\n网页和手机。",
      },
      cursor: null,
      taskStartCursor: null,
      taskStartId: "a1",
    });
  });

  it("stays hidden for everyday replies without a stage line", () => {
    expect(readDevWorkflow([assistant("这个报错是空指针。")])).toBeNull();
  });

  it("keeps a pending proposal separate from the formal plan and chat confirmation", () => {
    const workflow = readDevWorkflow(
      [assistant("阶段：方案规划\n\n## 计划\n旧计划")],
      [pendingPlan("待审批方案")],
    );
    expect(workflow).toMatchObject({
      plan: "旧计划",
      proposalPlan: "待审批方案",
      pendingPlan: true,
      needsYou: true,
    });
    expect(workflowNeedsYou("plan", true)).toBe(false);
  });

  it("keeps running approvals transient and promotes the plan only after approval", () => {
    const running = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n旧正式计划"),
      planToolCall("待审批提案", { status: "running" }),
    ]);
    expect(running).toMatchObject({
      plan: "旧正式计划",
      proposalPlan: "待审批提案",
      pendingPlan: true,
      needsYou: true,
    });

    const approved = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n旧正式计划"),
      planToolCall("待审批提案", { status: "running" }),
      planToolCall("待审批提案", { approved: true, status: "completed" }),
    ]);
    expect(approved).toMatchObject({
      plan: "待审批提案",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: false,
    });
  });

  it("reads a completed formal plan tool call", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：方案规划\n请确认计划。"),
      planToolCall("工具生成的正式计划", { name: "plan", status: "completed" }),
    ]);
    expect(workflow).toMatchObject({
      stage: "plan",
      plan: "工具生成的正式计划",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: false,
    });
  });

  it("does not show a prior approval or a normal running plan tool as pending", () => {
    const newTask = readDevWorkflow(
      [
        assistant("阶段：方案规划\n\n## 计划\n旧正式计划。"),
        planToolCall("旧审批提案", { id: "p1", status: "running" }),
        assistant("阶段：整理需求\n新任务。"),
      ],
      [pendingPlan("旧审批提案")],
    );
    expect(newTask).toMatchObject({
      stage: "requirements",
      plan: null,
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
    });

    const normalRunningPlan = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n正式计划。"),
      planToolCall("普通计划工具执行中", { name: "plan", status: "running" }),
    ]);
    expect(normalRunningPlan).toMatchObject({
      plan: "正式计划。",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
    });
  });

  it("refreshes only the transient approval hint from current inputs", () => {
    const base = readDevWorkflow([assistant("阶段：方案规划\n\n## 计划\n正式计划。")])!;
    expect(withLivePlanApproval(base, [], [pendingPlan("新审批提案")])).toMatchObject({
      plan: "正式计划。",
      proposalPlan: "新审批提案",
      pendingPlan: true,
      needsYou: true,
    });
    expect(withLivePlanApproval(base, [], [])).toMatchObject({
      plan: "正式计划。",
      proposalPlan: null,
      pendingPlan: false,
    });
  });

  it("ignores an older running copy of an already approved plan", () => {
    const workflow = readDevWorkflow(
      [
        assistant("阶段：方案规划\n\n## 计划\n正式计划。"),
        planToolCall("正式计划", {
          id: "p1",
          approved: true,
          status: "completed",
          cursor: { seq: 5 },
        }),
        planToolCall("旧运行副本", { id: "p1", status: "running", cursor: { seq: 2 } }),
      ],
      [pendingPlan("旧运行副本")],
    );
    expect(workflow).toMatchObject({
      plan: "正式计划",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: false,
    });
  });

  it("does not reactivate an old approval replayed after a new task boundary", () => {
    const prefix = [
      assistant("阶段：方案规划\n\n## 计划\n旧计划。", {
        id: "plan",
        cursor: { seq: 1, anchorSeq: 1 },
      }),
      planToolCall("旧审批", { id: "p1", status: "running", cursor: { seq: 2, anchorSeq: 2 } }),
      assistant("阶段：整理需求\n新任务。", { id: "req", cursor: { seq: 4, anchorSeq: 4 } }),
    ];
    const replay = readDevWorkflow(
      [
        ...prefix,
        planToolCall("旧审批", { id: "p1", status: "running", cursor: { seq: 2, anchorSeq: 2 } }),
      ],
      [pendingPlan("旧审批")],
    );
    expect(replay).toMatchObject({
      stage: "requirements",
      plan: null,
      proposalPlan: null,
      pendingPlan: false,
    });

    const lateRevision = readDevWorkflow(
      [
        ...prefix,
        planToolCall("旧审批", { id: "p1", status: "running", cursor: { seq: 5, anchorSeq: 2 } }),
      ],
      [pendingPlan("旧审批")],
    );
    expect(lateRevision).toMatchObject({
      stage: "requirements",
      proposalPlan: null,
      pendingPlan: false,
    });

    const freshApproval = readDevWorkflow([
      ...prefix,
      planToolCall("新审批", { id: "p2", status: "running", cursor: { seq: 6, anchorSeq: 6 } }),
    ]);
    expect(freshApproval).toMatchObject({
      proposalPlan: "新审批",
      pendingPlan: true,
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
    expect(extractPinnedPlan("## Plan\nGoal\n### Detail\nKeep\n# Review\nDrop.")).toBe(
      "Goal\n### Detail\nKeep",
    );
    expect(extractPinnedPlan("## Plan\nKeep\n> # Quote\nAlso keep\n# Review\nDrop.")).toBe(
      "Keep\n> # Quote\nAlso keep",
    );
    expect(extractPinnedPlan("## Plan\nKeep\n   # Review\nDrop.")).toBe("Keep");
    expect(
      extractPinnedPlan("## Plan\nKeep\n    # Indented code\nAlso keep\n# Review\nDrop."),
    ).toBe("Keep\n    # Indented code\nAlso keep");
    expect(extractPinnedPlan("> ## Plan\n> 计划正文\n\n# Review\n顶层章节。")).toBe("> 计划正文");
    expect(
      extractPinnedPlan("> ## Plan\n> 计划正文\n```ts\nconst x = 1;\n```\n# Review\n顶层。"),
    ).toBe("> 计划正文");
  });

  it("ignores fenced examples, including fenced code inside blockquotes", () => {
    const fencedText = "```md\n阶段：验收\n## 计划\n示例计划\n```\n普通说明。";
    expect(parseDevWorkflowStage(fencedText)).toBeNull();
    expect(extractPinnedPlan(fencedText)).toBeNull();
    expect(readDevWorkflow([assistant(fencedText)])).toBeNull();

    const quotedFence = "> ```md\n> Stage: Review\n> ````\n阶段：验收\n看结果。";
    expect(parseDevWorkflowStage(quotedFence)).toBe("accept");
    expect(extractPinnedPlan("> ```md\n> ## 计划\n> 示例计划\n> ```\n")).toBeNull();
    expect(parseDevWorkflowStage("```md\n> ```\nStage: Review\n```\n阶段：验收")).toBe("accept");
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

  it("starts a clean workflow when requirements begins again in full history", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n旧计划。", "a1"),
      assistant("阶段：验收\n旧验收。", "a2"),
      assistant("阶段：整理需求\n新任务。", "a3"),
    ]);
    expect(workflow).toMatchObject({
      stage: "requirements",
      plan: null,
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
      skipped: [],
      seen: ["requirements"],
      notes: { requirements: "新任务。" },
    });
  });

  it("discards the previous task when a partial tail contains the new requirements marker", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：整理需求\n旧范围。", { id: "old-req", cursor: { seq: 1 } }),
      assistant("阶段：方案规划\n\n## 计划\n旧计划。", {
        id: "old-plan",
        cursor: { seq: 2 },
      }),
      assistant("阶段：评审\n旧评审。", { id: "old-review", cursor: { seq: 3 } }),
    ])!;
    const live = readDevWorkflow([
      assistant("阶段：整理需求\n新范围。", { id: "new-req", cursor: { seq: 10 } }),
      assistant("阶段：方案规划\n\n## 计划\n新计划。", {
        id: "new-plan",
        cursor: { seq: 11 },
      }),
    ])!;
    expect(mergePartialWorkflow(remembered, live)).toEqual(live);
    expect(mergePartialWorkflow(remembered, live)).toMatchObject({
      stage: "plan",
      plan: "新计划。",
      skipped: [],
      notes: {
        requirements: "新范围。",
        plan: "## 计划\n新计划。",
      },
    });
  });

  it("keeps the remembered formal plan when a partial tail repeats the same task start", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：整理需求\n先写范围。", { id: "req", cursor: { seq: 1 } }),
      assistant("阶段：方案规划\n\n## 计划\n正式计划。", {
        id: "plan",
        cursor: { seq: 2 },
      }),
      assistant("阶段：评审\n请确认。", { id: "review", cursor: { seq: 3 } }),
    ])!;
    const live = readDevWorkflow([
      assistant("阶段：整理需求\n先写范围。", { id: "req", cursor: { seq: 1 } }),
      assistant("阶段：评审\n请确认。", { id: "review", cursor: { seq: 3 } }),
    ])!;
    expect(mergePartialWorkflow(remembered, live)).toMatchObject({
      stage: "review",
      plan: "正式计划。",
      taskStartId: "req",
      notes: {
        plan: "## 计划\n正式计划。",
        review: "请确认。",
      },
    });
  });

  it("detects a new task when its requirements marker is backfilled after a newer reply", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：整理需求\n旧范围。", { id: "old-req", cursor: { seq: 1 } }),
      assistant("阶段：方案规划\n\n## 计划\n旧计划。", {
        id: "old-plan",
        cursor: { seq: 2 },
      }),
      assistant("阶段：评审\n旧评审。", { id: "old-review", cursor: { seq: 3 } }),
    ])!;
    const afterReply = applyDevWorkflowUpdates(remembered, [
      user("新任务补充。", "new-user", { seq: 12 }),
    ])!;
    expect(afterReply.cursor).toEqual({ epoch: "epoch-1", seq: 12, anchorSeq: 12 });

    const backfilled = readDevWorkflow([
      assistant("阶段：整理需求\n新范围。", { id: "new-req", cursor: { seq: 10 } }),
      user("新任务补充。", "new-user", { seq: 12 }),
    ])!;
    expect(mergePartialWorkflow(afterReply, backfilled)).toEqual(backfilled);
    expect(mergePartialWorkflow(afterReply, backfilled).plan).toBeNull();
    expect(mergePartialWorkflow(afterReply, backfilled).notes).not.toHaveProperty("review");
  });

  it("keeps the same task when its requirements message is updated in place", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：整理需求\n先写范围。", {
        id: "req",
        cursor: { seq: 1, anchorSeq: 1 },
      }),
      assistant("阶段：方案规划\n\n## 计划\n正式计划。", {
        id: "plan",
        cursor: { seq: 2, anchorSeq: 2 },
      }),
      assistant("阶段：评审\n请确认。", { id: "review", cursor: { seq: 3, anchorSeq: 3 } }),
    ])!;
    const live = readDevWorkflow([
      assistant("阶段：整理需求\n补充后的范围。", {
        id: "req",
        cursor: { seq: 5, anchorSeq: 1 },
      }),
      assistant("阶段：评审\n请确认。", { id: "review", cursor: { seq: 6, anchorSeq: 3 } }),
    ])!;
    expect(mergePartialWorkflow(remembered, live)).toMatchObject({
      plan: "正式计划。",
      taskStartId: "req",
    });
  });

  it("tracks relevant timeline cursors", () => {
    const workflow = readDevWorkflow([
      assistant("阶段：整理需求\n先写范围。", { id: "a1", cursor: { seq: 2 } }),
      user("就按这个范围。", "u1", { seq: 3 }),
      assistant("阶段：方案规划\n\n## 计划\n正式计划。", {
        id: "a2",
        cursor: { seq: 4 },
      }),
    ]);
    expect(workflow?.cursor).toEqual({ epoch: "epoch-1", seq: 4, anchorSeq: 4 });
    expect(workflow?.seen).toEqual(["requirements", "plan"]);
    expect(workflow?.needsYou).toBe(true);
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

  it("lets a real mockup stage cancel a remembered skipped inference", () => {
    const remembered = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n只改脚本。", "a1"),
      assistant("阶段：分派干活\n当前会话做完。", "a2"),
    ]);
    const live = readDevWorkflow([
      assistant("阶段：方案规划\n\n## 计划\n只改脚本。", "a1"),
      assistant("阶段：效果呈现\n效果图已确认。", "a2"),
      assistant("阶段：分派干活\n当前会话做完。", "a3"),
    ]);
    expect(mergePartialWorkflow(remembered, live!).skipped).toEqual([]);
    expect(mergePartialWorkflow(remembered, live!).seen).toContain("mockup");
  });

  it("does not revive a pending-only proposal in a partial merge", () => {
    const remembered = readDevWorkflow(
      [assistant("阶段：方案规划\n\n## 计划\n正式旧计划")],
      [pendingPlan("待审批提案")],
    );
    const live = readDevWorkflow([assistant("阶段：方案规划\n\n## 计划\n正式旧计划")]);
    expect(mergePartialWorkflow(remembered, live!)).toMatchObject({
      plan: "正式旧计划",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
    });
  });

  it("starts clean when requirements begins again in a partial merge", () => {
    const remembered = readDevWorkflow([assistant("阶段：验收\n旧任务。", "a1")])!;
    const live = readDevWorkflow([assistant("阶段：整理需求\n新任务。", "a2")])!;
    expect(mergePartialWorkflow(remembered, live)).toEqual(live);
  });

  it("applies newer replies and plan events when the stage marker is on an older page", () => {
    const base = readDevWorkflow([
      assistant("阶段：评审\n请确认。", { id: "a1", cursor: { seq: 10 } }),
    ])!;
    const updated = applyDevWorkflowUpdates(base, [
      user("旧消息", "u0", { seq: 5 }),
      user("评审通过。", "u1", { seq: 11 }),
    ]);
    expect(updated).toMatchObject({
      stage: "review",
      needsYou: false,
      cursor: { epoch: "epoch-1", seq: 11 },
    });
  });

  it("applies an approved plan card to a remembered plan-stage state", () => {
    const base = readDevWorkflow(
      [assistant("阶段：方案规划\n\n## 计划\n旧正式计划。", { id: "a1", cursor: { seq: 10 } })],
      [pendingPlan("待审批提案")],
    )!;
    const updated = applyDevWorkflowUpdates(base, [
      planToolCall("新正式计划。", {
        approved: true,
        status: "completed",
        cursor: { seq: 12 },
      }),
    ]);
    expect(updated).toMatchObject({
      plan: "新正式计划。",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: false,
      cursor: { epoch: "epoch-1", seq: 12 },
    });
    expect(
      applyDevWorkflowUpdates(updated!, [
        planToolCall("过期拒绝", {
          approved: false,
          status: "completed",
          cursor: { seq: 6 },
        }),
      ]),
    ).toMatchObject({ plan: "新正式计划。", pendingPlan: false });
  });

  it("clears an approval hint when neither current permissions nor a running approval remain", () => {
    const base = readDevWorkflow(
      [assistant("阶段：方案规划\n\n## 计划\n旧正式计划。")],
      [pendingPlan("待审批提案")],
    )!;
    expect(base).toMatchObject({
      plan: "旧正式计划。",
      proposalPlan: "待审批提案",
      pendingPlan: true,
      needsYou: true,
    });
    expect(applyDevWorkflowUpdates(base, [], [])).toMatchObject({
      plan: "旧正式计划。",
      proposalPlan: null,
      pendingPlan: false,
      needsYou: true,
    });
  });
});
