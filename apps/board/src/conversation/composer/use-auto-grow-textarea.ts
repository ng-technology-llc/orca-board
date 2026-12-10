import { useLayoutEffect, useRef } from "react";

function readMaxTextareaHeightPx(textarea: HTMLTextAreaElement): number | null {
  if (typeof getComputedStyle === "undefined") return null;
  const parsed = Number.parseFloat(getComputedStyle(textarea).maxHeight);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function measureContentHeight(
  textarea: HTMLTextAreaElement,
  measure: HTMLTextAreaElement,
  text: string,
): number {
  if (textarea.clientWidth > 0) {
    measure.style.width = `${String(textarea.clientWidth)}px`;
  }
  measure.value = text;
  const contentHeight = measure.scrollHeight;
  measure.value = "";
  return contentHeight;
}

function applyMeasuredTextareaHeight(
  textarea: HTMLTextAreaElement,
  measure: HTMLTextAreaElement,
  text: string,
): void {
  const contentHeight = measureContentHeight(textarea, measure, text);
  if (contentHeight <= 0) return;

  const maxHeightPx = readMaxTextareaHeightPx(textarea);
  const clampHeight = (height: number): number =>
    maxHeightPx === null ? height : Math.min(height, maxHeightPx);

  const clampedPx = `${String(clampHeight(contentHeight))}px`;
  if (textarea.style.height !== clampedPx) textarea.style.height = clampedPx;

  const nextOverflow =
    maxHeightPx !== null && contentHeight > maxHeightPx ? "auto" : "hidden";
  if (textarea.style.overflowY === nextOverflow) return;

  textarea.style.overflowY = nextOverflow;
  if (nextOverflow !== "hidden" || textarea.clientWidth <= 0) return;

  const remeasured = measureContentHeight(textarea, measure, text);
  if (remeasured <= 0) return;
  const remeasuredPx = `${String(clampHeight(remeasured))}px`;
  if (textarea.style.height !== remeasuredPx) textarea.style.height = remeasuredPx;
}

export function useAutoGrowTextarea(text: string): {
  readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly measureRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly widthProbeRef: React.RefObject<HTMLDivElement | null>;
} {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const measureRef = useRef<HTMLTextAreaElement | null>(null);
  const widthProbeRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<string>(text);

  useLayoutEffect(() => {
    textRef.current = text;
    const textarea = textareaRef.current;
    const measure = measureRef.current;
    if (textarea !== null && measure !== null) {
      applyMeasuredTextareaHeight(textarea, measure, text);
    }
  }, [text]);

  useLayoutEffect(() => {
    const widthProbe = widthProbeRef.current;
    if (widthProbe === null || typeof ResizeObserver === "undefined") return;
    let lastWidth = widthProbe.clientWidth;
    let rafId: number | null = null;
    const syncHeight = (): void => {
      const textarea = textareaRef.current;
      const measure = measureRef.current;
      if (textarea !== null && measure !== null) {
        applyMeasuredTextareaHeight(textarea, measure, textRef.current);
      }
    };
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? widthProbe.clientWidth;
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      if (typeof requestAnimationFrame === "undefined") {
        syncHeight();
        return;
      }
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncHeight();
      });
    });
    observer.observe(widthProbe);
    return () => {
      observer.disconnect();
      if (rafId !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(rafId);
      }
    };
  }, []);

  return { textareaRef, measureRef, widthProbeRef };
}
