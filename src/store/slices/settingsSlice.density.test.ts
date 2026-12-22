/**
 * UI density setting (OM-23): compact (the shipped layout) or comfortable
 * (roomier, rounder). Normalization, the slice action's persistence, and
 * the cross-window shared-setting path — mirroring the uiScale tests.
 */
import { describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { StateCreator } from "zustand";
import {
  createSettingsSlice,
  normalizeUiDensity,
  type SettingsSlice,
} from "./settingsSlice";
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

describe("normalizeUiDensity", () => {
  it("keeps the two choices and defaults anything else to compact", () => {
    expect(normalizeUiDensity("comfortable")).toBe("comfortable");
    expect(normalizeUiDensity("compact")).toBe("compact");
    expect(normalizeUiDensity("roomy")).toBe("compact");
    expect(normalizeUiDensity(undefined)).toBe("compact");
    expect(normalizeUiDensity(null)).toBe("compact");
    expect(normalizeUiDensity(42)).toBe("compact");
  });
});

describe("settingsSlice density", () => {
  it("starts compact and persists changes through saveSetting", async () => {
    saveSetting.mockClear();
    const store = makeStore();
    expect(store.getState().density).toBe("compact");
    await store.getState().setDensity("comfortable");
    expect(store.getState().density).toBe("comfortable");
    expect(saveSetting).toHaveBeenCalledWith("density", "comfortable");
  });

  it("applies a density saved by another window without re-saving", () => {
    const store = makeStore();
    store.getState().applySharedSetting("density", "comfortable");
    expect(store.getState().density).toBe("comfortable");
    store.getState().applySharedSetting("density", "wide");
    expect(store.getState().density).toBe("compact");
  });
});
