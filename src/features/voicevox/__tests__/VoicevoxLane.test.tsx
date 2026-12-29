import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { Track } from "@/components/editor/timeline/Track";
import { useTimelineStore } from "@/store/timelineStore";
import { useProjectStore } from "@/store/projectStore";
import { useHistoryStore } from "@/store/historyStore";
import type { Project, Track as TrackModel } from "@/types";
import { useVoicevoxDraftStore } from "../draft";
import { generateSpeechClip, type VoicevoxSpeech } from "../voicevox";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));
vi.mock("react-dnd", () => ({
  useDrop: () => [{}, () => undefined],
  useDrag: () => [{ isDragging: false }, () => undefined],
}));
vi.mock("@/hooks", () => ({
  useTimeline: () => ({ getMediaAsset: () => undefined }),
}));
vi.mock("@/components/editor/timeline/TimelineWaveform", () => ({ TimelineWaveform: () => null }));

const project: Project = { id: "vv", name: "VV", createdAt: 0, updatedAt: 0, aspectRatio: "16:9", canvasWidth: 1920, canvasHeight: 1080, frameRate: 30, duration: 0 };
const preset = { speakerUuid: "uuid", speakerName: "ずんだもん", styleId: 3, styleName: "ノーマル", speed: 1, pitch: 0, intonation: 1 };
const track: TrackModel = { id: "vv", name: "VOICEVOX", type: "audio", visible: true, locked: false, muted: false, height: 48, voicevoxPreset: preset };
const audio = { id: "audio", path: "C:/test/dialogue.wav", duration: 1.75, size: 100000 };

describe("VV dialogue on a timeline row", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset().mockResolvedValue(audio);
    useProjectStore.setState({ project, mediaAssets: [], scheduleAutoSave: vi.fn() });
    useTimelineStore.setState({ tracks: [track], clips: [], gaps: [], transitions: [] });
    useHistoryStore.getState().clear();
    useVoicevoxDraftStore.setState({ edit: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    useVoicevoxDraftStore.setState({ edit: null });
    useHistoryStore.getState().clear();
  });

  it("anchors to the double-click, ignores IME confirmation and commits once at actual duration", async () => {
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 225 });
    const input = screen.getByRole("textbox");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "テスト" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(invoke).not.toHaveBeenCalledWith("voicevox_generate", expect.anything());
    // Enter commits once; the IME-confirming Enter above must not have submitted.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(useTimelineStore.getState().clips).toMatchObject([{
        trackId: track.id, startTime: 68 / 30, duration: audio.duration, voicevox: { ...preset, text: "テスト" },
      }]),
    );
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "voicevox_generate")).toHaveLength(1);
  });

  it("refines the live width with VOICEVOX audio_query after typing pauses", async () => {
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 0 });
    const input = screen.getByRole("textbox");
    const preview = screen.getByTestId("voicevox-live-estimate");

    fireEvent.change(input, { target: { value: "漢字文" } });
    expect(preview).toHaveStyle({ width: "70px" });

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "voicevox_audio_query",
        expect.objectContaining({ request: expect.objectContaining({ text: "漢字文" }) }),
      ),
    );
    await waitFor(() => expect(preview).toHaveStyle({ width: "175px" }));
  });

  it("waits 150ms after the last keystroke before querying", async () => {
    vi.useFakeTimers();
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 0 });
    const input = screen.getByRole("textbox");

    fireEvent.change(input, { target: { value: "一" } });
    await act(async () => vi.advanceTimersByTime(149));
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "voicevox_audio_query")).toHaveLength(0);

    fireEvent.change(input, { target: { value: "二つ" } });
    await act(async () => vi.advanceTimersByTime(149));
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "voicevox_audio_query")).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(1));
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "voicevox_audio_query")).toHaveLength(1);
  });

  it("keeps the immediate estimate when audio_query fails", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("voicevox_connection");
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 0 });
    const input = screen.getByRole("textbox");
    const preview = screen.getByTestId("voicevox-live-estimate");

    fireEvent.change(input, { target: { value: "漢字文" } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("voicevox_audio_query", expect.anything()));
    expect(preview).toHaveStyle({ width: "70px" });
  });

  it("ignores an old audio_query reply after the text changes", async () => {
    let resolveFirst!: (value: { duration: number; query: {} }) => void;
    let resolveSecond!: (value: { duration: number; query: {} }) => void;
    let queryCount = 0;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command !== "voicevox_audio_query") return Promise.resolve(audio) as never;
      queryCount += 1;
      return new Promise((resolve) => {
        if (queryCount === 1) resolveFirst = resolve;
        else resolveSecond = resolve;
      }) as never;
    });

    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 0 });
    const input = screen.getByRole("textbox");
    const preview = screen.getByTestId("voicevox-live-estimate");

    fireEvent.change(input, { target: { value: "一" } });
    await waitFor(() => expect(queryCount).toBe(1));
    fireEvent.change(input, { target: { value: "二つ" } });
    await waitFor(() => expect(queryCount).toBe(2));

    await act(async () => resolveSecond({ duration: 2, query: {} }));
    expect(preview).toHaveStyle({ width: "200px" });
    await act(async () => resolveFirst({ duration: 1, query: {} }));
    expect(preview).toHaveStyle({ width: "200px" });
  });

  it("reopens an empty editor after a new line so the next can be typed while synthesizing", async () => {
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!, { clientX: 0 });
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "いちぎょうめ" } });
    fireEvent.keyDown(input, { key: "Enter" });
    // The editor stays open, cleared, anchored after the first line's estimate.
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
    const next = useVoicevoxDraftStore.getState().edit;
    expect(next?.text).toBe("");
    expect(next?.startTime).toBeGreaterThan(0);
    await waitFor(() => expect(useTimelineStore.getState().clips).toHaveLength(1));
  });

  it("opens accent editing from VOICEVOX snake_case accent_phrases", async () => {
    const speech: VoicevoxSpeech = { ...preset, text: "きょうは" };
    const clip = await generateSpeechClip(speech);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "voicevox_audio_query") {
        return Promise.resolve({
          duration: 1.2,
          query: {
            accent_phrases: [{
              accent: 1,
              moras: [
                { text: "キョ", vowel: "o", vowel_length: 0.1, pitch: 5 },
                { text: "ウ", vowel: "u", vowel_length: 0.1, pitch: 5 },
                { text: "ワ", vowel: "a", vowel_length: 0.1, pitch: 5 },
              ],
            }],
          },
        }) as never;
      }
      return Promise.resolve(audio) as never;
    });

    const { container } = render(<Track track={track} clips={[clip]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-clip-id]")!);
    const accentButton = screen.getByRole("button", { name: "Edit accent" });
    await waitFor(() => expect(accentButton).toBeEnabled());
    fireEvent.click(accentButton);
    expect(screen.getByTestId("accent-editor")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "ウ: low" }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(
      "voicevox_generate",
      expect.objectContaining({
        request: expect.objectContaining({
          accentPhrases: [expect.objectContaining({ accent: 2 })],
        }),
      }),
    ));
  });

  it("normalizes hiragana and rebuilds a phrase from the edited reading", async () => {
    const speech: VoicevoxSpeech = { ...preset, text: "今日は" };
    const clip = await generateSpeechClip(speech);
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "voicevox_audio_query") {
        return Promise.resolve({
          duration: 1.2,
          query: { accent_phrases: [{ accent: 1, moras: [{ text: "キョ", vowel: "o", vowel_length: 0.1, pitch: 5 }] }] },
        }) as never;
      }
      if (command === "voicevox_kana_phrases") {
        // Engine re-reads the kana "コンニチワ'" into a fresh phrase.
        expect((args as { request: { kana: string } }).request.kana).toBe("コンニチワ'");
        return Promise.resolve([{
          accent: 5,
          moras: ["コ", "ン", "ニ", "チ", "ワ"].map((text) => ({ text, vowel: "a", vowel_length: 0.1, pitch: 5 })),
        }]) as never;
      }
      return Promise.resolve(audio) as never;
    });

    const { container } = render(<Track track={track} clips={[clip]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-clip-id]")!);
    const accentButton = screen.getByRole("button", { name: "Edit accent" });
    await waitFor(() => expect(accentButton).toBeEnabled());
    fireEvent.click(accentButton);

    const reading = screen.getByLabelText("Reading (katakana)");
    fireEvent.change(reading, { target: { value: "こんにちわ" } });
    fireEvent.keyDown(reading, { key: "Enter" });

    // The rebuilt moras replace the old single-mora phrase.
    await waitFor(() => expect(screen.getByLabelText("Reading (katakana)")).toHaveValue("コンニチワ'"));
    expect(screen.getByTestId("accent-editor").textContent).toContain("ニ");
  });

  it("merges phrase gaps and splits mora gaps", async () => {
    const speech: VoicevoxSpeech = { ...preset, text: "きょうは" };
    const clip = await generateSpeechClip(speech);
    const mora = (text: string) => ({ text, vowel: "a", vowel_length: 0.1, pitch: 5 });
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "voicevox_audio_query") {
        return Promise.resolve({
          duration: 1.2,
          query: {
            accent_phrases: [
              { accent: 2, moras: [mora("キョ"), mora("ウ")] },
              { accent: 1, moras: [mora("ワ")] },
            ],
          },
        }) as never;
      }
      if (command === "voicevox_kana_phrases") {
        const kana = (args as { request: { kana: string } }).request.kana;
        if (kana === "キョウワ'") return Promise.resolve([{ accent: 3, moras: [mora("キョ"), mora("ウ"), mora("ワ")] }]) as never;
        if (kana === "キョ'") return Promise.resolve([{ accent: 1, moras: [mora("キョ")] }]) as never;
        if (kana === "ウワ'") return Promise.resolve([{ accent: 2, moras: [mora("ウ"), mora("ワ")] }]) as never;
        return Promise.reject(new Error(`unexpected kana: ${kana}`)) as never;
      }
      return Promise.resolve(audio) as never;
    });

    const { container } = render(<Track track={track} clips={[clip]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-clip-id]")!);
    const accentButton = screen.getByRole("button", { name: "Edit accent" });
    await waitFor(() => expect(accentButton).toBeEnabled());
    fireEvent.click(accentButton);

    fireEvent.click(screen.getByRole("button", { name: "Merge phrases" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Merge phrases" })).toBeNull());
    expect(screen.getAllByLabelText("Reading (katakana)")).toHaveLength(1);

    fireEvent.click(screen.getAllByRole("button", { name: "Split phrase" })[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Merge phrases" })).toBeInTheDocument());
    expect(screen.getAllByLabelText("Reading (katakana)")).toHaveLength(2);
  });

  it("opens the actual clip text on double-click and keeps the original on Escape", async () => {
    const speech: VoicevoxSpeech = { ...preset, text: "最初のセリフ" };
    const clip = await generateSpeechClip(speech);
    const { container } = render(<Track track={track} clips={[clip]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-clip-id]")!);
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue(speech.text);
    fireEvent.change(input, { target: { value: "変更" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(useTimelineStore.getState().clips[0].voicevox).toEqual(speech);
  });

  it("restores the failed new-line text so the user can retry", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("voicevox_connection");
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "再試行" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    // The queued synthesis fails; the failed text returns to the open editor.
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("再試行"));
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    // Retry succeeds (mock now resolves) and the clip lands.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(useTimelineStore.getState().clips[0]?.voicevox?.text).toBe("再試行"));
  });

  it("ignores double clicks on locked tracks and ordinary audio tracks", () => {
    const { container, rerender } = render(<Track track={{ ...track, locked: true }} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!);
    expect(screen.queryByRole("textbox")).toBeNull();
    rerender(<Track track={{ ...track, voicevoxPreset: undefined }} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
