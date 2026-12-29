import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { useI18n } from "@/i18n";
import { loadKanaPhrases } from "./voicevox";

/**
 * Normalize an edited reading toward VOICEVOX katakana: convert hiragana to
 * katakana and the long-vowel mark 'ー' stays, dropping anything that is not a
 * kana, the accent mark `'`, a prolonged-sound mark or `?`. A mistyped hiragana
 * reading is corrected to katakana so the engine accepts it.
 */
export function toKatakana(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    // Hiragana U+3041–U+3096 -> Katakana by +0x60.
    if (code >= 0x3041 && code <= 0x3096) {
      out += String.fromCodePoint(code + 0x60);
    } else if ((code >= 0x30a1 && code <= 0x30fa) || ch === "ー" || ch === "'" || ch === "?") {
      out += ch;
    }
    // else: drop kanji, latin, spaces, punctuation the engine would reject.
  }
  return out;
}

/** Add the accent mark VOICEVOX requires when a reading only changes kana. */
export function normalizeKanaReading(input: string): string {
  const kana = toKatakana(input);
  if (!kana || kana.includes("'")) return kana;
  return kana.endsWith("?") ? `${kana.slice(0, -1)}'?` : `${kana}'`;
}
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

/** Plain mora text of a phrase (no accent mark), for building merge/split kana. */
function moraText(phrase: AccentPhrase): string {
  return phrase.moras.map((m) => m.text).join("");
}

/**
 * VOICEVOX-style accent editor: one column per mora, bars show high/low, a dot
 * marks the nucleus. Click a mora to move the nucleus; click the spaces to
 * merge or split phrases, and edit the katakana reading below.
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
  const [rebuilding, setRebuilding] = useState(false);

  function toggle(phraseIndex: number, moraIndex: number) {
    if (!onChange) return;
    onChange(phrases.map((p, i) => (i === phraseIndex ? setAccent(p, moraIndex) : p)));
  }

  // Re-derive one or more phrases from kana strings through the engine, then
  // splice them in place of `count` phrases starting at `at`. The engine fixes
  // moras and accent; an empty or rejected reading leaves the phrases as they
  // were. Readings are katakana-normalized so a mistyped hiragana still works.
  async function rederive(at: number, count: number, kanas: string[]) {
    if (!onChange || rebuilding) return;
    const cleaned = kanas.map((k) => normalizeKanaReading(k).trim()).filter(Boolean);
    if (!cleaned.length) return;
    setRebuilding(true);
    try {
      const rebuilt: AccentPhrase[] = [];
      for (const kana of cleaned) {
        const result = (await loadKanaPhrases(kana, styleId)) as AccentPhrase[];
        const phrase = result?.[0];
        if (!phrase?.moras?.length) return; // reject the whole edit on a bad part
        rebuilt.push({ ...phrase });
      }
      // A reading edit must not remove punctuation pauses owned by the last
      // replaced phrase. Merge/split keep that pause on their new last phrase.
      const oldTail = phrases[at + count - 1];
      if (oldTail?.pause_mora && rebuilt.length) {
        rebuilt[rebuilt.length - 1] = { ...rebuilt[rebuilt.length - 1], pause_mora: oldTail.pause_mora };
      }
      onChange([...phrases.slice(0, at), ...rebuilt, ...phrases.slice(at + count)]);
    } catch {
      // Invalid kana or engine offline: keep the phrases unchanged.
    } finally {
      setRebuilding(false);
    }
  }

  function commitKana(phraseIndex: number, kana: string) {
    const normalized = normalizeKanaReading(kana);
    if (!normalized.trim() || normalized === phraseToKana(phrases[phraseIndex])) return;
    void rederive(phraseIndex, 1, [normalized]);
  }

  // Merge two neighboring phrases: concatenate their plain kana, re-derive one.
  function mergeAt(gapIndex: number) {
    const right = phrases[gapIndex + 1];
    const kana = moraText(phrases[gapIndex]) + moraText(right) + (right.is_interrogative ? "?" : "");
    void rederive(gapIndex, 2, [kana]);
  }

  // Split a phrase between mora `mi` and `mi+1`: re-derive two phrases.
  function splitAt(phraseIndex: number, mi: number) {
    const texts = phrases[phraseIndex].moras.map((m) => m.text);
    const left = texts.slice(0, mi + 1).join("");
    const right = texts.slice(mi + 1).join("") + (phrases[phraseIndex].is_interrogative ? "?" : "");
    if (!left || !right) return;
    void rederive(phraseIndex, 1, [left, right]);
  }

  return (
    <div className="rounded-md border border-border-default bg-surface-elevated p-3">
      <div className="flex items-start gap-1 overflow-x-auto pt-5" data-testid="accent-editor">
        {phrases.map((phrase, pi) => (
          <div key={pi} className="flex items-start">
            {pi > 0 && (
              <button
                type="button"
                disabled={!onChange || rebuilding}
                onClick={() => mergeAt(pi - 1)}
                aria-label={t("voicevox.accentMerge")}
                title={t("voicevox.accentMerge")}
                className="group mx-0.5 flex h-16 w-3 items-center justify-center rounded hover:bg-accent-primary/15 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="h-10 w-px bg-border-default group-hover:bg-accent-primary" />
              </button>
            )}
            <div className="flex flex-col items-center">
              <div className="flex items-end" style={{ height: 64 }}>
                {phrase.moras.map((mora, mi) => {
                  const high = isHigh(mi, phrase.accent);
                  const isNucleus = mi + 1 === phrase.accent && phrase.accent < phrase.moras.length + 0.5 && high;
                  const canSplit = mi < phrase.moras.length - 1;
                  return (
                    <div key={mi} className="flex items-end">
                      <button
                        type="button"
                        onClick={() => toggle(pi, mi)}
                        className="flex h-full flex-col items-center justify-end outline-none"
                        aria-label={t(high ? "voicevox.accentHigh" : "voicevox.accentLow", { mora: mora.text })}
                      >
                        <span className="relative" style={{ width: 28 }}>
                          {isNucleus && (
                            <span className="absolute -top-4 left-0 right-0 z-10 text-center text-[10px] text-accent-primary">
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
                      {canSplit && (
                        <button
                          type="button"
                          disabled={!onChange || rebuilding}
                          onClick={() => splitAt(pi, mi)}
                          aria-label={t("voicevox.accentSplit")}
                          title={t("voicevox.accentSplit")}
                          className="group flex h-16 w-2 items-center justify-center self-start disabled:cursor-default"
                        >
                          <span className="h-10 w-px bg-transparent group-hover:bg-accent-primary/70" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <KanaInput
                value={phraseToKana(phrase)}
                disabled={!onChange || rebuilding}
                label={t("voicevox.accentReading")}
                onCommit={(kana) => commitKana(pi, kana)}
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
          if (e.key === "Enter") { e.preventDefault(); const k = normalizeKanaReading(draft); setDraft(k); onCommit(k); }
          if (e.key === "Escape") { e.preventDefault(); setDraft(value); }
        }}
        onCompositionEnd={(e) => setDraft(toKatakana(e.currentTarget.value))}
        onBlur={() => { const k = normalizeKanaReading(draft); setDraft(k); onCommit(k); }}
      />
    </div>
  );
}
