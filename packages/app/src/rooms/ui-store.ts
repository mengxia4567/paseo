import { useSyncExternalStore } from "react";

export interface HostRoomsUiState {
  selectedRoomId: string | null;
  query: string;
  compactDetail: boolean;
  drafts: Record<string, string>;
}

export interface RoomsUiState {
  selectedHostId: string | null;
  hosts: Record<string, HostRoomsUiState>;
}

export const EMPTY_HOST_ROOMS_UI: HostRoomsUiState = {
  selectedRoomId: null,
  query: "",
  compactDetail: false,
  drafts: {},
};

let state: RoomsUiState = {
  selectedHostId: null,
  hosts: {},
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function update(updater: (current: RoomsUiState) => RoomsUiState | null): void {
  const next = updater(state);
  if (!next || next === state) return;
  state = next;
  emit();
}

function hostState(current: RoomsUiState, serverId: string): HostRoomsUiState {
  return current.hosts[serverId] ?? EMPTY_HOST_ROOMS_UI;
}

function patchHost(serverId: string, patch: (host: HostRoomsUiState) => HostRoomsUiState): void {
  update((current) => {
    const host = hostState(current, serverId);
    const nextHost = patch(host);
    if (nextHost === host) return null;
    return {
      ...current,
      hosts: {
        ...current.hosts,
        [serverId]: nextHost,
      },
    };
  });
}

export function getRoomsUiState(): RoomsUiState {
  return state;
}

export function getHostRoomsUiState(serverId: string): HostRoomsUiState {
  return state.hosts[serverId] ?? EMPTY_HOST_ROOMS_UI;
}

export function subscribeRoomsUi(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRoomsUiState(): RoomsUiState {
  return useSyncExternalStore(subscribeRoomsUi, getRoomsUiState, getRoomsUiState);
}

export function setSelectedRoomHost(serverId: string | null): void {
  update((current) =>
    current.selectedHostId === serverId ? null : { ...current, selectedHostId: serverId },
  );
}

export function setHostRoomQuery(serverId: string, query: string): void {
  patchHost(serverId, (host) => (host.query === query ? host : { ...host, query }));
}

export function setHostRoomSelection(
  serverId: string,
  roomId: string | null,
  options?: { compactDetail?: boolean },
): void {
  patchHost(serverId, (host) => {
    const compactDetail = roomId ? (options?.compactDetail ?? host.compactDetail) : false;
    if (host.selectedRoomId === roomId && host.compactDetail === compactDetail) return host;
    return { ...host, selectedRoomId: roomId, compactDetail };
  });
}

export function setHostCompactDetail(serverId: string, compactDetail: boolean): void {
  patchHost(serverId, (host) =>
    host.compactDetail === compactDetail ? host : { ...host, compactDetail },
  );
}

export function setRoomDraft(serverId: string, roomId: string, draft: string): void {
  patchHost(serverId, (host) => {
    if ((host.drafts[roomId] ?? "") === draft) return host;
    if (draft.length === 0) {
      if (!(roomId in host.drafts)) return host;
      const drafts = { ...host.drafts };
      delete drafts[roomId];
      return { ...host, drafts };
    }
    return { ...host, drafts: { ...host.drafts, [roomId]: draft } };
  });
}

export function clearRoomDraft(serverId: string, roomId: string): void {
  setRoomDraft(serverId, roomId, "");
}

export function removeRoomFromUi(serverId: string, roomId: string): void {
  patchHost(serverId, (host) => {
    const hasDraft = roomId in host.drafts;
    const selected = host.selectedRoomId === roomId;
    if (!hasDraft && !selected) return host;
    const drafts = { ...host.drafts };
    delete drafts[roomId];
    return {
      ...host,
      drafts,
      ...(selected ? { selectedRoomId: null, compactDetail: false } : {}),
    };
  });
}

export function resetRoomsUiState(): void {
  state = { selectedHostId: null, hosts: {} };
  emit();
}
