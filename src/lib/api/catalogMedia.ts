/** Prevent legacy catalog assets from loading over the internet. */
export function resolveCatalogMediaUrl(value: unknown): unknown {
  if (typeof value !== "string" || !value) return value;

  try {
    const parsed = new URL(value, "http://localhost");
    if (["data:", "blob:", "asset:"].includes(parsed.protocol)) return value;
    if (["http:", "https:"].includes(parsed.protocol) &&
        ["localhost", "127.0.0.1", "[::1]", "asset.localhost", "tauri.localhost"].includes(parsed.hostname)) return value;
  } catch {
    return "";
  }

  return "";
}

export function resolveCatalogMedia<T extends Record<string, unknown>>(item: T): T {
  const next = { ...item } as T;
  for (const key of ["thumbnail", "thumbnailUrl", "audioUrl", "coverArtUrl", "previewUrl", "previewVideoUrl"]) {
    if (key in next) {
      (next as Record<string, unknown>)[key] = resolveCatalogMediaUrl(next[key]);
    }
  }
  return next;
}

/** Download only a bundled or local catalog asset, including on retries. */
export async function fetchLocalCatalogMedia(url: string, init?: RequestInit): Promise<Response> {
  if (!resolveCatalogMediaUrl(url)) throw new Error("External catalog media is unavailable in VoxCut");
  return fetch(url, { ...init, redirect: "error" });
}
