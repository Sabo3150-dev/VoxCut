import { invoke } from "@tauri-apps/api/core";
import { AddClipCommand, AddTrackCommand, ShiftClipsCommand, UpdateClipCommand } from "@/core/history/commands";
import { getPlaybackClock } from "@/core/playback";
import { createAudioClip } from "@/lib/timeline/timelineClip";
import { resolvePrimaryVideoTrackId, TRACK_TYPE_CONFIG } from "@/lib/timeline/trackTypeConfig";
import { generateId } from "@/lib/utils";
import { useHistoryStore } from "@/store/historyStore";
import { useProjectStore } from "@/store/projectStore";
import { getInsertIndexForNewTrack, useTimelineStore } from "@/store/timelineStore";
import { useUIStore } from "@/store/uiStore";
import type { Clip, Track } from "@/types";

export interface VoicevoxSpeech {
  text: string;
  speakerUuid: string;
  speakerName: string;
  styleId: number;
  styleName: string;
  speed: number;
  pitch: number;
  intonation: number;
  icon?: string;
  /** Edited VOICEVOX accent_phrases. When set, overrides engine inference. */
  accentPhrases?: unknown;
}

export interface AudioQueryResult {
  query: Record<string, unknown>;
  duration: number;
}

/** Run audio_query only (no synthesis): returns the query (with accentPhrases
 * for the accent editor) and an estimated spoken length for the width preview. */
export const loadAudioQuery = (speech: VoicevoxSpeech) =>
  invoke<AudioQueryResult>("voicevox_audio_query", { request: requestWithAccent(speech) });

/** Re-derive one accent phrase from edited katakana (AquesTalk reading, e.g.
 * "キョウワ'"). VOICEVOX rebuilds the moras and accent from the reading, so a
 * wrong reading is fixed by the kana rather than by hand-editing moras. */
export const loadKanaPhrases = (kana: string, styleId: number) =>
  invoke<unknown[]>("voicevox_kana_phrases", { request: { kana, styleId } });

export interface Speaker {
  name: string;
  speaker_uuid: string;
  styles: { id: number; name: string }[];
}

export interface SpeakerIcon { id: number; icon: string | null }
export interface SpeechResult { id: string; path: string; duration: number; size: number }

export const loadSpeakers = () => invoke<Speaker[]>("voicevox_speakers");
export const loadSpeakerIcons = (speakerUuid: string) =>
  invoke<SpeakerIcon[]>("voicevox_speaker_icons", { speakerUuid });

function request(speech: VoicevoxSpeech) {
  const { text, styleId, speed, pitch, intonation, accentPhrases } = speech;
  return { text, styleId, speed, pitch, intonation, accentPhrases: accentPhrases ?? null };
}

// audio_query only needs text/style/speed; accent is what we are fetching.
function requestWithAccent(speech: VoicevoxSpeech) {
  const { text, styleId, speed, pitch, intonation } = speech;
  return { text, styleId, speed, pitch, intonation };
}

export const previewSpeech = (speech: VoicevoxSpeech) =>
  invoke<string>("voicevox_preview", { request: request(speech) });

export function speakerIconUrl(icon?: string | null): string | undefined {
  return icon && icon.length <= 700_000 && /^iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(icon)
    ? `data:image/png;base64,${icon}` : undefined;
}

export function estimateSpeechDuration(text: string, speed: number): number {
  return text.trim() ? Math.max(0.3, Array.from(text.trim()).length / (6 * speed) + 0.2) : 0;
}

function isFree(trackId: string, clips: Clip[], start: number, duration: number, exclude?: string) {
  return !clips.some((clip) => clip.trackId === trackId && clip.id !== exclude &&
    start < clip.startTime + clip.duration && start + duration > clip.startTime);
}

/** Start time right after the last clip on a track (real end + gap), floored at `floor`. */
function appendStart(trackId: string, floor: number, gap: number) {
  const clips = useTimelineStore.getState().clips.filter((clip) => clip.trackId === trackId);
  const lastEnd = clips.reduce((max, clip) => Math.max(max, clip.startTime + clip.duration), 0);
  return clips.length ? Math.max(floor, lastEnd + gap) : floor;
}

export function speechErrorKey(reason: unknown) {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message.includes("voicevox_overlap")) return "voicevox.overlap";
  if (message.includes("voicevox_project_changed") || message.includes("voicevox_clip_changed")) return "voicevox.changed";
  if (message.includes("voicevox_connection")) return "voicevox.offline";
  return "voicevox.failed";
}

export interface SpeechPlacement {
  trackId?: string;
  startTime: number;
  /**
   * Auto-append mode: place this clip right after the last clip on the target
   * track (its real end) plus `gap`, instead of at `startTime`. Keeps a queue of
   * clips evenly spaced regardless of the char-count estimate. `startTime` is the
   * floor used when the track is empty or the last clip ends before it.
   */
  append?: boolean;
  gap?: number;
}

/** Default gap (seconds) between consecutive VOICEVOX clips when auto-placing. */
export const CLIP_INTERVAL = 0.2;

function newSpeechTrack({ text: _text, ...preset }: VoicevoxSpeech): Track {
  return {
    id: generateId("track"), name: "VOICEVOX", type: "audio", locked: false,
    visible: true, muted: false, height: TRACK_TYPE_CONFIG.audio.height, voicevoxPreset: preset,
  };
}

function ensurePrimaryTrack() {
  const timeline = useTimelineStore.getState();
  if (!resolvePrimaryVideoTrackId(timeline.tracks, timeline.mainVideoTrackId)) {
    useHistoryStore.getState().execute(new AddTrackCommand({
      id: generateId("track"), type: "video", name: "Video 1",
      locked: false, visible: true, muted: false,
      height: TRACK_TYPE_CONFIG.video.primaryHeight ?? TRACK_TYPE_CONFIG.video.height,
    }, 0));
  }
}

function insertSpeechTrack(track: Track) {
  const index = getInsertIndexForNewTrack(useTimelineStore.getState().tracks, "audio");
  useHistoryStore.getState().execute(new AddTrackCommand(track, index));
}

export function addSpeechTrack(speech: VoicevoxSpeech) {
  const history = useHistoryStore.getState();
  if (history.state.activeTransaction || !useProjectStore.getState().project) throw new Error("voicevox_project_changed");
  const track = newSpeechTrack(speech);
  history.beginTransaction("VOICEVOX");
  ensurePrimaryTrack();
  insertSpeechTrack(track);
  history.commitTransaction();
  return track;
}

// Serial synthesis queue. Dialogue can be typed and committed faster than
// VOICEVOX synthesizes, so submissions run one at a time in submit order.
// Running them in parallel would collide on the history transaction
// (generateSpeechClip rejects while another holds activeTransaction), so the
// queue keeps input responsive while synthesis stays strictly serial.
let synthesisChain: Promise<unknown> = Promise.resolve();

export function enqueueSpeechClip(
  speech: VoicevoxSpeech,
  original?: Clip,
  canCommit: () => boolean = () => true,
  placement?: SpeechPlacement,
): Promise<Clip> {
  const run = synthesisChain.then(
    () => generateSpeechClip(speech, original, canCommit, placement),
    () => generateSpeechClip(speech, original, canCommit, placement),
  );
  // Keep the chain alive regardless of this job's outcome.
  synthesisChain = run.catch(() => undefined);
  return run;
}

export async function generateSpeechClip(
  speech: VoicevoxSpeech,
  original?: Clip,
  canCommit = () => true,
  placement?: SpeechPlacement,
): Promise<Clip> {
  const project = useProjectStore.getState().project;
  if (!project) throw new Error("voicevox_project_changed");
  const loadRevision = useTimelineStore.getState().projectLoadRevision;
  const audio = await invoke<SpeechResult>("voicevox_generate", { request: request(speech) });
  // Decide the start AFTER synthesis so append mode can read the predecessor's
  // real end (the serial queue has already placed it by now).
  const startTime = original
    ? original.startTime
    : placement?.append && placement.trackId
      ? appendStart(placement.trackId, placement.startTime, placement.gap ?? CLIP_INTERVAL)
      : placement?.startTime ?? Math.max(0, getPlaybackClock().time);
  if (!Number.isFinite(startTime) || startTime < 0) throw new Error("voicevox_clip_changed");
  const reject = async (error: string): Promise<never> => {
    await invoke("voicevox_discard", { id: audio.id }).catch(() => console.warn("Failed to discard unused VOICEVOX audio"));
    throw new Error(error);
  };
  if (!canCommit() || useProjectStore.getState().project?.id !== project.id ||
      useTimelineStore.getState().projectLoadRevision !== loadRevision) return reject("voicevox_project_changed");
  if (!audio.path || !Number.isFinite(audio.duration) || audio.duration <= 0) return reject("voicevox_invalid_wav");

  const timeline = useTimelineStore.getState();
  const history = useHistoryStore.getState();
  if (history.state.activeTransaction) return reject("voicevox_clip_changed");
  const current = original && timeline.clips.find((clip) => clip.id === original.id);
  if (original && (!current || current !== original)) return reject("voicevox_clip_changed");
  const targetId = original?.trackId ?? placement?.trackId;
  if (targetId && !timeline.tracks.some((item) => item.id === targetId && item.type === "audio" && !item.locked)) {
    return reject("voicevox_clip_changed");
  }
  // Re-editing an existing clip with ripple on will push downstream clips out
  // of the way, so a longer take overlapping them is fine — skip the free-space
  // check in that case. New clips (and ripple-off re-edits) still require space.
  const rippleResize = Boolean(original) && timeline.rippleEditEnabled;
  const availableTrack = timeline.tracks.find((track) =>
    track.type === "audio" && !track.locked &&
    (original || track.voicevoxPreset) && (!targetId || track.id === targetId) &&
    (rippleResize || isFree(track.id, timeline.clips, startTime, audio.duration, original?.id)));
  if (targetId && !availableTrack) return reject("voicevox_overlap");

  const name = `${speech.speakerName} · ${speech.text.trim()}`;
  const mediaId = generateId("media");
  const track = availableTrack ?? newSpeechTrack(speech);
  useProjectStore.getState().addMediaAsset({ id: mediaId, name, path: audio.path, type: "audio", duration: audio.duration, size: audio.size, voicevox: speech });
  let clip: Clip;
  if (current) {
    const updates: Partial<Clip> = { name, mediaId, audioPath: audio.path, duration: audio.duration, trimIn: 0, trimOut: audio.duration, playbackMapping: { kind: "normal", speed: 1 }, speed: 1, voicevox: speech };
    // Re-synthesis can change the take's length. In ripple mode, shift the
    // clips after it on the same track by that delta so no overlap or gap is
    // left behind, and bundle it with the update so one Undo reverts both.
    const durationDelta = audio.duration - current.duration;
    const rippleOnResynthesis =
      timeline.rippleEditEnabled && Math.abs(durationDelta) > 1e-6;
    if (rippleOnResynthesis) {
      history.beginTransaction("VOICEVOX 再編集");
      history.execute(new UpdateClipCommand(current.id, current, updates));
      history.execute(
        new ShiftClipsCommand(
          current.trackId,
          current.startTime + current.duration,
          durationDelta,
          current.id,
          useTimelineStore.getState().clips,
        ),
      );
      history.commitTransaction();
    } else {
      history.execute(new UpdateClipCommand(current.id, current, updates));
    }
    clip = { ...current, ...updates };
    // Drop the previous VOICEVOX asset once no live clip still points at it, so
    // the save-time GC can reclaim its WAV and no stale asset shows as offline.
    const previousMediaId = current.mediaId;
    if (previousMediaId && previousMediaId !== mediaId) {
      const stillUsed = useTimelineStore
        .getState()
        .clips.some((item) => item.id !== current.id && item.mediaId === previousMediaId);
      if (!stillUsed) useProjectStore.getState().removeMediaAsset(previousMediaId);
    }
  } else {
    clip = { ...createAudioClip({ trackId: track.id, mediaId, name, startTime, duration: audio.duration, path: audio.path }), voicevox: speech };
    const needsPrimary = !resolvePrimaryVideoTrackId(timeline.tracks, timeline.mainVideoTrackId);
    if (!availableTrack || needsPrimary) {
      history.beginTransaction("VOICEVOX");
      ensurePrimaryTrack();
      if (!availableTrack) insertSpeechTrack(track);
    }
    history.execute(new AddClipCommand(clip));
    if (!availableTrack || needsPrimary) history.commitTransaction();
  }
  useUIStore.getState().selectClip(clip.id);
  return clip;
}
