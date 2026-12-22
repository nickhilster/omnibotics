import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { api } from "../services/api";
import {
  createProviderSlice,
  type ProviderSlice,
} from "../store/slices/providerSlice";

vi.mock("../services/api", () => ({
  api: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

const createTestStore = () =>
  create<ProviderSlice>()((set, get, store) =>
    createProviderSlice(
      set as unknown as Parameters<typeof createProviderSlice>[0],
      get as unknown as Parameters<typeof createProviderSlice>[1],
      store as unknown as Parameters<typeof createProviderSlice>[2],
    )
  );

describe("providerSlice", () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
  });

  it("preserves the last known providers when detection fails", async () => {
    const store = createTestStore();
    const previousProviders = [
      {
        id: "codex" as const,
        display_name: "Codex",
        base_path: "/root/.codex",
        is_available: true,
      },
    ];
    store.setState({
      providers: previousProviders,
      activeProviders: ["codex"],
    });
    vi.mocked(api).mockRejectedValue(new Error("detect failed"));

    await expect(store.getState().detectProviders()).resolves.toBe(false);

    expect(store.getState().providers).toEqual(previousProviders);
    expect(store.getState().activeProviders).toEqual(["codex"]);
    expect(store.getState().isDetectingProviders).toBe(false);
  });

  it("records that detection completed even when no provider was found", async () => {
    const store = createTestStore();
    expect(store.getState().hasDetectedProviders).toBe(false);
    vi.mocked(api).mockResolvedValue([]);

    await expect(store.getState().detectProviders()).resolves.toBe(true);

    expect(store.getState().providers).toEqual([]);
    expect(store.getState().hasDetectedProviders).toBe(true);
  });

  it("does not record completion when detection fails", async () => {
    const store = createTestStore();
    vi.mocked(api).mockRejectedValue(new Error("detect failed"));

    await store.getState().detectProviders();

    expect(store.getState().hasDetectedProviders).toBe(false);
  });

  describe("last-used provider (OM-21)", () => {
    const claudeInfo = {
      id: "claude" as const,
      display_name: "Claude Code",
      base_path: "/root/.claude",
      is_available: true,
    };
    const codexInfo = {
      id: "codex" as const,
      display_name: "Codex",
      base_path: "/root/.codex",
      is_available: true,
    };

    const stubLastUsed = (
      store: ReturnType<typeof createTestStore>,
      lastUsedProviderId: string
    ) => {
      store.setState({
        userMetadata: { settings: { lastUsedProviderId } },
      } as unknown as Partial<ProviderSlice>);
    };

    it("leads the detected active set with the last-used provider", async () => {
      const store = createTestStore();
      stubLastUsed(store, "codex");
      vi.mocked(api).mockResolvedValue([claudeInfo, codexInfo]);

      await expect(store.getState().detectProviders()).resolves.toBe(true);

      expect(store.getState().activeProviders).toEqual(["codex", "claude"]);
    });

    it("falls back to the last-used provider when detection finds nothing", async () => {
      const store = createTestStore();
      stubLastUsed(store, "codex");
      vi.mocked(api).mockResolvedValue([]);

      await expect(store.getState().detectProviders()).resolves.toBe(true);

      expect(store.getState().activeProviders).toEqual(["codex"]);
    });

    it("ignores a last-used provider that is no longer detected", async () => {
      const store = createTestStore();
      stubLastUsed(store, "codex");
      vi.mocked(api).mockResolvedValue([claudeInfo]);

      await expect(store.getState().detectProviders()).resolves.toBe(true);

      expect(store.getState().activeProviders).toEqual(["claude"]);
    });
  });

  describe("disabled providers (OM-2)", () => {
    const claudeInfo = {
      id: "claude" as const,
      display_name: "Claude Code",
      base_path: "/root/.claude",
      is_available: true,
    };
    const codexInfo = {
      id: "codex" as const,
      display_name: "Codex",
      base_path: "/root/.codex",
      is_available: true,
    };

    /** Stubs the metadata slice surface setProviderEnabled relies on. */
    const stubSettings = (
      store: ReturnType<typeof createTestStore>,
      disabledProviderIds: string[]
    ) => {
      const updateUserSettings = vi.fn(
        async (update: { disabledProviderIds?: string[] }) => {
          const current = (
            store.getState() as unknown as {
              userMetadata: { settings: Record<string, unknown> };
            }
          ).userMetadata;
          store.setState({
            userMetadata: {
              settings: { ...current.settings, ...update },
            },
          } as unknown as Partial<ProviderSlice>);
        }
      );
      store.setState({
        userMetadata: { settings: { disabledProviderIds } },
        updateUserSettings,
      } as unknown as Partial<ProviderSlice>);
      return updateUserSettings;
    };

    it("keeps disabled providers out of the active set on detection", async () => {
      const store = createTestStore();
      stubSettings(store, ["codex"]);
      vi.mocked(api).mockResolvedValue([claudeInfo, codexInfo]);

      await expect(store.getState().detectProviders()).resolves.toBe(true);

      expect(store.getState().activeProviders).toEqual(["claude"]);
    });

    it("persists a disable and removes the provider from the active set", async () => {
      const store = createTestStore();
      const updateUserSettings = stubSettings(store, []);
      store.setState({
        providers: [claudeInfo, codexInfo],
        activeProviders: ["claude", "codex"],
      });

      await store.getState().setProviderEnabled("codex", false);

      expect(updateUserSettings).toHaveBeenCalledWith({
        disabledProviderIds: ["codex"],
      });
      expect(store.getState().activeProviders).toEqual(["claude"]);
    });

    it("refuses to disable the last enabled detected provider", async () => {
      const store = createTestStore();
      const updateUserSettings = stubSettings(store, []);
      store.setState({
        providers: [claudeInfo],
        activeProviders: ["claude"],
      });

      await store.getState().setProviderEnabled("claude", false);

      expect(updateUserSettings).not.toHaveBeenCalled();
      expect(store.getState().activeProviders).toEqual(["claude"]);
    });

    it("re-enabling clears the persisted disable and restores the provider", async () => {
      const store = createTestStore();
      const updateUserSettings = stubSettings(store, ["codex"]);
      store.setState({
        providers: [claudeInfo, codexInfo],
        activeProviders: ["claude"],
      });

      await store.getState().setProviderEnabled("codex", true);

      expect(updateUserSettings).toHaveBeenCalledWith({
        disabledProviderIds: [],
      });
      expect(store.getState().activeProviders).toEqual(["claude", "codex"]);
    });
  });
});
