/**
 * Approval card (OM-30): shows the concrete in-scope paths + reason, and
 * offers EXACTLY allow-once and decline. The absence of any always-allow
 * control is part of the contract — this test fails if one appears.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { ApprovalCard } from "./ApprovalCard";

describe("ApprovalCard (OM-30)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("renders paths and reason with exactly two resolutions", () => {
    const onResolve = vi.fn();
    render(
      <ApprovalCard
        approval={{
          id: "a-1",
          paths: ["/ws/src/main.rs", "/ws/README.md"],
          reason: "apply the fix",
        }}
        resolving={false}
        onResolve={onResolve}
      />,
    );

    const card = screen.getByTestId("approval-card");
    expect(card).toHaveTextContent("/ws/src/main.rs");
    expect(card).toHaveTextContent("/ws/README.md");
    expect(card).toHaveTextContent("apply the fix");

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons.map((b) => b.textContent)).toEqual(["Allow once", "Decline"]);
    // No always-allow, anywhere, in any wording.
    expect(card.textContent?.toLowerCase()).not.toContain("always");

    fireEvent.click(buttons[0]);
    expect(onResolve).toHaveBeenCalledWith("allow-once");
    fireEvent.click(buttons[1]);
    expect(onResolve).toHaveBeenCalledWith("decline");
  });
});
