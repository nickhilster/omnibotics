/**
 * Handoff package assembly (OM-36, docs/handoff-spec.md §3).
 *
 * Pure and deterministic — no model calls anywhere. The brief is assembled
 * from the session title and the transcript structure (first/last user
 * messages, tool-use file paths, unfinished TodoWrite items, final
 * assistant message) via the existing read-only message model and the
 * existing Markdown exporter. Redaction (§3) runs over the brief, the
 * transcript copy, and the manifest before anything is written; the source
 * session file is never touched.
 */

import type { ClaudeMessage } from "@/types";
import { localDayKey } from "@/lib/format/localDay";
import { blocksToPlainText, extractBlocks, isExportable } from "@/services/export/contentExtractor";
import { exportToMarkdown } from "@/services/export/markdownExporter";
import { redactText } from "./redaction";

export const HANDOFF_SCHEMA_VERSION = 1;

export interface HandoffGitState {
  available: boolean;
  repo_root?: string | null;
  branch?: string | null;
  worktree_path?: string | null;
  is_worktree: boolean;
  head_commit?: string | null;
  head_subject?: string | null;
  status_porcelain: string;
  changed_entries: number;
}

export interface HandoffSourceInfo {
  provider: string;
  sessionId: string;
  title: string;
  filePath: string;
}

export interface HandoffManifest {
  schemaVersion: number;
  kind: "single";
  generatedAt: string;
  forkVersion: string;
  source: HandoffSourceInfo;
  target: { provider: string; sameProvider: boolean };
  cwd: string | null;
  git: HandoffGitState | null;
  filesTouched: string[];
  pending: {
    lastUserInstruction: string | null;
    unfinishedTodos: string[];
    finalAssistantMessage: string | null;
  };
  resumeCommand: string | null;
  /** Optional user-reviewed model digest (OM-38); redacted like all other package text. */
  digest: string | null;
  redactionCount: number;
  files: { brief: string; transcript: string; manifest: string };
}

export interface HandoffPackage {
  brief: string;
  transcript: string;
  manifest: HandoffManifest;
  manifestJson: string;
  stats: {
    filesTouchedCount: number;
    transcriptChars: number;
    redactionCount: number;
  };
  /** `<date>-<source>-to-<target>-<slug>` directory name for the package. */
  dirName: string;
}

export interface BuildHandoffInput {
  source: HandoffSourceInfo;
  targetProvider: string;
  cwd: string | null;
  git: HandoffGitState | null;
  messages: ClaudeMessage[];
  generatedAt: Date;
  forkVersion: string;
  resumeCommand: string | null;
  /** Opt-in model digest text (OM-38). Null/omitted keeps the package purely deterministic. */
  digest?: string | null;
  /**
   * Internal batch-builder switch: when false, the redaction count covers
   * only the brief + transcript, because a batch writes one top-level
   * manifest instead of this session's standalone manifest.
   */
  standaloneManifest?: boolean;
}

export interface BatchSessionEntry {
  path: string;
  source: HandoffSourceInfo;
  target: { provider: string; sameProvider: boolean };
  cwd: string | null;
  git: HandoffGitState | null;
  filesTouched: string[];
  pending: HandoffManifest["pending"];
  resumeCommand: string | null;
  digest: string | null;
  redactionCount: number;
  files: { brief: string; transcript: string };
}

export interface BatchHandoffManifest {
  schemaVersion: number;
  kind: "batch";
  generatedAt: string;
  forkVersion: string;
  target: { provider: string };
  sharedContext: { cwd: string | null; git: HandoffGitState | null } | null;
  redactionCount: number;
  files: { index: string; manifest: string };
  sessions: BatchSessionEntry[];
}

export interface BatchHandoffSessionPackage {
  /** Zero-padded subfolder name, e.g. `01-claude-handoff-mvp-work`. */
  dirName: string;
  /** Manifest `path` value, e.g. `sessions/01-claude-handoff-mvp-work`. */
  path: string;
  pkg: HandoffPackage;
  entry: BatchSessionEntry;
}

export interface BatchHandoffPackage {
  index: string;
  manifest: BatchHandoffManifest;
  manifestJson: string;
  sessions: BatchHandoffSessionPackage[];
  stats: {
    sessionCount: number;
    filesTouchedCount: number;
    transcriptChars: number;
    redactionCount: number;
  };
  /** `<date>-batch-<slug>` directory name for the batch package. */
  dirName: string;
}

export interface BuildBatchHandoffInput {
  sessions: Array<{
    source: HandoffSourceInfo;
    cwd: string | null;
    git: HandoffGitState | null;
    messages: ClaudeMessage[];
    resumeCommand: string | null;
    digest?: string | null;
  }>;
  targetProvider: string;
  generatedAt: Date;
  forkVersion: string;
}

function messageText(msg: ClaudeMessage): string {
  return blocksToPlainText(extractBlocks(msg.content)).trim();
}

function exportableMessages(messages: ClaudeMessage[]): ClaudeMessage[] {
  return messages.filter((m) => isExportable(m));
}

function userTexts(messages: ClaudeMessage[]): string[] {
  return exportableMessages(messages)
    .filter((m) => m.type === "user")
    .map(messageText)
    .filter((t) => t.length > 0);
}

function lastAssistantText(messages: ClaudeMessage[]): string | null {
  const assistants = exportableMessages(messages).filter((m) => m.type === "assistant");
  for (let i = assistants.length - 1; i >= 0; i--) {
    const msg = assistants[i];
    if (!msg) continue;
    const text = messageText(msg);
    if (text) return text;
  }
  return null;
}

const FILE_PATH_KEYS = ["file_path", "notebook_path", "path", "filePath"] as const;

/**
 * Files touched by tool calls, most-recent last: a file re-touched later
 * moves to the end. Extracted from tool_use inputs — the same data the
 * transcript parsers already surface for edit/tool blocks.
 */
export function extractFilesTouched(messages: ClaudeMessage[]): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const touch = (path: string) => {
    if (seen.has(path)) order.splice(order.indexOf(path), 1);
    seen.add(path);
    order.push(path);
  };
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    for (const item of msg.content) {
      if (item == null || typeof item !== "object" || !("type" in item)) continue;
      const raw = item as unknown as Record<string, unknown>;
      if (raw.type !== "tool_use" && raw.type !== "mcp_tool_use") continue;
      const input = raw.input;
      if (input == null || typeof input !== "object") continue;
      const record = input as Record<string, unknown>;
      for (const key of FILE_PATH_KEYS) {
        const value = record[key];
        if (typeof value === "string" && value.length > 0) touch(value);
      }
    }
  }
  return order;
}

/** Unfinished items from the most recent TodoWrite call, if any. */
export function extractUnfinishedTodos(messages: ClaudeMessage[]): string[] {
  let todos: string[] = [];
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    for (const item of msg.content) {
      if (item == null || typeof item !== "object" || !("type" in item)) continue;
      const raw = item as unknown as Record<string, unknown>;
      if (raw.type !== "tool_use" || raw.name !== "TodoWrite") continue;
      const input = raw.input as Record<string, unknown> | undefined;
      const list = input?.todos;
      if (!Array.isArray(list)) continue;
      todos = list
        .filter(
          (t): t is Record<string, unknown> =>
            t != null && typeof t === "object" && (t as Record<string, unknown>).status !== "completed",
        )
        .map((t) => (typeof t.content === "string" ? t.content : ""))
        .filter((t) => t.length > 0);
    }
  }
  return todos;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "session";
}

export function handoffDirName(generatedAt: Date, sourceProvider: string, targetProvider: string, title: string): string {
  const date = localDayKey(generatedAt, "UTC") ?? "1970-01-01";
  return `${date}-${sourceProvider}-to-${targetProvider}-${slugifyTitle(title)}`;
}

/** The seed instruction carried at the top of every brief (spec §3). */
export function seedInstruction(sourceProvider: string): string {
  return (
    `You are continuing work handed off from ${sourceProvider}. Read this brief, then ` +
    `the linked transcript if needed. The working directory and git state below were ` +
    `captured at handoff time — verify before acting.`
  );
}

/** Clipboard seed prompt (delivery mode 2): names the brief file path. */
export function buildSeedPrompt(input: { sourceProvider: string; briefPath: string; cwd: string | null }): string {
  const cwdLine = input.cwd ? ` The working directory is ${input.cwd}.` : "";
  return (
    `You are continuing work handed off from ${input.sourceProvider}. ` +
    `Read the brief at ${input.briefPath} first, then the transcript.md next to it if needed.` +
    `${cwdLine} Verify the git state before acting.`
  );
}

function digestSectionLines(digest: string): string[] {
  return [
    "## Model digest (optional, user-reviewed)",
    "",
    "Generated with the user's own configured model and reviewed in the handoff preview before delivery. Treat it as a summary, not as source evidence; the deterministic sections and transcript govern on any conflict.",
    "",
    digest.trim(),
    "",
  ];
}

/**
 * Insert a digest section into an already-assembled brief. Used by the
 * preview dialog when the user edits the deterministic brief separately:
 * the digest is redacted here before it joins the (already redacted) text.
 */
export function insertDigestIntoBrief(brief: string, digest: string | null | undefined): string {
  const trimmed = digest?.trim();
  if (!trimmed) return brief;
  const redacted = redactText(trimmed).text;
  const section = digestSectionLines(redacted).join("\n");
  const marker = "\n## Working directory & git state";
  const at = brief.indexOf(marker);
  if (at < 0) return `${brief.trimEnd()}\n\n${section}`;
  return `${brief.slice(0, at)}\n${section}${brief.slice(at + 1)}`;
}

function gitSection(git: HandoffGitState | null, cwd: string | null): string[] {
  const lines: string[] = [`- Working directory: ${cwd ?? "(unknown)"}`];
  if (!git || !git.available) {
    lines.push("- Git state: not a git repo / unavailable");
    return lines;
  }
  lines.push(`- Repo root: ${git.repo_root ?? "(unknown)"}`);
  lines.push(`- Branch: ${git.branch ?? "(detached / unknown)"}`);
  if (git.is_worktree) lines.push(`- Worktree: ${git.worktree_path ?? git.repo_root ?? ""}`);
  lines.push(
    `- HEAD: ${git.head_commit ? `${git.head_commit}${git.head_subject ? ` — ${git.head_subject}` : ""}` : "(no commits)"}`,
  );
  if (git.changed_entries === 0) {
    lines.push("- Working tree: clean");
  } else {
    lines.push(`- Working tree: ${git.changed_entries} changed entr${git.changed_entries === 1 ? "y" : "ies"} (git status --porcelain):`);
    lines.push("", "```", git.status_porcelain, "```");
  }
  return lines;
}

/** A short, evidence-labelled index into the deterministic sections below. */
function missionSummary(
  firstUser: string | null, lastUser: string | null, git: HandoffGitState | null,
  todos: string[], finalAssistant: string | null,
): string[] {
  const excerpt = (text: string | null) => {
    if (!text) return "(unknown)";
    // Redact before shortening so a truncated credential cannot evade redaction.
    const line = redactText(text).text.replace(/\s+/g, " ").trim();
    return line.length > 240 ? `${line.slice(0, 237)}…` : line;
  };
  return [
    "## Mission and readiness",
    "",
    `- Goal (first user message): ${excerpt(firstUser)}`,
    `- Latest direction (last user message): ${excerpt(lastUser)}`,
    `- Recorded state (last assistant message): ${excerpt(finalAssistant)}`,
    `- Git evidence: ${!git?.available ? "unknown" : git.changed_entries === 0 ? "working tree clean at capture" : `${git.changed_entries} changed ${git.changed_entries === 1 ? "entry" : "entries"} at capture`}`,
    `- Open questions / tasks: ${todos.length ? "see unfinished plan items below" : "unknown; no unfinished plan items recorded"}`,
    "- Validation evidence: not independently verified by this handoff. Check the transcript and run relevant checks.",
    "- Suggested next step: verify the current working tree and confirm the latest direction before continuing.",
    "",
  ];
}

export function buildHandoffPackage(input: BuildHandoffInput): HandoffPackage {
  const { source, targetProvider, cwd, git, messages, generatedAt, forkVersion, resumeCommand } = input;
  const digest = input.digest?.trim() ? input.digest.trim() : null;
  const generatedAtIso = generatedAt.toISOString();
  const users = userTexts(messages);
  const firstUser = users[0] ?? null;
  const lastUser = users.length > 0 ? (users[users.length - 1] ?? null) : null;
  const finalAssistant = lastAssistantText(messages);
  const filesTouched = extractFilesTouched(messages);
  const unfinishedTodos = extractUnfinishedTodos(messages);
  const sameProvider = source.provider === targetProvider;

  const briefLines: string[] = [
    seedInstruction(source.provider),
    "",
    `# Handoff brief — ${source.title}`,
    "",
    "## Provenance",
    "",
    `- Source provider: ${source.provider}`,
    `- Source session: ${source.sessionId} — ${source.title}`,
    `- Source session file: ${source.filePath}`,
    `- Generated at: ${generatedAtIso}`,
    `- Omnilogue (TeamBotics Fork) version: ${forkVersion}`,
    `- Target provider: ${targetProvider}${sameProvider ? " (same-provider handoff)" : ""}`,
    "",
    ...missionSummary(firstUser, lastUser, git, unfinishedTodos, finalAssistant),
    "## Goal & current state",
    "",
    `Session title: ${source.title}`,
    "",
    "First user message:",
    "",
    firstUser ?? "(none recorded)",
    "",
    "Most recent user message:",
    "",
    lastUser ?? "(none recorded)",
    "",
    ...(digest ? digestSectionLines(digest) : []),
    "## Working directory & git state",
    "",
    ...gitSection(git, cwd),
    "",
    "## Files touched (most recent last)",
    "",
    ...(filesTouched.length > 0 ? filesTouched.map((f) => `- ${f}`) : ["(none extracted from the transcript)"]),
    "",
    "## Pending task state",
    "",
    `Last user instruction: ${lastUser ?? "(none recorded)"}`,
    "",
    "Unfinished plan/todo items:",
    "",
    ...(unfinishedTodos.length > 0 ? unfinishedTodos.map((t) => `- [ ] ${t}`) : ["(none found in the transcript)"]),
    "",
    "Final assistant message (verbatim):",
    "",
    finalAssistant ?? "(none recorded)",
    "",
    "## Pointers",
    "",
    "- Full transcript: `transcript.md` next to this file.",
    resumeCommand
      ? `- Resume the original session with: \`${resumeCommand}\``
      : "- Resume the original: no resume command is available for this provider.",
    "",
  ];

  const rawBrief = briefLines.join("\n");
  const rawTranscript = exportToMarkdown(messages, source.title);

  const briefRedacted = redactText(rawBrief);
  const transcriptRedacted = redactText(rawTranscript);
  let redactionCount = briefRedacted.count + transcriptRedacted.count;

  const manifest: HandoffManifest = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    kind: "single",
    generatedAt: generatedAtIso,
    forkVersion,
    source,
    target: { provider: targetProvider, sameProvider },
    cwd,
    git,
    filesTouched,
    pending: {
      lastUserInstruction: lastUser,
      unfinishedTodos,
      finalAssistantMessage: finalAssistant,
    },
    resumeCommand,
    digest,
    redactionCount: 0, // set after the manifest's own redaction pass below
    files: { brief: "BRIEF.md", transcript: "transcript.md", manifest: "handoff.json" },
  };

  // The manifest carries the same excerpts as the brief, so it goes through
  // the same pass; the marker contains no JSON-significant characters.
  const manifestRedacted = redactText(JSON.stringify(manifest, null, 2));
  if (input.standaloneManifest !== false) redactionCount += manifestRedacted.count;
  const finalManifest = JSON.parse(manifestRedacted.text) as HandoffManifest;
  finalManifest.redactionCount = redactionCount;
  const manifestJson = JSON.stringify(finalManifest, null, 2);

  return {
    brief: briefRedacted.text,
    transcript: transcriptRedacted.text,
    manifest: finalManifest,
    manifestJson,
    stats: {
      filesTouchedCount: filesTouched.length,
      transcriptChars: transcriptRedacted.text.length,
      redactionCount,
    },
    dirName: handoffDirName(generatedAt, source.provider, targetProvider, source.title),
  };
}

export function batchHandoffDirName(generatedAt: Date, slugSource: string): string {
  const date = localDayKey(generatedAt, "UTC") ?? "1970-01-01";
  return `${date}-batch-${slugifyTitle(slugSource)}`;
}

function sameGitContext(a: HandoffGitState | null, b: HandoffGitState | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.available === b.available &&
    a.repo_root === b.repo_root &&
    a.branch === b.branch &&
    a.head_commit === b.head_commit &&
    a.is_worktree === b.is_worktree &&
    a.worktree_path === b.worktree_path
  );
}

/**
 * Batch handoff assembly (OM-38, spec §3 batch form): many sessions, ONE
 * package. Each session keeps its single-session brief/transcript; the batch
 * adds only an index brief and one top-level manifest. Redaction runs over
 * the index and every session artifact, and the manifest carries the total.
 */
export function buildBatchHandoffPackage(input: BuildBatchHandoffInput): BatchHandoffPackage {
  if (input.sessions.length === 0) {
    throw new Error("A batch handoff needs at least one session");
  }
  const generatedAtIso = input.generatedAt.toISOString();

  const sessions: BatchHandoffSessionPackage[] = input.sessions.map((session, index) => {
    const pkg = buildHandoffPackage({
      source: session.source,
      targetProvider: input.targetProvider,
      cwd: session.cwd,
      git: session.git,
      messages: session.messages,
      generatedAt: input.generatedAt,
      forkVersion: input.forkVersion,
      resumeCommand: session.resumeCommand,
      digest: session.digest ?? null,
      standaloneManifest: false,
    });
    const dirName = `${String(index + 1).padStart(2, "0")}-${session.source.provider}-${slugifyTitle(session.source.title)}`;
    const entry: BatchSessionEntry = {
      path: `sessions/${dirName}`,
      source: pkg.manifest.source,
      target: pkg.manifest.target,
      cwd: pkg.manifest.cwd,
      git: pkg.manifest.git,
      filesTouched: pkg.manifest.filesTouched,
      pending: pkg.manifest.pending,
      resumeCommand: pkg.manifest.resumeCommand,
      digest: pkg.manifest.digest,
      redactionCount: pkg.stats.redactionCount,
      files: { brief: "BRIEF.md", transcript: "transcript.md" },
    };
    return { dirName, path: entry.path, pkg, entry };
  });

  const first = input.sessions[0];
  const sharedContext =
    first &&
    input.sessions.every((s) => s.cwd === first.cwd && sameGitContext(s.git, first.git))
      ? { cwd: first.cwd, git: first.git }
      : null;

  const indexLines: string[] = [
    `# Batch handoff — ${sessions.length} session${sessions.length === 1 ? "" : "s"}`,
    "",
    "## Provenance",
    "",
    `- Generated at: ${generatedAtIso}`,
    `- Omnilogue (TeamBotics Fork) version: ${input.forkVersion}`,
    `- Target provider: ${input.targetProvider}`,
    "",
    "## Sessions",
    "",
    ...sessions.map(
      (s, i) =>
        `${i + 1}. ${s.entry.source.provider} — ${s.entry.source.sessionId} — ${s.entry.source.title} → \`${s.path}/BRIEF.md\``,
    ),
    "",
    "## Shared context",
    "",
  ];
  if (sharedContext) {
    indexLines.push("All sessions in this batch share one working context:", "", ...gitSection(sharedContext.git, sharedContext.cwd), "");
  } else {
    indexLines.push(
      "These sessions do not share one working directory / git state; each session's own context is in its brief.",
      "",
    );
  }
  indexLines.push(
    "Each session folder holds that session's `BRIEF.md` and `transcript.md`. The machine-readable manifest is `handoff.json` at this level.",
    "",
  );

  const indexRedacted = redactText(indexLines.join("\n"));
  let redactionCount =
    indexRedacted.count + sessions.reduce((sum, s) => sum + s.pkg.stats.redactionCount, 0);

  const manifest: BatchHandoffManifest = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    kind: "batch",
    generatedAt: generatedAtIso,
    forkVersion: input.forkVersion,
    target: { provider: input.targetProvider },
    sharedContext,
    redactionCount: 0, // set after the manifest's own redaction pass below
    files: { index: "BATCH.md", manifest: "handoff.json" },
    sessions: sessions.map((s) => s.entry),
  };
  const manifestRedacted = redactText(JSON.stringify(manifest, null, 2));
  redactionCount += manifestRedacted.count;
  const finalManifest = JSON.parse(manifestRedacted.text) as BatchHandoffManifest;
  finalManifest.redactionCount = redactionCount;
  // Session entries inside the top-level manifest were redacted by the pass
  // above; keep the returned per-session objects in sync with what is written.
  finalManifest.sessions.forEach((entry, i) => {
    const session = sessions[i];
    if (session) session.entry = entry;
  });

  return {
    index: indexRedacted.text,
    manifest: finalManifest,
    manifestJson: JSON.stringify(finalManifest, null, 2),
    sessions,
    stats: {
      sessionCount: sessions.length,
      filesTouchedCount: sessions.reduce((sum, s) => sum + s.pkg.stats.filesTouchedCount, 0),
      transcriptChars: sessions.reduce((sum, s) => sum + s.pkg.stats.transcriptChars, 0),
      redactionCount,
    },
    dirName: batchHandoffDirName(input.generatedAt, first?.source.title ?? "sessions"),
  };
}
