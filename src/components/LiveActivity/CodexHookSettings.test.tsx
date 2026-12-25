import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { api } from "@/services/api";
import { CodexHookSettings } from "./CodexHookSettings";

vi.mock("@/services/api", () => ({ api: vi.fn() }));

describe("Codex hook registration", () => {
  beforeAll(async () => { await i18n.changeLanguage("en"); });
  beforeEach(() => { vi.mocked(api).mockReset(); });

  it("requires confirmation and preserves the choice to cancel", async () => {
    vi.mocked(api).mockImplementation(async (command) =>
      ({ installed: command === "set_codex_activity_hook", detail: "" }));
    render(<CodexHookSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Register Omnibotics hook" }));
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Register Omnibotics hook" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm change" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("set_codex_activity_hook", { enabled: true }));
    expect(await screen.findByText(/Registered · review trust/)).toBeInTheDocument();
  });

  it("does not offer changes when the configuration cannot be read", async () => {
    vi.mocked(api).mockRejectedValue(new Error("invalid"));
    render(<CodexHookSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not update or read");
    expect(screen.queryByRole("button", { name: "Register Omnibotics hook" })).toBeNull();
  });
});
