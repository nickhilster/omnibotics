/**
 * Provider legend derivation (OM-24): grouping/counting the projects in the
 * tree per provider, in canonical order, with disabled providers excluded.
 */
import { describe, expect, it } from "vitest";
import type { ClaudeProject } from "../../../../types";
import { buildProviderLegend } from "../providerLegendUtils";

function createProject(
  name: string,
  provider: string | undefined,
  sessionCount: number
): ClaudeProject {
  return {
    name,
    path: `/work/${name}`,
    actual_path: `/work/${name}`,
    session_count: sessionCount,
    message_count: 1,
    last_modified: "2026-02-21T00:00:00Z",
    // Raw strings on purpose: unrecognized providers must bucket as unknown.
    provider: provider as ClaudeProject["provider"],
  };
}

describe("buildProviderLegend", () => {
  it("counts projects and sessions per provider, in canonical provider order", () => {
    const entries = buildProviderLegend([
      createProject("codex-a", "codex", 3),
      createProject("claude-a", "claude", 2),
      createProject("codex-b", "codex", 5),
      createProject("aider-a", "aider", 1),
    ]);

    expect(entries).toEqual([
      { provider: "aider", projectCount: 1, sessionCount: 1 },
      { provider: "claude", projectCount: 1, sessionCount: 2 },
      { provider: "codex", projectCount: 2, sessionCount: 8 },
    ]);
  });

  it("only lists providers actually present", () => {
    const entries = buildProviderLegend([createProject("only", "gemini", 4)]);
    expect(entries.map((entry) => entry.provider)).toEqual(["gemini"]);
  });

  it("excludes providers disabled in Settings (OM-2), even when present", () => {
    const entries = buildProviderLegend(
      [createProject("codex-a", "codex", 3), createProject("claude-a", "claude", 2)],
      ["codex"]
    );
    expect(entries.map((entry) => entry.provider)).toEqual(["claude"]);
  });

  it("buckets missing providers as Claude and unrecognized ones as unknown, last", () => {
    const entries = buildProviderLegend([
      createProject("mystery", "some-future-tool", 7),
      createProject("legacy", undefined, 1),
    ]);
    expect(entries).toEqual([
      { provider: "claude", projectCount: 1, sessionCount: 1 },
      { provider: "unknown", projectCount: 1, sessionCount: 7 },
    ]);
  });

  it("returns an empty legend for an empty tree", () => {
    expect(buildProviderLegend([])).toEqual([]);
  });
});
