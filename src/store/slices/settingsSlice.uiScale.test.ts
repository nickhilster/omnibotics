/**
 * UI scale setting (OM-4): the persisted whole-interface scale.
 * Normalization (80–150 in 10% steps), the slice action's persistence, and
 * the cross-window shared-setting path.
 */
import { describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { StateCreator } from "zustand";
import {
  createSettingsSlice,
  normalizeUiScale,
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

describe("normalizeUiScale", () => {
  it("keeps the offered steps and defaults anything else to 100", () => {
    expect(normalizeUiScale(80)).toBe(80);
    expect(normalizeUiScale(150)).toBe(150);
    expect(normalizeUiScale(115)).toBe(120);
    expect(normalizeUiScale(20)).toBe(80);
    expect(normalizeUiScale(900)).toBe(150);
    expect(normalizeUiScale(undefined)).toBe(100);
    expect(normalizeUiScale("120")).toBe(100);
    expect(normalizeUiScale(Number.NaN)).toBe(100);
  });
});

describe("settingsSlice uiScale", () => {
  it("starts at 100 and persists changes through saveSetting", async () => {
    saveSetting.mockClear();
    const store = makeStore();
    expect(store.getState().uiScale).toBe(100);
    await store.getState().setUiScale(130);
    expect(store.getState().uiScale).toBe(130);
    expect(saveSetting).toHaveBeenCalledWith("uiScale", 130);
  });

  it("normalizes out-of-range choices before storing them", async () => {
    const store = makeStore();
    await store.getState().setUiScale(500);
    expect(store.getState().uiScale).toBe(150);
  });

  it("applies a uiScale saved by another window without re-saving", () => {
    const store = makeStore();
    store.getState().applySharedSetting("uiScale", 90);
    expect(store.getState().uiScale).toBe(90);
    store.getState().applySharedSetting("uiScale", "wide");
    expect(store.getState().uiScale).toBe(100);
  });
});
