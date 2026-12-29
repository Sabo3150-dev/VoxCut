import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { MediaAsset } from "@/types";
import type { Clip } from "@/types";
import {
  collectUnusedVoicevoxAudio,
  collectUsedVoicevoxAudioIds,
  unusedVoicevoxAssetIds,
  voicevoxAudioId,
} from "../gc";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));

const speech = {
  text: "こんにちは",
  speakerUuid: "uuid",
  speakerName: "ずんだもん",
  styleId: 3,
  styleName: "ノーマル",
  speed: 1,
  pitch: 0,
  intonation: 1,
} as const;

const vvAsset = (id: string, path: string): MediaAsset => ({
  id,
  name: "セリフ",
  path,
  type: "audio",
  duration: 1,
  size: 1000,
  voicevox: { ...speech },
});

const uuidA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const uuidB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("voicevoxAudioId", () => {
  it("reads the uuid from a VOICEVOX WAV path on either slash", () => {
    expect(voicevoxAudioId(vvAsset("m1", `C:/data/voicevox/${uuidA}.wav`))).toBe(uuidA);
    expect(voicevoxAudioId(vvAsset("m2", `C:\\data\\voicevox\\${uuidB}.wav`))).toBe(uuidB);
  });

  it("ignores assets that are not VOICEVOX-generated audio", () => {
    const plain: MediaAsset = {
      id: "m3",
      name: "clip.wav",
      path: `C:/data/voicevox/${uuidA}.wav`,
      type: "audio",
      duration: 1,
      size: 1000,
    };
    expect(voicevoxAudioId(plain)).toBeNull();
    const video: MediaAsset = { ...vvAsset("m4", `C:/x/${uuidA}.wav`), type: "video" };
    expect(voicevoxAudioId(video)).toBeNull();
  });

  it("returns null when the filename is not a uuid", () => {
    expect(voicevoxAudioId(vvAsset("m5", "C:/data/voicevox/manual.wav"))).toBeNull();
  });
});

describe("collectUsedVoicevoxAudioIds", () => {
  it("collects unique ids and skips non-VOICEVOX assets", () => {
    const assets = [
      vvAsset("m1", `C:/x/${uuidA}.wav`),
      vvAsset("m2", `C:/x/${uuidA}.wav`),
      vvAsset("m3", `C:/x/${uuidB}.wav`),
      { id: "m4", name: "bg.mp4", path: "C:/x/bg.mp4", type: "video", duration: 5, size: 9 } as MediaAsset,
    ];
    expect(collectUsedVoicevoxAudioIds(assets).sort()).toEqual([uuidA, uuidB]);
  });
});

describe("unusedVoicevoxAssetIds", () => {
  const clip = (mediaId: string): Clip =>
    ({ id: `c-${mediaId}`, trackId: "t", mediaId, startTime: 0, duration: 1 } as Clip);

  it("returns VOICEVOX assets no clip references", () => {
    const assets = [
      vvAsset("used", `C:/x/${uuidA}.wav`),
      vvAsset("orphan", `C:/x/${uuidB}.wav`),
    ];
    expect(unusedVoicevoxAssetIds(assets, [clip("used")])).toEqual(["orphan"]);
  });

  it("never returns a non-VOICEVOX asset even when unreferenced", () => {
    const imported: MediaAsset = {
      id: "img",
      name: "bg.png",
      path: "C:/x/bg.png",
      type: "image",
      duration: 0,
      size: 10,
    };
    expect(unusedVoicevoxAssetIds([imported], [])).toEqual([]);
  });

  it("keeps every VOICEVOX asset that still has a clip", () => {
    const assets = [vvAsset("a", `C:/x/${uuidA}.wav`), vvAsset("b", `C:/x/${uuidB}.wav`)];
    expect(unusedVoicevoxAssetIds(assets, [clip("a"), clip("b")])).toEqual([]);
  });
});

describe("collectUnusedVoicevoxAudio", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());
  afterEach(() => vi.restoreAllMocks());

  it("passes the live keep set to voicevox_gc", async () => {
    vi.mocked(invoke).mockResolvedValue({ removed: 2, freedBytes: 4096 });
    const result = await collectUnusedVoicevoxAudio([vvAsset("m1", `C:/x/${uuidA}.wav`)]);
    expect(invoke).toHaveBeenCalledWith("voicevox_gc", { keep: [uuidA] });
    expect(result).toEqual({ removed: 2, freedBytes: 4096 });
  });

  it("swallows failures and returns null", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(invoke).mockImplementationOnce(async () => {
      throw new Error("voicevox_gc_failed");
    });
    const result = await collectUnusedVoicevoxAudio([]);
    expect(result).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
