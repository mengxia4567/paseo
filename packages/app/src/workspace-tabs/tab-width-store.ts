import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import {
  clampWorkspaceTabManualWidth,
  WORKSPACE_TAB_WIDTH_MANUAL_MAX,
  WORKSPACE_TAB_WIDTH_MIN,
  type WorkspaceTabWidthPreference,
} from "./tab-widths";

type WorkspaceTabWidths = Record<string, WorkspaceTabWidthPreference>;

interface WorkspaceTabWidthStoreState {
  widthsByWorkspace: Record<string, WorkspaceTabWidths>;
  setWidth(
    workspaceKey: string,
    tabKey: string,
    preference: WorkspaceTabWidthPreference | null,
  ): void;
  pruneWorkspace(workspaceKey: string, tabKeys: Iterable<string>): void;
  resetWorkspace(workspaceKey: string): void;
  resetAll(): void;
}

const WidthPreferenceSchema = z.union([
  z.number().int().min(WORKSPACE_TAB_WIDTH_MIN).max(WORKSPACE_TAB_WIDTH_MANUAL_MAX),
  z.literal("full"),
]);

export const WorkspaceTabWidthPersistedStateSchema = z.strictObject({
  widthsByWorkspace: z.record(z.string(), z.record(z.string(), WidthPreferenceSchema)).catch({}),
});

const EMPTY_WIDTHS: Readonly<Record<string, WorkspaceTabWidthPreference>> = Object.freeze({});

export const useWorkspaceTabWidthStore = create<WorkspaceTabWidthStoreState>()(
  persist(
    (set) => ({
      widthsByWorkspace: {},
      setWidth: (workspaceKey, tabKey, preference) => {
        if (!workspaceKey || !tabKey) return;
        set((state) => {
          const current = state.widthsByWorkspace[workspaceKey] ?? {};
          if (preference === null) {
            if (!(tabKey in current)) return state;
            const { [tabKey]: _removed, ...remaining } = current;
            if (Object.keys(remaining).length === 0) {
              const { [workspaceKey]: _empty, ...widthsByWorkspace } = state.widthsByWorkspace;
              return { widthsByWorkspace };
            }
            return {
              widthsByWorkspace: {
                ...state.widthsByWorkspace,
                [workspaceKey]: remaining,
              },
            };
          }
          const normalized =
            typeof preference === "number" ? clampWorkspaceTabManualWidth(preference) : preference;
          if (current[tabKey] === normalized) return state;
          return {
            widthsByWorkspace: {
              ...state.widthsByWorkspace,
              [workspaceKey]: { ...current, [tabKey]: normalized },
            },
          };
        });
      },
      pruneWorkspace: (workspaceKey, tabKeys) => {
        if (!workspaceKey) return;
        const keep = tabKeys instanceof Set ? tabKeys : new Set(tabKeys);
        set((state) => {
          const current = state.widthsByWorkspace[workspaceKey];
          if (!current) return state;
          let removed = false;
          const remaining: WorkspaceTabWidths = {};
          for (const [key, preference] of Object.entries(current)) {
            if (keep.has(key)) remaining[key] = preference;
            else removed = true;
          }
          if (!removed) return state;
          if (Object.keys(remaining).length === 0) {
            const { [workspaceKey]: _empty, ...widthsByWorkspace } = state.widthsByWorkspace;
            return { widthsByWorkspace };
          }
          return {
            widthsByWorkspace: {
              ...state.widthsByWorkspace,
              [workspaceKey]: remaining,
            },
          };
        });
      },
      resetWorkspace: (workspaceKey) => {
        if (!workspaceKey) return;
        set((state) => {
          if (!(workspaceKey in state.widthsByWorkspace)) return state;
          const { [workspaceKey]: _removed, ...widthsByWorkspace } = state.widthsByWorkspace;
          return { widthsByWorkspace };
        });
      },
      resetAll: () => {
        set((state) =>
          Object.keys(state.widthsByWorkspace).length === 0 ? state : { widthsByWorkspace: {} },
        );
      },
    }),
    {
      name: "@paseo:workspace-tab-widths",
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, WorkspaceTabWidthPersistedStateSchema),
      partialize: (state) => ({ widthsByWorkspace: state.widthsByWorkspace }),
    },
  ),
);

export interface WorkspaceTabWidthController {
  readonly widths: Readonly<WorkspaceTabWidths>;
  setWidth(tabKey: string, preference: WorkspaceTabWidthPreference | null): void;
  prune(tabKeys: Iterable<string>): void;
  resetAll(): void;
}

/** Device-local widths for one workspace. Rename keeps the stable tab/group key. */
export function useWorkspaceTabWidthController(
  workspaceKey: string | null | undefined,
): WorkspaceTabWidthController {
  const normalizedWorkspaceKey = workspaceKey?.trim() ?? "";
  const widths = useWorkspaceTabWidthStore((state) =>
    normalizedWorkspaceKey
      ? (state.widthsByWorkspace[normalizedWorkspaceKey] ?? EMPTY_WIDTHS)
      : EMPTY_WIDTHS,
  );
  const setWidth = useCallback(
    (tabKey: string, preference: WorkspaceTabWidthPreference | null) => {
      if (!normalizedWorkspaceKey) return;
      useWorkspaceTabWidthStore.getState().setWidth(normalizedWorkspaceKey, tabKey, preference);
    },
    [normalizedWorkspaceKey],
  );
  const prune = useCallback(
    (tabKeys: Iterable<string>) => {
      if (!normalizedWorkspaceKey) return;
      useWorkspaceTabWidthStore.getState().pruneWorkspace(normalizedWorkspaceKey, tabKeys);
    },
    [normalizedWorkspaceKey],
  );
  const resetAll = useCallback(() => {
    if (!normalizedWorkspaceKey) return;
    useWorkspaceTabWidthStore.getState().resetWorkspace(normalizedWorkspaceKey);
  }, [normalizedWorkspaceKey]);
  return useMemo(
    () => ({ widths, setWidth, prune, resetAll }),
    [prune, resetAll, setWidth, widths],
  );
}
