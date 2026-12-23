import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * Provider legend surface opacity (OM-47): the OM-24 legend card must be a
 * fully opaque popover surface in EVERY theme — a token that is opaque in
 * one theme block and translucent in another is exactly the bleed-through
 * Nik reported (background session rows showing through the card).
 *
 * The card (ProjectTree's HoverCardContent) is styled with the app's
 * canonical popover treatment — `bg-popover border-border shadow-popover`,
 * the same tokens as the other popover cards (ProjectContextMenu,
 * SessionMinimap). These tests pin that the classes are on the card and
 * that the tokens they resolve to are opaque in all four theme blocks
 * (:root, .dark, .high-contrast, .dark.high-contrast).
 */

const CSS = readFileSync(resolve(__dirname, "../index.css"), "utf8");
const root = postcss.parse(CSS);

const allRules: Rule[] = [];
root.walkRules((rule) => void allRules.push(rule));

const declsOf = (rule: Rule) =>
  Object.fromEntries(rule.nodes.filter((n) => n.type === "decl").map((d) => [d.prop, d.value]));

/** The top-level rule for one exact theme selector, e.g. ".dark". */
const themeRule = (selector: string) =>
  allRules.find(
    (r) => r.parent?.type === "root" && r.selectors.map((s) => s.trim()).includes(selector),
  );

/** An oklch()/rgb()/hex colour with no alpha below 1. */
const isOpaque = (value: string): boolean => {
  const v = value.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return true;
  const alpha = v.match(/\/\s*([\d.]+%?)\s*\)\s*$/);
  if (!alpha) return true; // no alpha component at all
  const a = alpha[1]!;
  return a === "1" || a === "100%";
};

const THEMES = [":root", ".dark", ".high-contrast", ".dark.high-contrast"] as const;

describe("provider legend surface (index.css tokens)", () => {
  it("defines --popover as a fully opaque colour in every theme block", () => {
    for (const selector of THEMES) {
      const rule = themeRule(selector);
      expect(rule, `theme block ${selector}`).toBeDefined();
      const popover = declsOf(rule!)["--popover"];
      expect(popover, `--popover in ${selector}`).toBeDefined();
      expect(isOpaque(popover!), `--popover in ${selector}: ${popover}`).toBe(true);
    }
  });

  it("keeps the raised-surface role token on the same opaque popover token", () => {
    const rule = themeRule(":root");
    expect(declsOf(rule!)["--surface-raised"]).toBe("var(--popover)");
  });

  it("maps the shadow-popover utility to the popover elevation token", () => {
    let shadowPopover: string | undefined;
    root.walkDecls("--shadow-popover", (decl) => {
      shadowPopover = decl.value;
    });
    expect(shadowPopover).toBe("var(--elevation-popover)");
    // Defined for the light and dark bases; the high-contrast blocks inherit
    // their base's value (light HC from :root, dark HC redefines its own).
    for (const selector of [":root", ".dark", ".dark.high-contrast"] as const) {
      const elevation = declsOf(themeRule(selector)!)["--elevation-popover"];
      expect(elevation, `--elevation-popover in ${selector}`).toBeDefined();
    }
  });

  it("puts the canonical opaque popover surface on the legend card", () => {
    // The legend is rendered through the shared HoverCardContent
    // (ProjectTree) — its base classes are the card's surface.
    const treeSource = readFileSync(
      resolve(__dirname, "../components/ProjectTree/index.tsx"),
      "utf8",
    );
    const card = treeSource.match(
      /<HoverCardContent[\s\S]*?<ProviderLegend[\s\S]*?\/>\s*<\/HoverCardContent>/,
    );
    expect(card, "legend HoverCardContent in ProjectTree").not.toBeNull();

    const hoverCardSource = readFileSync(
      resolve(__dirname, "../components/ui/hover-card.tsx"),
      "utf8",
    );
    const baseClasses = hoverCardSource
      .split("\n")
      .find((line) => line.includes("bg-popover") && line.includes("z-50"));
    expect(baseClasses, "HoverCardContent base classes").toBeDefined();
    for (const cls of ["bg-popover", "border-border", "shadow-popover"]) {
      expect(baseClasses).toContain(cls);
    }
    // No translucent variant of the surface, and no leftover under-specified
    // defaults (bare border colour / shadow-md) on the card.
    expect(baseClasses).not.toMatch(/bg-popover\//);
    expect(baseClasses).not.toContain("shadow-md");
  });
});
