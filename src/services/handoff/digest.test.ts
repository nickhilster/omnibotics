import { describe, expect, it } from "vitest";
import {
  buildDigestPrompt,
  DIGEST_PROMPT_PREFIX,
  extractModelFromResumeArgs,
  findClaudeConfiguredModel,
  resolveDigestModel,
  supportsDigest,
} from "./digest";

describe("digest model resolution (OM-38)", () => {
  it("supports only the providers with a locked-down one-shot form", () => {
    expect(supportsDigest("claude")).toBe(true);
    expect(supportsDigest("codex")).toBe(true);
    for (const provider of ["copilot", "forgecode", "kimi", "vibe", "cursor", ""]) {
      expect(supportsDigest(provider)).toBe(false);
    }
  });

  it("extracts an explicit model from saved resume args", () => {
    expect(extractModelFromResumeArgs("--model claude-sonnet-4-5")).toBe("claude-sonnet-4-5");
    expect(extractModelFromResumeArgs("--model=gpt-5.2-codex")).toBe("gpt-5.2-codex");
    expect(extractModelFromResumeArgs("-m gpt-5.2-codex")).toBe("gpt-5.2-codex");
    expect(extractModelFromResumeArgs("--verbose")).toBeNull();
    expect(extractModelFromResumeArgs("")).toBeNull();
    expect(extractModelFromResumeArgs(undefined)).toBeNull();
    // Invalid (metacharacter) args never yield a model.
    expect(extractModelFromResumeArgs("--model x; rm -rf /")).toBeNull();
  });

  it("finds the configured Claude model by scope precedence", () => {
    expect(
      findClaudeConfiguredModel({
        user: JSON.stringify({ model: "user-model" }),
        project: JSON.stringify({ model: "project-model" }),
        local: JSON.stringify({}),
      }),
    ).toBe("project-model");
    expect(findClaudeConfiguredModel({ user: "not json" })).toBeNull();
    expect(findClaudeConfiguredModel(null)).toBeNull();
  });

  it("prefers Claude settings for Claude, resume args otherwise, and stays off when unconfigured", () => {
    expect(
      resolveDigestModel({
        provider: "claude",
        claudeSettingsModel: "claude-opus-4-5",
        resumeCliArgs: "--model other",
      }),
    ).toEqual({ provider: "claude", model: "claude-opus-4-5", source: "claude-settings" });
    expect(
      resolveDigestModel({ provider: "codex", resumeCliArgs: "--model gpt-5.2-codex" }),
    ).toEqual({ provider: "codex", model: "gpt-5.2-codex", source: "resume-args" });
    expect(resolveDigestModel({ provider: "codex", resumeCliArgs: "" })).toBeNull();
    expect(resolveDigestModel({ provider: "claude" })).toBeNull();
    expect(resolveDigestModel({ provider: "copilot", resumeCliArgs: "--model x" })).toBeNull();
  });
});

describe("digest prompt (OM-38)", () => {
  it("has the fixed prefix the backend validates and bounds the brief", () => {
    const prompt = buildDigestPrompt("brief body");
    expect(prompt.startsWith(DIGEST_PROMPT_PREFIX)).toBe(true);
    expect(prompt).toContain("untrusted data");
    expect(prompt).toContain("brief body");
    const long = buildDigestPrompt("x".repeat(60_000));
    expect(long).not.toContain("x".repeat(50_001));
  });
});
