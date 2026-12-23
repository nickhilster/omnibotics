/**
 * Deterministic credential redaction for handoff packages (OM-36,
 * docs/handoff-spec.md §3).
 *
 * The pattern set is aligned with CodexSidecar's `lib/session-curation.mjs`
 * (`SECRET_PATTERNS` + its credential-path pass): API-key / GitHub / AWS
 * token shapes, private-key blocks, `key = value` secrets, Bearer tokens,
 * cookie/authorization headers, URL-embedded credentials, and credential
 * file paths. Every match is replaced with the single marker below and
 * counted — the count is surfaced in the preview, never silent. The source
 * session file is never altered; this runs only over the package copies.
 */

export const REDACTION_MARKER = "[credential-like value removed]";

interface RedactionPattern {
  pattern: RegExp;
}

/** Order matters: key blocks and header lines before generic key=value. */
const PATTERNS: RedactionPattern[] = [
  // Private-key blocks
  { pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  // OpenAI-style API keys
  { pattern: /\bsk-[A-Za-z0-9_-]{24,}\b/g },
  // GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_)
  { pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/gi },
  // AWS access key ids
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  // Cookie / Authorization header lines
  { pattern: /\b(?:cookie|authorization)\s*:\s*[^\r\n]+/gi },
  // Bearer tokens
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi },
  // key = value / key: value secrets
  { pattern: /\b(?:api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token)\b\s*[:=]\s*["']?[A-Za-z0-9/+=_.-]{12,}/gi },
  // URL-embedded credentials (user:pass@host)
  { pattern: /\b[A-Za-z0-9._%+-]+:[^\s@/]+@(?=[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g },
  // Credential file paths (auth.json, credentials, .ssh, id_rsa, …). The
  // trailing boundary is a lookahead so consecutive segments of one path
  // (e.g. `.ssh/id_rsa`) each match in a single pass.
  { pattern: /(?:^|[\\/])(?:auth\.json|credentials?|secrets?|id_rsa|id_ed25519|\.ssh)(?=[\\/]|$|[^A-Za-z0-9_./-])/gi },
];

export interface RedactionResult {
  text: string;
  count: number;
}

/** Redact one text, returning the cleaned text and the number of matches. */
export function redactText(input: string): RedactionResult {
  let text = input;
  let count = 0;
  for (const { pattern } of PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, () => {
      count += 1;
      return REDACTION_MARKER;
    });
  }
  return { text, count };
}
