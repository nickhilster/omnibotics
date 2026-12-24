/**
 * First-run onboarding (OM-50): the Help dialog auto-opens exactly once,
 * when the persisted hasSeenOnboarding loads as false — never on the
 * pre-load null, never after it has been seen — and any close marks it
 * seen through the settings slice.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { ModalProvider } from "@/contexts/modal/ModalProvider";
import { useAppStore } from "@/store/useAppStore";
import { HelpDialogContainer } from "@/components/modals/help/HelpDialogContainer";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

const pristine = useAppStore.getState();
beforeEach(() => {
  useAppStore.setState(pristine, true);
});

const renderContainer = () =>
  render(
    <ModalProvider>
      <HelpDialogContainer />
    </ModalProvider>
  );

describe("HelpDialogContainer first run (OM-50)", () => {
  it("does not open while the persisted value is unloaded (null) or seen (true)", () => {
    useAppStore.setState({ hasSeenOnboarding: null });
    const { unmount } = renderContainer();
    expect(screen.queryByText("Welcome to Omnibotics")).toBeNull();
    unmount();

    useAppStore.setState({ hasSeenOnboarding: true });
    renderContainer();
    expect(screen.queryByText("Welcome to Omnibotics")).toBeNull();
  });

  it("opens on the tour when unseen, and closing marks it seen", async () => {
    useAppStore.setState({ hasSeenOnboarding: false });
    renderContainer();
    expect(await screen.findByText("Welcome to Omnibotics")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    await waitFor(() => {
      expect(useAppStore.getState().hasSeenOnboarding).toBe(true);
    });
    expect(screen.queryByText("Welcome to Omnibotics")).toBeNull();
  });
});
