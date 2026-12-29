import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { useI18n } from "@/i18n";
import { loadKanaPhrases } from "./voicevox";

/** One mora as VOICEVOX returns it in audio_query.accentPhrases[].moras[]. */
export interface Mora {
  text: string;
  consonant?: string | null;
  consonant_length?: number | null;
  vowel: string;
  vowel_length: number;
  pitch: number;
}

/** One accent phrase (文節) from VOICEVOX audio_query.accentPhrases[]. */
export interface AccentPhrase {
  moras: Mora[];
  /** 1-based accent nucleus. VOICEVOX uses `moras.length` to mean 平板 (no drop). */
  accent: number;
  pause_mora?: Mora | null;
  is_interrogative?: boolean;
}

/**
 * Set a phrase's accent nucleus. One click on a mora:
 *  - clicking the current nucleus toggles to 平板 (accent = length), then back to 1.
 *  - clicking any other mora moves the nucleus there.
 * VOICEVOX forbids a 1-mora phrase from being 平板, so it stays at 1 there.
 */
export function setAccent(phrase: AccentPhrase, moraIndex: number): AccentPhrase {
  const len = phrase.moras.length;
  const next = moraIndex + 1; // accent is 1-based
  let accent: number;
  if (next === phrase.accent) {
    accent = phrase.accent === len ? 1 : len; // toggle flat <-> head
    if (len === 1) accent = 1;
  } else {
    accent = next;
  }
  return { ...phrase, accent };
}

/** Is this mora high, given the phrase's 1-based accent nucleus? */
export function isHigh(index: number, accent: number): boolean {
  // mora 1 (index 0) is low unless the nucleus is on it; then it rises to the
  // nucleus and drops right after. Standard Japanese accent rule.
  if (index === 0) return accent === 1;
  return index + 1 <= accent;
}

/**
 * Build the editable katakana reading for one phrase, in VOICEVOX's AquesTalk
 * form: the mora texts joined, with `'` right after the accent nucleus and `?`
 * appended for an interrogative phrase. This is the string the kana input shows
 * and the string `voicevox_kana_phrases` parses back.
 */
export function phraseToKana(phrase: AccentPhrase): string {
  let out = "";
  phrase.moras.forEach((mora, i) => {
    out += mora.text;
    if (i + 1 === phrase.accent) out += "'";
  });
  if (phrase.is_interrogative) out += "?";
  return out;
}

/**
 * VOICEVOX-style accent editor: one column per mora, bars show high/low, a dot
 * marks the nucleus. Click a mora to move the nucleus. Read-only here until the
 * parent wires onChange; this renders the shape for review.
 */
export function AccentEditor({
  phrases,
  styleId,
  onChange,
}: {
  phrases: AccentPhrase[];
  styleId: number;
  onChange?: (phrases: AccentPhrase[]) => void;
}) {
  const { t } = useI18n();

  function toggle(phraseIndex: number, moraIndex: number) {
    if (!onChange) return;
    onChange(phrases.map((p, i) => (i === phraseIndex ? setAccent(p, moraIndex) : p)));
  }

  async function commitKana(phraseIndex: number, kana: string) {
    if (!onChange) return;
    const trimmed = kana.trim();
    if (!trimmed || trimmed === phraseToKana(phrases[phraseIndex])) return;
    try {
      // The engine re-reads one phrase; it returns an array, we take phrase 0.
      const result = (await loadKanaPhrases(trimmed, styleId)) as AccentPhrase[];
      const rebuilt = result?.[0];
      if (!rebuilt?.moras?.length) return;
      onChange(phrases.map((p, i) => (i === phraseIndex ? { ...rebuilt } : p)));
    } catch {
      // Invalid kana or engine offline: keep the current phrase unchanged.
    }
  }

  return (
    <div className="rounded-md border border-border-default bg-surface-elevated p-3">
      <div className="flex items-start gap-4 overflow-x-auto pt-5" data-testid="accent-editor">
        {phrases.map((phrase, pi) => (
          <div key={pi} className="flex items-start gap-4">
            {pi > 0 && <div className="mb-6 w-px self-stretch bg-border-default" />}
            <div className="relative flex flex-col items-center">
              <span className="absolute -top-5 left-0 right-0 text-center text-[10px] text-text-muted">
                {t("voicevox.accentPhrase", { n: pi + 1 })}
              </span>
              <div className="flex items-end gap-1" style={{ height: 64 }}>
                {phrase.moras.map((mora, mi) => {
                  const high = isHigh(mi, phrase.accent);
                  const isNucleus = mi + 1 === phrase.accent && phrase.accent < phrase.moras.length + 0.5 && high;
                  return (
                    <button
                      type="button"
                      key={mi}
                      onClick={() => toggle(pi, mi)}
                      className="flex h-full flex-col items-center justify-end outline-none"
                      aria-label={t(high ? "voicevox.accentHigh" : "voicevox.accentLow", { mora: mora.text })}
                    >
                      <span className="relative" style={{ width: 28 }}>
                        {isNucleus && (
                          <span className="absolute -top-4 left-0 right-0 text-center text-[10px] text-accent-primary">
                            ●
                          </span>
                        )}
                        <span
                          className={`block rounded-t ${high ? "bg-accent-primary" : "bg-surface-sunken"}`}
                          style={{ height: high ? 48 : 20 }}
                        />
                      </span>
                      <span className="mt-1 text-xs text-text-primary">{mora.text}</span>
                    </button>
                  );
                })}
              </div>
              <KanaInput
                value={phraseToKana(phrase)}
                disabled={!onChange}
                label={t("voicevox.accentReading")}
                onCommit={(kana) => void commitKana(pi, kana)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Editable katakana reading for one phrase. Commits on Enter or blur, reverting
 * to the engine-derived reading when the parent replaces the phrase. The accent
 * mark `'` is allowed so a nucleus can be set from the reading too.
 */
function KanaInput({
  value,
  label,
  disabled,
  onCommit,
}: {
  value: string;
  label: string;
  disabled?: boolean;
  onCommit: (kana: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Follow the engine's reading when the phrase is rebuilt or the accent moves.
  useEffect(() => setDraft(value), [value]);

  return (
    <div className="mt-2 flex items-center gap-1">
      <Pencil size={11} className="text-text-muted" aria-hidden />
      <input
        className="w-[max(96px,100%)] min-w-0 rounded bg-surface-input px-1 py-0.5 text-center text-xs outline-none focus:ring-1 focus:ring-accent-primary disabled:opacity-50"
        aria-label={label}
        value={draft}
        disabled={disabled}
        maxLength={300}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); onCommit(draft); }
          if (e.key === "Escape") { e.preventDefault(); setDraft(value); }
        }}
        onBlur={() => onCommit(draft)}
      />
    </div>
  );
}
