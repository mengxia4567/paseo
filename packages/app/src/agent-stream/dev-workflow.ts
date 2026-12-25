import type { StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";

export const DEV_WORKFLOW_STAGES = [
  "requirements",
  "plan",
  "mockup",
  "dispatch",
  "review",
  "accept",
  "deploy",
] as const;

export type DevWorkflowStage = (typeof DEV_WORKFLOW_STAGES)[number];

export interface DevWorkflowState {
  stage: DevWorkflowStage;
  /** The plan shown in the rail: a pending approval plan, a timeline plan, or a `## 计划` block. */
  plan: string | null;
  /** True when the displayed plan is waiting on the plan approval card rather than chat text. */
  pendingPlan: boolean;
  needsYou: boolean;
  skipped: readonly DevWorkflowStage[];
  notes: Partial<Record<DevWorkflowStage, string>>;
}

const STAGE_ALIASES: Record<string, DevWorkflowStage> = {
  整理需求: "requirements",
  requirements: "requirements",
  方案规划: "plan",
  plan: "plan",
  效果呈现: "mockup",
  mockup: "mockup",
  分派干活: "dispatch",
  dispatch: "dispatch",
  评审: "review",
  review: "review",
  验收: "accept",
  accept: "accept",
  acceptance: "accept",
  部署验证: "deploy",
  deploy: "deploy",
  verify: "deploy",
  推送构建: "deploy",
  ship: "deploy",
  release: "deploy",
};

const STAGE_LINE =
  /^[ \t]*(?:>[ \t]*)*(?:(?:#{1,6}|[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__|\*|_|`)?[ \t]*(?:阶段|Stage)[ \t]*(?:\*\*|__|\*|_|`)?[ \t]*[:：][ \t]*(?:\*\*|__|\*|_|`)?[ \t]*(.+?)[ \t]*(?:\*\*|__|\*|_|`)?[ \t]*$/i;
const PLAN_HEADING = /^##[ \t]*(?:计划|Plan)[ \t]*$/i;
const NEXT_SECTION_HEADING = /^##(?!#)/;
const NEEDS_YOU_STAGES = new Set<DevWorkflowStage>([
  "requirements",
  "plan",
  "mockup",
  "review",
  "accept",
]);

const NOTE_LIMIT = 280;

interface FenceState {
  char: "`" | "~";
  length: number;
}

interface ScannedLine {
  line: string;
  index: number;
  unfenced: boolean;
}

export function workflowNeedsYou(stage: DevWorkflowStage, pendingPlan = false): boolean {
  return !pendingPlan && NEEDS_YOU_STAGES.has(stage);
}

function scanLines(text: string): ScannedLine[] {
  const lines = text.split(/\r?\n/);
  const scanned: ScannedLine[] = [];
  let fence: FenceState | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trimStart();
    const marker = /^(`{3,}|~{3,})/.exec(trimmed);
    if (marker) {
      const char = marker[1]?.[0] as "`" | "~";
      const length = marker[1]?.length ?? 0;
      if (!fence) {
        fence = { char, length };
        scanned.push({ line, index, unfenced: false });
        continue;
      }
      if (
        char === fence.char &&
        length >= fence.length &&
        trimmed.slice(marker[1]?.length ?? 0).trim() === ""
      ) {
        fence = null;
        scanned.push({ line, index, unfenced: false });
        continue;
      }
    }
    scanned.push({ line, index, unfenced: fence === null });
  }
  return scanned;
}

function parseStageLine(line: string): DevWorkflowStage | null {
  const match = STAGE_LINE.exec(line);
  if (!match) return null;
  const token =
    match[1]
      .replace(/[`*_]/g, "")
      .trim()
      .split(/[\s，,。．.：:；;（(【[）)】\]—–\-/]/)[0] ?? "";
  if (!token) return null;
  const lower = token.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(STAGE_ALIASES, token))
    return STAGE_ALIASES[token] ?? null;
  if (Object.prototype.hasOwnProperty.call(STAGE_ALIASES, lower))
    return STAGE_ALIASES[lower] ?? null;
  return null;
}

function findStageMarker(text: string): { stage: DevWorkflowStage; lineIndex: number } | null {
  for (const entry of scanLines(text)) {
    if (!entry.unfenced) continue;
    const stage = parseStageLine(entry.line);
    if (stage) return { stage, lineIndex: entry.index };
  }
  return null;
}

export function parseDevWorkflowStage(text: string): DevWorkflowStage | null {
  return findStageMarker(text)?.stage ?? null;
}

export function extractPinnedPlan(text: string): string | null {
  const scanned = scanLines(text);
  const heading = scanned.find((entry) => entry.unfenced && PLAN_HEADING.test(entry.line));
  if (!heading) return null;
  const body: string[] = [];
  for (const entry of scanned) {
    if (entry.index <= heading.index) continue;
    if (entry.unfenced && NEXT_SECTION_HEADING.test(entry.line)) break;
    body.push(entry.line);
  }
  const plan = body.join("\n").trim();
  return plan.length > 0 ? plan : null;
}

export function readPendingPlan(permissions: readonly PendingPermission[]): string | null {
  for (let index = permissions.length - 1; index >= 0; index -= 1) {
    const request = permissions[index]?.request;
    if (!request || request.kind !== "plan") continue;
    const fromMetadata = request.metadata?.planText;
    if (typeof fromMetadata === "string" && fromMetadata.trim()) return fromMetadata.trim();
    const fromInput = request.input?.plan;
    if (typeof fromInput === "string" && fromInput.trim()) return fromInput.trim();
  }
  return null;
}

function stripStageLine(text: string): string {
  const scanned = scanLines(text);
  const marker = scanned.find((entry) => entry.unfenced && parseStageLine(entry.line) !== null);
  if (!marker) return text.trim();
  return scanned
    .filter((entry) => entry.index !== marker.index)
    .map((entry) => entry.line)
    .join("\n")
    .trim();
}

function clipNote(text: string): string {
  const body = stripStageLine(text);
  if (body.length <= NOTE_LIMIT) return body;
  return `${body.slice(0, NOTE_LIMIT).trim()}…`;
}

function skippedStages(seen: ReadonlySet<DevWorkflowStage>): DevWorkflowStage[] {
  if (!seen.has("plan") || seen.has("mockup")) return [];
  const afterPlan = DEV_WORKFLOW_STAGES.slice(DEV_WORKFLOW_STAGES.indexOf("dispatch"));
  return afterPlan.some((stage) => seen.has(stage)) ? ["mockup"] : [];
}

/** Merge a partial tail with the last known snapshot without reviving a pending-only plan. */
export function mergePartialWorkflow(
  remembered: DevWorkflowState | null,
  live: DevWorkflowState,
): DevWorkflowState {
  if (!remembered || live.stage === "requirements") return live;
  const fallbackPlan = remembered.pendingPlan ? null : remembered.plan;
  return {
    stage: live.stage,
    plan: live.plan ?? fallbackPlan,
    pendingPlan: live.pendingPlan,
    needsYou: live.needsYou,
    skipped: live.skipped.length > 0 ? live.skipped : remembered.skipped,
    notes: { ...remembered.notes, ...live.notes },
  };
}

function readPlanToolCall(item: StreamItem): { text: string | null; resolved: boolean } | null {
  if (item.kind !== "tool_call" || item.payload.source !== "agent") return null;
  const data = item.payload.data;
  if (data.detail?.type !== "plan") return null;
  return {
    text: data.detail.text.trim() || null,
    resolved:
      data.metadata?.approved === true ||
      data.metadata?.approved === false ||
      data.status === "running",
  };
}

export function readDevWorkflow(
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[] = [],
): DevWorkflowState | null {
  let stage: DevWorkflowStage | null = null;
  let plan: string | null = null;
  let awaitingReply = false;
  const seen = new Set<DevWorkflowStage>();
  const notes: Partial<Record<DevWorkflowStage, string>> = {};

  for (const item of items) {
    if (item.kind === "user_message") {
      awaitingReply = false;
      continue;
    }
    if (item.kind === "assistant_message") {
      const marker = findStageMarker(item.text);
      if (marker) {
        stage = marker.stage;
        seen.add(stage);
        awaitingReply = workflowNeedsYou(stage);
        const note = clipNote(item.text);
        if (note) notes[stage] = note;
      }
      const nextPlan = extractPinnedPlan(item.text);
      if (nextPlan) {
        plan = nextPlan;
        if (stage === "plan") awaitingReply = workflowNeedsYou(stage);
      }
      continue;
    }
    const toolPlan = readPlanToolCall(item);
    if (!toolPlan) continue;
    if (toolPlan.text) plan = toolPlan.text;
    if (toolPlan.resolved && stage === "plan") awaitingReply = false;
  }

  const pendingPlanText = readPendingPlan(permissions);
  const pendingPlan = pendingPlanText !== null;
  if (!stage) return null;
  return {
    stage,
    plan: pendingPlanText ?? plan,
    pendingPlan,
    needsYou: pendingPlan ? false : awaitingReply,
    skipped: skippedStages(seen),
    notes,
  };
}
