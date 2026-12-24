/**
 * Onboarding, tutorial and Help (OM-50): the tour walks the six core
 * workflow steps with Back/Next and can be skipped at any point; the
 * Help view carries the origin credit, the safety posture and where
 * settings live; feedback is one click from Help.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@/i18n";
import { HelpDialog } from "./HelpDialog";

const renderDialog = (initialView: "tutorial" | "help") => {
  const onClose = vi.fn();
  const onSendFeedback = vi.fn();
  render(
    <HelpDialog open={true} initialView={initialView} onClose={onClose} onSendFeedback={onSendFeedback} />
  );
  return { onClose, onSendFeedback };
};

describe("HelpDialog tour (OM-50)", () => {
  it("walks the steps with Next/Back and finishes with Done", () => {
    const { onClose } = renderDialog("tutorial");
    expect(screen.getByText("Welcome to Omnibotics")).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 6")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Browse your tools")).toBeInTheDocument();
    expect(screen.getByText("Step 2 of 6")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Welcome to Omnibotics")).toBeInTheDocument();

    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    }
    expect(screen.getByText("Talk to Codex here")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can be skipped from the first step", () => {
    const { onClose } = renderDialog("tutorial");
    fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("covers the safety-critical workflows: handoff preview and Recently deleted", () => {
    renderDialog("tutorial");
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    }
    expect(screen.getByText(/nothing is sent anywhere by the app/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/moves it to Recently deleted first/)).toBeInTheDocument();
  });
});

describe("HelpDialog Help view (OM-50)", () => {
  it("shows what Omnibotics is, the safety posture, and where settings live", () => {
    renderDialog("help");
    expect(screen.getByText("What Omnibotics is")).toBeInTheDocument();
    expect(screen.getByText(/fork of Omnilogue, the open-source project created by jhlee0409/)).toBeInTheDocument();
    expect(screen.getByText("Your sessions stay yours")).toBeInTheDocument();
    expect(screen.getByText(/Session content never leaves this machine/)).toBeInTheDocument();
    expect(screen.getByText("Where settings live")).toBeInTheDocument();
  });

  it("sends feedback through the existing feedback modal", () => {
    const { onSendFeedback } = renderDialog("help");
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    expect(onSendFeedback).toHaveBeenCalledTimes(1);
  });

  it("re-opens the tour from Help", () => {
    renderDialog("help");
    fireEvent.click(screen.getByRole("button", { name: "Take the tour" }));
    expect(screen.getByText("Welcome to Omnibotics")).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 6")).toBeInTheDocument();
  });

  it("switches from the tour to Help and back", () => {
    renderDialog("tutorial");
    fireEvent.click(screen.getByRole("button", { name: "Read the Help page" }));
    expect(screen.getByText("What Omnibotics is")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Take the tour" }));
    expect(screen.getByText("Welcome to Omnibotics")).toBeInTheDocument();
  });
});
