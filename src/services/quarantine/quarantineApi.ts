/**
 * IPC wrappers for quarantine & restore (OM-28). Cleanup actions move
 * session artifacts into the app-owned quarantine (receipted through the
 * OM-27 catalogue); these commands list the held items, restore one
 * (integrity-verified against its receipt digest, fail closed), and
 * permanently delete one (explicit confirmation flag required).
 */

import { api } from "@/services/api";

export type QuarantineItemStatus = "held" | "restored" | "purged";

export interface QuarantineItem {
  id: string;
  taskId: string;
  originalPath: string;
  quarantinePath: string;
  /** "file" | "directory" */
  kind: string;
  size: number;
  digest: string;
  /** Which cleanup action held it: "session-delete" | "clear-unavailable". */
  source: string;
  provider: string | null;
  sessionPath: string | null;
  quarantinedAtMs: number;
  status: QuarantineItemStatus;
  resolvedAtMs: number | null;
}

export function listQuarantineItems(): Promise<QuarantineItem[]> {
  return api<QuarantineItem[]>("list_quarantine_items");
}

export function restoreQuarantineItem(id: string): Promise<QuarantineItem> {
  return api<QuarantineItem>("restore_quarantine_item", { id });
}

/** Permanent deletion: the backend refuses without `confirm: true`. */
export function purgeQuarantineItem(id: string, confirm: boolean): Promise<QuarantineItem> {
  return api<QuarantineItem>("purge_quarantine_item", { id, confirm });
}
