import { describe, expect, it } from "vitest";
import { buildSeededLaunchPrompt, supportsSeededLaunch } from "./launch";

describe("handoff seeded launch (OM-37)", () => {
  it("offers seeded launch only for providers with a verified CLI form", () => {
    expect(supportsSeededLaunch("claude")).toBe(true);
    expect(supportsSeededLaunch("codex")).toBe(true);

    for (const provider of ["copilot", "forgecode", "kimi", "vibe", "cursor", "unknown"]) {
      expect(supportsSeededLaunch(provider), provider).toBe(false);
    }
  });

  it("assembles a short fixed-shape seed naming the brief, not the brief itself", () => {
    const seed = buildSeededLaunchPrompt({
      sourceProvider: "claude",
      briefPath: "/tmp/Omnilogue Handoffs/pkg/BRIEF.md",
      cwd: "/repo",
    });

    expect(seed).toBe(
      "You are continuing work handed off from claude. " +
        "Read the brief at /tmp/Omnilogue Handoffs/pkg/BRIEF.md first, then the transcript.md next to it if needed. " +
        "The working directory is /repo. Verify the git state before acting.",
    );
    expect(seed.length).toBeLessThan(500);
    expect(seed).not.toContain("## Goal & current state");
  });

  it("omits the working-directory sentence when the cwd is unknown", () => {
    const seed = buildSeededLaunchPrompt({
      sourceProvider: "codex",
      briefPath: "C:\\Users\\me\\Documents\\Omnilogue Handoffs\\pkg\\BRIEF.md",
      cwd: null,
    });

    expect(seed).toContain("handed off from codex");
    expect(seed).not.toContain("The working directory is");
    expect(seed.endsWith("Verify the git state before acting.")).toBe(true);
  });
});
