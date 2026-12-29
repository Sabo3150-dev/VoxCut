import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Check, Loader2, Music2, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { pixelToTime, timeToPixel } from "@/lib/timeline/timelineViewport";
import { useTimelineStore } from "@/store/timelineStore";
import type { Track } from "@/types";
import { useVoicevoxDraftStore, type DialogueEdit } from "./draft";
import { enqueueSpeechClip, estimateSpeechDuration, generateSpeechClip, loadAudioQuery, speakerIconUrl, speechErrorKey } from "./voicevox";
import { useSettingsStore } from "@/store/settingsStore";
import { AccentEditor, type AccentPhrase } from "./AccentEditor";

type Preset = NonNullable<Track["voicevoxPreset"]>;

export function openDialogueAtPointer(event: MouseEvent<HTMLDivElement>, trackId: string, pixelsPerSecond: number, frameRate: number) {
  const target = event.target as HTMLElement;
  if (target.closest("button, input, [data-dialogue-editor]")) return;
  const clipElement = target.closest<HTMLElement>("[data-clip-id]");
  const clips = useTimelineStore.getState().clips;
  const original = clipElement ? clips.find((clip) => clip.id === clipElement.dataset.clipId && clip.trackId === trackId) : undefined;
  if (clipElement && !original?.voicevox) return;
  const seconds = pixelToTime(event.clientX - event.currentTarget.getBoundingClientRect().left, pixelsPerSecond);
  const startTime = original ? original.startTime : Math.max(0, Math.round(seconds * frameRate) / frameRate);
  event.stopPropagation();
  useVoicevoxDraftStore.getState().open({
    trackId, startTime, text: original?.voicevox?.text ?? "", original,
  });
}

export function VoicevoxLane({ track, preset, pixelsPerSecond }: { track: Track; preset: Preset; pixelsPerSecond: number }) {
  const { t } = useI18n();
  const edit = useVoicevoxDraftStore((state) => state.edit?.trackId === track.id ? state.edit : null);
  const revision = useVoicevoxDraftStore((state) => state.revision);
  const empty = useTimelineStore((state) => !state.clips.some((clip) => clip.trackId === track.id));
  if (edit) return <DialogueInput key={revision} edit={edit} preset={edit.original?.voicevox ?? preset} pixelsPerSecond={pixelsPerSecond} />;
  if (!empty) return null;
  return (
    <span className="pointer-events-none absolute inset-y-0 flex items-center gap-2 text-xs text-text-muted" style={{ left: timeToPixel(0, pixelsPerSecond) + 8 }}>
      <span className="font-medium text-accent-primary">{preset.speakerName} · {preset.styleName}</span>
      {t("voicevox.hint")}
    </span>
  );
}

function DialogueInput({ edit, preset, pixelsPerSecond }: { edit: DialogueEdit; preset: Preset; pixelsPerSecond: number }) {
  const { t } = useI18n();
  const [text, setText] = useState(edit.text);
  const [queryDuration, setQueryDuration] = useState<number | null>(null);
  const [accentPhrases, setAccentPhrases] = useState<AccentPhrase[] | null>(null);
  const [showAccent, setShowAccent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  const scrollLeft = useTimelineStore((state) => state.scrollLeft);
  const viewportWidth = useTimelineStore((state) => state.viewportWidth);
  const loadRevision = useTimelineStore((state) => state.projectLoadRevision);
  const clipInterval = useSettingsStore((state) => state.voicevoxClipInterval);
  const close = () => useVoicevoxDraftStore.getState().close(edit);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [edit]);

  const openedRevision = useRef(loadRevision);
  useEffect(() => {
    if (loadRevision !== openedRevision.current) useVoicevoxDraftStore.getState().close(edit);
  }, [edit, loadRevision]);

  // Keep keystrokes instant with the local estimate, then replace it with the
  // engine's mora/phoneme/pause-aware duration once typing pauses. Tauri invoke
  // cannot be aborted, so ignore stale replies with the effect-local flag.
  useEffect(() => {
    const value = text.trim();
    setQueryDuration(null);
    if (!value) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void loadAudioQuery({ ...preset, text: value })
        .then(({ duration, query }) => {
          if (cancelled) return;
          if (Number.isFinite(duration) && duration > 0) setQueryDuration(duration);
          const phrases = query?.accentPhrases ?? query?.accent_phrases;
          if (Array.isArray(phrases)) setAccentPhrases(phrases as AccentPhrase[]);
        })
        .catch(() => {
          // VOICEVOX may be starting or offline. Keep the immediate estimate.
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    text,
    preset.speakerUuid,
    preset.speakerName,
    preset.styleId,
    preset.styleName,
    preset.speed,
    preset.pitch,
    preset.intonation,
  ]);

  const duration = queryDuration ?? estimateSpeechDuration(text, preset.speed);

  async function submit() {
    const value = text.trim();
    if (!value) return;

    // Re-editing an existing clip stays blocking: the clip is replaced in place,
    // so a second submit must not race the first.
    if (edit.original) {
      if (active.current) return;
      active.current = true;
      setBusy(true);
      setError("");
      const current = () => useVoicevoxDraftStore.getState().edit === edit;
      try {
        await generateSpeechClip(
          { ...preset, text: value, accentPhrases: accentPhrases ?? undefined },
          edit.original,
          current,
          edit,
        );
        close();
      } catch (reason) {
        if (current()) {
          active.current = false;
          setBusy(false);
          setError(t(speechErrorKey(reason)));
          input.current?.focus();
        }
      }
      return;
    }

    // New dialogue: fire synthesis onto the serial queue and immediately reopen
    // the editor at the estimated end so the next line can be typed while this
    // one synthesizes. The queue commits each clip at its real length in order.
    setError("");
    // Auto-append: the clip is committed right after the track's last clip (its
    // REAL end) plus the interval, so a queue stays evenly spaced no matter how
    // far the char-count estimate was off. `startTime` is only the floor.
    const placement = { trackId: edit.trackId, startTime: edit.startTime, append: true, gap: clipInterval };
    void enqueueSpeechClip({ ...preset, text: value }, undefined, () => true, placement)
      .then((clip) => {
        // Snap the still-empty editor to the clip's real end + interval.
        const store = useVoicevoxDraftStore.getState();
        const open = store.edit;
        if (open && open.trackId === edit.trackId && !open.original && !open.text.trim()) {
          const nextStart = clip.startTime + clip.duration + clipInterval;
          if (open.startTime < nextStart) store.open({ trackId: edit.trackId, startTime: nextStart, text: "" });
        }
      })
      .catch((reason) => {
        // On failure, restore the failed text into the open editor for this track
        // so the user can fix and retry without retyping.
        const store = useVoicevoxDraftStore.getState();
        if (store.edit?.trackId === edit.trackId) {
          const target = store.edit.text.trim() ? store.edit : { trackId: edit.trackId, startTime: edit.startTime, text: value };
          store.open(target);
        }
        setError(t(speechErrorKey(reason)));
      });
    const nextStart = edit.startTime + duration + clipInterval;
    useVoicevoxDraftStore.getState().open({ trackId: edit.trackId, startTime: nextStart, text: "" });
  }

  const left = timeToPixel(edit.startTime, pixelsPerSecond);
  const width = timeToPixel(edit.startTime + duration, pixelsPerSecond) - left;
  const icon = speakerIconUrl(preset.icon);
  const formLeft = Math.max(scrollLeft, Math.min(left, scrollLeft + viewportWidth - 330));

  return (
    <div
      data-timeline-interactive="true"
      data-dialogue-editor
      className="absolute inset-0 z-[45] pointer-events-none"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape") { event.preventDefault(); close(); }
        if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          void submit();
        }
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div data-testid="voicevox-live-estimate" className="absolute inset-y-0 rounded border-2 border-dashed border-accent-primary bg-accent-primary/20" style={{ left, width: Math.max(2, width) }} />
      <div
        className="pointer-events-auto absolute top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-md border border-accent-primary bg-surface-raised px-1 py-0.5 text-xs text-text-primary shadow-lg"
        style={{ left: formLeft, width: Math.min(330, viewportWidth || 330) }}
      >
        <span className="flex max-w-24 items-center gap-1 text-text-muted" title={preset.styleName}>
          {icon && <img className="size-5 rounded-full" src={icon} alt="" />}
          <span className="truncate">{preset.speakerName}</span>
        </span>
        <input
          ref={input}
          className="min-w-0 flex-1 rounded bg-surface-input px-2 py-1 outline-none focus:ring-1 focus:ring-accent-primary"
          aria-label={t("voicevox.dialogue")}
          placeholder={t("voicevox.dialogue")}
          maxLength={2000}
          value={text}
          readOnly={busy}
          onChange={(event) => { setText(event.target.value); setError(""); }}
        />
        <button type="button"
          className={`rounded p-1 hover:bg-surface-hover disabled:opacity-40 ${showAccent ? "text-accent-primary" : ""}`}
          disabled={!accentPhrases}
          aria-label={t("voicevox.accentEdit")}
          title={t("voicevox.accentEdit")}
          onClick={() => setShowAccent((v) => !v)}>
          <Music2 size={14} />
        </button>
        <button type="button" className="rounded bg-accent-primary p-1 text-white disabled:opacity-50" disabled={!text.trim() || busy}
          aria-label={t(busy ? "properties.tts.synthesizing" : edit.original ? "voicevox.regenerate" : "voicevox.add")}
          onClick={() => void submit()}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
        </button>
        <button type="button" className="rounded p-1 hover:bg-surface-hover" aria-label={t("common.actions.cancel")} onClick={close}><X size={14} /></button>
        {error && <p className="absolute left-0 bottom-full w-full rounded bg-surface-raised px-2 py-1 text-amber-400 shadow-lg" role="alert">{error}</p>}
        {showAccent && accentPhrases && (
          <div
            className="pointer-events-auto absolute left-0 top-full z-[46] mt-1 w-max max-w-[520px] shadow-lg"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <AccentEditor phrases={accentPhrases} styleId={preset.styleId} onChange={setAccentPhrases} />
          </div>
        )}
      </div>
    </div>
  );
}
