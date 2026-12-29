import React, {
  useRef,
  useEffect,
  useLayoutEffect,
  useState,
  RefObject,
} from "react";
import {
  usePlaybackClock,
  useTransportControls,
  getPlaybackClock,
} from "@/hooks/usePlaybackClock";
import { useTimelineStore } from "@/store/timelineStore";
import { useProjectStore } from "@/store/projectStore";
import {
  snapToFrameBoundary,
  getFrameIndexAtTime,
} from "@/lib/utils/frameTime";
import {
  collectPlayheadSnapTargets,
  evaluatePlayheadSnap,
  type PlayheadSnapTarget,
} from "@/lib/timeline/playheadSnapEngine";
import {
  timelineTimeToPixel,
  timelinePixelToTime,
  TIMELINE_CLIP_START_OFFSET_PX,
  TIMELINE_TRACK_LABEL_WIDTH_PX,
} from "@/lib/timeline/timelineViewport";
import {
  recordPlayheadPaint,
  recordSeekResolved,
  resetPlayheadPaintTracking,
} from "@/lib/playback/syncMetrics";
import {
  getPreviewInteractionCoordinator,
  type PreviewInteractionToken,
} from "@/core/interactions";

interface PlayheadProps {
  pixelsPerSecond: number;
  duration: number;
  containerRef: RefObject<HTMLDivElement | null>;
  rulerDragRef?: React.Ref<React.PointerEventHandler<HTMLDivElement>>;
  onScrubStart?: () => void;
  rulerHeight?: number;
  startOffset?: number;
}

/** Threshold in CSS px per frame above which the current-frame cell in the ruler becomes visible. */
export const PLAYHEAD_FRAME_CELL_MIN_PX_PER_FRAME = 75;

export interface PlayheadFrameCellLayout {
  left: number;
  width: number;
  currentFrame: number;
}

/**
 * Compute current frame cell bounds for the ruler header row.
 * Uses Clypra's canonical getFrameIndexAtTime() to ensure 100% frame ownership parity
 * with NativeProgramPreview and the video compositing pipeline.
 */
export function getPlayheadFrameCellLayout(
  time: number,
  pixelsPerSecond: number,
  frameRate: number,
  startOffset: number = TIMELINE_CLIP_START_OFFSET_PX,
): PlayheadFrameCellLayout {
  const safeFps = Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 30;
  const safePps =
    Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0
      ? pixelsPerSecond
      : 50;
  const safeTime =
    Number.isFinite(time) && !isNaN(time) ? Math.max(0, time) : 0;
  const currentFrame = getFrameIndexAtTime(safeTime, safeFps);
  const frameLeft =
    Math.round((currentFrame * safePps) / safeFps) + startOffset;
  const frameRight =
    Math.round(((currentFrame + 1) * safePps) / safeFps) + startOffset;
  return {
    left: Math.max(0, frameLeft),
    width: Math.max(1, frameRight - frameLeft),
    currentFrame,
  };
}

export const Playhead: React.FC<PlayheadProps> = ({
  pixelsPerSecond,
  duration,
  containerRef,
  rulerDragRef,
  onScrubStart,
  rulerHeight = 24,
  startOffset = TIMELINE_CLIP_START_OFFSET_PX,
}) => {
  const clockState = usePlaybackClock();
  const {
    beginScrub,
    updateScrub,
    endScrub,
  } = useTransportControls();
  const previewInteractionCoordinator = getPreviewInteractionCoordinator();
  const setScrollLeft = useTimelineStore((state) => state.setScrollLeft);
  const projectFrameRate = useProjectStore((state) => state.project?.frameRate);
  const frameRate =
    projectFrameRate && projectFrameRate > 0 ? projectFrameRate : 30;

  const showFrameCell =
    pixelsPerSecond / frameRate >= PLAYHEAD_FRAME_CELL_MIN_PX_PER_FRAME;

  const [isDragging, setIsDragging] = useState(false);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const frameCellRef = useRef<HTMLDivElement | null>(null);
  const showFrameCellRef = useRef(showFrameCell);
  showFrameCellRef.current = showFrameCell;
  const frameRateRef = useRef(frameRate);
  frameRateRef.current = frameRate;
  const startOffsetRef = useRef(startOffset);
  startOffsetRef.current = startOffset;
  const rafRef = useRef<number | null>(null);
  const scrollVelocityRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);
  const scrubInteractionRef = useRef<PreviewInteractionToken | null>(null);
  const pointerXRef = useRef(0); // Pointer position in viewport space
  const pointerVelocityRef = useRef(0);
  const lastPointerSampleRef = useRef<{ x: number; timeMs: number } | null>(
    null,
  );
  const dragOffsetRef = useRef(0); // Offset captured at drag start for smooth anchor
  const lastSnapGuideTimeRef = useRef<number | null>(null);
  const lastSnapGuideTypeRef = useRef<string | null>(null);
  const cachedSnapTargetsRef = useRef<PlayheadSnapTarget[]>([]);
  const currentSnappedTargetRef = useRef<PlayheadSnapTarget | null>(null);
  const anchorPointerPxRef = useRef<number | null>(null);
  const bypassModifierRef = useRef<boolean>(false);
  // Cached for the rAF playback-animation loop — stays current without causing re-mounts.
  const pixelsPerSecondRef = useRef(pixelsPerSecond);
  pixelsPerSecondRef.current = pixelsPerSecond;
  const clearDragCursorLock = () => {
    document.body.style.userSelect = "";
    document.body.classList.remove("cursor-lock-col");
  };

  const currentTime = clockState.time;

  // ✅ Use canonical timeToPixel helper for playhead left calculation.
  // This value drives the paused / scrub position via React state.
  const left = Math.max(0, timelineTimeToPixel(currentTime, pixelsPerSecond));
  const frameCellLayout = getPlayheadFrameCellLayout(
    currentTime,
    pixelsPerSecond,
    frameRate,
    startOffset,
  );

  // ── Playback animation: rAF loop at up to 60 fps ────────────────────────
  // During playback the clock subscription is deliberately throttled to 10fps
  // to avoid React render storms. The useLayoutEffect below would therefore
  // only fire ~10×/s, producing the 113ms paint-jitter observed on M1.
  // Instead, while playing, we read `getPlaybackClock().time` imperatively
  // every rAF and write `el.style.left` directly — no React re-render needed.
  useEffect(() => {
    if (clockState.state !== "playing" || isDragging) return;

    let animRafId: number;
    const loop = () => {
      const el = playheadRef.current;
      if (!el) {
        animRafId = requestAnimationFrame(loop);
        return;
      }
      const clock = getPlaybackClock();
      if (clock.state !== "playing") {
        // Playback stopped — React layoutEffect resumes position ownership.
        return;
      }
      const pos = Math.max(
        0,
        timelineTimeToPixel(clock.time, pixelsPerSecondRef.current),
      );
      el.style.left = `${pos}px`;

      const cellEl = frameCellRef.current;
      if (cellEl && showFrameCellRef.current) {
        const cellLayout = getPlayheadFrameCellLayout(
          clock.time,
          pixelsPerSecondRef.current,
          frameRateRef.current,
          startOffsetRef.current,
        );
        cellEl.style.left = `${cellLayout.left}px`;
        cellEl.style.width = `${cellLayout.width}px`;
      }

      recordPlayheadPaint();
      recordSeekResolved();
      animRafId = requestAnimationFrame(loop);
    };

    animRafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animRafId);
  }, [clockState.state, isDragging]);

  // ── Paused / scrub: keep DOM position in sync via React ─────────────────
  // Only the drag handler owns the needle while scrubbing. A delayed
  // transport snapshot must never overwrite a newer pointer sample.
  useLayoutEffect(() => {
    if (isDragging || clockState.state === "playing") return;
    const el = playheadRef.current;
    if (el) el.style.left = `${left}px`;

    const cellEl = frameCellRef.current;
    if (cellEl && showFrameCell) {
      const cellLayout = getPlayheadFrameCellLayout(
        currentTime,
        pixelsPerSecond,
        frameRate,
        startOffset,
      );
      cellEl.style.left = `${cellLayout.left}px`;
      cellEl.style.width = `${cellLayout.width}px`;
    }

    resetPlayheadPaintTracking();
    recordSeekResolved();
  }, [
    left,
    pixelsPerSecond,
    clockState.state,
    isDragging,
    showFrameCell,
    currentTime,
    frameRate,
    startOffset,
  ]);

  // ✅ PERFORMANCE OPTIMIZED: Throttled state updates to reduce React render storms
  const lastScrollUpdateRef = useRef(0);
  const lastSeekUpdateRef = useRef(0);
  const stationaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const SCROLL_THROTTLE = 33; // ~30fps (acceptable for scroll UI sync)
  const SEEK_THROTTLE = 33; // ~30fps (halves IPC/decoder interrupts on low-end GPUs)

  const dragTimeRef = useRef(0);
  const previousSeekTime = useRef(0);

  // Pointer moves, auto-scroll, and release use exactly the same snap/paint path.
  function paintDrag(playheadX: number) {
    const pixelsPerSecond = pixelsPerSecondRef.current;
    const rawTime = timelinePixelToTime(playheadX, pixelsPerSecond);

    // Get frameRate from project store directly, not clock state
    const frameRate = useProjectStore.getState().project?.frameRate ?? 30;
    const timelineState = useTimelineStore.getState();
    const snapEnabled = timelineState.snapEnabled;

    const snapResult = evaluatePlayheadSnap({
      candidateTime: rawTime,
      pointerPx: playheadX,
      currentSnappedTarget: currentSnappedTargetRef.current,
      anchorPointerPx: anchorPointerPxRef.current,
      snapTargets: cachedSnapTargetsRef.current,
      pixelsPerSecond,
      snapEnabled,
      bypassModifier: bypassModifierRef.current,
    });

    let newTime: number;
    if (snapResult.snapped && snapResult.activeTarget) {
      currentSnappedTargetRef.current = snapResult.activeTarget;
      anchorPointerPxRef.current = snapResult.anchorPointerPx;
      newTime = Math.max(0, snapResult.time);

      if (
        lastSnapGuideTimeRef.current !== snapResult.time ||
        lastSnapGuideTypeRef.current !== snapResult.guide?.type
      ) {
        lastSnapGuideTimeRef.current = snapResult.time;
        lastSnapGuideTypeRef.current = snapResult.guide?.type ?? "clip-start";
        timelineState.setSnapGuides(
          snapResult.guide ? [snapResult.guide] : [],
        );
      }
    } else {
      currentSnappedTargetRef.current = null;
      anchorPointerPxRef.current = null;
      if (lastSnapGuideTimeRef.current !== null) {
        lastSnapGuideTimeRef.current = null;
        lastSnapGuideTypeRef.current = null;
        timelineState.clearSnapGuides();
      }
      newTime = snapToFrameBoundary(Math.max(0, rawTime), frameRate);
    }

    // Let the cursor move continuously between frame boundaries. Only
    // magnetic snapping takes ownership of the visual position.
    const visualX = snapResult.snapped ? timelineTimeToPixel(newTime, pixelsPerSecond) : playheadX;
    const el = playheadRef.current;
    if (el) el.style.left = `${Math.max(TIMELINE_CLIP_START_OFFSET_PX, visualX)}px`;

    const cellEl = frameCellRef.current;
    if (cellEl && showFrameCellRef.current) {
      const cellLayout = getPlayheadFrameCellLayout(
        newTime,
        pixelsPerSecond,
        frameRate,
        startOffsetRef.current,
      );
      cellEl.style.left = `${cellLayout.left}px`;
      cellEl.style.width = `${cellLayout.width}px`;
    }

    dragTimeRef.current = newTime;
    return newTime;
  }

  useLayoutEffect(() => {
    if (!isDragging) return;
    const container = containerRef.current;
    if (!container) return;

    container.setAttribute("data-playhead-dragging", "true");
    const positionAtPointer = () => {
      const x = container.clientWidth > 0
        ? Math.max(TIMELINE_TRACK_LABEL_WIDTH_PX, Math.min(container.clientWidth, pointerXRef.current))
        : pointerXRef.current;
      return paintDrag(container.scrollLeft + x + dragOffsetRef.current);
    };

    // Decoder requests are coalesced independently of visual updates.
    const tick = () => {
      if (pointerIdRef.current === null) return;
      const now = performance.now();
      const velocity = scrollVelocityRef.current;
      if (velocity !== 0) {
        const limit = Math.max(0, container.scrollWidth - container.clientWidth);
        container.scrollLeft = Math.max(0, Math.min(container.scrollLeft + velocity, limit));
        if (now - lastScrollUpdateRef.current >= SCROLL_THROTTLE) {
          setScrollLeft(container.scrollLeft);
          lastScrollUpdateRef.current = now;
        }
        positionAtPointer();
      }
      const time = dragTimeRef.current;
      if (time !== previousSeekTime.current && now - lastSeekUpdateRef.current >= SEEK_THROTTLE) {
        previousSeekTime.current = time;
        lastSeekUpdateRef.current = now;
        updateScrub(time, pointerVelocityRef.current);
        if (stationaryTimerRef.current) clearTimeout(stationaryTimerRef.current);
        stationaryTimerRef.current = setTimeout(() => {
          if (pointerIdRef.current !== null && dragTimeRef.current === time) updateScrub(time, 0);
        }, 150);
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerIdRef.current) return;
      e.preventDefault();
      pointerXRef.current = e.clientX - container.getBoundingClientRect().left;
      bypassModifierRef.current = e.metaKey || e.ctrlKey;
      const now = performance.now();
      const previous = lastPointerSampleRef.current;
      if (previous) {
        const elapsedMs = Math.max(1, now - previous.timeMs);
        pointerVelocityRef.current =
          ((pointerXRef.current - previous.x) / elapsedMs) * 1000;
      }
      lastPointerSampleRef.current = { x: pointerXRef.current, timeMs: now };

      positionAtPointer();
      const viewportWidth = container.clientWidth;
      if (viewportWidth <= 0) return;
      const scrollLeft = container.scrollLeft;

      const EDGE_THRESHOLD = 80; // px from edge where auto-scroll starts
      const VELOCITY_MULTIPLIER = 0.3; // Acceleration factor
      const leftBoundary = TIMELINE_TRACK_LABEL_WIDTH_PX;
      const leftThreshold = leftBoundary + EDGE_THRESHOLD;

      // Calculate velocity even when pointer is OUTSIDE viewport bounds
      if (
        pointerXRef.current > viewportWidth - EDGE_THRESHOLD
      ) {
        // Near or beyond right edge → scroll right
        const distance = pointerXRef.current - (viewportWidth - EDGE_THRESHOLD);
        scrollVelocityRef.current = Math.min(40, distance * VELOCITY_MULTIPLIER);
      } else if (pointerXRef.current < leftThreshold && scrollLeft > 0) {
        // Near or beyond left edge of clips lane → scroll left
        const distance = leftThreshold - pointerXRef.current;
        scrollVelocityRef.current = -Math.min(40, distance * VELOCITY_MULTIPLIER);
      } else {
        // In safe zone → no scroll
        scrollVelocityRef.current = 0;
      }
    };

    const finish = (commit: boolean, event?: PointerEvent) => {
      const id = pointerIdRef.current;
      if (id === null || (event && event.pointerId !== id)) return;
      if (commit && event && Number.isFinite(event.clientX)) {
        pointerXRef.current = event.clientX - container.getBoundingClientRect().left;
        bypassModifierRef.current = event.metaKey || event.ctrlKey;
        positionAtPointer();
      }
      pointerIdRef.current = null;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      if (stationaryTimerRef.current) clearTimeout(stationaryTimerRef.current);
      stationaryTimerRef.current = null;
      scrollVelocityRef.current = 0;
      pointerVelocityRef.current = 0;
      lastPointerSampleRef.current = null;
      currentSnappedTargetRef.current = null;
      anchorPointerPxRef.current = null;
      cachedSnapTargetsRef.current = [];
      lastSnapGuideTimeRef.current = null;
      lastSnapGuideTypeRef.current = null;
      useTimelineStore.getState().clearSnapGuides();
      clearDragCursorLock();
      // The clock may still be showing an older, throttled preview frame.
      const token = scrubInteractionRef.current;
      scrubInteractionRef.current = null;
      if (token) {
        if (commit) previewInteractionCoordinator.commit(token, false);
        else previewInteractionCoordinator.cancel(token);
      }
      endScrub(dragTimeRef.current);
      container.removeAttribute("data-playhead-dragging");
      setIsDragging(false);
    };
    const up = (e: PointerEvent) => finish(true, e);
    const cancel = (e: PointerEvent) => finish(false, e);
    const blur = () => finish(false);
    const visibility = () => { if (document.hidden) blur(); };

    document.body.style.userSelect = "none";
    document.body.classList.add("cursor-lock-col");
    rafRef.current = requestAnimationFrame(tick);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("lostpointercapture", cancel, true);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("lostpointercapture", cancel, true);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
      finish(false);
    };
  }, [isDragging, containerRef, setScrollLeft, previewInteractionCoordinator, updateScrub, endScrub]);

  const handlePointerDown = (e: React.PointerEvent, fromRuler = false) => {
    const container = containerRef.current;
    if (!container || pointerIdRef.current !== null || (e.button > 0 && e.pointerType !== "touch")) return;
    e.preventDefault();
    e.stopPropagation();
    onScrubStart?.();
    pointerIdRef.current = e.pointerId;
    try {
      const target = fromRuler ? (e.target as Element).closest("[data-timeline-ruler]") : null;
      (target ?? e.currentTarget).setPointerCapture(e.pointerId);
    } catch {
      // Window listeners also cover WebViews without pointer capture.
    }
    const pointerX = e.clientX - container.getBoundingClientRect().left;
    const origin = pointerX + container.scrollLeft;
    const playheadX = fromRuler
      ? origin - TIMELINE_TRACK_LABEL_WIDTH_PX
      : timelineTimeToPixel(getPlaybackClock().time, pixelsPerSecond);
    dragOffsetRef.current = playheadX - origin;
    pointerXRef.current = pointerX;
    lastPointerSampleRef.current = { x: pointerX, timeMs: performance.now() };
    pointerVelocityRef.current = 0;
    const timelineState = useTimelineStore.getState();
    bypassModifierRef.current = e.metaKey || e.ctrlKey;
    cachedSnapTargetsRef.current = collectPlayheadSnapTargets({
      clips: timelineState.clips,
      tracks: timelineState.tracks,
      markers: timelineState.markers,
      transitions: timelineState.transitions,
      gaps: timelineState.gaps,
      captionTracks: timelineState.captionTracks,
      duration,
    });
    currentSnappedTargetRef.current = null;
    anchorPointerPxRef.current = null;

    const time = paintDrag(playheadX);
    previousSeekTime.current = time;
    lastSeekUpdateRef.current = -Infinity;
    beginScrub(time, "playhead");
    scrubInteractionRef.current = previewInteractionCoordinator.begin("scrub");
    setIsDragging(true);
  };

  React.useImperativeHandle(rulerDragRef, () => (event) => handlePointerDown(event, true));

  return (
    <>
      {showFrameCell && (
        <div
          className="sticky top-0 w-full pointer-events-none"
          style={{ height: `${rulerHeight}px`, zIndex: 44 }}
        >
          <div
            ref={frameCellRef}
            data-playhead-frame-cell="true"
            className="absolute select-none pointer-events-none bg-accent-primary/15 border border-accent-primary/30 rounded-xs"
            style={{
              top: 0,
              height: `${rulerHeight}px`,
              left: `${frameCellLayout.left}px`,
              width: `${frameCellLayout.width}px`,
              boxSizing: "border-box",
            }}
          />
        </div>
      )}
      <div
        ref={playheadRef}
        data-playhead="true"
        data-timeline-interactive="true"
        className="absolute select-none pointer-events-none"
        style={{
          // `left` is intentionally omitted from the React style object.
          // During playback it is written imperatively by the rAF animation loop
          // above to achieve 60fps position updates without React re-renders.
          // During pause/scrub the useLayoutEffect above writes it to the DOM.
          // The initial value is set there too; React never owns this property.
          top: 0,
          bottom: 0,
          width: "8px",
          marginLeft: "-4px",
          touchAction: "none",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Visual line spanning from immediately below ruler to bottom */}
        <div
          data-playhead-line="true"
          className="absolute pointer-events-none bg-accent-primary"
          style={{
            left: "50%",
            top: `${rulerHeight}px`, // Start below ruler
            bottom: 0,
            transform: "translateX(-50%)",
            width: "2px",
            zIndex: 35,
            boxShadow: "0 0 0 1px rgba(0,0,0,0.25)",
            cursor: "default",
          }}
        />

        {/* Sticky top container for handle and ruler hit target — remains docked in ruler during vertical scroll */}
        <div
          data-playhead-handle-dock="true"
          className="sticky top-0 w-full pointer-events-none"
          style={{ height: `${rulerHeight}px`, zIndex: 46 }}
        >
          {/* Circle handle at top */}
          <div
            data-playhead-handle="true"
            className="absolute rounded-full pointer-events-auto bg-accent-primary cursor-col-resize"
            onPointerDown={handlePointerDown}
            onClick={(e) => e.stopPropagation()}
            style={{
              left: "50%",
              transform: "translateX(-50%)",
              top: `${Math.max(0, Math.round((rulerHeight - 12) / 2))}px`,
              width: "12px",
              height: "12px",
              boxShadow: "0 0 0 1px rgba(0,0,0,0.35)",
            }}
          />

          {/* Ruler-only drag hit target so playhead never steals clip trim handles */}
          <div
            data-playhead-hit-target="true"
            className="absolute left-1/2 -translate-x-1/2 pointer-events-auto cursor-col-resize"
            onPointerDown={handlePointerDown}
            onClick={(e) => e.stopPropagation()}
            style={{
              top: 0,
              width: "16px",
              height: `${rulerHeight}px`,
              background: "transparent",
            }}
          />
        </div>
      </div>
    </>
  );
};
