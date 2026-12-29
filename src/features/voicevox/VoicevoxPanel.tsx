import { useEffect, useRef, useState } from "react";
import { ChevronDown, Mic, Play, RefreshCw, UserRound, Volume2 } from "lucide-react";
import { useI18n } from "@/i18n";
import type { Clip } from "@/types";
import { getPlaybackClock } from "@/core/playback";
import { useTimelineStore } from "@/store/timelineStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoicevoxDraftStore } from "./draft";
import { speechErrorKey, addSpeechTrack, estimateSpeechDuration, generateSpeechClip, loadAudioQuery, loadSpeakerIcons, loadSpeakers, previewSpeech, speakerIconUrl, type Speaker, type SpeakerIcon, type VoicevoxSpeech } from "./voicevox";
import { AccentEditor, type AccentPhrase } from "./AccentEditor";

export function VoicevoxPanel({ clip }: { clip?: Clip }) {
  const { t } = useI18n();
  const saved = clip?.voicevox;
  const [text, setText] = useState(saved?.text ?? "");
  const [speakerUuid, setSpeakerUuid] = useState(saved?.speakerUuid ?? "");
  const [styleId, setStyleId] = useState(saved?.styleId ?? -1);
  const [speed, setSpeed] = useState(saved?.speed ?? 1);
  const [pitch, setPitch] = useState(saved?.pitch ?? 0);
  const [intonation, setIntonation] = useState(saved?.intonation ?? 1);
  const [accentPhrases, setAccentPhrases] = useState<AccentPhrase[] | null>(
    Array.isArray(saved?.accentPhrases) ? saved.accentPhrases as AccentPhrase[] : null,
  );
  const accentIdentityRef = useRef(
    Array.isArray(saved?.accentPhrases)
      ? `${saved?.text ?? ""}\u0000${saved?.speakerUuid ?? ""}\u0000${saved?.styleId ?? -1}`
      : "",
  );
  const [showAccent, setShowAccent] = useState(false);
  const clipInterval = useSettingsStore((state) => state.voicevoxClipInterval);
  const setClipInterval = useSettingsStore((state) => state.setVoicevoxClipInterval);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [icons, setIcons] = useState<SpeakerIcon[]>([]);
  const [status, setStatus] = useState<"connecting" | "ready" | "offline">("connecting");
  const [busy, setBusy] = useState<"preview" | "generate" | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mounted = useRef(false);
  const draftOwner = clip?.id ?? "new-voicevox";

  const speaker = speakers.find((item) => item.speaker_uuid === speakerUuid);
  const style = speaker?.styles.find((item) => item.id === styleId);
  const icon = icons.find((item) => item.id === styleId)?.icon ?? (saved?.speakerUuid === speakerUuid && saved.styleId === styleId ? saved.icon : undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStatus("connecting");
    setError("");
    loadSpeakers().then((items) => {
      if (cancelled) return;
      setSpeakers(items);
      const chosen = speakerUuid ? items.find((item) => item.speaker_uuid === speakerUuid) : items[0];
      if (chosen) {
        setSpeakerUuid(chosen.speaker_uuid);
        setStyleId(styleId < 0 ? chosen.styles[0]?.id ?? -1 : chosen.styles.some((item) => item.id === styleId) ? styleId : -1);
      } else {
        setSpeakerUuid("");
        setStyleId(-1);
      }
      setStatus("ready");
    }).catch(() => { if (!cancelled) setStatus("offline"); });
    return () => { cancelled = true; };
  }, [attempt]);

  useEffect(() => {
    let cancelled = false;
    setIcons([]);
    if (speakerUuid && status === "ready") {
      loadSpeakerIcons(speakerUuid).then((items) => { if (!cancelled) setIcons(items); }).catch(() => { /* speaker names remain available */ });
    }
    return () => { cancelled = true; };
  }, [speakerUuid, status]);

  useEffect(() => {
    const duration = estimateSpeechDuration(text, speed);
    if (!duration || (saved && text === saved.text && speed === saved.speed)) return;
    const timeline = useTimelineStore.getState();
    const startTime = clip?.startTime ?? Math.max(0, getPlaybackClock().time);
    const trackId = clip?.trackId ?? timeline.tracks.find((track) => track.voicevoxPreset && !track.locked && !timeline.clips.some((item) => item.trackId === track.id && item.startTime < startTime + duration && item.startTime + item.duration > startTime))?.id ?? null;
    useVoicevoxDraftStore.getState().show({ owner: draftOwner, trackId, startTime, duration, label: `${t("voicevox.estimate")} ${duration.toFixed(1)} s` });
    return () => useVoicevoxDraftStore.getState().clear(draftOwner);
  }, [text, speed, clip?.id, clip?.startTime, clip?.trackId, draftOwner, saved?.text, saved?.speed, t]);

  // Character-count estimate underestimates (kanji are several mora, pauses are
  // not counted). When typing pauses, audio_query corrects the draft width. For
  // a selected VV clip it also supplies the reading/accent data shown here.
  useEffect(() => {
    const value = text.trim();
    if (!value || !speaker || !style || status !== "ready") return;

    const identity = `${value}\u0000${speakerUuid}\u0000${styleId}`;
    const sameVoice = Boolean(
      saved && value === saved.text && speakerUuid === saved.speakerUuid && styleId === saved.styleId,
    );
    const preserveSavedAccent = Boolean(sameVoice && Array.isArray(saved?.accentPhrases));
    if (preserveSavedAccent) {
      accentIdentityRef.current = identity;
      setAccentPhrases(saved!.accentPhrases as AccentPhrase[]);
    } else if (clip && accentIdentityRef.current !== identity) {
      // Do not let accents from the old text/style reach regeneration while a
      // new query is in flight. Repeated effects for the same query keep the
      // result visible instead of flashing back to loading.
      accentIdentityRef.current = identity;
      setAccentPhrases(null);
    }

    const durationUnchanged = Boolean(saved && value === saved.text && speed === saved.speed);
    const needsAccent = Boolean(clip && !preserveSavedAccent);
    if (durationUnchanged && !needsAccent) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      loadAudioQuery({ text: value, speakerUuid, speakerName: speaker.name, styleId, styleName: style.name, speed, pitch, intonation })
        .then(({ duration, query }) => {
          if (cancelled) return;
          if (needsAccent && accentIdentityRef.current === identity) {
            const phrases = query?.accentPhrases ?? query?.accent_phrases;
            if (Array.isArray(phrases)) setAccentPhrases(phrases as AccentPhrase[]);
          }
          if (!duration || durationUnchanged) return;
          const draft = useVoicevoxDraftStore.getState().draft;
          if (draft?.owner !== draftOwner) return;
          useVoicevoxDraftStore.getState().show({ ...draft, duration, label: `${t("voicevox.estimate")} ${duration.toFixed(1)} s` });
        })
        .catch(() => { /* keep the local estimate and previous saved accent */ });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [
    text, speed, pitch, intonation, speakerUuid, styleId, status, clip?.id,
    draftOwner, saved?.text, saved?.speed, saved?.speakerUuid, saved?.styleId,
    saved?.accentPhrases, speaker?.name, style?.name, t,
  ]);

  function speech(sample = false): VoicevoxSpeech | null {
    if (!speaker || !style || (!sample && !text.trim())) return null;
    return {
      text: text.trim() || "こんにちは。",
      speakerUuid,
      speakerName: speaker.name,
      styleId,
      styleName: style.name,
      speed,
      pitch,
      intonation,
      icon: icon ?? undefined,
      accentPhrases: clip && accentPhrases ? accentPhrases : undefined,
    };
  }

  const reportError = (reason: unknown) => {
    setError(t(speechErrorKey(reason)));
  };

  async function play() {
    if (playing) {
      audioRef.current?.pause();
      audioRef.current = null;
      setPlaying(false);
      return;
    }
    const params = speech(true);
    if (!params) return;
    setBusy("preview"); setError("");
    try {
      const wav = await previewSpeech(params);
      if (!mounted.current) return;
      const audio = new Audio(`data:audio/wav;base64,${wav}`);
      audioRef.current = audio;
      audio.onended = () => { if (audioRef.current === audio) { audioRef.current = null; setPlaying(false); } };
      audio.onerror = () => { if (audioRef.current === audio) { audioRef.current = null; setPlaying(false); setError(t("voicevox.failed")); } };
      await audio.play();
      if (mounted.current && audioRef.current === audio) setPlaying(true);
    } catch (reason) { if (mounted.current) reportError(reason); }
    finally { if (mounted.current) setBusy(null); }
  }

  async function generate() {
    const params = speech();
    if (!params) return;
    audioRef.current?.pause(); setPlaying(false);
    setBusy("generate"); setError("");
    try {
      await generateSpeechClip(params, clip, () => mounted.current);
      if (!clip && mounted.current) setText("");
    } catch (reason) { if (mounted.current) reportError(reason); }
    finally { if (mounted.current) setBusy(null); }
  }

  function createLane() {
    const params = speech(true);
    if (!params) return;
    try {
      const track = addSpeechTrack(params);
      useVoicevoxDraftStore.getState().open({ trackId: track.id, startTime: Math.max(0, getPlaybackClock().time), text });
      setText("");
      setError("");
    } catch (reason) {
      reportError(reason);
    }
  }

  const valid = status === "ready" && Boolean(style) && text.trim().length > 0;
  const image = speakerIconUrl(icon);
  const selectClass = "w-full rounded border border-border-default bg-surface-input px-2 py-1.5 text-xs text-text-primary";
  return (
    <section className="min-h-0 overflow-y-auto space-y-2 p-2 text-xs text-text-primary" aria-label="VOICEVOX">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <Mic size={15} /> VOICEVOX
        </h3>
        <button
          type="button"
          className="flex items-center gap-1 text-text-muted hover:text-text-primary"
          disabled={busy !== null || status === "connecting"}
          onClick={() => setAttempt((value) => value + 1)}
        >
          <RefreshCw size={13} />{t("voicevox.reconnect")}
        </button>
      </div>
      <p role="status" className={status === "offline" ? "text-amber-400" : "text-text-muted"}>{t(`voicevox.${status}`)}</p>
      <fieldset disabled={busy !== null} className="space-y-2 min-w-0">
        <div className="flex gap-2 items-center">
          <div className="w-12 h-12 rounded-md bg-surface-elevated flex items-center justify-center shrink-0 overflow-hidden">
            {image ? <img src={image} alt="" className="w-full h-full object-contain" /> : <UserRound className="text-text-muted" />}
          </div>
          <div className="flex-1 min-w-0 space-y-1">
            <label className="block text-text-muted">{t("voicevox.speaker")}
              <select
                className={selectClass}
                value={speakerUuid}
                onChange={(event) => {
                  const item = speakers.find((candidate) => candidate.speaker_uuid === event.target.value);
                  setSpeakerUuid(event.target.value);
                  setStyleId(item?.styles[0]?.id ?? -1);
                }}
              >
                <option value="" disabled>{t("voicevox.speaker")}</option>
                {speakers.map((item) => (
                  <option key={item.speaker_uuid} value={item.speaker_uuid}>{item.name}</option>
                ))}
              </select>
            </label>
            <label className="block text-text-muted">{t("voicevox.style")}
              <select className={selectClass} value={styleId} onChange={(event) => setStyleId(Number(event.target.value))}>
                <option value={-1} disabled>{t("voicevox.style")}</option>
                {speaker?.styles.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <label className="block text-text-muted">{t("voicevox.dialogue")}
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
            rows={3}
            className={`${selectClass} resize-y mt-1`}
          />
        </label>
        {clip && (
          <div className="min-w-0 overflow-hidden rounded border border-border-default bg-surface-raised/30">
            <button
              type="button"
              className="flex w-full items-center justify-between px-2 py-1.5 text-left text-text-primary hover:bg-surface-hover"
              aria-expanded={showAccent}
              onClick={() => setShowAccent((value) => !value)}
            >
              <span>{t("voicevox.accentEdit")}</span>
              <ChevronDown size={14} className={`transition-transform ${showAccent ? "rotate-180" : ""}`} />
            </button>
            {showAccent && (
              <div className="min-w-0 border-t border-border-default p-1">
                {accentPhrases ? (
                  <AccentEditor phrases={accentPhrases} styleId={styleId} onChange={setAccentPhrases} />
                ) : (
                  <p className="px-2 py-3 text-center text-text-muted">{t("voicevox.connecting")}</p>
                )}
              </div>
            )}
          </div>
        )}
        <p className="text-text-muted tabular-nums">{t("voicevox.estimate")} {estimateSpeechDuration(text, speed).toFixed(1)} s</p>
        <label className="flex items-center justify-between gap-2 text-text-muted">
          <span>{t("voicevox.clipInterval")}</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.05}
            value={clipInterval}
            onChange={(event) => setClipInterval(Number(event.target.value))}
            className="w-20 rounded border border-border-default bg-surface-elevated px-2 py-1 text-right tabular-nums"
          />
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            className="flex items-center gap-1 rounded border border-border-default px-2 py-2 disabled:opacity-50"
            disabled={status !== "ready" || !style || busy !== null}
            onClick={() => void play()}
          >
            <Play size={13} />{t(playing ? "voicevox.stop" : "voicevox.preview")}
          </button>
          <button
            type="button"
            className="flex-1 flex items-center justify-center gap-2 rounded bg-accent-primary px-2 py-2 text-white disabled:opacity-50"
            disabled={!valid || busy !== null}
            onClick={() => void generate()}
          >
            <Volume2 size={14} />{busy ? t("properties.tts.synthesizing") : t(clip ? "voicevox.regenerate" : "voicevox.add")}
          </button>
        </div>
        {!clip && (
          <button
            type="button"
            disabled={status !== "ready" || !style || busy !== null}
            className="flex w-full items-center justify-center gap-2 rounded border border-border-default py-1.5 hover:bg-surface-raised disabled:opacity-50"
            onClick={createLane}
          >
            <Mic size={14} />{t("voicevox.addTrack")}
          </button>
        )}
        {[
          { label: "properties.tts.speechSpeed", value: speed, min: 0.5, max: 2, step: 0.05, set: setSpeed },
          { label: "properties.tts.pitch", value: pitch, min: -0.15, max: 0.15, step: 0.01, set: setPitch },
          { label: "voicevox.intonation", value: intonation, min: 0, max: 2, step: 0.05, set: setIntonation },
        ].map((control) => (
          <label key={control.label} className="block">
            <span className="flex justify-between text-text-muted">
              {t(control.label)}<span className="tabular-nums">{control.value.toFixed(2)}</span>
            </span>
            <input
              type="range"
              className="w-full accent-accent-primary"
              min={control.min}
              max={control.max}
              step={control.step}
              value={control.value}
              onChange={(event) => control.set(Number(event.target.value))}
            />
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="text-red-400">{error}</p>}
    </section>
  );
}
