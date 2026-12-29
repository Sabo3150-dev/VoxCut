import { afterEach, describe, expect, it, vi } from "vitest";
import { getApiBaseUrl, getApiHeaders } from "../apiUtils";
import { requestLocalCatalog } from "../localCatalog";
import { fetchLocalCatalogMedia, resolveCatalogMediaUrl } from "../catalogMedia";
import { TextEffectsApi } from "@/features/text-effects/api/textEffectsApi";
import { TransitionsApi } from "@/features/transitions/api/transitionsApi";
import { StickersApi } from "@/features/stickers/api/stickersApi";
import { ClipsApi } from "@/features/clips/api/clipsApi";
import { AudioLibraryApi } from "@/features/audio-library/api/audioLibraryApi";
import { FiltersApi } from "@/features/filters/api/filtersApi";

describe("VoxCut local catalog", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists bundled assets while offline and treats absent libraries as empty", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("Offline"));
    vi.stubGlobal("fetch", fetchMock);

    const captions = await TextEffectsApi.getCaptionCatalog();
    expect(captions.find((preset) => preset.id === "classic-yellow")).toBeDefined();
    const effects = await TextEffectsApi.getEffectsByCategory("essentials");
    expect(effects.find((preset) => preset.id === "classic-yellow")).toBeDefined();
    const detail = await TextEffectsApi.getFullEffect("essentials", "classic-yellow");
    expect(detail.id).toBe("classic-yellow");
    expect(detail.fills.length).toBeGreaterThan(0);
    const transitions = await TransitionsApi.getByCategory("fade");
    expect(transitions).toEqual(expect.arrayContaining([expect.objectContaining({ renderer: "fade", duration: expect.objectContaining({ default: 1 }) })]));
    expect((await StickersApi.getStickersIndex()).length).toBeGreaterThan(0);
    await expect(StickersApi.getSticker("missing-sticker")).rejects.toThrow("unavailable in the local catalog");
    expect(await ClipsApi.getClipsIndex()).toEqual([]);
    expect(await AudioLibraryApi.getAudioByCategory("music")).toEqual([]);
    expect(await FiltersApi.getByCategory("cinematic")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses external catalog URLs and write requests without network access", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(new Headers(getApiHeaders()).has("X-API-Key")).toBe(false);
    const external = await requestLocalCatalog("https://example.org/api/catalog");
    expect(external.ok).toBe(false);
    for (const route of ["auth/login", "feedback", "private-library/sync", "render/jobs"]) {
      const response = await requestLocalCatalog(`${getApiBaseUrl()}/${route}`, { method: "POST" });
      expect(response.ok).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks legacy remote media and allows locally bundled media", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("local asset"));
    vi.stubGlobal("fetch", fetchMock);
    expect(resolveCatalogMediaUrl("https://example.org/cover.png")).toBe("");
    expect(resolveCatalogMediaUrl("//example.org/cover.png")).toBe("");
    expect(resolveCatalogMediaUrl("data:image/svg+xml,test")).toBe("data:image/svg+xml,test");
    await expect(fetchLocalCatalogMedia("https://example.org/cover.png")).rejects.toThrow("External catalog media");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await (await fetchLocalCatalogMedia("/local/cover.png")).text()).toBe("local asset");
    expect(fetchMock).toHaveBeenCalledWith("/local/cover.png", { redirect: "error" });
  });
});
