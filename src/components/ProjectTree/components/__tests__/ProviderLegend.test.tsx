/**
 * Provider legend rendering (OM-24): one row per entry — mark, display name,
 * counts — and the empty state when no provider is present.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProviderLegend } from "../ProviderLegend";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (
      key: string,
      options?: string | { defaultValue?: string; [name: string]: unknown }
    ) => {
      if (typeof options === "string") {
        return options;
      }
      return options?.defaultValue ?? key;
    },
  }),
}));

describe("ProviderLegend", () => {
  it("renders each entry with its provider name and counts", () => {
    render(
      <ProviderLegend
        entries={[
          { provider: "claude", projectCount: 2, sessionCount: 9 },
          { provider: "codex", projectCount: 1, sessionCount: 4 },
        ]}
      />
    );

    expect(screen.getByText("Provider legend")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("2 projects · 9 sessions")).toBeTruthy();
    expect(screen.getByText("Codex CLI")).toBeTruthy();
    expect(screen.getByText("1 projects · 4 sessions")).toBeTruthy();
    // Every row carries the provider's mark, keyed by provider id.
    expect(document.querySelector('[data-provider-shape="claude"]')).not.toBeNull();
    expect(document.querySelector('[data-provider-shape="codex"]')).not.toBeNull();
  });

  it("labels the unknown bucket instead of naming a provider", () => {
    render(
      <ProviderLegend
        entries={[{ provider: "unknown", projectCount: 3, sessionCount: 6 }]}
      />
    );
    expect(screen.getByText("Unknown provider")).toBeTruthy();
    expect(document.querySelector('[data-provider-shape="unknown"]')).not.toBeNull();
  });

  it("shows the empty state when nothing is present", () => {
    render(<ProviderLegend entries={[]} />);
    expect(screen.getByText("No providers in this list yet.")).toBeTruthy();
  });
});
