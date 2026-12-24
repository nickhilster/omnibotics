/**
 * IPC wrappers for the handoff commands (OM-36). Package writing reuses
 * the existing export mechanism: the Rust `write_text_file` command (the
 * same one `saveFileDialog` writes exports through), preceded by
 * `create_handoff_package_dir` because `write_text_file` requires the
 * parent directory to exist. Reveal uses the opener plugin, as the
 * archive browser does.
 */

import { api } from "@/services/api";
import type { ClaudeMessage } from "@/types";
import type { HandoffGitState } from "./package";

export function getHandoffGitState(cwd: string): Promise<HandoffGitState> {
  return api<HandoffGitState>("get_handoff_git_state", { cwd });
}

export function getHandoffDefaultDir(): Promise<string> {
  return api<string>("get_handoff_default_dir");
}

export function createHandoffPackageDir(path: string): Promise<string> {
  return api<string>("create_handoff_package_dir", { path });
}

export function writeHandoffFile(path: string, content: string): Promise<void> {
  return api<void>("write_text_file", { path, content });
}

export function loadSessionMessages(provider: string, filePath: string): Promise<ClaudeMessage[]> {
  return api<ClaudeMessage[]>("load_provider_messages", { provider, sessionPath: filePath });
}

/**
 * Seeded launch (OM-37, desktop only): the backend builds the allowlisted
 * launch command from the provider id + fixed-shape seed and opens it in a
 * terminal in `cwd`. The seed names the brief file; the target CLI creates
 * its own session — nothing is written into its session store.
 */
export function openHandoffLaunchInTerminal(
  provider: string,
  seedPrompt: string,
  cwd: string | null,
): Promise<void> {
  return api<void>("open_handoff_launch_in_terminal", { provider, seedPrompt, cwd });
}

/**
 * Model digest (OM-38, desktop only): one locked-down one-shot run through
 * the target provider's own CLI with the user's configured model. The
 * prompt is fixed-shape and built from the redacted brief only.
 */
export function generateHandoffDigest(
  provider: string,
  model: string,
  prompt: string,
  cwd: string | null,
): Promise<string> {
  return api<string>("generate_handoff_digest", { provider, model, prompt, cwd });
}

/** Claude Code settings scopes (for the digest's configured-model lookup). */
export function getClaudeSettingsScopes(projectPath?: string): Promise<Record<string, unknown>> {
  return api<Record<string, unknown>>("get_all_settings", { projectPath });
}

/** Join a directory and a file name with the platform separator in the dir. */
export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Reveal a written package file in the OS file manager (desktop only). */
export async function revealPackageFile(path: string): Promise<void> {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}
