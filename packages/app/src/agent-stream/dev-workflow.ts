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
  plan: string | null;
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

const STAGE_LINE = /^(?:阶段|Stage)\s*[:：]\s*(\S+)/im;
const PLAN_HEADING = /^##\s+(?:计划|Plan)\s*$/im;
const NEEDS_YOU_STAGES = new Set<DevWorkflowStage>(["plan", "mockup", "accept", "deploy"]);

export function workflowNeedsYou(stage: DevWorkflowStage, pendingPlan: boolean): boolean {
  return NEEDS_YOU_STAGES.has(stage) || pendingPlan;
}

const NOTE_LIMIT = 280;

export function parseDevWorkflowStage(text: string): DevWorkflowStage | null {
  const match = STAGE_LINE.exec(text);
  if (!match) return null;
  const token = match[1].replace(/[。．.]$/, "");
  return STAGE_ALIASES[token] ?? STAGE_ALIASES[token.toLowerCase()] ?? null;
}

export function extractPinnedPlan(text: string): string | null {
  const heading = PLAN_HEADING.exec(text);
  if (!heading || heading.index === undefined) return null;
  const body = text.slice(heading.index + heading[0].length).trim();
  const nextHeading = body.search(/^##\s+/m);
  const plan = (nextHeading === -1 ? body : body.slice(0, nextHeading)).trim();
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

function clipNote(text: string): string {
  const body = text.replace(STAGE_LINE, "").trim();
  if (body.length <= NOTE_LIMIT) return body;
  return `${body.slice(0, NOTE_LIMIT).trim()}…`;
}

function skippedStages(seen: ReadonlySet<DevWorkflowStage>): DevWorkflowStage[] {
  if (!seen.has("plan") || seen.has("mockup")) return [];
  const afterPlan = DEV_WORKFLOW_STAGES.slice(DEV_WORKFLOW_STAGES.indexOf("dispatch"));
  return afterPlan.some((stage) => seen.has(stage)) ? ["mockup"] : [];
}

export function readDevWorkflow(
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[] = [],
): DevWorkflowState | null {
  let stage: DevWorkflowStage | null = null;
  let plan: string | null = readPendingPlan(permissions);
  const seen = new Set<DevWorkflowStage>();
  const notes: Partial<Record<DevWorkflowStage, string>> = {};
  for (const item of items) {
    if (item.kind !== "assistant_message") continue;
    const nextStage = parseDevWorkflowStage(item.text);
    if (nextStage) {
      stage = nextStage;
      seen.add(nextStage);
      const note = clipNote(item.text);
      if (note) notes[nextStage] = note;
    }
    const nextPlan = extractPinnedPlan(item.text);
    if (nextPlan) plan = nextPlan;
  }
  const pendingPlan = readPendingPlan(permissions);
  if (pendingPlan) plan = pendingPlan;
  if (!stage) return null;
  return {
    stage,
    plan,
    needsYou: workflowNeedsYou(stage, Boolean(pendingPlan)),
    skipped: skippedStages(seen),
    notes,
  };
}
