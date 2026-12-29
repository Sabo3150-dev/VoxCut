import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { VoicevoxPanel } from "../VoicevoxPanel";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(),
}));

const speakers = [{ name: "ずんだもん", speaker_uuid: "speaker-1", styles: [{ id: 3, name: "ノーマル" }, { id: 1, name: "あまあま" }] }];

describe("VOICEVOX panel", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the offline state, reconnects, and displays a speaker icon", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("voicevox_connection");
    const { container } = render(<VoicevoxPanel />);
    await screen.findByText(/Start VOICEVOX Engine/);
    expect(screen.getByRole("button", { name: "Add speech" })).toBeDisabled();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "voicevox_speakers") return speakers;
      if (command === "voicevox_speaker_icons") return [{ id: 3, icon: "iVBORw0KGgoAAAA=" }];
      throw new Error("Unexpected command");
    });
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await screen.findByText("Connected to VOICEVOX");
    expect(screen.getByRole("combobox", { name: "Speaker" })).toHaveValue("speaker-1");
    await waitFor(() => expect(container.querySelector("img")?.src).toContain("data:image/png;base64,iVBORw0KGgo"));
  });

  it("previews the chosen style before dialogue entry and enables generation when text is entered", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "voicevox_speakers") return speakers;
      if (command === "voicevox_speaker_icons") return [];
      if (command === "voicevox_preview") return "UklGRg==";
      throw new Error("Unexpected command");
    });
    render(<VoicevoxPanel />);
    await screen.findByText("Connected to VOICEVOX");
    fireEvent.change(screen.getByRole("combobox", { name: "Style" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith("voicevox_preview", { request: expect.objectContaining({ styleId: 1, text: "こんにちは。" }) });
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Dialogue" }), { target: { value: "テスト" } });
    expect(screen.getByRole("button", { name: "Add speech" })).toBeEnabled();
  });
});
