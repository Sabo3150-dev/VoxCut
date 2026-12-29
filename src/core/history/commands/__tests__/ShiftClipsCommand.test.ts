import { describe, expect, it } from "vitest";
import { ShiftClipsCommand } from "../ShiftClipsCommand";
import type { Clip } from "@/types";

const clip = (id: string, trackId: string, startTime: number, duration = 1): Clip =>
  ({ id, trackId, startTime, duration, mediaId: `m-${id}` } as Clip);

const state = (clips: Clip[]) => ({ clips, epoch: 0 });

describe("ShiftClipsCommand", () => {
  it("shifts only same-track clips at or after the threshold, skipping the excluded clip", () => {
    const clips = [
      clip("a", "t1", 0, 2), // the resynthesized clip (excluded)
      clip("b", "t1", 2), // downstream → moves
      clip("c", "t1", 3), // downstream → moves
      clip("d", "t2", 2), // other track → stays
      clip("e", "t1", 1), // before threshold → stays
    ];
    const cmd = new ShiftClipsCommand("t1", 2, 0.5, "a", clips);
    const next = cmd.apply(state(clips));
    const at = (id: string) => next.clips.find((c) => c.id === id)!.startTime;
    expect(at("a")).toBe(0);
    expect(at("b")).toBe(2.5);
    expect(at("c")).toBe(3.5);
    expect(at("d")).toBe(2);
    expect(at("e")).toBe(1);
    expect(next.epoch).toBe(1);
  });

  it("invert moves the same clips back by the opposite delta", () => {
    const clips = [clip("a", "t1", 0, 2), clip("b", "t1", 2)];
    const cmd = new ShiftClipsCommand("t1", 2, 0.5, "a", clips);
    const shifted = cmd.apply(state(clips));
    const restored = cmd.invert().apply(shifted) as { clips: Clip[] };
    expect(restored.clips.find((c) => c.id === "b")!.startTime).toBeCloseTo(2);
  });

  it("never pushes a clip before zero", () => {
    const clips = [clip("a", "t1", 0, 2), clip("b", "t1", 2)];
    const cmd = new ShiftClipsCommand("t1", 2, -5, "a", clips);
    const next = cmd.apply(state(clips));
    expect(next.clips.find((c) => c.id === "b")!.startTime).toBe(0);
  });

  it("is a no-op with zero delta", () => {
    const clips = [clip("a", "t1", 0, 2), clip("b", "t1", 2)];
    const cmd = new ShiftClipsCommand("t1", 2, 0, "a", clips);
    expect(cmd.apply(state(clips))).toEqual(state(clips));
  });

  it("exposes shifted ids in toJSON for history media protection", () => {
    const clips = [clip("a", "t1", 0, 2), clip("b", "t1", 2)];
    const json = new ShiftClipsCommand("t1", 2, 0.5, "a", clips).toJSON();
    expect(json.type).toBe("ShiftClips");
    expect(json.clipIds as string[]).toEqual(["b"]);
  });
});
