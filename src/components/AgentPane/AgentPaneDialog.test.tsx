/**
 * Agent pane dialog (OM-29): the session surface — start is gated on a
 * workspace, starting calls the backend once with the fixed scope, and a
 * session the backend already holds is reconciled on open.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { api } from "@/services/api";
import { AgentPaneDialog } from "./AgentPaneDialog";

vi.mock("@/services/api", () => ({ api: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

function mockApi(overrides: Record<string, unknown> = {}) {
  vi.mocked(api).mockImplementation(async (command: string) => {
    if (command === "agent_pane_status")
      return (
        overrides.status ?? {
          connected: false,
          threadId: null,
          workspace: null,
          busy: false,
          canSubmitTurn: true,
          pendingApprovals: [],
        }
      );
    if (command === "agent_pane_start")
      return { threadId: "thread-xyz", workspace: "/ws", messages: [] };
    if (command === "agent_pane_send") return undefined;
    if (command === "agent_pane_stop") return true;
    throw new Error(`unexpected ${command}`);
  });
}

describe("AgentPaneDialog (OM-29)", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en");
  });
  beforeEach(() => {
    vi.mocked(api).mockReset();
  });

  it("disables Start without a workspace", async () => {
    mockApi();
    render(
      <AgentPaneDialog open onOpenChange={vi.fn()} workspace={null} workspaceLabel={null} />,
    );
    expect(screen.getByText(/Select a project with a local workspace first/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Start$/ })).toBeDisabled();
  });

  it("starts a session with the selected workspace as the fixed scope", async () => {
    mockApi();
    render(
      <AgentPaneDialog open onOpenChange={vi.fn()} workspace="/ws" workspaceLabel="proj" />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Start$/ }));
    await waitFor(() =>
      expect(vi.mocked(api)).toHaveBeenCalledWith("agent_pane_start", {
        workspace: "/ws",
        resumeThreadId: null,
      }),
    );
    // Connected: the composer enables and Stop replaces Start.
    await screen.findByRole("button", { name: /Stop/ });
    expect(screen.getByPlaceholderText(/Message Codex/)).not.toBeDisabled();
  });
});
