import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import type { Clip } from "@/types";
import { VoicevoxPanel } from "../VoicevoxPanel";
import { generateSpeechClip } from "../voicevox";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(),
}));
vi.mock("../voicevox", async (importOriginal) => ({
  ...await importOriginal<typeof import("../voicevox")>(),
  generateSpeechClip: vi.fn(),
}));

const speakers = [{ name: "ずんだもん", speaker_uuid: "speaker-1", styles: [{ id: 3, name: "ノーマル" }, { id: 1, name: "あまあま" }] }];
const mora = (text: string) => ({ text, vowel: "a", vowel_length: 0.1, pitch: 5 });
const vvClip = {
  id: "vv-clip",
  trackId: "vv-track",
  mediaId: "vv-media",
  kind: "audio",
  startTime: 0,
  duration: 1.2,
  sourceStart: 0,
  voicevox: {
    text: "きょうは",
    speakerUuid: "speaker-1",
    speakerName: "ずんだもん",
    styleId: 3,
    styleName: "ノーマル",
    speed: 1,
    pitch: 0,
    intonation: 1,
  },
} as unknown as Clip;

describe("VOICEVOX panel", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(generateSpeechClip).mockReset().mockResolvedValue(vvClip);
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
    expect(screen.queryByRole("button", { name: "Reading & accent" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Style" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith("voicevox_preview", { request: expect.objectContaining({ styleId: 1, text: "こんにちは。" }) });
    await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Dialogue" }), { target: { value: "テスト" } });
    expect(screen.getByRole("button", { name: "Add speech" })).toBeEnabled();
  });

  it("shows accent editing in the selected clip inspector and regenerates with it", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "voicevox_speakers") return speakers;
      if (command === "voicevox_speaker_icons") return [];
      if (command === "voicevox_audio_query") return {
        duration: 1.2,
        query: {
          accent_phrases: [{ accent: 1, moras: [mora("キョ"), mora("ウ"), mora("ワ")] }],
        },
      };
      throw new Error(`Unexpected command: ${command}`);
    });

    render(<VoicevoxPanel clip={vvClip} />);
    await screen.findByText("Connected to VOICEVOX");
    fireEvent.click(screen.getByRole("button", { name: "Reading & accent" }));
    await screen.findByTestId("accent-editor");

    // The nucleus must remain visible above its mora in the inspector.
    expect(await screen.findByText("●")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "ウ: low" }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));

    await waitFor(() => expect(generateSpeechClip).toHaveBeenCalledWith(
      expect.objectContaining({
        accentPhrases: [expect.objectContaining({ accent: 2 })],
      }),
      vvClip,
      expect.any(Function),
    ));
  });

  it("merges and splits phrases inside the selected clip inspector", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "voicevox_speakers") return speakers;
      if (command === "voicevox_speaker_icons") return [];
      if (command === "voicevox_audio_query") return {
        duration: 1.2,
        query: {
          accent_phrases: [
            { accent: 2, moras: [mora("キョ"), mora("ウ")] },
            { accent: 1, moras: [mora("ワ")] },
          ],
        },
      };
      if (command === "voicevox_kana_phrases") {
        const kana = (args as { request: { kana: string } }).request.kana;
        if (kana === "キョウワ'") return [{ accent: 3, moras: [mora("キョ"), mora("ウ"), mora("ワ")] }];
        if (kana === "キョ'") return [{ accent: 1, moras: [mora("キョ")] }];
        if (kana === "ウワ'") return [{ accent: 2, moras: [mora("ウ"), mora("ワ")] }];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    render(<VoicevoxPanel clip={vvClip} />);
    await screen.findByText("Connected to VOICEVOX");
    fireEvent.click(screen.getByRole("button", { name: "Reading & accent" }));
    await screen.findByTestId("accent-editor");

    fireEvent.click(screen.getByRole("button", { name: "Merge phrases" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Merge phrases" })).toBeNull());
    fireEvent.click(screen.getAllByRole("button", { name: "Split phrase" })[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Merge phrases" })).toBeInTheDocument());
  });
});
