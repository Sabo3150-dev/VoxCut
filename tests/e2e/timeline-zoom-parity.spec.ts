import { test, expect, type Page } from "@playwright/test";
import { installTauriMock } from "./mocks/tauriMock";

async function setupTimelineWithClip(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New Project" }).click();

  await expect(page.locator("#timeline-tracks-container")).toBeVisible();
  await page.waitForFunction(
    async () => {
      const { useProjectStore } = await import("/src/store/projectStore.ts");
      const state = useProjectStore.getState();
      return Boolean(state.project && !state.projectInitialization);
    },
    { timeout: 15_000 },
  );

  await page.evaluate(async () => {
    const { useTimelineStore } = await import("/src/store/timelineStore.ts");
    const { useProjectStore } = await import("/src/store/projectStore.ts");

    useProjectStore.getState().addMediaAsset({
      id: "zoom-asset-1",
      name: "zoom_test.mp4",
      path: "/mock/media/zoom_test.mp4",
      type: "video",
      duration: 30,
      size: 1024 * 1024,
      audioChannels: 2,
      hasAudio: true,
      streams: [
        { type: "video", codec: "h264", width: 1920, height: 1080 },
        { type: "audio", codec: "aac", channels: 2, sampleRate: 48000 },
      ],
    } as any);

    const timeline = useTimelineStore.getState();
    const trackId = timeline.tracks[0]?.id ?? timeline.addTrack("video");

    useTimelineStore.getState().addClip({
      id: "e2e-zoom-clip-1",
      kind: "video",
      trackId,
      mediaId: "zoom-asset-1",
      startTime: 0,
      duration: 15,
      trimIn: 0,
      trimOut: 15,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      opacity: 1,
      rotation: 0,
      aspectRatioLocked: true,
    } as any);
  });
}

test.describe("Timeline Zoom, Ruler Cadence & Playhead Frame Cell Parity (E2E)", () => {
  test.beforeEach(async ({ page }) => {
    await installTauriMock(page, {
      recentProjects: [],
      defaultMediaDuration: 30.0,
    });
  });

  test("scrubs past the last clip on the ruler and follows the handle before mouseup", async ({ page }) => {
    await setupTimelineWithClip(page);
    const ruler = page.locator("[data-timeline-ruler]");
    const handle = page.locator("[data-playhead-hit-target]");
    await expect(ruler).toBeVisible();
    await expect(handle).toBeVisible();
    await page.evaluate(async () => {
      const { useTimelineStore } = await import("/src/store/timelineStore.ts");
      useTimelineStore.getState().setPixelsPerSecond(20);
    });
    const needleX = () => handle.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left + rect.width / 2;
    });
    const clock = () => page.evaluate(async () => {
      const { getPlaybackClock } = await import("/src/core/playback/index.ts");
      const { time, duration } = getPlaybackClock();
      return { time, duration };
    });
    const y = await ruler.evaluate(el => el.getBoundingClientRect().top);
    const origin = await needleX();
    await page.mouse.move(origin + 400, y + 12);
    await page.mouse.down();
    await page.mouse.move(origin + 500, y + 12, { steps: 5 });
    await expect.poll(needleX).toBeCloseTo(origin + 500, 0);
    await page.mouse.up();
    await expect.poll(clock).toEqual({ time: 25, duration: 15 });

    await handle.hover();
    await page.mouse.down();
    await page.mouse.move(origin + 360, y + 12, { steps: 5 });
    await expect.poll(needleX).toBeCloseTo(origin + 360, 0);
    await page.mouse.up();
    await expect.poll(clock).toEqual({ time: 18, duration: 15 });

    await ruler.dispatchEvent("wheel", { clientX: origin + 360, deltaY: -120, bubbles: true });
    await expect.poll(() => page.evaluate(async () => {
      const { useTimelineStore } = await import("/src/store/timelineStore.ts");
      return useTimelineStore.getState().pixelsPerSecond;
    })).toBeGreaterThan(20);
    await expect.poll(needleX).toBeCloseTo(origin + 360, -1);
  });

  test("TL-ZOOM-01: Timeline ruler mounts with active ticks and ruler scale", async ({ page }) => {
    await setupTimelineWithClip(page);

    const ruler = page.locator('[data-timeline-ruler="true"]');
    await expect(ruler).toBeVisible({ timeout: 10_000 });

    // Verify ruler ticks are generated inside the ruler container
    const ticks = ruler.locator("div");
    await expect(ticks.first()).toBeVisible();
  });

  test("TL-ZOOM-02: Playhead frame cell indicator activates when zoom crosses frame threshold", async ({ page }) => {
    await setupTimelineWithClip(page);

    const ruler = page.locator('[data-timeline-ruler="true"]');
    await expect(ruler).toBeVisible({ timeout: 10_000 });

    const frameCell = page.locator('[data-playhead-frame-cell="true"]');

    // At default 100 px/s (3.33 px/frame at 30fps), frame cell is not rendered (<75 px/frame threshold)
    await expect(frameCell).toHaveCount(0);

    // Zoom in via store to frame tier (2400 px/s = 80 px/frame at 30fps)
    await page.evaluate(async () => {
      const { useTimelineStore } = await import("/src/store/timelineStore.ts");
      useTimelineStore.getState().setPixelsPerSecond(2400);
    });

    await expect(frameCell).toBeVisible({ timeout: 5_000 });
  });

  test("TL-ZOOM-03: Discrete wheel zoom on ruler does not produce layout exceptions or overflow", async ({ page }) => {
    await setupTimelineWithClip(page);

    const ruler = page.locator('[data-timeline-ruler="true"]');
    await expect(ruler).toBeVisible({ timeout: 10_000 });

    // Wheel zoom in 7 discrete notches
    for (let i = 0; i < 7; i++) {
      await ruler.dispatchEvent("wheel", {
        deltaY: -120,
        deltaMode: 0,
        bubbles: true,
      });
      await page.waitForTimeout(50);
    }

    // Verify page remains stable and responsive without horizontal window layout blowout
    const bodyWidth = await page.evaluate(() => document.body.clientWidth);
    expect(bodyWidth).toBeLessThanOrEqual(1440);
    await expect(page.locator("body")).not.toHaveClass(/error/);
  });
});
