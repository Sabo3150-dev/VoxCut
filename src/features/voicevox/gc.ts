import { invoke } from "@tauri-apps/api/core";
import type { Clip, MediaAsset } from "@/types";

export interface VoicevoxGcResult {
  removed: number;
  freedBytes: number;
}

const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.wav$/i;

/**
 * Extract the generated-audio id (the uuid filename) from a VOICEVOX WAV path.
 * Returns null for any asset that is not a VOICEVOX-generated WAV.
 */
export function voicevoxAudioId(asset: MediaAsset): string | null {
  if (!asset.voicevox || asset.type !== "audio" || !asset.path) return null;
  const match = UUID.exec(asset.path.replace(/[\\/]+$/, ""));
  return match ? match[1].toLowerCase() : null;
}

/**
 * Collect the ids of every VOICEVOX WAV a live media asset still references.
 */
export function collectUsedVoicevoxAudioIds(assets: MediaAsset[]): string[] {
  const ids = new Set<string>();
  for (const asset of assets) {
    const id = voicevoxAudioId(asset);
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Find the ids of VOICEVOX media assets that no live clip points at.
 *
 * These are the pool entries left behind when their clip is deleted. Their WAV
 * is reclaimed by the save-time GC, so the asset itself should leave the media
 * pool too instead of lingering as an "offline file". Non-VOICEVOX assets are
 * never returned, so user-imported media is untouched.
 */
export function unusedVoicevoxAssetIds(
  assets: MediaAsset[],
  clips: Clip[],
): string[] {
  const usedMediaIds = new Set<string>();
  for (const clip of clips) {
    if (clip.mediaId) usedMediaIds.add(clip.mediaId);
  }
  return assets
    .filter((asset) => voicevoxAudioId(asset) !== null && !usedMediaIds.has(asset.id))
    .map((asset) => asset.id);
}

/**
 * Delete generated VOICEVOX WAVs that no live media asset references.
 *
 * Safe to call on every save: it only removes files whose id is absent from
 * `keep`, so a clip kept alive by the undo history (still a media asset) is
 * never collected. Failures are swallowed; a stale WAV is harmless.
 */
export async function collectUnusedVoicevoxAudio(
  assets: MediaAsset[],
): Promise<VoicevoxGcResult | null> {
  try {
    return await invoke<VoicevoxGcResult>("voicevox_gc", {
      keep: collectUsedVoicevoxAudioIds(assets),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`VOICEVOX audio GC failed: ${message}`);
    return null;
  }
}
