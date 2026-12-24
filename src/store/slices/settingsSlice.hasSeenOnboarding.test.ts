/**
 * First-run onboarding flag (OM-50): tri-state in the settings slice —
 * null until the persisted value loads (so the first-run check never
 * fires early), the setter persists through saveSetting, and a value
 * saved by another window applies in memory only.
 */
import { describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { StateCreator } from "zustand";
import { createSettingsSlice, type SettingsSlice } from "./settingsSlice";
import type { FullAppStore } from "./types";

const { saveSetting } = vi.hoisted(() => ({
  saveSetting: vi.fn(async () => {}),
}));
vi.mock("@/services/settingsSync", () => ({ saveSetting }));
vi.mock("@/services/storage", () => ({
  storageAdapter: { load: vi.fn(async () => ({ get: async () => null })) },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

type Creator = StateCreator<FullAppStore, [], [], SettingsSlice>;

const makeStore = () =>
  create<SettingsSlice>()((set, get, api) =>
    createSettingsSlice(
      set as unknown as Parameters<Creator>[0],
      get as unknown as Parameters<Creator>[1],
      api as unknown as Parameters<Creator>[2]
    )
  );

describe("settingsSlice hasSeenOnboarding", () => {
  it("starts null (not loaded) and persists changes through saveSetting", async () => {
    saveSetting.mockClear();
    const store = makeStore();
    expect(store.getState().hasSeenOnboarding).toBeNull();
    await store.getState().setHasSeenOnboarding(true);
    expect(store.getState().hasSeenOnboarding).toBe(true);
    expect(saveSetting).toHaveBeenCalledWith("hasSeenOnboarding", true);
  });

  it("applies a value saved by another window without re-saving", () => {
    saveSetting.mockClear();
    const store = makeStore();
    store.getState().applySharedSetting("hasSeenOnboarding", true);
    expect(store.getState().hasSeenOnboarding).toBe(true);
    expect(saveSetting).not.toHaveBeenCalled();
  });
});
