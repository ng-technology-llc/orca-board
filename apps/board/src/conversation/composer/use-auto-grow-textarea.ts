import { useLayoutEffect, useRef } from "react";

const MAX_TEXTAREA_HEIGHT_PX = 180;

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

  const clampedPx = `${String(Math.min(contentHeight, MAX_TEXTAREA_HEIGHT_PX))}px`;
  if (textarea.style.height !== clampedPx) textarea.style.height = clampedPx;

  const nextOverflow = contentHeight > MAX_TEXTAREA_HEIGHT_PX ? "auto" : "hidden";
  if (textarea.style.overflowY === nextOverflow) return;

  textarea.style.overflowY = nextOverflow;
  if (nextOverflow !== "hidden" || textarea.clientWidth <= 0) return;

  const remeasured = measureContentHeight(textarea, measure, text);
  if (remeasured <= 0) return;
  const remeasuredPx = `${String(Math.min(remeasured, MAX_TEXTAREA_HEIGHT_PX))}px`;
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
    const observer = new ResizeObserver(() => {
      const nextWidth = widthProbe.clientWidth;
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      const textarea = textareaRef.current;
      const measure = measureRef.current;
      if (textarea !== null && measure !== null) {
        applyMeasuredTextareaHeight(textarea, measure, textRef.current);
      }
    });
    observer.observe(widthProbe);
    return () => { observer.disconnect(); };
  }, []);

  return { textareaRef, measureRef, widthProbeRef };
}
