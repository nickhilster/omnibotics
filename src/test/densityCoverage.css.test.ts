import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * Comfortable density coverage (OM-23, OM-41): the density is a root class
 * whose token overrides and scoped rules live in src/index.css. These pin
 * which surfaces the scoped rules reach — the project tree's rows first
 * (OM-23), then the sidebar's navigation rows: the Library section and the
 * sidebar footer's Help row (OM-41), which hard-code the same h-7 and so
 * need their own rules off the data-nav-row / data-sidebar-footer hooks.
 * Compact is untouched: no rule outside `.density-comfortable` may size
 * those hooks.
 */

const CSS = readFileSync(resolve(__dirname, "../index.css"), "utf8");
const root = postcss.parse(CSS);

const allRules: Rule[] = [];
root.walkRules((rule) => void allRules.push(rule));

const selectors = (rule: Rule) => rule.selectors.map((s) => s.replace(/\s+/g, " ").trim());
const decls = (rule: Rule) =>
  Object.fromEntries(rule.nodes.filter((n) => n.type === "decl").map((d) => [d.prop, d.value]));
const rulesFor = (selector: string) => allRules.filter((r) => selectors(r).includes(selector));

describe("comfortable density coverage (index.css)", () => {
  it("keeps the OM-23 tree-row rules: project and session rows grow to 2.5rem", () => {
    for (const node of ["project", "session"]) {
      const rules = rulesFor(`.density-comfortable [data-tree-node="${node}"]`);
      expect(rules).toHaveLength(1);
      expect(decls(rules[0]!)).toMatchObject({
        height: "2.5rem",
        "border-radius": "var(--radius-row)",
      });
    }
  });

  it("grows sidebar navigation rows (Library, footer Help) to the same comfortable row", () => {
    const rules = rulesFor(".density-comfortable [data-nav-row]");
    expect(rules).toHaveLength(1);
    expect(decls(rules[0]!)).toEqual({
      height: "2.5rem",
      "border-radius": "var(--radius-row)",
    });
  });

  it("grows the sidebar footer strip to fit its comfortable row", () => {
    const rules = rulesFor(".density-comfortable [data-sidebar-footer]");
    expect(rules).toHaveLength(1);
    expect(decls(rules[0]!)).toEqual({ height: "2.75rem" });
  });

  it("sizes the density hooks nowhere else — compact keeps the shipped geometry", () => {
    const stray = allRules.filter(
      (r) =>
        selectors(r).some((s) => s.includes("[data-nav-row]") || s.includes("[data-sidebar-footer]")) &&
        !selectors(r).every((s) => s.startsWith(".density-comfortable")),
    );
    expect(stray).toEqual([]);
  });
});
