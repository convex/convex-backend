import { useCallback, useEffect, useRef, useState } from "react";

// Generous epsilon (4px) to absorb subpixel rounding and the scrollbar
// gutter so the fade flips off cleanly when you're visually at the edge.
const EPS = 4;
// Fade to a translucent-black endpoint (rather than fully transparent) for a
// softer affordance.
const FADE_PX = 12;
const FADE_ALPHA = "rgba(0,0,0,0.35)";

/**
 * Fades a vertical scroll container's top/bottom edges only when there's
 * content hidden past them, so the mask acts as a scroll affordance. Apply
 * `style` to the element that `ref` points to. `contentKey` should change when
 * the container's children change so their sizes are observed.
 */
export function useScrollFadeMask<T extends HTMLElement>(contentKey: unknown) {
  const ref = useRef<T>(null);
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  const refresh = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    setFadeTop(scrollTop > EPS);
    setFadeBottom(scrollHeight - scrollTop - clientHeight > EPS);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    refresh();
    el.addEventListener("scroll", refresh, { passive: true });
    const observer = new ResizeObserver(refresh);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => {
      el.removeEventListener("scroll", refresh);
      observer.disconnect();
    };
  }, [contentKey, refresh]);

  const maskImage = `linear-gradient(to bottom, ${
    fadeTop ? FADE_ALPHA : "black"
  } 0, black ${fadeTop ? `${FADE_PX}px` : "0"}, black ${
    fadeBottom ? `calc(100% - ${FADE_PX}px)` : "100%"
  }, ${fadeBottom ? FADE_ALPHA : "black"} 100%)`;

  return {
    ref,
    refresh,
    style: { maskImage, WebkitMaskImage: maskImage },
  };
}
