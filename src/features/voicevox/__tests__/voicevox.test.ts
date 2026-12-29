import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createEditorTools } from "@/features/mcp/editorTools";
import { useHistoryStore } from "@/store/historyStore";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";
import { toRustProject, validateAndMigrateProjectPayload } from "@/types/serialization";
import { createClipFromAsset } from "@/lib/timeline/timelineClip";
import type { Project, Track } from "@/types";
import { addSpeechTrack, estimateSpeechDuration, generateSpeechClip, speakerIconUrl, type VoicevoxSpeech } from "../voicevox";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(),
}));

const project: Project = { id: "p1", name: "Test", createdAt: 0, updatedAt: 0, aspectRatio: "16:9", canvasWidth: 1920, canvasHeight: 1080, frameRate: 30, duration: 0 };
const baseTrack: Track = { id: "audio", name: "Audio", type: "audio", visible: true, locked: false, muted: false, height: 48 };
const speech: VoicevoxSpeech = { text: "こんにちは", speakerUuid: "uuid", speakerName: "ずんだもん", styleId: 3, styleName: "ノーマル", speed: 1, pitch: 0, intonation: 1 };
const track: Track = { ...baseTrack, voicevoxPreset: speech };
const audio = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", path: "C:/test/speech.wav", duration: 1.25, size: 120000 };

describe("VOICEVOX timeline workflow", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(audio);
    useProjectStore.setState({ project, mediaAssets: [], scheduleAutoSave: vi.fn() });
    useTimelineStore.setState({ tracks: [track], clips: [], gaps: [], transitions: [] });
    useHistoryStore.getState().clear();
  });
  afterEach(() => useHistoryStore.getState().clear());

  it("inserts a normal audio asset and actual-length clip with editable speech metadata", async () => {
    const result = await generateSpeechClip(speech);
    const clip = useTimelineStore.getState().clips.find((item) => item.id === result.id);
    expect(clip).toMatchObject({ kind: "audio", trackId: track.id, voicevox: speech, duration: 1.25, trimIn: 0, trimOut: 1.25, audioPath: audio.path });
    expect(useProjectStore.getState().mediaAssets).toEqual([expect.objectContaining({ id: clip?.mediaId, type: "audio", path: audio.path })]);
    const reused = createClipFromAsset({ asset: useProjectStore.getState().mediaAssets[0], trackId: track.id, startTime: 3, width: 1920, height: 1080 });
    expect(reused.voicevox).toEqual(speech);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("voicevox_generate", { request: { text: speech.text, styleId: 3, speed: 1, pitch: 0, intonation: 1 } });
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    useHistoryStore.getState().redo();
    expect(useTimelineStore.getState().clips[0].voicevox).toEqual(speech);
  });

  it("regenerates in place, preserves the previous audio for undo and persists the new line", async () => {
    await generateSpeechClip(speech);
    const original = useTimelineStore.getState().clips[0];
    vi.mocked(invoke).mockResolvedValue({ ...audio, path: "C:/test/new.wav", duration: 2.75 });
    await generateSpeechClip({ ...speech, text: "長いセリフです" }, original);
    const updated = useTimelineStore.getState().clips[0];
    expect(updated).toMatchObject({ id: original.id, duration: 2.75, trimOut: 2.75, audioPath: "C:/test/new.wav", voicevox: { text: "長いセリフです" } });
    expect(useProjectStore.getState().mediaAssets).toHaveLength(2);
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips[0]).toMatchObject({ audioPath: audio.path, duration: 1.25, voicevox: speech });
  });

  it("does not overwrite neighboring clips or commit to a changed project", async () => {
    await generateSpeechClip(speech);
    const original = useTimelineStore.getState().clips[0];
    useTimelineStore.setState({ clips: [original, { ...original, id: "next", startTime: 2 }] });
    vi.mocked(invoke).mockResolvedValue({ ...audio, duration: 3 });
    await expect(generateSpeechClip(speech, original)).rejects.toThrow("voicevox_overlap");
    expect(useTimelineStore.getState().clips[0]).toEqual(original);
    await expect(generateSpeechClip(speech, undefined, () => false)).rejects.toThrow("voicevox_project_changed");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("voicevox_discard", { id: audio.id });
    expect(useTimelineStore.getState().clips).toHaveLength(2);
  });

  it("uses a new track for overlap with locked existing track and undoes both edits", async () => {
    useTimelineStore.setState({ tracks: [{ ...track, locked: true }] });
    const clip = await generateSpeechClip(speech);
    expect(clip.trackId).not.toBe(track.id);
    expect(useTimelineStore.getState().tracks).toHaveLength(3);
    expect(useTimelineStore.getState().tracks.some((item) => item.type === "video")).toBe(true);
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().tracks).toEqual([{ ...track, locked: true }]);
    expect(useTimelineStore.getState().clips).toHaveLength(0);
  });

  it("keeps an empty VV track on undo and project reload, separately from normal audio", async () => {
    useTimelineStore.setState({ tracks: [baseTrack], mainVideoTrackId: null });
    const lane = addSpeechTrack(speech);
    expect(lane.voicevoxPreset).toMatchObject({ styleId: speech.styleId });
    expect(lane.voicevoxPreset).not.toHaveProperty("text");
    const placed = await generateSpeechClip(speech, undefined, () => true, { trackId: lane.id, startTime: 4.5 });
    expect(placed).toMatchObject({ trackId: lane.id, startTime: 4.5, duration: audio.duration });
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    expect(useTimelineStore.getState().tracks).toContainEqual(lane);
    useHistoryStore.getState().redo();
    const { tracks, clips, hydrateFromProject } = useTimelineStore.getState();
    const emptyLane = addSpeechTrack(speech);
    hydrateFromProject(JSON.parse(JSON.stringify({ tracks: [...tracks, emptyLane], clips, cleanEmptyTracks: true })));
    expect(useTimelineStore.getState().tracks).toContainEqual(emptyLane);
    expect(useTimelineStore.getState().clips[0]).toMatchObject({ trackId: lane.id, voicevox: speech, startTime: 4.5 });
  });

  it("keeps regular audio separate and discards a locked or deleted target during synthesis", async () => {
    useTimelineStore.setState({ tracks: [baseTrack] });
    const first = await generateSpeechClip(speech);
    expect(first.trackId).not.toBe(baseTrack.id);
    const target = { trackId: first.trackId, startTime: 5 };
    const pending = generateSpeechClip(speech, undefined, () => true, target);
    useTimelineStore.setState({ tracks: useTimelineStore.getState().tracks.map((item) =>
      item.id === target.trackId ? { ...item, locked: true } : item) });
    await expect(pending).rejects.toThrow("voicevox_clip_changed");
    const next = generateSpeechClip(speech, undefined, () => true, target);
    useTimelineStore.setState({ tracks: [baseTrack], clips: [] });
    await expect(next).rejects.toThrow("voicevox_clip_changed");
    expect(useProjectStore.getState().mediaAssets).toHaveLength(1);
    expect(useTimelineStore.getState().clips).toHaveLength(0);
  });

  it("recovers an older generated VOICEVOX lane when reopening editable speech", async () => {
    const clip = await generateSpeechClip(speech);
    const saved = toRustProject(project, {
      tracks: [{ ...baseTrack, name: "VOICEVOX" }], clips: [clip], mediaAssets: useProjectStore.getState().mediaAssets,
    });
    const loaded = validateAndMigrateProjectPayload(JSON.parse(JSON.stringify(saved)));
    expect(loaded.tracks.find((item) => item.id === clip.trackId)?.voicevoxPreset).toMatchObject({ styleId: speech.styleId });
    expect(loaded.clips[0].voicevox).toEqual(speech);
    expect(loaded.mediaAssets[0].voicevox).toEqual(speech);
  });

  it("adds dialogue through MCP with the same Undo and speaker behavior as the editor", async () => {
    const tools = createEditorTools(project.id);
    const state = tools.call("project_get_state", {});
    expect(state).toMatchObject({ projectId: project.id, frameRate: 30, tracks: [{ id: track.id, styleId: 3 }] });
    expect(JSON.stringify(state)).not.toContain("C:/");
    if (!("revision" in state)) throw new Error("Expected project snapshot");
    const { session, revision, projectId } = state;
    const request = { projectId, session, revision, trackId: track.id, text: "台本から追加", startTime: 3 };
    const job = tools.call("vv_add_dialogue", request);
    expect(tools.call("vv_get_job", job)).toMatchObject({ status: "pending" });
    expect(() => tools.call("vv_add_dialogue", request)).toThrow("synthesis_busy");
    await vi.waitFor(() => expect(tools.call("vv_get_job", job)).toMatchObject({ status: "done", trackId: track.id, duration: audio.duration }));
    expect(tools.call("timeline_get", {})).toMatchObject({ clips: [{ startTime: 3, text: request.text, styleId: 3 }] });
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    tools.dispose();
    expect(() => tools.call("timeline_get", {})).toThrow("session_closed");
  });

  it("guards stale MCP edits, unexpected parameters and cancellation during synthesis", async () => {
    const tools = createEditorTools(project.id);
    const state = tools.call("timeline_get", {});
    if (!("revision" in state)) throw new Error("Expected timeline snapshot");
    const { session, revision, projectId } = state;
    const request = { projectId, session, revision, text: "テスト", startTime: 0, trackId: track.id };
    expect(() => tools.call("vv_add_dialogue", { ...request, path: "C:/file" })).toThrow("invalid_arguments");
    expect(() => tools.call("vv_add_dialogue", { ...request, revision: "stale" })).toThrow("refresh_project_state");
    expect(() => tools.call("vv_add_dialogue", { ...request, trackId: "missing" })).toThrow("invalid_vv_track");
    expect(() => tools.call("vv_add_dialogue", { ...request, text: "  " })).toThrow("invalid_arguments");
    expect(invoke).not.toHaveBeenCalled();
    const job = tools.call("vv_add_dialogue", request);
    await Promise.resolve();
    useTimelineStore.setState((state) => ({ epoch: state.epoch + 1 }));
    await vi.waitFor(() => expect(tools.call("vv_get_job", job)).toMatchObject({ status: "failed", error: "refresh_project_state" }));
    expect(invoke).toHaveBeenCalledWith("voicevox_discard", { id: audio.id });
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    expect(useProjectStore.getState().mediaAssets).toHaveLength(0);
    tools.dispose();
  });

  it("estimates draft length by character count and speed and accepts only PNG data icons", () => {
    expect(estimateSpeechDuration("こんにちはこんにちは", 1)).toBeGreaterThan(estimateSpeechDuration("こんにちは", 1));
    expect(estimateSpeechDuration("こんにちは", 2)).toBeLessThan(estimateSpeechDuration("こんにちは", 1));
    expect(estimateSpeechDuration("", 1)).toBe(0);
    expect(speakerIconUrl("https://example.com/icon.png")).toBeUndefined();
    expect(speakerIconUrl("iVBORw0KGgoAAA=")).toBe("data:image/png;base64,iVBORw0KGgoAAA=");
  });

  it("keeps synthesized media audio even if the dialogue ends with an image extension", async () => {
    await generateSpeechClip({ ...speech, text: "画像.png" });
    expect(useProjectStore.getState().mediaAssets[0].type).toBe("audio");
  });
});
