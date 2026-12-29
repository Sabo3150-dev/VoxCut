import { builtInPresets } from "@clypra-studio/engine";
import { ALL_TRANSITIONS } from "@clypra-studio/engine/transitions";
import { getApiBaseUrl } from "./apiUtils";
import { TEXT_EFFECT_CATEGORIES } from "@/constants/textEffectCategories";

const textPresets = builtInPresets.map((preset) => {
  const category = preset.category?.toLowerCase();
  return {
    ...preset,
    category: TEXT_EFFECT_CATEGORIES.find((value) => value === category) ?? "essentials",
    tags: [],
    thumbnail: "",
    description: "",
  };
});

const transitionPresets = ALL_TRANSITIONS.filter(
  (preset) => preset.params.length === 0 && preset.renderer !== "cut",
).map((preset) => ({
  id: preset.id,
  name: preset.name,
  category: preset.category,
  type: "transition" as const,
  description: preset.description,
  thumbnail: "",
  preview: "",
  renderer: preset.renderer,
  duration: { min: 0.1, max: 5, default: preset.defaultDurationMs / 1000 },
  tags: preset.tags,
}));

const listCatalogs = new Set([
  "audio", "clips", "filters", "media-animations",
  "stickers", "text-animations", "text-templates", "video-effects",
]);

/** Serve bundled catalog entries without an HTTP request or upstream credentials. */
export async function requestLocalCatalog(url: string, init?: RequestInit): Promise<Response> {
  if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");

  const base = getApiBaseUrl();
  if (!url.startsWith(`${base}/`) || (init?.method && init.method.toUpperCase() !== "GET")) {
    return Response.json({ error: "External service unavailable in VoxCut" }, { status: 404 });
  }

  const route = url.slice(base.length).split("?")[0].replace(/^\/api\/v1\//, "/");
  const [catalog, category, id, ...revision] = route.split("/").slice(1);
  if (catalog === "health" && !category) return Response.json({ status: "ok" });

  if ((catalog === "text-effects" || catalog === "captions") && !revision.length) {
    const isCaption = catalog === "captions";
    const matching = isCaption
      ? textPresets.filter((preset) => builtInPresets.some((source) => source.id === preset.id && source.category === "caption"))
          .map((preset) => ({ ...preset, category: "caption" }))
      : textPresets.filter((preset) => !category || preset.category === category);
    const assetId = isCaption ? category : id;
    if (!assetId) {
      return Response.json(matching.map(({ config, scene, ...summary }) => summary));
    }
    const preset = matching.find((item) => item.id === assetId);
    if (preset) return Response.json({ ...preset.config, id: preset.id, name: preset.name, category: preset.category });
  }

  if (catalog === "transitions") {
    const categories = Array.from(new Set(transitionPresets.map((preset) => preset.category)))
      .map((categoryId) => ({ id: categoryId, name: categoryId, count: transitionPresets.filter((preset) => preset.category === categoryId).length, description: "" }));
    if (category === "manifest") return Response.json({ categories, totalCount: transitionPresets.length });
    if (category === "categories") return Response.json(categories);
    if (category === "search") {
      const query = new URL(url, "http://localhost").searchParams.get("q")?.toLowerCase() ?? "";
      return Response.json(transitionPresets.filter((preset) => `${preset.name} ${preset.tags.join(" ")}`.toLowerCase().includes(query)));
    }
    const matching = transitionPresets.filter((preset) => !category || preset.category === category);
    if (!id) return Response.json(matching);
    const preset = matching.find((item) => item.id === id);
    if (preset) return Response.json(preset);
  }

  if (catalog === "body-effects" && !id) {
    if (category === "manifest") return Response.json({ categories: [], totalEffects: 0 });
    if (category === "video" || category === "body") return Response.json([]);
  }

  if (listCatalogs.has(catalog) && !id) {
    if (category === "manifest") {
      return Response.json({ categories: [], totalFilters: 0, totalCount: 0, totalEffects: 0 });
    }
    return Response.json([]);
  }

  return Response.json({ error: "Asset or service unavailable in the local catalog" }, { status: 404 });
}
