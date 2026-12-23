import { describe, it, expect } from "vitest";
import type { ClaudeMessage } from "@/types";
import { buildHandoffPackage, HANDOFF_SCHEMA_VERSION, type HandoffGitState } from "./package";

function makeMessage(overrides: Partial<ClaudeMessage> & { type: ClaudeMessage["type"] }): ClaudeMessage {
  return {
    uuid: "test-uuid",
    sessionId: "test-session",
    timestamp: "2026-12-23T10:30:15.000Z",
    content: "",
    ...overrides,
  } as ClaudeMessage;
}

const GIT: HandoffGitState = {
  available: true,
  repo_root: "/repo",
  branch: "feat/human-layer",
  worktree_path: null,
  is_worktree: false,
  head_commit: "b58fc59f1234",
  head_subject: "Phase C landed",
  status_porcelain: " M src/a.ts",
  changed_entries: 1,
};

function fixtureMessages(): ClaudeMessage[] {
  return [
    makeMessage({ type: "user", content: "Build the handoff MVP please" }),
    makeMessage({
      type: "assistant",
      content: [
        { type: "text", text: "Starting with the package builder." },
        {
          type: "tool_use",
          name: "TodoWrite",
          input: {
            todos: [
              { content: "Write package builder", status: "completed" },
              { content: "Wire the dialog", status: "in_progress" },
              { content: "Run the tests", status: "pending" },
            ],
          },
        },
        { type: "tool_use", name: "Write", input: { file_path: "/repo/src/a.ts", content: "x" } },
      ] as never,
    }),
    makeMessage({ type: "user", content: "Now wire the dialog" }),
    makeMessage({
      type: "assistant",
      content: [
        { type: "tool_use", name: "Edit", input: { file_path: "/repo/src/b.ts" } },
        { type: "tool_use", name: "Edit", input: { file_path: "/repo/src/a.ts" } },
        { type: "text", text: "Dialog wired; tests next." },
      ] as never,
    }),
  ];
}

function build() {
  return buildHandoffPackage({
    source: {
      provider: "claude",
      sessionId: "sess-123",
      title: "Handoff MVP work",
      filePath: "/home/u/.claude/projects/-repo/sess-123.jsonl",
    },
    targetProvider: "codex",
    cwd: "/repo",
    git: GIT,
    messages: fixtureMessages(),
    generatedAt: new Date("2026-12-23T15:00:00.000Z"),
    forkVersion: "2.2.6",
    resumeCommand: "claude --resume sess-123",
  });
}

describe("handoff package assembly (OM-36)", () => {
  it("brief carries the seed instruction at the top", () => {
    const pkg = build();
    expect(pkg.brief.startsWith("You are continuing work handed off from claude.")).toBe(true);
    expect(pkg.brief).toContain("verify before acting");
  });

  it("brief contains the provenance header", () => {
    const pkg = build();
    expect(pkg.brief).toContain("## Provenance");
    expect(pkg.brief).toContain("Source provider: claude");
    expect(pkg.brief).toContain("sess-123");
    expect(pkg.brief).toContain("/home/u/.claude/projects/-repo/sess-123.jsonl");
    expect(pkg.brief).toContain("2026-12-23T15:00:00.000Z");
    expect(pkg.brief).toContain("2.2.6");
    expect(pkg.brief).toContain("Target provider: codex");
  });

  it("brief assembles goal & state from first/last user messages + title", () => {
    const pkg = build();
    expect(pkg.brief).toContain("## Goal & current state");
    expect(pkg.brief).toContain("Build the handoff MVP please");
    expect(pkg.brief).toContain("Now wire the dialog");
  });

  it("brief contains cwd and git state", () => {
    const pkg = build();
    expect(pkg.brief).toContain("Working directory: /repo");
    expect(pkg.brief).toContain("Repo root: /repo");
    expect(pkg.brief).toContain("Branch: feat/human-layer");
    expect(pkg.brief).toContain("b58fc59f1234");
    expect(pkg.brief).toContain(" M src/a.ts");
  });

  it("brief lists files touched, most-recent last", () => {
    const pkg = build();
    const section = pkg.brief.split("## Files touched")[1].split("## Pending")[0];
    expect(section.indexOf("/repo/src/b.ts")).toBeLessThan(section.indexOf("/repo/src/a.ts"));
    expect(pkg.stats.filesTouchedCount).toBe(2);
  });

  it("brief carries pending task state: last instruction, unfinished todos, final assistant verbatim", () => {
    const pkg = build();
    expect(pkg.brief).toContain("Last user instruction: Now wire the dialog");
    expect(pkg.brief).toContain("- [ ] Wire the dialog");
    expect(pkg.brief).toContain("- [ ] Run the tests");
    expect(pkg.brief).not.toContain("- [ ] Write package builder");
    expect(pkg.brief).toContain("Dialog wired; tests next.");
  });

  it("brief points at the transcript and the resume command", () => {
    const pkg = build();
    expect(pkg.brief).toContain("transcript.md");
    expect(pkg.brief).toContain("claude --resume sess-123");
  });

  it("transcript is the Markdown exporter output", () => {
    const pkg = build();
    expect(pkg.transcript).toContain("# Session: Handoff MVP work");
    expect(pkg.transcript).toContain("Build the handoff MVP please");
    expect(pkg.stats.transcriptChars).toBe(pkg.transcript.length);
  });

  it("dir name follows <date>-<source>-to-<target>-<slug>", () => {
    expect(build().dirName).toBe("2026-12-23-claude-to-codex-handoff-mvp-work");
  });

  it("degrades gracefully without git", () => {
    const pkg = buildHandoffPackage({
      source: { provider: "codex", sessionId: "s1", title: "T", filePath: "/x/s1.jsonl" },
      targetProvider: "claude",
      cwd: "/nowhere",
      git: null,
      messages: fixtureMessages(),
      generatedAt: new Date("2026-12-23T15:00:00.000Z"),
      forkVersion: "2.2.6",
      resumeCommand: null,
    });
    expect(pkg.brief).toContain("not a git repo / unavailable");
    expect(pkg.brief).toContain("no resume command is available");
  });

  it("redacts secrets from brief and transcript and counts them", () => {
    const pkg = buildHandoffPackage({
      source: { provider: "claude", sessionId: "s2", title: "Secrets", filePath: "/x/s2.jsonl" },
      targetProvider: "codex",
      cwd: "/repo",
      git: null,
      messages: [
        makeMessage({ type: "user", content: "use AKIAIOSFODNN7EXAMPLE for this" }),
        makeMessage({ type: "assistant", content: "Done, stored it." }),
      ],
      generatedAt: new Date("2026-12-23T15:00:00.000Z"),
      forkVersion: "2.2.6",
      resumeCommand: null,
    });
    expect(pkg.brief).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(pkg.transcript).not.toContain("AKIAIOSFODNN7EXAMPLE");
    // Once in the brief (first/last user + last instruction share the text
    // only once each occurrence counts) and once in the transcript at least.
    expect(pkg.stats.redactionCount).toBeGreaterThanOrEqual(2);
    expect(pkg.manifest.redactionCount).toBe(pkg.stats.redactionCount);
  });
});

describe("handoff.json manifest schema (OM-36)", () => {
  it("has the required fields, typed, with the schema version", () => {
    const pkg = build();
    const m = pkg.manifest;
    expect(m.schemaVersion).toBe(HANDOFF_SCHEMA_VERSION);
    expect(typeof m.schemaVersion).toBe("number");
    expect(m.kind).toBe("single");
    expect(typeof m.generatedAt).toBe("string");
    expect(m.source).toEqual({
      provider: "claude",
      sessionId: "sess-123",
      title: "Handoff MVP work",
      filePath: "/home/u/.claude/projects/-repo/sess-123.jsonl",
    });
    expect(m.target).toEqual({ provider: "codex", sameProvider: false });
    expect(m.cwd).toBe("/repo");
    expect(m.git?.branch).toBe("feat/human-layer");
    expect(m.filesTouched).toEqual(["/repo/src/b.ts", "/repo/src/a.ts"]);
    expect(m.pending.lastUserInstruction).toBe("Now wire the dialog");
    expect(m.pending.unfinishedTodos).toEqual(["Wire the dialog", "Run the tests"]);
    expect(m.pending.finalAssistantMessage).toContain("Dialog wired; tests next.");
    expect(m.resumeCommand).toBe("claude --resume sess-123");
    expect(typeof m.redactionCount).toBe("number");
    expect(m.files).toEqual({ brief: "BRIEF.md", transcript: "transcript.md", manifest: "handoff.json" });
    // And it round-trips as JSON.
    expect(JSON.parse(pkg.manifestJson)).toEqual(m);
  });

  it("marks same-provider handoffs as such", () => {
    const pkg = buildHandoffPackage({
      source: { provider: "claude", sessionId: "s", title: "T", filePath: "/x" },
      targetProvider: "claude",
      cwd: null,
      git: null,
      messages: fixtureMessages(),
      generatedAt: new Date("2026-12-23T15:00:00.000Z"),
      forkVersion: "2.2.6",
      resumeCommand: null,
    });
    expect(pkg.manifest.target.sameProvider).toBe(true);
    expect(pkg.brief).toContain("(same-provider handoff)");
  });
});
