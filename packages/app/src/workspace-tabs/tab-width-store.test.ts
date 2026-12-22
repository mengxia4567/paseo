import { beforeEach, describe, expect, it } from "vitest";
import {
  useWorkspaceTabWidthStore,
  WorkspaceTabWidthPersistedStateSchema,
} from "./tab-width-store";
import { WORKSPACE_TAB_WIDTH_MANUAL_MAX, WORKSPACE_TAB_WIDTH_MIN } from "./tab-widths";

describe("workspace tab width store", () => {
  beforeEach(() => {
    useWorkspaceTabWidthStore.setState({ widthsByWorkspace: {} });
  });

  it("stores and resets widths independently per workspace and tab", () => {
    const store = useWorkspaceTabWidthStore.getState();
    store.setWidth("server/workspace-a", "tab:a", 240);
    store.setWidth("server/workspace-a", "group:g", "full");
    store.setWidth("server/workspace-b", "tab:b", 180);

    expect(useWorkspaceTabWidthStore.getState().widthsByWorkspace).toEqual({
      "server/workspace-a": { "tab:a": 240, "group:g": "full" },
      "server/workspace-b": { "tab:b": 180 },
    });

    store.setWidth("server/workspace-a", "tab:a", null);
    expect(useWorkspaceTabWidthStore.getState().widthsByWorkspace["server/workspace-a"]).toEqual({
      "group:g": "full",
    });

    store.resetWorkspace("server/workspace-a");
    expect(useWorkspaceTabWidthStore.getState().widthsByWorkspace).toEqual({
      "server/workspace-b": { "tab:b": 180 },
    });

    store.resetAll();
    expect(useWorkspaceTabWidthStore.getState().widthsByWorkspace).toEqual({});
  });

  it("rounds and clamps manual widths while keeping full-title as a mode", () => {
    const store = useWorkspaceTabWidthStore.getState();
    store.setWidth("workspace", "low", 2);
    store.setWidth("workspace", "high", 900);
    store.setWidth("workspace", "fraction", 188.6);
    store.setWidth("workspace", "full", "full");

    expect(useWorkspaceTabWidthStore.getState().widthsByWorkspace.workspace).toEqual({
      low: WORKSPACE_TAB_WIDTH_MIN,
      high: WORKSPACE_TAB_WIDTH_MANUAL_MAX,
      fraction: 189,
      full: "full",
    });
  });

  it("drops invalid persisted values rather than failing the whole layout", () => {
    expect(
      WorkspaceTabWidthPersistedStateSchema.parse({
        widthsByWorkspace: { workspace: { tab: 9999, group: "full" } },
      }),
    ).toEqual({ widthsByWorkspace: {} });
  });
});
