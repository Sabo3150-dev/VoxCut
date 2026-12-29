import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "voicevox_generate")).toHaveLength(1);
    expect(useTimelineStore.getState().clips).toMatchObject([{
      trackId: track.id, startTime: 68 / 30, duration: audio.duration, voicevox: { ...preset, text: "テスト" },
    }]);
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

  it("preserves the input after engine failure and lets the user retry", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("voicevox_connection");
    const { container } = render(<Track track={track} clips={[]} pixelsPerSecond={100} />);
    fireEvent.doubleClick(container.querySelector("[data-track-id]")!);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "再試行" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("alert");
    expect(input).toHaveValue("再試行");
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    fireEvent.keyDown(input, { key: "Enter" });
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
