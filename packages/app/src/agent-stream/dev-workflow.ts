import type { AgentToolCallStatus, StreamItem } from "@/types/stream";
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

export interface DevWorkflowCursor {
  epoch: string;
  seq: number;
  anchorSeq: number;
}

export interface DevWorkflowState {
  stage: DevWorkflowStage;
  /** The formal plan persisted with the workflow. */
  plan: string | null;
  /** A pending approval proposal; never persisted. */
  proposalPlan: string | null;
  pendingPlan: boolean;
  /** Chat confirmation needed when no plan approval is pending. */
  needsYou: boolean;
  skipped: readonly DevWorkflowStage[];
  seen: readonly DevWorkflowStage[];
  notes: Partial<Record<DevWorkflowStage, string>>;
  /** Latest relevant timeline event folded into this state. */
  cursor: DevWorkflowCursor | null;
  /** Source position of the requirements marker that opened the current task. */
  taskStartCursor: DevWorkflowCursor | null;
  taskStartId: string | null;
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
  /^[ \t]*(?:(?:#{1,6}|[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__|\*|_|`)?[ \t]*(?:阶段|Stage)[ \t]*(?:\*\*|__|\*|_|`)?[ \t]*[:：][ \t]*(?:\*\*|__|\*|_|`)?[ \t]*(.+?)[ \t]*(?:\*\*|__|\*|_|`)?[ \t]*$/i;
const PLAN_HEADING = /^##[ \t]*(?:计划|Plan)[ \t]*$/i;
const NEXT_SECTION_HEADING = /^#{1,2}(?!#)/;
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
  quoteDepth: number;
}

interface ScannedLine {
  line: string;
  content: string;
  index: number;
  unfenced: boolean;
  quoteDepth: number;
}

interface PlanToolCallInfo {
  callId: string;
  text: string;
  status: AgentToolCallStatus;
  approved: boolean | null;
  name: string;
}

interface ParsedWorkflowItem {
  id: string | null;
  cursor: DevWorkflowCursor | null;
  user: boolean;
  stage: DevWorkflowStage | null;
  note: string | null;
  planHeading: string | null;
  planTool: PlanToolCallInfo | null;
}

interface WorkflowAccumulator {
  stage: DevWorkflowStage | null;
  plan: string | null;
  proposalPlan: string | null;
  pendingPlan: boolean;
  awaitingReply: boolean;
  seen: Set<DevWorkflowStage>;
  notes: Partial<Record<DevWorkflowStage, string>>;
  cursor: DevWorkflowCursor | null;
  taskStartCursor: DevWorkflowCursor | null;
  taskStartId: string | null;
}

export function workflowNeedsYou(stage: DevWorkflowStage, pendingPlan = false): boolean {
  return !pendingPlan && NEEDS_YOU_STAGES.has(stage);
}

function stripBlockquotePrefix(line: string): { content: string; depth: number } {
  let content = line;
  let depth = 0;
  while (true) {
    const match = /^ {0,3}>[ \t]?/.exec(content);
    if (!match) break;
    content = content.slice(match[0].length);
    depth += 1;
  }
  return { content, depth };
}

function headingContent(content: string): string {
  return content.replace(/^ {0,3}/, "");
}

function scanLines(text: string): ScannedLine[] {
  const lines = text.split(/\r?\n/);
  const scanned: ScannedLine[] = [];
  let fence: FenceState | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const { content, depth } = stripBlockquotePrefix(line);
    if (fence && depth < fence.quoteDepth) fence = null;
    const trimmed = content.trimStart();
    const marker = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      if (
        depth === fence.quoteDepth &&
        marker &&
        marker[1]?.[0] === fence.char &&
        (marker[1]?.length ?? 0) >= fence.length &&
        trimmed.slice(marker[1]?.length ?? 0).trim() === ""
      ) {
        fence = null;
      }
      scanned.push({ line, content, index, unfenced: false, quoteDepth: depth });
      continue;
    }
    if (marker) {
      const char = marker[1]?.[0] as "`" | "~";
      const length = marker[1]?.length ?? 0;
      fence = { char, length, quoteDepth: depth };
      scanned.push({ line, content, index, unfenced: false, quoteDepth: depth });
      continue;
    }
    scanned.push({ line, content, index, unfenced: true, quoteDepth: depth });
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
    const stage = parseStageLine(entry.content);
    if (stage) return { stage, lineIndex: entry.index };
  }
  return null;
}

export function parseDevWorkflowStage(text: string): DevWorkflowStage | null {
  return findStageMarker(text)?.stage ?? null;
}

export function extractPinnedPlan(text: string): string | null {
  const scanned = scanLines(text);
  const heading = scanned.find(
    (entry) => entry.unfenced && PLAN_HEADING.test(headingContent(entry.content)),
  );
  if (!heading) return null;
  const body: string[] = [];
  for (const entry of scanned) {
    if (entry.index <= heading.index) continue;
    if (heading.quoteDepth > 0 && entry.quoteDepth < heading.quoteDepth) {
      break;
    }
    if (
      entry.unfenced &&
      entry.quoteDepth === heading.quoteDepth &&
      NEXT_SECTION_HEADING.test(headingContent(entry.content))
    ) {
      break;
    }
    body.push(entry.line);
  }
  const plan = body.join("\n").trim();
  return plan.length > 0 ? plan : null;
}

interface PendingPlanPermission {
  requestId: string;
  text: string;
}

function readPendingPlanPermissions(
  permissions: readonly PendingPermission[],
): PendingPlanPermission[] {
  const pending: PendingPlanPermission[] = [];
  for (let index = permissions.length - 1; index >= 0; index -= 1) {
    const request = permissions[index]?.request;
    if (!request || request.kind !== "plan") continue;
    const fromMetadata = request.metadata?.planText;
    if (typeof fromMetadata === "string" && fromMetadata.trim()) {
      pending.push({ requestId: request.id, text: fromMetadata.trim() });
      continue;
    }
    const fromInput = request.input?.plan;
    if (typeof fromInput === "string" && fromInput.trim()) {
      pending.push({ requestId: request.id, text: fromInput.trim() });
    }
  }
  return pending;
}

export function readPendingPlan(permissions: readonly PendingPermission[]): string | null {
  return readPendingPlanPermissions(permissions)[0]?.text ?? null;
}

function stripStageLine(text: string): string {
  const scanned = scanLines(text);
  const marker = scanned.find((entry) => entry.unfenced && parseStageLine(entry.content) !== null);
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

function seenList(seen: ReadonlySet<DevWorkflowStage>): DevWorkflowStage[] {
  return DEV_WORKFLOW_STAGES.filter((stage) => seen.has(stage));
}

function cursorOf(item: StreamItem): DevWorkflowCursor | null {
  if (
    item.kind !== "user_message" &&
    item.kind !== "assistant_message" &&
    item.kind !== "tool_call"
  ) {
    return null;
  }
  return item.timelineCursor
    ? {
        epoch: item.timelineCursor.epoch,
        seq: item.timelineCursor.seq,
        anchorSeq: item.timelineCursor.anchorSeq,
      }
    : null;
}

function laterCursor(
  first: DevWorkflowCursor | null,
  second: DevWorkflowCursor | null,
): DevWorkflowCursor | null {
  if (!first) return second;
  if (!second) return first;
  if (first.epoch !== second.epoch) return first;
  return first.seq >= second.seq ? first : second;
}

function advanceCursor(acc: WorkflowAccumulator, cursor: DevWorkflowCursor | null): void {
  acc.cursor = laterCursor(acc.cursor, cursor);
}

function readPlanToolCall(item: StreamItem): PlanToolCallInfo | null {
  if (item.kind !== "tool_call" || item.payload.source !== "agent") return null;
  const data = item.payload.data;
  if (data.detail?.type !== "plan") return null;
  return {
    callId: data.callId,
    text: data.detail.text.trim(),
    status: data.status,
    approved: typeof data.metadata?.approved === "boolean" ? data.metadata.approved : null,
    name: data.name,
  };
}

function parseWorkflowItem(item: StreamItem): ParsedWorkflowItem | null {
  const cursor = cursorOf(item);
  if (item.kind === "user_message") {
    return {
      id: null,
      cursor,
      user: true,
      stage: null,
      note: null,
      planHeading: null,
      planTool: null,
    };
  }
  if (item.kind === "assistant_message") {
    const marker = findStageMarker(item.text);
    const planHeading = extractPinnedPlan(item.text);
    if (!marker && !planHeading) return null;
    return {
      id: item.id,
      cursor,
      user: false,
      stage: marker?.stage ?? null,
      note: marker ? clipNote(item.text) : null,
      planHeading,
      planTool: null,
    };
  }
  const planTool = readPlanToolCall(item);
  if (!planTool) return null;
  return {
    id: null,
    cursor,
    user: false,
    stage: null,
    note: null,
    planHeading: null,
    planTool,
  };
}

function createAccumulator(base?: DevWorkflowState | null): WorkflowAccumulator {
  if (!base) {
    return {
      stage: null,
      plan: null,
      proposalPlan: null,
      pendingPlan: false,
      awaitingReply: false,
      seen: new Set(),
      notes: {},
      cursor: null,
      taskStartCursor: null,
      taskStartId: null,
    };
  }
  return {
    stage: base.stage,
    plan: base.plan,
    proposalPlan: null,
    pendingPlan: false,
    awaitingReply: base.needsYou,
    seen: new Set(base.seen),
    notes: { ...base.notes },
    cursor: base.cursor,
    taskStartCursor: base.taskStartCursor,
    taskStartId: base.taskStartId,
  };
}

function applyStageMarker(
  acc: WorkflowAccumulator,
  stage: DevWorkflowStage,
  note: string | null,
): void {
  if (stage === "requirements" && acc.stage !== null && acc.stage !== "requirements") {
    acc.plan = null;
    acc.proposalPlan = null;
    acc.pendingPlan = false;
    acc.seen.clear();
    acc.notes = {};
  }
  acc.stage = stage;
  acc.seen.add(stage);
  acc.awaitingReply = workflowNeedsYou(stage);
  if (stage !== "plan") {
    acc.proposalPlan = null;
    acc.pendingPlan = false;
  }
  if (note) acc.notes[stage] = note;
}

function applyPlanHeading(acc: WorkflowAccumulator, planHeading: string): void {
  const changed = acc.plan !== planHeading;
  acc.plan = planHeading;
  if (acc.stage === "plan" && !acc.pendingPlan && changed) acc.awaitingReply = true;
}

function applyPlanToolCall(acc: WorkflowAccumulator, tool: PlanToolCallInfo): void {
  if (tool.status === "running") {
    return;
  }
  if (tool.approved === true) {
    if (tool.text) acc.plan = tool.text;
    acc.awaitingReply = false;
    return;
  }
  if (tool.approved === false || tool.status === "canceled" || tool.status === "failed") {
    acc.awaitingReply = false;
    return;
  }
  if (tool.name !== "plan_approval") {
    if (tool.text) acc.plan = tool.text;
    acc.awaitingReply = false;
  }
}

function applyParsedItem(acc: WorkflowAccumulator, item: ParsedWorkflowItem): void {
  if (item.user) {
    acc.awaitingReply = false;
  }
  if (item.stage) {
    applyStageMarker(acc, item.stage, item.note);
    if (item.stage === "requirements") {
      acc.taskStartCursor = item.cursor;
      acc.taskStartId = item.id;
    }
  }
  if (item.planHeading) applyPlanHeading(acc, item.planHeading);
  if (item.planTool) applyPlanToolCall(acc, item.planTool);
  advanceCursor(acc, item.cursor);
}

interface PlanApprovalScan {
  pendingText: string | null;
  blockedCallIds: Set<string>;
}

function isOlderApprovalCopy(
  candidate: DevWorkflowCursor | null,
  current: DevWorkflowCursor | null,
): boolean {
  if (!candidate || !current) return false;
  if (candidate.epoch !== current.epoch) return false;
  return candidate.seq < current.seq;
}

type ApprovalBoundary = { epoch: string; anchorSeq: number } | "unknown";

function blockedByApprovalBoundary(
  existing: ApprovalRecord | undefined,
  cursor: DevWorkflowCursor | null,
  boundary: ApprovalBoundary | undefined,
): boolean {
  if (!existing || existing.active || boundary === undefined) return false;
  if (boundary === "unknown" || !cursor || cursor.epoch !== boundary.epoch) return true;
  return cursor.anchorSeq <= boundary.anchorSeq;
}

function isSettledSameApproval(
  existing: ApprovalRecord | undefined,
  cursor: DevWorkflowCursor | null,
): boolean {
  if (!existing || existing.pending || !existing.cursor || !cursor) return false;
  return existing.cursor.epoch === cursor.epoch && existing.cursor.anchorSeq === cursor.anchorSeq;
}

interface ApprovalRecord {
  order: number;
  pending: boolean;
  text: string;
  cursor: DevWorkflowCursor | null;
  active: boolean;
}

function blockActiveApprovals(records: Map<string, ApprovalRecord>, blocked: Set<string>): void {
  for (const [callId, record] of records) {
    record.active = false;
    blocked.add(callId);
  }
}

function updateApprovalRecord(
  records: Map<string, ApprovalRecord>,
  blocked: Set<string>,
  tool: PlanToolCallInfo,
  cursor: DevWorkflowCursor | null,
  nextOrder: number,
): number {
  const existing = records.get(tool.callId);
  if (existing && isOlderApprovalCopy(cursor, existing.cursor)) return nextOrder;
  const order = existing?.active ? existing.order : nextOrder++;
  const pending =
    tool.status === "running" || (tool.status === "completed" && tool.approved === null);
  records.set(tool.callId, {
    order,
    pending,
    text: tool.text,
    cursor,
    active: true,
  });
  if (pending) blocked.delete(tool.callId);
  else blocked.add(tool.callId);
  return nextOrder;
}

function scanPlanApprovals(items: readonly StreamItem[]): PlanApprovalScan {
  const records = new Map<string, ApprovalRecord>();
  const boundaries = new Map<string, ApprovalBoundary>();
  const blocked = new Set<string>();
  let nextOrder = 0;
  for (const item of items) {
    if (item.kind === "assistant_message") {
      const marker = findStageMarker(item.text);
      if (marker && marker.stage !== "plan") {
        const boundary = cursorOf(item);
        const barrier: ApprovalBoundary = boundary
          ? { epoch: boundary.epoch, anchorSeq: boundary.anchorSeq }
          : "unknown";
        for (const callId of records.keys()) boundaries.set(callId, barrier);
        blockActiveApprovals(records, blocked);
        nextOrder = 0;
        continue;
      }
    }
    const tool = readPlanToolCall(item);
    if (!tool || tool.name !== "plan_approval") continue;
    const cursor = cursorOf(item);
    const existing = records.get(tool.callId);
    if (blockedByApprovalBoundary(existing, cursor, boundaries.get(tool.callId))) continue;
    if (isSettledSameApproval(existing, cursor)) continue;
    nextOrder = updateApprovalRecord(records, blocked, tool, cursor, nextOrder);
  }
  let newest: { order: number; pending: boolean; text: string } | null = null;
  for (const state of records.values()) {
    if (!state.active) continue;
    if (!newest || state.order > newest.order) newest = state;
  }
  return {
    pendingText: newest?.pending && newest.text ? newest.text : null,
    blockedCallIds: blocked,
  };
}

function resolvePendingPlan(
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[],
): string | null {
  const scan = scanPlanApprovals(items);
  for (const permission of readPendingPlanPermissions(permissions)) {
    if (!scan.blockedCallIds.has(permission.requestId)) return permission.text;
  }
  return scan.pendingText;
}

function applyCurrentApprovalState(
  acc: WorkflowAccumulator,
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[],
): void {
  const pendingText = resolvePendingPlan(items, permissions);
  acc.proposalPlan = pendingText;
  acc.pendingPlan = pendingText !== null;
}

/** Refresh only the transient approval hint while preserving the formal workflow state. */
export function withLivePlanApproval(
  workflow: DevWorkflowState | null,
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[] = [],
): DevWorkflowState | null {
  if (!workflow) return null;
  const pendingText = resolvePendingPlan(items, permissions);
  return {
    ...workflow,
    proposalPlan: pendingText,
    pendingPlan: pendingText !== null,
  };
}

function finalizeAccumulator(acc: WorkflowAccumulator): DevWorkflowState | null {
  if (!acc.stage) return null;
  return {
    stage: acc.stage,
    plan: acc.plan,
    proposalPlan: acc.pendingPlan ? acc.proposalPlan : null,
    pendingPlan: acc.pendingPlan,
    needsYou: acc.awaitingReply,
    skipped: skippedStages(acc.seen),
    seen: seenList(acc.seen),
    notes: { ...acc.notes },
    cursor: acc.cursor,
    taskStartCursor: acc.taskStartCursor,
    taskStartId: acc.taskStartId,
  };
}

export function readDevWorkflow(
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[] = [],
): DevWorkflowState | null {
  const acc = createAccumulator(null);
  for (const item of items) {
    const parsed = parseWorkflowItem(item);
    if (parsed) applyParsedItem(acc, parsed);
  }
  applyCurrentApprovalState(acc, items, permissions);
  return finalizeAccumulator(acc);
}

/**
 * Fold newer timeline rows onto a remembered state when the stage marker itself is on an
 * older page. Events at or before the remembered cursor are already represented.
 */
export function applyDevWorkflowUpdates(
  base: DevWorkflowState | null,
  items: readonly StreamItem[],
  permissions: readonly PendingPermission[] = [],
): DevWorkflowState | null {
  if (!base) return null;
  const acc = createAccumulator(base);
  for (const item of items) {
    const parsed = parseWorkflowItem(item);
    if (!parsed) continue;
    if (parsed.cursor && acc.cursor) {
      if (parsed.cursor.epoch !== acc.cursor.epoch) continue;
      if (parsed.cursor.seq <= acc.cursor.seq) continue;
    }
    applyParsedItem(acc, parsed);
  }
  applyCurrentApprovalState(acc, items, permissions);
  return finalizeAccumulator(acc);
}

/** Merge a partial tail with the last known snapshot without reviving a pending-only plan. */
export function mergePartialWorkflow(
  remembered: DevWorkflowState | null,
  live: DevWorkflowState,
): DevWorkflowState {
  if (!remembered) return live;
  if (isNewTask(live, remembered)) return live;
  const seen = new Set<DevWorkflowStage>([...remembered.seen, ...live.seen]);
  let skipped = skippedStages(seen);
  if (skipped.length === 0 && !seen.has("mockup") && remembered.skipped.includes("mockup")) {
    skipped = ["mockup"];
  }
  return {
    stage: live.stage,
    plan: live.plan ?? remembered.plan,
    proposalPlan: live.proposalPlan,
    pendingPlan: live.pendingPlan,
    needsYou: live.needsYou,
    skipped,
    seen: seenList(seen),
    notes: { ...remembered.notes, ...live.notes },
    cursor: laterCursor(live.cursor, remembered.cursor),
    taskStartCursor: live.taskStartCursor ?? remembered.taskStartCursor,
    taskStartId: live.taskStartId ?? remembered.taskStartId,
  };
}

function isNewTask(live: DevWorkflowState, remembered: DevWorkflowState): boolean {
  if (!live.seen.includes("requirements") && !live.taskStartCursor && !live.taskStartId) {
    return false;
  }
  if (live.taskStartCursor && remembered.taskStartCursor) {
    if (live.taskStartCursor.epoch !== remembered.taskStartCursor.epoch) return true;
    if (live.taskStartId && remembered.taskStartId && live.taskStartId === remembered.taskStartId) {
      return false;
    }
    if (live.taskStartCursor.anchorSeq !== remembered.taskStartCursor.anchorSeq) {
      return live.taskStartCursor.anchorSeq > remembered.taskStartCursor.anchorSeq;
    }
    return false;
  }
  if (live.taskStartId && remembered.taskStartId) {
    return live.taskStartId !== remembered.taskStartId;
  }
  if (live.taskStartCursor && remembered.cursor) {
    if (live.taskStartCursor.epoch !== remembered.cursor.epoch) return true;
    if (live.taskStartCursor.anchorSeq !== remembered.cursor.anchorSeq) {
      return live.taskStartCursor.anchorSeq > remembered.cursor.anchorSeq;
    }
    return false;
  }
  return live.stage === "requirements" && remembered.stage !== "requirements";
}
