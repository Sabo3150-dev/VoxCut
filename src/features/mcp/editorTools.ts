import { getPlaybackClock } from "@/core/playback";
import { generateSpeechClip, loadSpeakerIcons, loadSpeakers, type VoicevoxSpeech } from "@/features/voicevox/voicevox";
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
