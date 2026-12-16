import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Info } from "lucide-react";

interface InfoHintProps {
  text: string;
  align?: "start" | "end" | "center";
  side?: "top" | "bottom";
}

const VIEWPORT_MARGIN = 10;
const ANCHOR_GAP = 8;

export const InfoHint: React.FC<InfoHintProps> = ({
  text,
  align = "center",
  side = "top",
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    placement: "top" | "bottom";
    ready: boolean;
  }>({ left: -9999, top: -9999, placement: side, ready: false });

  const hide = useCallback(() => {
    setOpen(false);
  }, []);

  const show = useCallback(() => {
    setCoords((prev) => ({ ...prev, ready: false, placement: side }));
    setOpen(true);
  }, [side]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !tooltipRef.current) return;
    const anchorRect = triggerRef.current.getBoundingClientRect();
    const tipRect = tooltipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isRtl = document.documentElement.dir === "rtl";

    let left: number;
    if (align === "start") {
      left = isRtl ? anchorRect.right - tipRect.width : anchorRect.left;
    } else if (align === "end") {
      left = isRtl ? anchorRect.left : anchorRect.right - tipRect.width;
    } else {
      left = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
    }

    let placement: "top" | "bottom" = side;
    let top =
      side === "bottom"
        ? anchorRect.bottom + ANCHOR_GAP
        : anchorRect.top - tipRect.height - ANCHOR_GAP;

    if (placement === "top" && top < VIEWPORT_MARGIN) {
      const belowTop = anchorRect.bottom + ANCHOR_GAP;
      if (belowTop + tipRect.height <= vh - VIEWPORT_MARGIN || anchorRect.top < vh / 2) {
        top = belowTop;
        placement = "bottom";
      }
    } else if (placement === "bottom" && top + tipRect.height > vh - VIEWPORT_MARGIN) {
      const aboveTop = anchorRect.top - tipRect.height - ANCHOR_GAP;
      if (aboveTop >= VIEWPORT_MARGIN || anchorRect.top > vh / 2) {
        top = aboveTop;
        placement = "top";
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
      ready: true,
    });
  }, [open, align, side, text]);

  const slideOffset = coords.placement === "bottom" ? -4 : 4;

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={text}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className="fl-focus inline-flex items-center justify-center w-5 h-5 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-accent)] hover:bg-[var(--fl-accent-soft)] focus-visible:text-[var(--fl-accent)] transition-colors cursor-help"
      >
        <Info className="w-3.5 h-3.5" />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.span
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
                  transformOrigin:
                    coords.placement === "bottom" ? "top center" : "bottom center",
                }}
                className="fixed z-[9999] pointer-events-none w-64 max-w-[75vw] px-3 py-2 rounded-xl fl-glass-modal text-[var(--fl-text)] text-[11px] font-normal leading-relaxed shadow-2xl text-start whitespace-normal"
              >
                {text}
              </motion.span>
            )}
          </AnimatePresence>,
          document.body
        )}
    </span>
  );
};
