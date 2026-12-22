/**
 * Provider Slice
 *
 * Manages multi-provider detection and filtering state.
 */

import { api } from "@/services/api";
import { toast } from "sonner";
import type { ProviderId, ProviderInfo } from "../../types";
import i18n from "../../i18n";
import type { StateCreator } from "zustand";
import type { FullAppStore } from "./types";
import {
  DEFAULT_PROVIDER_ID,
  getFallbackProviderId,
  normalizeProviderIds,
  orderWithLastUsedFirst,
} from "../../utils/providers";

// ============================================================================
// State Interface
// ============================================================================

export interface ProviderSliceState {
  providers: ProviderInfo[];
  activeProviders: ProviderId[];
  isDetectingProviders: boolean;
  /** A detection completed this run, even one that found no provider. */
  hasDetectedProviders: boolean;
}

export interface ProviderSliceActions {
  /** Returns true when detection completed and false when the previous state was preserved. */
  detectProviders: () => Promise<boolean>;
  toggleProvider: (id: ProviderId) => void;
  setActiveProviders: (ids: ProviderId[]) => void;
  /**
   * Enable or disable a provider from the Providers settings surface
   * (OM-2). The choice persists in user settings (`disabledProviderIds`);
   * a disabled provider leaves `activeProviders` and stays out of it when
   * detection runs again.
   */
  setProviderEnabled: (id: ProviderId, enabled: boolean) => Promise<void>;
}

export type ProviderSlice = ProviderSliceState & ProviderSliceActions;

// ============================================================================
// Initial State
// ============================================================================

const initialProviderState: ProviderSliceState = {
  providers: [],
  activeProviders: [DEFAULT_PROVIDER_ID],
  isDetectingProviders: false,
  hasDetectedProviders: false,
};

// ============================================================================
// Slice Creator
// ============================================================================

export const createProviderSlice: StateCreator<
  FullAppStore,
  [],
  [],
  ProviderSlice
> = (set, get) => ({
  ...initialProviderState,

  detectProviders: async () => {
    set({ isDetectingProviders: true });
    try {
      const providers = await api<ProviderInfo[]>("detect_providers");
      const disabledProviderIds = new Set(
        normalizeProviderIds(
          get().userMetadata?.settings?.disabledProviderIds ?? []
        )
      );
      const detectedActive = providers
        .filter((p) => p.is_available && !disabledProviderIds.has(p.id as ProviderId))
        .map((p) => p.id as ProviderId);
      // The last-used provider leads the active set, and is the fallback
      // when detection finds nothing enabled — Claude is no longer the
      // product's centre by default (OM-21).
      const lastUsedProviderId = get().userMetadata?.settings?.lastUsedProviderId;
      const activeProviders = orderWithLastUsedFirst(detectedActive, lastUsedProviderId);
      set({
        providers,
        hasDetectedProviders: true,
        activeProviders: activeProviders.length > 0
          ? activeProviders
          : [getFallbackProviderId(lastUsedProviderId)],
      });
      return true;
    } catch (error) {
      console.error("Failed to detect providers:", error);
      toast.error(i18n.t("common.provider.detectError"));
      // Keep the last known state. The caller may still have persisted
      // provider IDs that must not be replaced with an empty result after a
      // transient detection failure.
      return false;
    } finally {
      set({ isDetectingProviders: false });
    }
  },

  toggleProvider: (id: ProviderId) => {
    set((state) => {
      const current = state.activeProviders;
      const next = current.includes(id)
        ? current.filter((p) => p !== id)
        : [...current, id];
      // Ensure at least one provider is active
      return { activeProviders: next.length > 0 ? next : current };
    });
  },

  setActiveProviders: (ids: ProviderId[]) => {
    set({ activeProviders: ids });
  },

  setProviderEnabled: async (id: ProviderId, enabled: boolean) => {
    const disabledProviderIds = normalizeProviderIds(
      get().userMetadata?.settings?.disabledProviderIds ?? []
    );
    const isDisabled = disabledProviderIds.includes(id);
    if (enabled === !isDisabled) {
      return;
    }

    if (!enabled) {
      // Keep at least one detected provider enabled: with every provider
      // off, browsing has nothing to show and the filter invariant
      // (activeProviders is never empty) cannot hold.
      const availableIds = get()
        .providers.filter((p) => p.is_available)
        .map((p) => p.id as ProviderId);
      const remainingEnabled = availableIds.filter(
        (providerId) => providerId !== id && !disabledProviderIds.includes(providerId)
      );
      if (availableIds.length > 0 && remainingEnabled.length === 0) {
        toast.error(i18n.t("common.provider.lastEnabledError"));
        return;
      }
    }

    const nextDisabled = enabled
      ? disabledProviderIds.filter((providerId) => providerId !== id)
      : normalizeProviderIds([...disabledProviderIds, id]);
    await get().updateUserSettings({ disabledProviderIds: nextDisabled });

    set((state) => {
      if (!enabled) {
        return {
          activeProviders: state.activeProviders.filter((p) => p !== id),
        };
      }
      const detected = state.providers.find((p) => p.id === id);
      if (!detected?.is_available || state.activeProviders.includes(id)) {
        return state;
      }
      return { activeProviders: [...state.activeProviders, id] };
    });
  },
});
