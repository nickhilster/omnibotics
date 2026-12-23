/**
 * Seeded-launch eligibility and seed assembly (OM-37).
 *
 * Only providers with a verified new-session CLI form are eligible. The
 * seed is deliberately short and fixed-shape: it names the written brief
 * and tells the receiving agent to read it. The brief itself never travels
 * through a command line, and delivery never writes into the target
 * provider's session store — the target CLI creates its own session.
 */

import { buildSeedPrompt } from "./package";

export const SEEDED_LAUNCH_PROVIDER_IDS = ["claude", "codex"] as const;

export type SeededLaunchProviderId = (typeof SEEDED_LAUNCH_PROVIDER_IDS)[number];

export function supportsSeededLaunch(provider: string): provider is SeededLaunchProviderId {
  return (SEEDED_LAUNCH_PROVIDER_IDS as readonly string[]).includes(provider);
}

/**
 * Assemble the exact seed prompt the backend launch allowlist accepts.
 * This is a thin, intention-revealing wrapper around the package seed so
 * launch callers cannot accidentally send the full brief through argv.
 */
export function buildSeededLaunchPrompt(input: {
  sourceProvider: string;
  briefPath: string;
  cwd: string | null;
}): string {
  return buildSeedPrompt(input);
}
