import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutSection } from "./AboutSection";
// Real i18n so labels resolve like the app.
import "@/i18n";

const { platformMocks } = vi.hoisted(() => ({
  platformMocks: {
    openExternalUrl: vi.fn(async () => {}),
  },
}));

vi.mock("@/utils/platform", () => ({
  isTauri: () => false,
  openExternalUrl: platformMocks.openExternalUrl,
}));

describe("AboutSection (OM-17 rebrand)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the About title while collapsed, without the credits", () => {
    render(<AboutSection isExpanded={false} onToggle={() => {}} />);
    expect(screen.getByText("About")).toBeTruthy();
    expect(screen.queryByText("Built and maintained by TeamBotics.")).toBeNull();
  });

  it("shows the TeamBotics credit, the fork credit and the license note when expanded", () => {
    render(<AboutSection isExpanded onToggle={() => {}} />);
    expect(screen.getByText("Omnibotics")).toBeTruthy();
    expect(screen.getByText("Built and maintained by TeamBotics.")).toBeTruthy();
    expect(
      screen.getByText(/fork of Omnilogue, the open-source project created by jhlee0409/)
    ).toBeTruthy();
    expect(screen.getByText(/MIT License/)).toBeTruthy();
  });

  it("opens the origin repo through the external-link opener, not an anchor", () => {
    render(<AboutSection isExpanded onToggle={() => {}} />);
    const link = screen.getByRole("button", { name: /Omnilogue on GitHub/ });
    expect(link.closest("a")).toBeNull();
    fireEvent.click(link);
    expect(platformMocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/jhlee0409/omnilogue"
    );
  });
});
