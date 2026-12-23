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
  const date = generatedAt.toISOString().slice(0, 10);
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

export function buildHandoffPackage(input: BuildHandoffInput): HandoffPackage {
  const { source, targetProvider, cwd, git, messages, generatedAt, forkVersion, resumeCommand } = input;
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
    redactionCount: 0, // set after the manifest's own redaction pass below
    files: { brief: "BRIEF.md", transcript: "transcript.md", manifest: "handoff.json" },
  };

  // The manifest carries the same excerpts as the brief, so it goes through
  // the same pass; the marker contains no JSON-significant characters.
  const manifestRedacted = redactText(JSON.stringify(manifest, null, 2));
  redactionCount += manifestRedacted.count;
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
