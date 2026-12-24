/** Data carried by a single tab's drag handle into the workspace-wide drag scope. */
export interface WorkspaceTabDragData {
  kind: "workspace-tab";
  paneId: string;
  tabId: string;
  /** Position among the tab strip's displayed items, including groups and closed placeholders. */
  displayIndex?: number;
  displayCount?: number;
  /** Session organization key used when the item belongs to the pinned zone. */
  organizationKey?: string | null;
  pinned?: boolean;
}

/** A whole session group dragged as one block. */
export interface WorkspaceTabGroupDragData {
  kind: "workspace-tab-group";
  paneId: string;
  groupId: string;
  organizationKey: string;
  memberTabIds: string[];
  displayIndex: number;
  displayCount: number;
  pinned: boolean;
}

export type WorkspaceTabDragItemData = WorkspaceTabDragData | WorkspaceTabGroupDragData;

export function isWorkspaceTabDragData(value: unknown): value is WorkspaceTabDragData {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "kind") === "workspace-tab" &&
    typeof Reflect.get(value, "paneId") === "string" &&
    typeof Reflect.get(value, "tabId") === "string"
  );
}

export function isWorkspaceTabGroupDragData(value: unknown): value is WorkspaceTabGroupDragData {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "kind") === "workspace-tab-group" &&
    typeof Reflect.get(value, "paneId") === "string" &&
    typeof Reflect.get(value, "groupId") === "string"
  );
}

export function isWorkspaceTabDragItemData(value: unknown): value is WorkspaceTabDragItemData {
  return isWorkspaceTabDragData(value) || isWorkspaceTabGroupDragData(value);
}
