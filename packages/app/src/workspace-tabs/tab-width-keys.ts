import type { WorkspaceLayout, SheetTab } from "@/stores/workspace-layout-store";
import { collectAllTabs } from "@/stores/workspace-layout-store";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  getSessionTabDisplayKey,
  groupForAgent,
  groupKey,
  missingOrganizedTabs,
  type SessionGroup,
  type SessionOrganization,
} from "./session-organization";

/**
 * Every width key that still has a chip somewhere in the workspace: open tabs in all panes and
 * sheets, closed organized chips, and groups that still have a visible member. Keys missing from
 * this set are safe to prune.
 */
export function collectWorkspaceTabWidthKeys(input: {
  layout: WorkspaceLayout | undefined;
  sheets: readonly SheetTab[];
  paneTabs: readonly WorkspaceTabDescriptor[];
  paneItems: readonly { tab: WorkspaceTabDescriptor; group?: SessionGroup }[];
  pendingTabKeys: readonly string[];
  organization: SessionOrganization;
  availableAgentIds: ReadonlySet<string>;
}): Set<string> {
  const keys = new Set<string>();
  for (const item of input.paneItems) keys.add(getSessionTabDisplayKey(item));
  for (const tab of input.paneTabs) keys.add(tab.key);
  for (const key of input.pendingTabKeys) keys.add(key);

  const layoutTabs = input.layout ? collectAllTabs(input.layout.root) : [];
  for (const tab of [...layoutTabs, ...input.sheets.map((sheet) => sheet.tab)]) {
    if (tab.target.kind === "agent") {
      const group = groupForAgent(input.organization, tab.target.agentId);
      if (group) {
        keys.add(groupKey(group.id));
        continue;
      }
    }
    keys.add(tab.tabId);
  }

  for (const group of input.organization.groups) {
    if (group.members.some((id) => input.availableAgentIds.has(id))) {
      keys.add(groupKey(group.id));
    }
  }

  if (input.layout) {
    const opened = new Set(
      collectAllTabs(input.layout.root).flatMap((tab) =>
        tab.target.kind === "agent" ? [tab.target.agentId] : [],
      ),
    );
    const available = new Map([...input.availableAgentIds].map((id) => [id, true] as const));
    for (const tab of missingOrganizedTabs(input.organization, available, opened)) {
      if (tab.target.kind === "agent") {
        const group = groupForAgent(input.organization, tab.target.agentId);
        if (group) {
          keys.add(groupKey(group.id));
          continue;
        }
      }
      keys.add(tab.key);
    }
  }

  return keys;
}
