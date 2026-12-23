/**
 * Providers "Only detected" filter (OM-42): a persisted view preference in
 * the settings slice, mirroring the density tests — default off, the setter
 * persists through saveSetting, and a value saved by another window applies
 * in memory only. It is a boolean: anything that is not exactly `true`
 * loads as off.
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
      api as unknown as Parameters<Creator>[2],
    ),
  );

describe("settingsSlice providersOnlyDetected", () => {
  it("starts off and persists changes through saveSetting", async () => {
    saveSetting.mockClear();
    const store = makeStore();
    expect(store.getState().providersOnlyDetected).toBe(false);
    await store.getState().setProvidersOnlyDetected(true);
    expect(store.getState().providersOnlyDetected).toBe(true);
    expect(saveSetting).toHaveBeenCalledWith("providersOnlyDetected", true);
    await store.getState().setProvidersOnlyDetected(false);
    expect(store.getState().providersOnlyDetected).toBe(false);
    expect(saveSetting).toHaveBeenCalledWith("providersOnlyDetected", false);
  });

  it("applies a value saved by another window without re-saving", () => {
    saveSetting.mockClear();
    const store = makeStore();
    store.getState().applySharedSetting("providersOnlyDetected", true);
    expect(store.getState().providersOnlyDetected).toBe(true);
    store.getState().applySharedSetting("providersOnlyDetected", "yes");
    expect(store.getState().providersOnlyDetected).toBe(false);
    expect(saveSetting).not.toHaveBeenCalled();
  });
});
