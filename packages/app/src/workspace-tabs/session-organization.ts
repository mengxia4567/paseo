import { z } from "zod";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

export const SESSION_ORGANIZATION_KEY = "paseo.sessionOrganization";

const GroupSchema = z.object({ id: z.string(), name: z.string(), members: z.array(z.string()) });
const OrganizationSchema = z.object({ groups: z.array(GroupSchema), pinned: z.array(z.string()) });
export type SessionOrganization = z.infer<typeof OrganizationSchema>;
export type SessionGroup = z.infer<typeof GroupSchema>;

const empty: SessionOrganization = { groups: [], pinned: [] };
export const sessionKey = (id: string) => `agent:${id}`;
export const groupKey = (id: string) => `group:${id}`;

export function readSessionOrganization(value: unknown): SessionOrganization {
  const parsed = OrganizationSchema.safeParse(value);
  return parsed.success ? parsed.data : empty;
}

export function groupForAgent(state: SessionOrganization, id: string): SessionGroup | undefined {
  return state.groups.find((group) => group.members.includes(id));
}

export function isOrganizedSession(state: SessionOrganization, agentId: string): boolean {
  return state.pinned.includes(sessionKey(agentId)) || groupForAgent(state, agentId) !== undefined;
}

export function isFixedSession(state: SessionOrganization, agentId: string): boolean {
  const group = groupForAgent(state, agentId);
  return state.pinned.includes(group ? groupKey(group.id) : sessionKey(agentId));
}

export function writeSessionGroup(
  state: SessionOrganization,
  next: SessionGroup,
): SessionOrganization {
  const members = [...new Set(next.members)];
  const selected = new Set(members);
  const groups = state.groups.flatMap((group) => {
    if (group.id === next.id) return members.length ? [{ ...next, members }] : [];
    const remaining = group.members.filter((id) => !selected.has(id));
    return remaining.length ? [{ ...group, members: remaining }] : [];
  });
  if (members.length && !state.groups.some((group) => group.id === next.id)) {
    groups.push({ ...next, members });
  }
  const validGroups = new Set(groups.map((group) => groupKey(group.id)));
  const promoted = state.pinned.some((key) => members.some((id) => key === sessionKey(id)));
  let pinned = state.pinned.filter((key) =>
    key.startsWith("group:") ? validGroups.has(key) : !members.some((id) => key === sessionKey(id)),
  );
  if (promoted && !pinned.includes(groupKey(next.id))) pinned = [...pinned, groupKey(next.id)];
  return { groups, pinned };
}

export function renameSessionGroup(
  state: SessionOrganization,
  groupId: string,
  name: string,
): SessionOrganization {
  const group = state.groups.find((item) => item.id === groupId);
  if (!group) return state;
  return writeSessionGroup(state, { ...group, name });
}

export function dissolveSessionGroup(
  state: SessionOrganization,
  groupId: string,
): SessionOrganization {
  const group = state.groups.find((item) => item.id === groupId);
  if (!group) return state;
  return writeSessionGroup(state, { ...group, members: [] });
}

export function addAgentToSessionGroup(
  state: SessionOrganization,
  groupId: string,
  agentId: string,
): SessionOrganization {
  const group = state.groups.find((item) => item.id === groupId);
  if (!group || group.members.includes(agentId)) return state;
  return writeSessionGroup(state, { ...group, members: [...group.members, agentId] });
}

/** Drops deleted agents from groups and pins. A group with no members left is removed. */
export function removeOrganizedAgents(
  state: SessionOrganization,
  agentIds: readonly string[],
): SessionOrganization {
  const drop = new Set(agentIds);
  if (drop.size === 0) return state;
  const groups = state.groups.flatMap((group) => {
    const members = group.members.filter((id) => !drop.has(id));
    return members.length ? [{ ...group, members }] : [];
  });
  const validGroups = new Set(groups.map((group) => groupKey(group.id)));
  const pinned = state.pinned.filter((key) =>
    key.startsWith("group:") ? validGroups.has(key) : !drop.has(key.slice(sessionKey("").length)),
  );
  return { groups, pinned };
}

export function toggleSessionPin(state: SessionOrganization, key: string): SessionOrganization {
  return {
    ...state,
    pinned: state.pinned.includes(key)
      ? state.pinned.filter((id) => id !== key)
      : [...state.pinned, key],
  };
}

export function moveSessionItem(items: string[], key: string, offset: -1 | 1): string[] {
  const index = items.indexOf(key);
  if (index < 0 || index + offset < 0 || index + offset >= items.length) return items;
  const next = [...items];
  [next[index], next[index + offset]] = [key, next[index + offset]!];
  return next;
}

/**
 * Moves a displayed block (a group's open tabs, or one tab) to the slot before or after another
 * displayed block without touching any unrelated tab. The moved block keeps its internal order.
 */
export function reorderSessionTabBlock(
  tabIds: readonly string[],
  movedIds: readonly string[],
  targetIds: readonly string[],
  insertAfter: boolean,
): string[] {
  const moved = [...new Set(movedIds)].filter((id) => tabIds.includes(id));
  const target = [...new Set(targetIds)].filter((id) => tabIds.includes(id));
  if (moved.length === 0 || target.length === 0 || target.some((id) => moved.includes(id))) {
    return [...tabIds];
  }
  const movedSet = new Set(moved);
  const targetSet = new Set(target);
  const remaining = tabIds.filter((id) => !movedSet.has(id));
  const firstTargetIndex = remaining.findIndex((id) => targetSet.has(id));
  if (firstTargetIndex < 0) return [...tabIds];
  let insertionIndex = firstTargetIndex;
  if (insertAfter) {
    insertionIndex += 1;
    while (insertionIndex < remaining.length && targetSet.has(remaining[insertionIndex]!)) {
      insertionIndex += 1;
    }
  }
  remaining.splice(insertionIndex, 0, ...moved);
  return remaining;
}

/** Reorders one pinned key around another while preserving every unrelated pinned key. */
export function reorderPinnedKeys(
  pinned: readonly string[],
  movedKey: string,
  targetKey: string,
  insertAfter: boolean,
): string[] {
  if (movedKey === targetKey || !pinned.includes(movedKey) || !pinned.includes(targetKey)) {
    return [...pinned];
  }
  const remaining = pinned.filter((key) => key !== movedKey);
  const targetIndex = remaining.indexOf(targetKey);
  if (targetIndex < 0) return [...pinned];
  remaining.splice(targetIndex + (insertAfter ? 1 : 0), 0, movedKey);
  return remaining;
}

export function arrangeSessionTabs<T>(input: {
  tabs: readonly T[];
  descriptor: (item: T) => WorkspaceTabDescriptor;
  activeKey: string;
  state: SessionOrganization;
}): { item: T; key: string; group?: SessionGroup; fixed: boolean }[] {
  const { tabs, descriptor, activeKey, state } = input;
  const candidates = new Map<string, T>();
  const keys = new Map<T, string>();
  const groups = new Map<string, SessionGroup>();
  for (const item of tabs) {
    const target = descriptor(item).target;
    const renderedGroup =
      target.kind === "agent" ? groupForAgent(state, target.agentId) : undefined;
    const fixedKey = target.kind === "agent" ? sessionKey(target.agentId) : null;
    let key = `tab:${descriptor(item).key}`;
    if (renderedGroup) key = groupKey(renderedGroup.id);
    else if (fixedKey && state.pinned.includes(fixedKey)) key = fixedKey;
    keys.set(item, key);
    if (renderedGroup) groups.set(key, renderedGroup);
    if (!candidates.has(key) || descriptor(item).key === activeKey) candidates.set(key, item);
  }
  const emitted = new Set<string>();
  return [...state.pinned, ...keys.values()].flatMap((key) => {
    const item = candidates.get(key);
    if (!item || emitted.has(key)) return [];
    emitted.add(key);
    return [{ item, key, group: groups.get(key), fixed: state.pinned.includes(key) }];
  });
}

export function getSessionTabDisplayKey(item: {
  tab: WorkspaceTabDescriptor;
  group?: SessionGroup;
}) {
  return item.group ? groupKey(item.group.id) : item.tab.key;
}

export function missingOrganizedTabs(
  state: SessionOrganization,
  available: ReadonlyMap<string, unknown>,
  opened: ReadonlySet<string>,
): WorkspaceTabDescriptor[] {
  const ids = state.groups.flatMap((group) =>
    group.members.some((id) => opened.has(id))
      ? []
      : group.members.filter((id) => available.has(id)).slice(0, 1),
  );
  for (const key of state.pinned) {
    if (!key.startsWith("agent:")) continue;
    const id = key.slice("agent:".length);
    if (!opened.has(id) && available.has(id)) ids.push(id);
  }
  return [...new Set(ids)].map((agentId) => ({
    key: `organized:${agentId}`,
    tabId: `organized:${agentId}`,
    kind: "agent",
    target: { kind: "agent", agentId },
  }));
}

export function sessionTabsForBulkClose(
  tabs: WorkspaceTabDescriptor[],
  activeTabId: string,
  state: SessionOrganization,
  scope: "left" | "right" | "others",
): WorkspaceTabDescriptor[] {
  const arranged = arrangeSessionTabs({
    tabs,
    descriptor: (tab) => tab,
    activeKey: activeTabId,
    state,
  });
  const index = arranged.findIndex(({ item }) => item.tabId === activeTabId);
  if (index < 0) return [];
  const closing = arranged.filter(
    (entry, offset) =>
      !entry.fixed &&
      offset !== index &&
      (scope === "others" || (scope === "left" ? offset < index : offset > index)),
  );
  return closing.flatMap(({ item, group }) =>
    group
      ? tabs.filter(
          ({ target }) => target.kind === "agent" && group.members.includes(target.agentId),
        )
      : [item],
  );
}
