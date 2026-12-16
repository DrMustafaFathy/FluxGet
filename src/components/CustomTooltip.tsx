import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";

const HOVER_DELAY_MS = 250;
const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 8;

interface TooltipState {
  text: string;
  anchorEl: Element;
  visible: boolean;
  singleLine: boolean;
}

interface TooltipCoords {
  left: number;
  top: number;
  placement: "top" | "bottom";
  alignStart: boolean;
  isRtl: boolean;
  ready: boolean;
}

function readAndSwapTooltipText(el: Element): string {
  const nativeTitle = el.getAttribute("title");
  if (nativeTitle !== null) {
    const trimmed = nativeTitle.trim();
    el.removeAttribute("title");
    if (trimmed) {
      el.setAttribute("data-tooltip", trimmed);
      return trimmed;
    }
    el.removeAttribute("data-tooltip");
    return "";
  }
  return (el.getAttribute("data-tooltip") || "").trim();
}

export const CustomTooltip: React.FC = () => {
  const [state, setState] = useState<TooltipState | null>(null);
  const [coords, setCoords] = useState<TooltipCoords>({
    left: -9999,
    top: -9999,
    placement: "top",
    alignStart: false,
    isRtl: false,
    ready: false,
  });

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const activeElRef = useRef<Element | null>(null);
  const delayTimerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
  }, []);

  const hideTooltip = useCallback(() => {
    clearTimer();
    activeElRef.current = null;
    setState(null);
  }, [clearTimer]);

  const scheduleTooltip = useCallback(
    (el: Element) => {
      const text = readAndSwapTooltipText(el);
      const singleLine = el.getAttribute("data-tooltip-variant") === "filename";
      if (!text) {
        if (activeElRef.current === el) {
          hideTooltip();
        }
        return;
      }

      if (activeElRef.current === el) {
        setState((prev) => (prev ? { ...prev, text, singleLine } : prev));
        return;
      }

      clearTimer();
      activeElRef.current = el;
      setCoords({
        left: -9999,
        top: -9999,
        placement: "top",
        alignStart: singleLine,
        isRtl: false,
        ready: false,
      });

      delayTimerRef.current = window.setTimeout(() => {
        if (activeElRef.current !== el || !el.isConnected) return;
        const latestText = readAndSwapTooltipText(el);
        const latestSingleLine = el.getAttribute("data-tooltip-variant") === "filename";
        if (!latestText) {
          hideTooltip();
          return;
        }
        setState({ text: latestText, anchorEl: el, visible: true, singleLine: latestSingleLine });
      }, HOVER_DELAY_MS);
    },
    [clearTimer, hideTooltip]
  );

  useEffect(() => {
    const handleMouseOver = (ev: MouseEvent) => {
      if (!(ev.target instanceof Element)) return;
      const target = ev.target.closest("[title]:not(title), [data-tooltip]");
      if (!target) {
        if (activeElRef.current) {
          hideTooltip();
        }
        return;
      }
      scheduleTooltip(target);
    };

    const handleMouseOut = (ev: MouseEvent) => {
      const current = activeElRef.current;
      if (!current) return;
      const related = ev.relatedTarget;
      if (related instanceof Node && current.contains(related)) {
        return;
      }
      if (related instanceof Element) {
        const nextTooltipTarget = related.closest("[title]:not(title), [data-tooltip]");
        if (nextTooltipTarget === current) return;
      }
      hideTooltip();
    };

    const handleFocusIn = (ev: FocusEvent) => {
      if (!(ev.target instanceof Element)) return;
      const target = ev.target.closest("[title]:not(title), [data-tooltip]");
      if (!target) return;
      if (target instanceof HTMLElement && !target.matches(":focus-visible")) {
        readAndSwapTooltipText(target);
        return;
      }
      scheduleTooltip(target);
    };

    const handleFocusOut = (ev: FocusEvent) => {
      const current = activeElRef.current;
      if (!current) return;
      const related = ev.relatedTarget;
      if (related instanceof Node && current.contains(related)) return;
      hideTooltip();
    };

    const handleImmediateHide = () => {
      hideTooltip();
    };

    document.addEventListener("mouseover", handleMouseOver, true);
    document.addEventListener("mouseout", handleMouseOut, true);
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("focusout", handleFocusOut, true);
    document.addEventListener("pointerdown", handleImmediateHide, true);
    document.addEventListener("keydown", handleImmediateHide, true);
    window.addEventListener("scroll", handleImmediateHide, true);
    window.addEventListener("resize", handleImmediateHide);
    window.addEventListener("blur", handleImmediateHide);

    return () => {
      clearTimer();
      document.removeEventListener("mouseover", handleMouseOver, true);
      document.removeEventListener("mouseout", handleMouseOut, true);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("focusout", handleFocusOut, true);
      document.removeEventListener("pointerdown", handleImmediateHide, true);
      document.removeEventListener("keydown", handleImmediateHide, true);
      window.removeEventListener("scroll", handleImmediateHide, true);
      window.removeEventListener("resize", handleImmediateHide);
      window.removeEventListener("blur", handleImmediateHide);
    };
  }, [clearTimer, hideTooltip, scheduleTooltip]);

  useEffect(() => {
    const el = state?.anchorEl;
    if (!el) return;
    const observer = new MutationObserver(() => {
      if (!el.isConnected) {
        hideTooltip();
        return;
      }
      const latest = readAndSwapTooltipText(el);
      const latestSingleLine = el.getAttribute("data-tooltip-variant") === "filename";
      if (!latest) {
        hideTooltip();
      } else {
        setState((prev) =>
          prev && prev.anchorEl === el ? { ...prev, text: latest, singleLine: latestSingleLine } : prev
        );
      }
    });
    observer.observe(el, {
      attributes: true,
      attributeFilter: ["title", "data-tooltip", "data-tooltip-variant"],
    });
    return () => observer.disconnect();
  }, [state?.anchorEl, hideTooltip]);

  useLayoutEffect(() => {
    if (!state?.visible || !tooltipRef.current) return;
    if (!state.anchorEl.isConnected) {
      hideTooltip();
      return;
    }

    const anchorRect = state.anchorEl.getBoundingClientRect();
    const tipRect = tooltipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isRtl =
      window.getComputedStyle(state.anchorEl).direction === "rtl" ||
      document.documentElement.dir === "rtl";

    let left = state.singleLine
      ? isRtl
        ? anchorRect.right - tipRect.width
        : anchorRect.left
      : anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
    let top = anchorRect.top - tipRect.height - ANCHOR_GAP;
    let placement: "top" | "bottom" = "top";

    if (top < VIEWPORT_MARGIN) {
      const belowTop = anchorRect.bottom + ANCHOR_GAP;
      if (belowTop + tipRect.height <= vh - VIEWPORT_MARGIN || anchorRect.top < vh / 2) {
        top = belowTop;
        placement = "bottom";
      }
    }

    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - tipRect.width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, vh - tipRect.height - VIEWPORT_MARGIN);
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);
    top = Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop);

    setCoords({
      left: Math.round(left),
      top: Math.round(top),
      placement,
      alignStart: state.singleLine,
      isRtl,
      ready: true,
    });
  }, [state, hideTooltip]);

  if (typeof document === "undefined") {
    return null;
  }

  const slideOffset = coords.placement === "top" ? 4 : -4;
  const originX = coords.alignStart ? (coords.isRtl ? "right" : "left") : "center";

  return createPortal(
    <AnimatePresence>
      {state?.visible && state.text && (
        <motion.div
          key="global-custom-tooltip"
          ref={tooltipRef}
          role="tooltip"
          dir="auto"
          initial={{ opacity: 0, y: slideOffset, scale: 0.97 }}
          animate={
            coords.ready
              ? { opacity: 1, y: 0, scale: 1 }
              : { opacity: 0, y: slideOffset, scale: 0.97 }
          }
          exit={{ opacity: 0, y: slideOffset, scale: 0.97 }}
          transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
          style={{
            left: `${coords.left}px`,
            top: `${coords.top}px`,
            transformOrigin: `${coords.placement === "top" ? "bottom" : "top"} ${originX}`,
          }}
          className={`fixed z-[9999] pointer-events-none rounded-lg fl-glass-modal text-[var(--fl-text)] px-2.5 py-1.5 text-[11.5px] font-medium leading-snug select-none shadow-[0_12px_28px_rgba(0,0,0,0.28)] ${
            state.singleLine
              ? "whitespace-nowrap max-w-[calc(100vw-16px)] truncate"
              : "max-w-[260px] break-words"
          }`}
        >
          {state.text}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
