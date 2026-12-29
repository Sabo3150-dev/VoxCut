import { timeToPixel } from "@/lib/timeline/timelineViewport";
import type { VoicevoxDraft } from "./draft";

export function VoicevoxDraftClip({ draft, pixelsPerSecond }: { draft: VoicevoxDraft; pixelsPerSecond: number }) {
  const left = timeToPixel(draft.startTime, pixelsPerSecond);
  const width = timeToPixel(draft.startTime + draft.duration, pixelsPerSecond) - left;
  return <div data-testid="voicevox-draft-clip" className="pointer-events-none absolute top-1 bottom-1 z-20 rounded border-2 border-dashed border-accent-primary bg-accent-primary/25 text-[10px] text-text-primary px-1 overflow-hidden whitespace-nowrap" style={{ left, width: Math.max(1, width) }}>{draft.label}</div>;
}
