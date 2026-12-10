import { describe, expect, it } from "vitest";
import {
  chatAppearanceInstallationId,
  isManagedChatExperiencePlugin,
  resolveChatAppearanceCards,
  shouldUseChatAppearance,
  type ChatAppearanceGateInput,
  type ChatAppearancePlugin,
  type ChatAppearancePreferenceRead,
} from "./use-chat-appearance";

const MANAGED_PLUGIN: ChatAppearancePlugin = {
  builtin: true,
  enabled: true,
  status: "running",
  path: "/opt/paseo/builtin-plugins/personal/chat-experience",
  installation: undefined,
  source: undefined,
};

const PENDING: ChatAppearancePreferenceRead = { status: "pending" };
const INVALID: ChatAppearancePreferenceRead = { status: "invalid" };
const MISSING: ChatAppearancePreferenceRead = {
  status: "ready",
  revision: "missing",
  cards: true,
};

function ready(cards: boolean, revision = "saved"): ChatAppearancePreferenceRead {
  return { status: "ready", revision, cards };
}

function gate(overrides: Partial<ChatAppearanceGateInput> = {}): ChatAppearanceGateInput {
  return {
    serverId: "host-a",
    plugin: MANAGED_PLUGIN,
    catalogReady: true,
    installed: true,
    approved: true,
    cards: true,
    ...overrides,
  };
}

describe("chatAppearanceInstallationId", () => {
  it("scopes the device preference to this host installation", () => {
    expect(chatAppearanceInstallationId("host-a")).toBe("host-a/chat-experience");
    expect(chatAppearanceInstallationId("host-a")).not.toBe(chatAppearanceInstallationId("host-b"));
  });
});

describe("isManagedChatExperiencePlugin", () => {
  it("accepts the bundled managed plugin, including Windows separators", () => {
    expect(isManagedChatExperiencePlugin(MANAGED_PLUGIN)).toBe(true);
    expect(
      isManagedChatExperiencePlugin({
        ...MANAGED_PLUGIN,
        path: "C:\\Paseo\\builtin-plugins\\personal\\chat-experience\\",
      }),
    ).toBe(true);
  });

  it("rejects a directory plugin that reuses the id", () => {
    expect(
      isManagedChatExperiencePlugin({
        builtin: false,
        enabled: true,
        status: "running",
        path: "/home/me/plugins/personal/chat-experience",
        installation: { identity: { kind: "directory", path: "/home/me" } },
      }),
    ).toBe(false);
    expect(
      isManagedChatExperiencePlugin({
        builtin: true,
        enabled: true,
        status: "running",
        path: "/home/me/plugins/personal/chat-experience",
        installation: { identity: { kind: "directory", path: "/home/me" } },
      }),
    ).toBe(false);
    expect(
      isManagedChatExperiencePlugin({
        builtin: true,
        enabled: true,
        status: "running",
        path: "/home/me/plugins/personal/chat-experience",
        source: "directory",
      }),
    ).toBe(false);
  });

  it("rejects disabled, failed, missing and lookalike paths", () => {
    expect(isManagedChatExperiencePlugin({ ...MANAGED_PLUGIN, enabled: false })).toBe(false);
    expect(isManagedChatExperiencePlugin({ ...MANAGED_PLUGIN, status: "failed" })).toBe(false);
    expect(isManagedChatExperiencePlugin({ ...MANAGED_PLUGIN, status: "disabled" })).toBe(false);
    expect(isManagedChatExperiencePlugin(null)).toBe(false);
    expect(
      isManagedChatExperiencePlugin({
        ...MANAGED_PLUGIN,
        path: "/opt/paseo/builtin-plugins/personal/chat-experience-copy",
      }),
    ).toBe(false);
  });
});

describe("resolveChatAppearanceCards", () => {
  it("prefers this host's own value over the old shared preference", () => {
    expect(resolveChatAppearanceCards(ready(false), ready(true))).toBe(false);
    expect(resolveChatAppearanceCards(ready(true), ready(false))).toBe(true);
  });

  it("falls back to the old shared preference on first use of a host", () => {
    expect(resolveChatAppearanceCards(MISSING, ready(false))).toBe(false);
    expect(resolveChatAppearanceCards(MISSING, ready(true))).toBe(true);
    expect(resolveChatAppearanceCards(MISSING, MISSING)).toBe(true);
  });

  it("stays unresolved while either read is pending", () => {
    expect(resolveChatAppearanceCards(PENDING, ready(false))).toBeUndefined();
    expect(resolveChatAppearanceCards(MISSING, PENDING)).toBeUndefined();
  });

  it("fails closed when a stored value cannot be read", () => {
    expect(resolveChatAppearanceCards(INVALID, ready(true))).toBe(false);
    expect(resolveChatAppearanceCards(MISSING, INVALID)).toBe(false);
  });
});

describe("shouldUseChatAppearance", () => {
  it("turns on only after the gate and the device preference resolve on", () => {
    expect(shouldUseChatAppearance(gate())).toBe(true);
  });

  it("does not turn on while the device preference is unresolved", () => {
    expect(shouldUseChatAppearance(gate({ cards: undefined }))).toBe(false);
  });

  it("respects an explicit false from either the host or the old preference", () => {
    expect(shouldUseChatAppearance(gate({ cards: false }))).toBe(false);
  });

  it("stays off without a host", () => {
    expect(shouldUseChatAppearance(gate({ serverId: null }))).toBe(false);
    expect(shouldUseChatAppearance(gate({ serverId: "   " }))).toBe(false);
  });

  it("waits for the host's current catalog", () => {
    expect(shouldUseChatAppearance(gate({ catalogReady: false }))).toBe(false);
  });

  it("requires the managed builtin to be enabled and running", () => {
    expect(shouldUseChatAppearance(gate({ plugin: null }))).toBe(false);
    expect(shouldUseChatAppearance(gate({ plugin: { ...MANAGED_PLUGIN, enabled: false } }))).toBe(
      false,
    );
    expect(shouldUseChatAppearance(gate({ plugin: { ...MANAGED_PLUGIN, status: "failed" } }))).toBe(
      false,
    );
    expect(
      shouldUseChatAppearance(
        gate({
          plugin: {
            builtin: false,
            enabled: true,
            status: "running",
            path: "/home/me/plugins/personal/chat-experience",
          },
        }),
      ),
    ).toBe(false);
  });

  it("requires the loaded client bundle to be approved", () => {
    expect(shouldUseChatAppearance(gate({ installed: false }))).toBe(false);
    expect(shouldUseChatAppearance(gate({ approved: false }))).toBe(false);
  });
});
