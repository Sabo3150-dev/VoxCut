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
 * Collect every `mediaId` referenced anywhere inside a serialized command.
 *
 * History commands carry clip snapshots (DeleteClipCommand.deletedClip,
 * AddClipCommand.clip, UpdateClipCommand before/after, …). Each snapshot holds
 * the clip's `mediaId`. Walking the command's JSON for any `mediaId` key keeps
 * this independent of the concrete command type, so a clip undo could still
 * restore protects its VOICEVOX asset without the GC knowing every command.
 */
function collectMediaIdsFromValue(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectMediaIdsFromValue(item, out);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === "mediaId" && typeof child === "string" && child) {
      out.add(child);
    } else {
      collectMediaIdsFromValue(child, out);
    }
  }
}

/**
 * Media ids referenced by any command still in the undo/redo history.
 *
 * `history` is CommandJournal.getAllCommands(). CompositeCommand groups expose
 * their children via getCommands() and are walked recursively, so a batched
 * delete still protects its clips' audio. A command that cannot serialize
 * contributes nothing, which only ever keeps an asset longer — never deletes
 * one undo could restore.
 */
export function collectHistoryMediaIds(
  history: ReadonlyArray<unknown>,
): Set<string> {
  const ids = new Set<string>();
  const visit = (cmd: unknown) => {
    if (!cmd || typeof cmd !== "object") return;
    const getCommands = (cmd as { getCommands?: () => readonly unknown[] })
      .getCommands;
    if (typeof getCommands === "function") {
      for (const child of getCommands.call(cmd)) visit(child);
      return;
    }
    const toJSON = (cmd as { toJSON?: () => Record<string, unknown> }).toJSON;
    if (typeof toJSON !== "function") return;
    try {
      collectMediaIdsFromValue(toJSON.call(cmd), ids);
    } catch {
      // A command that cannot serialize simply protects nothing extra.
    }
  };
  for (const cmd of history) visit(cmd);
  return ids;
}

/**
 * Find the ids of VOICEVOX media assets that no live clip points at.
 *
 * These are the pool entries left behind when their clip is deleted. Their WAV
 * is reclaimed by the save-time GC, so the asset itself should leave the media
 * pool too instead of lingering as an "offline file". Non-VOICEVOX assets are
 * never returned, so user-imported media is untouched.
 *
 * `historyMediaIds`, when given, is the set of media ids any undo/redo command
 * still references. An asset in that set is kept so undo can restore its clip
 * with the audio intact — it is only reclaimed once it falls out of history.
 */
export function unusedVoicevoxAssetIds(
  assets: MediaAsset[],
  clips: Clip[],
  historyMediaIds?: Set<string>,
): string[] {
  const usedMediaIds = new Set<string>();
  for (const clip of clips) {
    if (clip.mediaId) usedMediaIds.add(clip.mediaId);
  }
  return assets
    .filter(
      (asset) =>
        voicevoxAudioId(asset) !== null &&
        !usedMediaIds.has(asset.id) &&
        !(historyMediaIds?.has(asset.id) ?? false),
    )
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
