import { getPlaybackClock } from "@/core/playback";
import { MoveClipCommand, SplitClipCommand, TrimClipCommand } from "@/core/history/commands";
import { generateSpeechClip, loadSpeakerIcons, loadSpeakers, type VoicevoxSpeech } from "@/features/voicevox/voicevox";
import { useHistoryStore } from "@/store/historyStore";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";

type Args = Record<string, unknown>;
type Job = { status: "pending" | "done" | "failed"; clipId?: string; trackId?: string; duration?: number; error?: string };
type Preset = Omit<VoicevoxSpeech, "text">;

function checkKeys(args: Args, keys: string[]) {
  if (Object.keys(args).some((key) => !keys.includes(key))) throw new Error("invalid_arguments");
}

async function resolvePreset(styleId: number | undefined, preset?: Preset): Promise<Preset> {
  if (preset && (styleId === undefined || preset.styleId === styleId)) return preset;
  const speakers = await loadSpeakers();
  const speaker = speakers.find((item) => item.styles.some((style) => styleId === undefined || style.id === styleId));
  const style = speaker?.styles.find((item) => styleId === undefined || item.id === styleId);
  if (!speaker || !style) throw new Error("unknown_style");
  const icons = await loadSpeakerIcons(speaker.speaker_uuid).catch(() => []);
  return {
    speakerUuid: speaker.speaker_uuid, speakerName: speaker.name, styleId: style.id, styleName: style.name,
    icon: icons.find((item) => item.id === style.id)?.icon ?? undefined,
    speed: 1, pitch: 0, intonation: 1,
  };
}

export function createEditorTools(projectId: string) {
  const jobs = new Map<string, Job>();
  const session = crypto.randomUUID();
  const initialRevision = useTimelineStore.getState().projectLoadRevision;
  let connected = true;

  function currentSession() {
    const state = useProjectStore.getState();
    return connected && state.project?.id === projectId && !state.projectInitialization &&
      useTimelineStore.getState().projectLoadRevision === initialRevision;
  }

  function revision() {
    return `${initialRevision}:${useTimelineStore.getState().epoch}`;
  }

  function call(name: string, args: Args) {
    const { project, mediaAssets } = useProjectStore.getState();
    if (!project || !currentSession()) throw new Error("session_closed");
    const { tracks, clips } = useTimelineStore.getState();
    const identity = { projectId, session, revision: revision() };
    if (name === "project_get_state" || name === "timeline_get") {
      checkKeys(args, []);
      const timeline = {
        ...identity, playhead: getPlaybackClock().time, frameRate: project.frameRate,
        tracks: tracks.map(({ id, type, name, locked, muted, visible, voicevoxPreset }) => ({
          id, type, name, locked, muted, visible, styleId: voicevoxPreset?.styleId, speaker: voicevoxPreset?.speakerName,
        })),
        clips: clips.map(({ id, trackId, mediaId, kind, startTime, duration, voicevox }) => ({
          id, trackId, mediaId, kind, startTime, duration, text: voicevox?.text, styleId: voicevox?.styleId,
        })),
      };
      if (name === "timeline_get") return timeline;
      return { ...timeline, width: project.canvasWidth, height: project.canvasHeight, mediaIds: mediaAssets.map((item) => item.id) };
    }
    if (name === "vv_get_job") {
      checkKeys(args, ["jobId"]);
      const job = typeof args.jobId === "string" && jobs.get(args.jobId);
      if (!job) throw new Error("unknown_job");
      return { ...identity, ...job };
    }
    // ── Timeline edits on an existing clip (move / trim / split) ──────────────
    if (name === "timeline_move_clip" || name === "timeline_trim_clip" || name === "timeline_split_clip") {
      if (args.session !== session || args.projectId !== projectId || args.revision !== identity.revision) throw new Error("refresh_project_state");
      const clipId = args.clipId;
      if (typeof clipId !== "string" || !clipId) throw new Error("invalid_arguments");
      const clip = clips.find((c) => c.id === clipId);
      if (!clip) throw new Error("unknown_clip");
      const track = tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) throw new Error("invalid_arguments");
      const history = useHistoryStore.getState();

      if (name === "timeline_move_clip") {
        checkKeys(args, ["session", "projectId", "revision", "clipId", "startTime", "trackId"]);
        const { startTime, trackId } = args;
        if (typeof startTime !== "number" || !Number.isFinite(startTime) || startTime < 0 || startTime > 86400 ||
            (trackId !== undefined && (typeof trackId !== "string" || !trackId))) throw new Error("invalid_arguments");
        const toTrackId = typeof trackId === "string" ? trackId : clip.trackId;
        if (toTrackId !== clip.trackId && !tracks.some((t) => t.id === toTrackId && !t.locked)) throw new Error("invalid_arguments");
        history.execute(new MoveClipCommand(clip.id, clip.trackId, toTrackId, clip.startTime, startTime));
        return { ...identity, clipId: clip.id, revision: revision() };
      }

      if (name === "timeline_trim_clip") {
        checkKeys(args, ["session", "projectId", "revision", "clipId", "side", "deltaTime"]);
        const { side, deltaTime } = args;
        if ((side !== "left" && side !== "right") || typeof deltaTime !== "number" || !Number.isFinite(deltaTime)) throw new Error("invalid_arguments");
        const trimIn = clip.trimIn ?? 0;
        const trimOut = clip.trimOut ?? clip.duration;
        const MIN = 0.05;
        let newTrimIn = trimIn, newTrimOut = trimOut;
        if (side === "right") {
          newTrimOut = Math.max(trimIn + MIN, trimOut + deltaTime);
        } else {
          newTrimIn = Math.min(trimOut - MIN, Math.max(0, trimIn + deltaTime));
        }
        const newDuration = newTrimOut - newTrimIn;
        history.execute(new TrimClipCommand(clip.id, trimIn, trimOut, clip.duration, newTrimIn, newTrimOut, newDuration));
        return { ...identity, clipId: clip.id, revision: revision() };
      }

      // timeline_split_clip
      checkKeys(args, ["session", "projectId", "revision", "clipId", "time"]);
      const { time } = args;
      if (typeof time !== "number" || !Number.isFinite(time) || time <= clip.startTime || time >= clip.startTime + clip.duration) throw new Error("invalid_arguments");
      history.execute(new SplitClipCommand(clip.id, time, project.frameRate, clip));
      return { ...identity, clipId: clip.id, revision: revision() };
    }

    // ── Re-synthesize an existing VOICEVOX clip ───────────────────────────────
    if (name === "vv_update_dialogue") {
      checkKeys(args, ["session", "projectId", "revision", "clipId", "text", "styleId"]);
      if (args.session !== session || args.projectId !== projectId || args.revision !== identity.revision) throw new Error("refresh_project_state");
      const { clipId, text, styleId } = args;
      if (typeof clipId !== "string" || !clipId ||
          (text !== undefined && (typeof text !== "string" || !text.trim() || Array.from(text).length > 2000)) ||
          (styleId !== undefined && (typeof styleId !== "number" || !Number.isSafeInteger(styleId) || styleId < 0))) {
        throw new Error("invalid_arguments");
      }
      const original = clips.find((c) => c.id === clipId);
      if (!original?.voicevox) throw new Error("invalid_vv_clip");
      if (Array.from(jobs.values()).some((job) => job.status === "pending")) throw new Error("synthesis_busy");
      const oldestUpdate = jobs.keys().next().value;
      if (jobs.size >= 100 && oldestUpdate) jobs.delete(oldestUpdate);
      const jobId = crypto.randomUUID();
      const current = () => currentSession() && revision() === identity.revision;
      jobs.set(jobId, { status: "pending" });
      void (async () => {
        if (!current()) throw new Error("refresh_project_state");
        const base = original.voicevox as VoicevoxSpeech;
        const preset = styleId === undefined ? base : await resolvePreset(styleId);
        const speech: VoicevoxSpeech = { ...preset, text: typeof text === "string" ? text.trim() : base.text };
        const fresh = useTimelineStore.getState().clips.find((c) => c.id === clipId);
        if (!fresh) throw new Error("refresh_project_state");
        const clip = await generateSpeechClip(speech, fresh, current);
        jobs.set(jobId, { status: "done", clipId: clip.id, trackId: clip.trackId, duration: clip.duration });
      })().catch((reason) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        const error = !current() ? "refresh_project_state" :
          /^(voicevox_[a-z_]+|unknown_style|invalid_vv_clip|refresh_project_state)$/.test(message) ? message : "synthesis_failed";
        jobs.set(jobId, { status: "failed", error });
      });
      return { jobId };
    }

    if (name !== "vv_add_dialogue") throw new Error("unknown_tool");
    checkKeys(args, ["session", "projectId", "revision", "trackId", "styleId", "text", "startTime"]);
    if (args.session !== session || args.projectId !== projectId || args.revision !== identity.revision) throw new Error("refresh_project_state");
    const { trackId, text, startTime, styleId } = args;
    if (typeof text !== "string" || !text.trim() || Array.from(text).length > 2000 ||
        typeof startTime !== "number" || !Number.isFinite(startTime) || startTime < 0 || startTime > 86400 ||
        (trackId !== undefined && (typeof trackId !== "string" || !trackId)) ||
        (styleId !== undefined && (typeof styleId !== "number" || !Number.isSafeInteger(styleId) || styleId < 0))) {
      throw new Error("invalid_arguments");
    }
    const lane = tracks.find((track) => track.id === trackId);
    if (trackId && (!lane?.voicevoxPreset || lane.locked || lane.type !== "audio")) throw new Error("invalid_vv_track");
    if (Array.from(jobs.values()).some((job) => job.status === "pending")) throw new Error("synthesis_busy");
    const oldest = jobs.keys().next().value;
    if (jobs.size >= 100 && oldest) jobs.delete(oldest);
    const jobId = crypto.randomUUID();
    const current = () => currentSession() && revision() === identity.revision;
    jobs.set(jobId, { status: "pending" });
    void resolvePreset(styleId, lane?.voicevoxPreset).then(async (preset) => {
      if (!current()) throw new Error("refresh_project_state");
      const placement = { trackId, startTime: Math.round(startTime * project.frameRate) / project.frameRate };
      const clip = await generateSpeechClip({ ...preset, text: text.trim() }, undefined, current, placement);
      jobs.set(jobId, { status: "done", clipId: clip.id, trackId: clip.trackId, duration: clip.duration });
    }).catch((reason) => {
      const message = reason instanceof Error ? reason.message : String(reason);
      const error = !current() ? "refresh_project_state" :
        /^(voicevox_[a-z_]+|unknown_style|refresh_project_state)$/.test(message) ? message : "synthesis_failed";
      jobs.set(jobId, { status: "failed", error });
    });
    return { jobId };
  }

  return { call, dispose: () => { connected = false; jobs.clear(); } };
}
