/**
 * Provider row derivation for the Providers surface (OM-42).
 *
 * Kept out of ProvidersSection.tsx: the file exports a component, and the
 * react-refresh lint rule forbids sharing functions from it (the same
 * reason the project tree's legend derivation lives in
 * providerLegendUtils.ts).
 */

export type ProviderStatus = "detected" | "no-sessions" | "not-detected";

/**
 * The rows the list shows. With "Only detected" on, providers the
 * detection never found are hidden entirely; the summary line above the
 * list always counts the full detection result either way. Filtering is a
 * view over the rows — enable state and the last-enabled guard are computed
 * from the unfiltered data, so a hidden provider's state cannot change
 * from the filtered view.
 */
export function visibleProviderRows<T extends { status: ProviderStatus }>(
  rows: readonly T[],
  onlyDetected: boolean
): T[] {
  return onlyDetected
    ? rows.filter((row) => row.status !== "not-detected")
    : [...rows];
}
