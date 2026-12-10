import { useLayoutEffect, useRef, type RefObject } from "react";

function clampPopoverElement(popover: HTMLElement, clampTop: boolean): void {
  const view = popover.closest(".conversation-view");
  if (view === null) return;
  const vr = view.getBoundingClientRect();
  if (vr.width <= 0) return;
  const parsedGap = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-md"));
  const gap = Number.isFinite(parsedGap) && parsedGap > 0 ? parsedGap : 8;
  const safeLeft = Math.max(gap, vr.left + gap);
  const safeRight = Math.min(window.innerWidth - gap, vr.right - gap);
  const maxWidth = Math.max(0, safeRight - safeLeft);
  popover.style.maxWidth = `${String(maxWidth)}px`;
  popover.style.right = "0px";
  if (clampTop) popover.style.transform = "";
  const pr = popover.getBoundingClientRect();
  const shift = pr.left < safeLeft ? -(safeLeft - pr.left) : pr.right > safeRight ? pr.right - safeRight : 0;
  if (shift !== 0) popover.style.right = `${String(shift)}px`;
  if (clampTop && pr.top < vr.top + 1) {
    popover.style.transform = `translateY(calc(-50% + ${String(Math.ceil(vr.top + 1 - pr.top))}px))`;
  }
}

export function useClampedPopover<T extends HTMLElement>(
  active: boolean,
  depKey: string | null,
  clampTop: boolean,
): RefObject<T | null> {
  const popoverRef = useRef<T | null>(null);
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!active || el === null) return;
    clampPopoverElement(el, clampTop);
    let rafId = 0;
    const schedule = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => { clampPopoverElement(el, clampTop); });
    };
    const view = el.closest(".conversation-view");
    const ro = view !== null && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (ro !== null && view !== null) ro.observe(view);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [active, depKey, clampTop]);
  return popoverRef;
}
