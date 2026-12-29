/**
 * Shift Clips Command
 *
 * Moves every clip on one track whose start is at or after a threshold by a
 * fixed delta. Used to ripple downstream clips when an edit changes a clip's
 * duration (e.g. VOICEVOX re-synthesis produces a longer or shorter take).
 *
 * The threshold is captured as an absolute time, so undo/redo shift exactly
 * the same clips regardless of where they sit after other edits. A clip is
 * matched by id at apply time, so a clip deleted meanwhile is simply skipped.
 */

import type { Command } from "../Command";
import { generateCommandId } from "../Command";
import type { Clip } from "@/types";

interface TimelineState {
  clips: Clip[];
  epoch: number;
}

export class ShiftClipsCommand implements Command {
  readonly id: string;
  readonly label: string;
  readonly timestamp: number;
  readonly undoable: boolean = true;

  private readonly clipIds: string[];

  /**
   * @param trackId   Track whose downstream clips move.
   * @param afterTime Clips with startTime >= this value move.
   * @param delta     Seconds to add to each matched clip's startTime.
   * @param excludeId Clip never moved (the one whose duration changed).
   * @param clips     Live clip list, used once to resolve which ids to move.
   */
  constructor(
    private readonly trackId: string,
    afterTime: number,
    private readonly delta: number,
    excludeId: string,
    clips: Clip[],
  ) {
    this.id = generateCommandId();
    this.label = "Ripple Clips";
    this.timestamp = Date.now();
    this.clipIds = clips
      .filter(
        (c) =>
          c.trackId === this.trackId &&
          c.id !== excludeId &&
          c.startTime >= afterTime - 1e-6,
      )
      .map((c) => c.id);
  }

  private shiftBy(state: TimelineState, delta: number): TimelineState {
    if (delta === 0 || this.clipIds.length === 0) return state;
    const ids = new Set(this.clipIds);
    return {
      ...state,
      clips: state.clips.map((clip) =>
        ids.has(clip.id)
          ? { ...clip, startTime: Math.max(0, clip.startTime + delta) }
          : clip,
      ),
      epoch: state.epoch + 1,
    };
  }

  apply(state: TimelineState): TimelineState {
    return this.shiftBy(state, this.delta);
  }

  invert(): Command {
    // Rebuild the inverse directly so it moves the same ids by -delta.
    const inverse = Object.create(ShiftClipsCommand.prototype) as ShiftClipsCommand;
    Object.assign(inverse, {
      id: generateCommandId(),
      label: this.label,
      timestamp: Date.now(),
      trackId: this.trackId,
      delta: -this.delta,
      clipIds: this.clipIds,
    });
    return inverse;
  }

  toJSON(): Record<string, unknown> {
    return {
      type: "ShiftClips",
      trackId: this.trackId,
      delta: this.delta,
      clipIds: this.clipIds,
    };
  }
}
