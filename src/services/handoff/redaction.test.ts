import { describe, it, expect } from "vitest";
import { redactText, REDACTION_MARKER } from "./redaction";

describe("handoff redaction (OM-36)", () => {
  it("redacts OpenAI-style API keys", () => {
    const { text, count } = redactText("key sk-abcdefghijklmnopqrstuvwxyz0123456789 here");
    expect(text).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(text).toContain(REDACTION_MARKER);
    expect(count).toBe(1);
  });

  it("redacts GitHub tokens", () => {
    const { text, count } = redactText("token ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(text).not.toContain("ghp_");
    expect(count).toBe(1);
  });

  it("redacts AWS access key ids", () => {
    const { text, count } = redactText("aws AKIAIOSFODNN7EXAMPLE end");
    expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(count).toBe(1);
  });

  it("redacts private-key blocks as one match", () => {
    const input = "before\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----\nafter";
    const { text, count } = redactText(input);
    expect(text).not.toContain("MIIEowIBAAKCAQEA");
    expect(text).toContain("before");
    expect(text).toContain("after");
    expect(count).toBe(1);
  });

  it("redacts key = value secrets", () => {
    const { text, count } = redactText('api_key = "supersecretvalue123"');
    expect(text).not.toContain("supersecretvalue123");
    expect(count).toBe(1);
  });

  it("redacts Bearer tokens", () => {
    const { text, count } = redactText("Authorization header was Bearer abcdefghijklmnopqrstuvwxyz.0123456789");
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz.0123456789");
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it("redacts cookie header lines", () => {
    const { text, count } = redactText("cookie: session=abc123; theme=dark\nnext line");
    expect(text).not.toContain("session=abc123");
    expect(text).toContain("next line");
    expect(count).toBe(1);
  });

  it("redacts credential file paths", () => {
    const { text, count } = redactText("read /home/u/.ssh/id_rsa and ~/.aws/credentials please");
    expect(text).not.toContain("id_rsa");
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it("redacts URL-embedded credentials", () => {
    const { text, count } = redactText("clone https://user:hunter2pass@github.com/org/repo.git");
    expect(text).not.toContain("hunter2pass");
    expect(count).toBe(1);
  });

  it("leaves ordinary code and prose untouched", () => {
    const input = [
      "const token = getToken(); // short local name, not a secret value",
      "function passwordField() { return renderInput('password'); }",
      "See https://example.com/docs for the bearer of good news.",
      "The secret to good soup is patience, said the cook.",
    ].join("\n");
    const { text, count } = redactText(input);
    expect(text).toBe(input);
    expect(count).toBe(0);
  });

  it("counts every match across pattern classes", () => {
    const input = "AKIAIOSFODNN7EXAMPLE and ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const { count } = redactText(input);
    expect(count).toBe(2);
  });
});
