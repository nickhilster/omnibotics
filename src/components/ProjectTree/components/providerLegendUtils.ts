// src/components/ProjectTree/components/providerLegendUtils.ts
import type { ClaudeProject, ProviderId } from "../../../types";
import { PROVIDER_IDS } from "../../../utils/providers";
import {
  getProjectProviderBucket,
  type ProviderGroupKey,
} from "../../../utils/worktreeUtils";

/** One legend row: a provider present in the tree and what it accounts for. */
export interface ProviderLegendEntry {
  provider: ProviderGroupKey;
  projectCount: number;
  sessionCount: number;
}

/**
 * The sidebar provider legend's data (OM-24): every provider that actually
 * appears in the given projects, with its project and session counts, in
 * canonical provider order (unknown last). Providers switched off in
 * Settings → Providers (OM-2) are excluded even if handed in, so the legend
 * never explains a mark the tree cannot show.
 */
export function buildProviderLegend(
  projects: ClaudeProject[],
  disabledProviderIds: readonly ProviderId[] = []
): ProviderLegendEntry[] {
  const disabled = new Set<ProviderId>(disabledProviderIds);
  const byProvider = new Map<ProviderGroupKey, ProviderLegendEntry>();

  for (const project of projects) {
    const bucket = getProjectProviderBucket(project);
    if (bucket !== "unknown" && disabled.has(bucket)) {
      continue;
    }
    const entry = byProvider.get(bucket) ?? {
      provider: bucket,
      projectCount: 0,
      sessionCount: 0,
    };
    entry.projectCount += 1;
    entry.sessionCount += project.session_count ?? 0;
    byProvider.set(bucket, entry);
  }

  const order: ProviderGroupKey[] = [...PROVIDER_IDS, "unknown"];
  return order
    .filter((provider) => byProvider.has(provider))
    .map((provider) => byProvider.get(provider)!);
}
