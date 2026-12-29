import { describe, expect, it } from "vitest";
import { isHigh, normalizeKanaReading, phraseToKana, setAccent, toKatakana, type AccentPhrase } from "../AccentEditor";

function phrase(n: number, accent: number): AccentPhrase {
  return {
    moras: Array.from({ length: n }, (_, i) => ({ text: `m${i}`, vowel: "a", vowel_length: 0.1, pitch: 5 })),
    accent,
  };
}

describe("isHigh", () => {
  it("accent 1 (頭高): only the first mora is high", () => {
    const a = 1;
    expect(isHigh(0, a)).toBe(true);
    expect(isHigh(1, a)).toBe(false);
    expect(isHigh(2, a)).toBe(false);
  });

  it("accent 2 (中高): first low, up to the nucleus high, then low", () => {
    const a = 2;
    expect(isHigh(0, a)).toBe(false);
    expect(isHigh(1, a)).toBe(true);
    expect(isHigh(2, a)).toBe(false);
  });

  it("accent 3: rises then drops after the third mora", () => {
    const a = 3;
    expect(isHigh(0, a)).toBe(false);
    expect(isHigh(1, a)).toBe(true);
    expect(isHigh(2, a)).toBe(true);
    expect(isHigh(3, a)).toBe(false);
  });

  it("平板 (accent = length): first low, the rest stay high", () => {
    const a = 4;
    expect(isHigh(0, a)).toBe(false);
    expect(isHigh(1, a)).toBe(true);
    expect(isHigh(2, a)).toBe(true);
    expect(isHigh(3, a)).toBe(true);
  });
});

describe("setAccent", () => {
  it("moves the nucleus to the clicked mora (1-based)", () => {
    expect(setAccent(phrase(4, 1), 2).accent).toBe(3);
  });

  it("clicking the current nucleus toggles to 平板, then back to head", () => {
    const p = phrase(4, 2);
    const flat = setAccent(p, 1); // mora index 1 == accent 2
    expect(flat.accent).toBe(4); // 平板 = length
    const back = setAccent(flat, 3); // index 3 == accent 4 (current flat nucleus)
    expect(back.accent).toBe(1); // toggles flat -> head
  });

  it("a 1-mora phrase cannot be 平板; stays at 1", () => {
    expect(setAccent(phrase(1, 1), 0).accent).toBe(1);
  });
});

describe("phraseToKana", () => {
  const kana = (texts: string[], accent: number, interrogative = false): AccentPhrase => ({
    moras: texts.map((text) => ({ text, vowel: "a", vowel_length: 0.1, pitch: 5 })),
    accent,
    is_interrogative: interrogative,
  });

  it("joins mora texts and marks the nucleus with '", () => {
    expect(phraseToKana(kana(["キョ", "ウ", "ワ"], 1))).toBe("キョ'ウワ");
    expect(phraseToKana(kana(["キョ", "ウ", "ワ"], 3))).toBe("キョウワ'");
  });

  it("appends ? for an interrogative phrase", () => {
    expect(phraseToKana(kana(["ソ", "ウ"], 2, true))).toBe("ソウ'?");
  });
});

describe("kana normalization", () => {
  it("converts hiragana, including voiced kana, to katakana", () => {
    expect(toKatakana("こんにちは がっこう")).toBe("コンニチハガッコウ");
    expect(toKatakana("ゔぁ")).toBe("ヴァ");
  });

  it("keeps an explicit nucleus and adds one when omitted", () => {
    expect(normalizeKanaReading("きょう'わ")).toBe("キョウ'ワ");
    expect(normalizeKanaReading("きょうわ")).toBe("キョウワ'");
    expect(normalizeKanaReading("そう? ")).toBe("ソウ'?");
  });
});
