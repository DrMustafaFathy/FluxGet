import { ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  AlertCircle,
  ArrowDownUp,
  Check,
  ChevronDown,
  FileOutput,
  Filter,
  FolderSearch,
  Inbox,
  Layers,
  LayoutGrid,
  Link2,
  List,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { CATEGORY_LABELS } from "../../i18n/translations";
import { DownloadCategory, DownloadTask, StateFilter } from "../../types/app";
import { formatBytes, formatSpeed } from "../../utils/formatters";
import { CAT_ICON, Expanded, isTaskFailed, L, ST_COLOR, type Props } from "./FluentTransfers";

type SortMode = "newest" | "progress" | "speed" | "name";
type ViewMode = "list" | "columns";

const EXTRA_COPY = {
  ar: {
    clearDone: "مسح المكتمل",
    sortBy: "الترتيب حسب",
    sortNewest: "الأحدث",
    sortProgress: "التقدم",
    sortSpeed: "السرعة",
    sortName: "الاسم",
    addUrl: "إضافة رابط",
    resumeAll: "تشغيل الكل",
    pauseAll: "إيقاف الكل",
    search: "بحث في التنزيلات…",
    clearSearch: "مسح البحث",
    allTasks: "كل المهام",
    inProgress: "قيد التنفيذ",
    completed: "المكتملة",
    failed: "الفاشلة",
    categories: "التصنيفات",
    allCategories: "الكل",
    clearCategory: "مسح التصنيف",
    viewColumns: "عرض في أعمدة",
    viewList: "عرض كقائمة",
    telemetryOpen: "إخفاء مراقبة الشبكات",
    telemetryClosed: "عرض مراقبة الشبكات والبيانات",
  },
  en: {
    clearDone: "Clear done",
    sortBy: "Sort by",
    sortNewest: "Newest",
    sortProgress: "Progress",
    sortSpeed: "Speed",
    sortName: "Name",
    addUrl: "Add URL",
    resumeAll: "Start all",
    pauseAll: "Pause all",
    search: "Search downloads…",
    clearSearch: "Clear search",
    allTasks: "All",
    inProgress: "In Progress",
    completed: "Completed",
    failed: "Failed",
    categories: "Categories",
    allCategories: "All",
    clearCategory: "Clear category",
    viewColumns: "Columns view",
    viewList: "List view",
    telemetryOpen: "Hide network monitor",
    telemetryClosed: "Show network & data monitor",
  },
} as const;

const ALL_CATEGORIES: DownloadCategory[] = [
  "Videos",
  "Programs",
  "Compressed",
  "Documents",
  "Audio",
  "Torrent",
  "Other",
];

export const TASK_TITLE_MAX_CHARS = 44;

function getProgressFillClass(status: DownloadTask["status"]): string {
  switch (status) {
    case "error":
    case "error_410":
      return "bg-[#EF4444]";
    case "paused":
    case "queued":
      return "bg-[#F59E0B]";
    case "complete":
      return "bg-[#10B981]";
    case "downloading":
    case "merging":
    default:
      return "bg-[#6366F1]";
  }
}

function TaskProgressBar({
  pct,
  status,
}: {
  pct: number;
  status: DownloadTask["status"];
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  const label = `${Math.round(clamped)}%`;
  const fillClass = getProgressFillClass(status);
  return (
    <div className="flex items-center gap-2.5 min-w-0 select-none">
      <div
        role="progressbar"
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-2.5 flex-1 min-w-0 rounded-full bg-slate-200 dark:bg-[#27272A] overflow-hidden"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-200 ease-out ${fillClass}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span
        dir="ltr"
        className="text-[11.5px] font-bold font-mono-tabular tabular-nums text-slate-900 dark:text-[#F4F4F5] shrink-0 min-w-[34px] text-end"
      >
        {label}
      </span>
    </div>
  );
}

function TaskErrorBadge({
  message,
  label,
  locale,
}: {
  message: string;
  label: string;
  locale: "ar" | "en";
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    placement: "top" | "bottom";
  } | null>(null);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const maxTipWidth = 320;
    const margin = 8;
    const showBelow = rect.top < 76;
    const centerX = rect.left + rect.width / 2;
    const halfWidth = maxTipWidth / 2;
    const clampedCenterX = Math.max(
      margin + halfWidth,
      Math.min(window.innerWidth - margin - halfWidth, centerX)
    );
    setCoords({
      top: showBelow ? rect.bottom + 8 : rect.top - 8,
      left: clampedCenterX,
      placement: showBelow ? "bottom" : "top",
    });
  }, []);

  const show = useCallback(() => {
    updatePosition();
    setVisible(true);
  }, [updatePosition]);

  const hide = useCallback(() => {
    setVisible(false);
  }, []);

  const handleCopy = useCallback(
    async (e: React.MouseEvent | React.KeyboardEvent) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(message);
      } catch {
        // ignore clipboard denial in restricted contexts
      }
      setCopied(true);
      updatePosition();
      setVisible(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    },
    [message, updatePosition]
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const handleDismiss = () => setVisible(false);
    window.addEventListener("scroll", handleDismiss, true);
    window.addEventListener("resize", handleDismiss);
    return () => {
      window.removeEventListener("scroll", handleDismiss, true);
      window.removeEventListener("resize", handleDismiss);
    };
  }, [visible]);

  const copiedText = locale === "ar" ? "تم النسخ" : "Copied";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={copied ? copiedText : label}
        onClick={(e) => {
          void handleCopy(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void handleCopy(e);
          }
        }}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className={`fl-focus inline-flex items-center justify-center w-4 h-4 shrink-0 rounded-full hover:brightness-110 active:scale-[0.92] transition cursor-pointer align-middle ${
          copied ? "text-[#10B981]" : "text-[#EF4444]"
        }`}
      >
        {copied ? (
          <Check className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <AlertCircle className="w-4 h-4 shrink-0" />
        )}
      </button>
      {visible &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              transform:
                coords.placement === "top"
                  ? "translate(-50%, -100%)"
                  : "translate(-50%, 0)",
            }}
            className="z-[9999] pointer-events-none px-3 py-2 rounded-xl text-xs font-medium max-w-xs break-words whitespace-normal backdrop-blur-md bg-white/95 text-slate-800 border border-slate-200/90 shadow-lg shadow-slate-900/10 dark:bg-[#18181B]/95 dark:text-[#F4F4F5] dark:border-[#27272A] dark:shadow-black/50"
          >
            <div dir="auto">{message}</div>
            <div
              className={`mt-1 inline-flex items-center gap-1 text-[10.5px] font-medium ${
                copied
                  ? "text-[#10B981]"
                  : "text-slate-500 dark:text-[#A1A1AA]"
              }`}
            >
              {copied && <Check className="w-3 h-3 shrink-0" />}
              <span>
                {copied
                  ? copiedText
                  : locale === "ar"
                  ? "انقر لنسخ الخطأ"
                  : "Click to copy"}
              </span>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

function detectTextDirection(text: string): "rtl" | "ltr" {
  for (const ch of text) {
    if (/[\u0591-\u07FF\u200F\uFB1D-\uFDFD\uFE70-\uFEFC]/.test(ch)) {
      return "rtl";
    }
    if (/[A-Za-z\u00C0-\u024F\u0370-\u052F]/.test(ch)) {
      return "ltr";
    }
  }
  return "ltr";
}

function TruncatedFileName({
  fileName,
  maxChars = TASK_TITLE_MAX_CHARS,
  className,
}: {
  fileName: string;
  maxChars?: number;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const isCapped = fileName.length > maxChars;
  const displayTitle = isCapped
    ? `${fileName.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`
    : fileName;
  const textDir = detectTextDirection(displayTitle);
  const [truncated, setTruncated] = useState(false);

  const checkTruncation = useCallback(() => {
    if (isCapped) return;
    const el = ref.current;
    if (!el) return;
    const next = el.scrollWidth > el.clientWidth;
    setTruncated((prev) => (prev === next ? prev : next));
  }, [isCapped]);

  useLayoutEffect(() => {
    checkTruncation();
  }, [displayTitle, checkTruncation]);

  useEffect(() => {
    if (isCapped) return;
    let rafId = 0;
    const onResize = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        checkTruncation();
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isCapped, checkTruncation]);

  const showTooltip = isCapped || truncated;

  return (
    <span
      ref={ref}
      dir={textDir}
      onMouseEnter={checkTruncation}
      data-tooltip={showTooltip ? fileName : undefined}
      data-tooltip-variant={showTooltip ? "filename" : undefined}
      className={className}
    >
      {displayTitle}
    </span>
  );
}

interface GridCardRect {
  left: number;
  right: number;
  top: number;
  width: number;
  height: number;
}

type GridExpandPhase =
  | "idle"
  | "opening-shift"
  | "opening-expand"
  | "open"
  | "closing-shrink"
  | "closing-shift";

interface GridExpandState {
  phase: GridExpandPhase;
  targetId: string | null;
}

interface GridTargetMetrics {
  colWidth: number;
  rowWidth: number;
  colOffsetStart: number;
  detailsHeight: number;
  expandedHeight: number;
}

interface LiveBoxSnapshot {
  width: number;
  marginInlineStart: number;
  detailsHeight: number;
  opacity: number;
}

const GRID_SHIFT_DURATION_MS = 200;
const GRID_EXPAND_DURATION_MS = 230;
const GRID_EASING = "cubic-bezier(0.22, 0.68, 0.36, 1)";

function readGridColumnsCount(ul: HTMLUListElement | null): number {
  if (!ul || typeof window === "undefined") return 1;
  const style = window.getComputedStyle(ul);
  const tracks = style.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
  return Math.max(1, tracks.length);
}

function measureAllCardRects(ul: HTMLUListElement | null): Record<string, GridCardRect> {
  const out: Record<string, GridCardRect> = {};
  if (!ul) return out;
  const ulRect = ul.getBoundingClientRect();
  const nodes = ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]");
  nodes.forEach((el) => {
    const id = el.dataset.taskId;
    if (!id) return;
    const r = el.getBoundingClientRect();
    out[id] = {
      left: r.left - ulRect.left,
      right: r.right - ulRect.right,
      top: r.top - ulRect.top,
      width: r.width,
      height: r.height,
    };
  });
  return out;
}

function clearAllGridInlineStyles(ul: HTMLUListElement | null): void {
  if (!ul) return;
  ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]").forEach((el) => {
    el.style.transition = "";
    el.style.transform = "";
    el.style.height = "";
    el.style.zIndex = "";
    const box = el.querySelector<HTMLElement>(":scope > [data-grid-card-box]");
    if (box) {
      box.style.transition = "";
      box.style.width = "";
      box.style.marginInlineStart = "";
    }
    const detailsWrap = el.querySelector<HTMLElement>("[data-grid-details-wrap]");
    if (detailsWrap) {
      detailsWrap.style.transition = "";
      detailsWrap.style.height = "";
      detailsWrap.style.opacity = "";
      detailsWrap.style.overflow = "";
    }
    const detailsInner = el.querySelector<HTMLElement>("[data-grid-details-inner]");
    if (detailsInner) {
      detailsInner.style.width = "";
    }
  });
}

function computeColTrackMetrics(
  ul: HTMLUListElement,
  targetLi: HTMLLIElement,
  placeholderLi: HTMLLIElement | null,
  gridCols: number
): { colWidth: number; rowWidth: number; colOffsetStart: number } {
  const rowRect = targetLi.getBoundingClientRect();
  const rowWidth = rowRect.width;
  const style = window.getComputedStyle(ul);
  const isRtl = style.direction === "rtl";

  if (placeholderLi) {
    const pRect = placeholderLi.getBoundingClientRect();
    if (pRect.width > 0) {
      const colOffsetStart = isRtl
        ? Math.max(0, rowRect.right - pRect.right)
        : Math.max(0, pRect.left - rowRect.left);
      return {
        colWidth: pRect.width,
        rowWidth,
        colOffsetStart,
      };
    }
  }

  const tracks = style.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
  const parsedTrackW = parseFloat(tracks[0]);
  const gap = parseFloat(style.columnGap || style.gap || "16") || 16;
  const fallbackColW =
    Number.isFinite(parsedTrackW) && parsedTrackW > 0
      ? parsedTrackW
      : Math.max(0, (ul.clientWidth - gap * Math.max(0, gridCols - 1)) / Math.max(1, gridCols));

  return {
    colWidth: fallbackColW,
    rowWidth,
    colOffsetStart: 0,
  };
}

function FluxTaskCard({
  task,
  viewMode,
  useGridTwoPhase,
  open,
  gridDetailsMounted,
  spanWide,
  selected,
  p,
  l,
  children,
}: {
  task: DownloadTask;
  viewMode: ViewMode;
  useGridTwoPhase: boolean;
  open: boolean;
  gridDetailsMounted: boolean;
  spanWide: boolean;
  selected: boolean;
  p: Props;
  l: (typeof L)["ar"] | (typeof L)["en"];
  children: ReactNode;
}) {
  const boxClass = `rounded-xl border overflow-hidden transition-[background-color,border-color] duration-150 ease-out ${
    open
      ? "bg-[var(--fl-card-hover)] border-[var(--fl-accent)]/50"
      : "bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] hover:border-[var(--fl-accent)]/40 border-[var(--fl-stroke)] focus-within:border-[var(--fl-accent)]/40"
  } ${selected ? "border-[var(--fl-accent)] bg-[var(--fl-card-hover)]" : ""}`;

  if (viewMode === "columns") {
    return (
      <li
        data-task-id={task._id}
        className={spanWide ? "col-span-full min-w-0" : "min-w-0"}
      >
        <div data-grid-card-box className={boxClass}>
          {children}

          {useGridTwoPhase ? (
            gridDetailsMounted && (
              <div data-grid-details-wrap className="overflow-hidden">
                <div data-grid-details-inner className="border-t border-[var(--fl-stroke)]">
                  <Expanded task={task} p={p} l={l} />
                </div>
              </div>
            )
          ) : (
            open && (
              <div className="border-t border-[var(--fl-stroke)]">
                <Expanded task={task} p={p} l={l} />
              </div>
            )
          )}
        </div>
      </li>
    );
  }

  return (
    <motion.li
      data-task-id={task._id}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{
        duration: 0.2,
        ease: [0.16, 1, 0.3, 1],
      }}
      className="min-w-0"
    >
      <div className={boxClass}>
        {children}

        {/* Expandable Details Drawer (List View) */}
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              key="details-drawer"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="border-t border-[var(--fl-stroke)]">
                <Expanded task={task} p={p} l={l} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.li>
  );
}

export function FluxTasks(p: Props) {
  const l = L[p.locale];
  const ex = EXTRA_COPY[p.locale];
  const [dragging, setDragging] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("newest");
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const stored = window.localStorage.getItem("fluxget_tasks_view_mode");
      if (stored === "columns" || stored === "list") return stored;
    } catch {
      // ignore storage errors
    }
    return p.settings?.taskViewMode === "columns" ? "columns" : "list";
  });
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const sortWrapRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const placeholderRef = useRef<HTMLLIElement | null>(null);
  const [gridCols, setGridCols] = useState(1);
  const [gridState, setGridState] = useState<GridExpandState>(() => ({
    phase: p.expandedId ? "open" : "idle",
    targetId: p.expandedId,
  }));
  const gridStateRef = useRef<GridExpandState>(gridState);
  gridStateRef.current = gridState;

  const beforeRectsRef = useRef<Record<string, GridCardRect> | null>(null);
  const gridMetricsRef = useRef<GridTargetMetrics | null>(null);
  const liveBoxSnapshotRef = useRef<LiveBoxSnapshot | null>(null);
  const pendingGridStateRef = useRef<GridExpandState | null>(null);
  const gridRaf1Ref = useRef<number>(0);
  const gridRaf2Ref = useRef<number>(0);
  const gridTimerRef = useRef<number>(0);
  const gridTransitionCleanupRef = useRef<(() => void) | null>(null);
  const gridTokenRef = useRef<number>(0);

  const savedScrollTopRef = useRef<number | null>(null);
  const prevExpandedIdForScrollRef = useRef<string | null>(p.expandedId);
  const pendingRevealIdRef = useRef<string | null>(null);
  const scrollRevealRafRef = useRef<number>(0);
  const scrollRevealTimerRef = useRef<number>(0);

  const prevTaskOrderKeyRef = useRef<string>("");
  const pendingTaskOrderResetRef = useRef(false);
  const prevGridColsRef = useRef<number>(gridCols);
  const prevViewModeRef = useRef<ViewMode>(viewMode);

  useEffect(() => {
    if (!p.settings?.taskViewMode) return;
    try {
      const stored = window.localStorage.getItem("fluxget_tasks_view_mode");
      if (stored !== "list" && stored !== "columns") {
        setViewMode(p.settings.taskViewMode);
      }
    } catch {
      setViewMode(p.settings.taskViewMode);
    }
  }, [p.settings?.taskViewMode]);

  const toggleViewMode = () => {
    const next: ViewMode = viewMode === "list" ? "columns" : "list";
    setViewMode(next);
    try {
      window.localStorage.setItem("fluxget_tasks_view_mode", next);
    } catch {
      // ignore
    }
    p.onChangeViewMode?.(next);
  };

  useEffect(() => {
    if (!filterMenuOpen && !sortMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (filterMenuOpen && filterWrapRef.current && !filterWrapRef.current.contains(target)) {
        setFilterMenuOpen(false);
      }
      if (sortMenuOpen && sortWrapRef.current && !sortWrapRef.current.contains(target)) {
        setSortMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFilterMenuOpen(false);
        setSortMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [filterMenuOpen, sortMenuOpen]);

  const sortedTasks = useMemo(() => {
    const arr = [...p.tasks];
    if (sortMode === "name") {
      arr.sort((a, b) => a.fileName.localeCompare(b.fileName));
    } else if (sortMode === "progress") {
      arr.sort((a, b) => {
        const pa = a.totalBytes > 0 ? a.downloadedBytes / a.totalBytes : 0;
        const pb = b.totalBytes > 0 ? b.downloadedBytes / b.totalBytes : 0;
        return pb - pa;
      });
    } else if (sortMode === "speed") {
      arr.sort((a, b) => b.speedBps - a.speedBps);
    } else {
      arr.sort((a, b) => b.createdAt - a.createdAt);
    }
    return arr;
  }, [p.tasks, sortMode]);

  const taskOrderKey = useMemo(
    () => sortedTasks.map((t) => t._id).join("|"),
    [sortedTasks]
  );

  const desiredGridExpandedId = useMemo(
    () =>
      p.expandedId && sortedTasks.some((t) => t._id === p.expandedId)
        ? p.expandedId
        : null,
    [p.expandedId, sortedTasks]
  );
  const desiredGridExpandedIdRef = useRef<string | null>(desiredGridExpandedId);
  desiredGridExpandedIdRef.current = desiredGridExpandedId;

  const isRtl = p.locale === "ar";
  const useGridTwoPhase = viewMode === "columns" && gridCols >= 2;

  const cancelGridSchedule = useCallback(() => {
    gridTokenRef.current += 1;
    if (gridRaf1Ref.current) {
      window.cancelAnimationFrame(gridRaf1Ref.current);
      gridRaf1Ref.current = 0;
    }
    if (gridRaf2Ref.current) {
      window.cancelAnimationFrame(gridRaf2Ref.current);
      gridRaf2Ref.current = 0;
    }
    if (gridTimerRef.current) {
      window.clearTimeout(gridTimerRef.current);
      gridTimerRef.current = 0;
    }
    if (gridTransitionCleanupRef.current) {
      gridTransitionCleanupRef.current();
      gridTransitionCleanupRef.current = null;
    }
  }, []);

  const scrollExpandedCardIntoView = useCallback((taskId: string) => {
    const scroller = scrollContainerRef.current;
    const ul = listRef.current;
    if (!scroller || !ul) return;

    const cardLi = Array.from(
      ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]")
    ).find((el) => el.dataset.taskId === taskId);
    if (!cardLi) return;

    const targetBox =
      cardLi.querySelector<HTMLElement>(":scope > [data-grid-card-box]") ?? cardLi;
    const scrollerRect = scroller.getBoundingClientRect();
    const cardRect = targetBox.getBoundingClientRect();
    const viewHeight = scroller.clientHeight;
    const topRel = cardRect.top - scrollerRect.top;
    const bottomRel = cardRect.bottom - scrollerRect.top;

    // Already completely visible inside the scroll viewport: skip unnecessary scrolling
    if (topRel >= 0 && bottomRel <= viewHeight) {
      return;
    }

    const padding = 14;
    let delta = 0;
    if (cardRect.height + padding * 2 <= viewHeight) {
      if (topRel < 0) {
        delta = topRel - padding;
      } else if (bottomRel > viewHeight) {
        delta = bottomRel - (viewHeight - padding);
      }
    } else {
      delta = topRel - padding;
    }

    const maxScroll = Math.max(0, scroller.scrollHeight - viewHeight);
    const targetTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + delta));
    if (Math.abs(targetTop - scroller.scrollTop) >= 1) {
      scroller.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelGridSchedule();
      if (scrollRevealRafRef.current) {
        window.cancelAnimationFrame(scrollRevealRafRef.current);
        scrollRevealRafRef.current = 0;
      }
      if (scrollRevealTimerRef.current) {
        window.clearTimeout(scrollRevealTimerRef.current);
        scrollRevealTimerRef.current = 0;
      }
    };
  }, [cancelGridSchedule]);

  // Save scrollTop on open, preserve across card switches, auto-scroll for List/1-col, restore on close
  useLayoutEffect(() => {
    const prev = prevExpandedIdForScrollRef.current;
    prevExpandedIdForScrollRef.current = p.expandedId;

    if (scrollRevealRafRef.current) {
      window.cancelAnimationFrame(scrollRevealRafRef.current);
      scrollRevealRafRef.current = 0;
    }
    if (scrollRevealTimerRef.current) {
      window.clearTimeout(scrollRevealTimerRef.current);
      scrollRevealTimerRef.current = 0;
    }

    if (prev === null && p.expandedId !== null) {
      if (savedScrollTopRef.current === null && scrollContainerRef.current) {
        savedScrollTopRef.current = scrollContainerRef.current.scrollTop;
      }
    } else if (prev !== null && p.expandedId === null) {
      pendingRevealIdRef.current = null;
      if (savedScrollTopRef.current !== null && scrollContainerRef.current) {
        const restoreTop = savedScrollTopRef.current;
        savedScrollTopRef.current = null;
        scrollContainerRef.current.scrollTo({ top: restoreTop, behavior: "smooth" });
      }
      return;
    }

    if (p.expandedId !== null && p.expandedId !== prev) {
      const targetId = p.expandedId;
      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (useGridTwoPhase && !prefersReduced) {
        pendingRevealIdRef.current = targetId;
      } else {
        pendingRevealIdRef.current = null;
        const delayMs = viewMode === "list" && !prefersReduced ? 220 : 16;
        scrollRevealTimerRef.current = window.setTimeout(() => {
          scrollRevealTimerRef.current = 0;
          scrollRevealRafRef.current = window.requestAnimationFrame(() => {
            scrollRevealRafRef.current = 0;
            scrollExpandedCardIntoView(targetId);
          });
        }, delayMs);
      }
    }
  }, [p.expandedId, viewMode, useGridTwoPhase, scrollExpandedCardIntoView]);

  // Track responsive grid column count (1, 2, 3, or 4) cleanly on mount and resize
  useLayoutEffect(() => {
    const ul = listRef.current;
    if (viewMode !== "columns" || !ul) {
      setGridCols(1);
      return;
    }
    const syncCols = () => {
      const next = readGridColumnsCount(ul);
      setGridCols((prev) => (prev === next ? prev : next));
    };
    syncCols();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncCols());
    ro.observe(ul);
    return () => ro.disconnect();
  }, [viewMode]);

  // Reconcile expandedId, viewMode, gridCols, and taskOrder into the 6-state machine synchronously
  useLayoutEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const viewChanged = prevViewModeRef.current !== viewMode;
    prevViewModeRef.current = viewMode;
    const colsChanged = prevGridColsRef.current !== gridCols;
    prevGridColsRef.current = gridCols;
    const orderChanged = prevTaskOrderKeyRef.current !== taskOrderKey;
    prevTaskOrderKeyRef.current = taskOrderKey;

    const ul = listRef.current;
    const cur = gridStateRef.current;
    const transitionTo = (next: GridExpandState) => {
      if (cur.phase === next.phase && cur.targetId === next.targetId) return;
      pendingGridStateRef.current = next;
      setGridState(next);
    };

    if (viewMode !== "columns" || gridCols <= 1 || prefersReduced) {
      pendingTaskOrderResetRef.current = false;
      cancelGridSchedule();
      clearAllGridInlineStyles(ul);
      beforeRectsRef.current = null;
      gridMetricsRef.current = null;
      liveBoxSnapshotRef.current = null;
      pendingGridStateRef.current = null;
      if (cur.phase !== "idle" || cur.targetId !== null) {
        setGridState({ phase: "idle", targetId: null });
      }
      return;
    }

    const orderChangedDuringTransition =
      orderChanged && cur.phase !== "idle" && cur.phase !== "open";
    if (orderChangedDuringTransition) pendingTaskOrderResetRef.current = true;
    const applyPendingOrderReset =
      pendingTaskOrderResetRef.current && (cur.phase === "idle" || cur.phase === "open");

    if (viewChanged || colsChanged || (orderChanged && !orderChangedDuringTransition) || applyPendingOrderReset) {
      pendingTaskOrderResetRef.current = false;
      cancelGridSchedule();
      clearAllGridInlineStyles(ul);
      beforeRectsRef.current = null;
      gridMetricsRef.current = null;
      liveBoxSnapshotRef.current = null;
      const nextState: GridExpandState = desiredGridExpandedId
        ? { phase: "open", targetId: desiredGridExpandedId }
        : { phase: "idle", targetId: null };
      transitionTo(nextState);
      return;
    }

    const captureLiveTargetBox = (id: string): LiveBoxSnapshot | null => {
      if (!ul) return null;
      const targetLi = Array.from(
        ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]")
      ).find((el) => el.dataset.taskId === id);
      if (!targetLi) return null;
      const box = targetLi.querySelector<HTMLElement>(":scope > [data-grid-card-box]");
      const detailsWrap = targetLi.querySelector<HTMLElement>("[data-grid-details-wrap]");
      if (!box || !detailsWrap) return null;
      const boxStyle = window.getComputedStyle(box);
      const wrapStyle = window.getComputedStyle(detailsWrap);
      const isRtl = window.getComputedStyle(ul).direction === "rtl";
      const marginPx = parseFloat(isRtl ? boxStyle.marginRight : boxStyle.marginLeft);
      const boxRect = box.getBoundingClientRect();
      const wrapRect = detailsWrap.getBoundingClientRect();
      const op = parseFloat(wrapStyle.opacity);
      return {
        width: boxRect.width,
        marginInlineStart: Number.isFinite(marginPx) ? Math.max(0, marginPx) : 0,
        detailsHeight: wrapRect.height,
        opacity: Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1,
      };
    };

    if (cur.phase === "idle") {
      if (desiredGridExpandedId) {
        cancelGridSchedule();
        beforeRectsRef.current = measureAllCardRects(ul);
        liveBoxSnapshotRef.current = null;
        transitionTo({ phase: "opening-shift", targetId: desiredGridExpandedId });
      }
      return;
    }

    if (cur.phase === "open") {
      if (!cur.targetId) {
        cancelGridSchedule();
        liveBoxSnapshotRef.current = null;
        transitionTo(
          desiredGridExpandedId
            ? { phase: "opening-shift", targetId: desiredGridExpandedId }
            : { phase: "idle", targetId: null }
        );
        return;
      }
      if (desiredGridExpandedId !== cur.targetId) {
        cancelGridSchedule();
        liveBoxSnapshotRef.current = null;
        transitionTo({ phase: "closing-shrink", targetId: cur.targetId });
      }
      return;
    }

    if (cur.phase === "opening-shift") {
      if (desiredGridExpandedId === cur.targetId && cur.targetId) return;
      cancelGridSchedule();
      beforeRectsRef.current = measureAllCardRects(ul);
      clearAllGridInlineStyles(ul);
      transitionTo({ phase: "closing-shift", targetId: cur.targetId });
      return;
    }

    if (cur.phase === "opening-expand") {
      if (desiredGridExpandedId === cur.targetId && cur.targetId) return;
      if (cur.targetId) {
        liveBoxSnapshotRef.current = captureLiveTargetBox(cur.targetId);
        cancelGridSchedule();
        transitionTo({ phase: "closing-shrink", targetId: cur.targetId });
      } else {
        cancelGridSchedule();
        transitionTo({ phase: "idle", targetId: null });
      }
      return;
    }

    if (cur.phase === "closing-shrink") {
      if (!cur.targetId) {
        cancelGridSchedule();
        transitionTo({ phase: "idle", targetId: null });
        return;
      }
      if (desiredGridExpandedId === cur.targetId) {
        liveBoxSnapshotRef.current = captureLiveTargetBox(cur.targetId);
        cancelGridSchedule();
        transitionTo({ phase: "opening-expand", targetId: cur.targetId });
      }
      return;
    }

    if (cur.phase === "closing-shift") {
      if (desiredGridExpandedId) {
        cancelGridSchedule();
        if (!beforeRectsRef.current) {
          beforeRectsRef.current = measureAllCardRects(ul);
        }
        clearAllGridInlineStyles(ul);
        transitionTo({ phase: "opening-shift", targetId: desiredGridExpandedId });
      }
    }
  }, [viewMode, gridCols, taskOrderKey, desiredGridExpandedId, gridState, cancelGridSchedule]);

  // Execute the 4-stage choreography synchronously after gridState DOM commits
  useLayoutEffect(() => {
    const pending = pendingGridStateRef.current;
    if (pending) {
      if (pending.phase !== gridState.phase || pending.targetId !== gridState.targetId) {
        return;
      }
      pendingGridStateRef.current = null;
    }

    const desiredNow = desiredGridExpandedIdRef.current;
    if (
      (gridState.phase === "idle" && desiredNow !== null) ||
      (gridState.phase === "open" && (!gridState.targetId || desiredNow !== gridState.targetId)) ||
      (gridState.phase === "opening-shift" && (!gridState.targetId || desiredNow !== gridState.targetId)) ||
      (gridState.phase === "opening-expand" && (!gridState.targetId || desiredNow !== gridState.targetId)) ||
      (gridState.phase === "closing-shrink" && (!gridState.targetId || desiredNow === gridState.targetId)) ||
      (gridState.phase === "closing-shift" && desiredNow !== null)
    ) {
      return;
    }

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (viewMode !== "columns" || gridCols <= 1 || prefersReduced) return;

    const ul = listRef.current;
    if (!ul) return;

    const cardEls = Array.from(
      ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]")
    );
    const byId = new Map<string, HTMLLIElement>();
    cardEls.forEach((el) => {
      if (el.dataset.taskId) byId.set(el.dataset.taskId, el);
    });

    if (gridState.phase === "idle" || gridState.phase === "open") {
      clearAllGridInlineStyles(ul);
      beforeRectsRef.current = null;
      liveBoxSnapshotRef.current = null;
      if (gridState.phase === "idle") {
        gridMetricsRef.current = null;
      } else if (
        gridState.phase === "open" &&
        gridState.targetId &&
        pendingRevealIdRef.current === gridState.targetId
      ) {
        const revealId = gridState.targetId;
        pendingRevealIdRef.current = null;
        if (scrollRevealRafRef.current) {
          window.cancelAnimationFrame(scrollRevealRafRef.current);
        }
        scrollRevealRafRef.current = window.requestAnimationFrame(() => {
          scrollRevealRafRef.current = 0;
          scrollExpandedCardIntoView(revealId);
        });
      }
      return;
    }

    const token = ++gridTokenRef.current;

    const waitForTransitionOrTimeout = (
      el: HTMLElement,
      propertyName: string,
      durationMs: number,
      onDone: () => void
    ) => {
      let finished = false;
      const cleanup = () => {
        el.removeEventListener("transitionend", handleEnd);
        if (gridTransitionCleanupRef.current === cleanup) {
          gridTransitionCleanupRef.current = null;
        }
      };
      const complete = () => {
        if (finished || gridTokenRef.current !== token) return;
        finished = true;
        cleanup();
        if (gridTimerRef.current) {
          window.clearTimeout(gridTimerRef.current);
          gridTimerRef.current = 0;
        }
        onDone();
      };
      const handleEnd = (e: TransitionEvent) => {
        if (e.target === el && e.propertyName === propertyName) {
          complete();
        }
      };
      el.addEventListener("transitionend", handleEnd);
      gridTransitionCleanupRef.current = cleanup;
      gridTimerRef.current = window.setTimeout(complete, durationMs + 16);
    };

    if (gridState.phase === "opening-shift") {
      const targetId = gridState.targetId;
      const targetLi = targetId ? byId.get(targetId) : undefined;
      const cardBox = targetLi?.querySelector<HTMLElement>(":scope > [data-grid-card-box]") ?? null;
      const detailsWrap = targetLi?.querySelector<HTMLElement>("[data-grid-details-wrap]") ?? null;
      const detailsInner = targetLi?.querySelector<HTMLElement>("[data-grid-details-inner]") ?? null;
      if (!targetId || !targetLi || !cardBox || !detailsWrap || !detailsInner) {
        setGridState({ phase: "idle", targetId: null });
        return;
      }

      clearAllGridInlineStyles(ul);
      const { colWidth, rowWidth, colOffsetStart } = computeColTrackMetrics(
        ul,
        targetLi,
        placeholderRef.current,
        gridCols
      );

      // Lock target card into Collapsed geometry BEFORE measuring sibling deltaY
      targetLi.style.zIndex = "10";
      cardBox.style.transition = "none";
      cardBox.style.width = `${colWidth}px`;
      cardBox.style.marginInlineStart = `${colOffsetStart}px`;
      detailsWrap.style.overflow = "hidden";
      detailsWrap.style.transition = "none";
      detailsWrap.style.height = "0px";
      detailsWrap.style.opacity = "0";
      detailsInner.style.width = `${Math.max(0, rowWidth - 2)}px`;

      const detailsHeight = detailsInner.getBoundingClientRect().height;
      const collapsedLiHeight = targetLi.getBoundingClientRect().height;
      const expandedHeight = collapsedLiHeight + detailsHeight;
      gridMetricsRef.current = {
        colWidth,
        rowWidth,
        colOffsetStart,
        detailsHeight,
        expandedHeight,
      };
      // Pre-apply exact expanded slot height before measuring neighbor deltaY so all cards shift once to final Y
      targetLi.style.height = `${expandedHeight}px`;

      const beforeRects = beforeRectsRef.current ?? {};
      beforeRectsRef.current = null;
      const afterRects = measureAllCardRects(ul);

      const movedEls: HTMLLIElement[] = [];
      for (const el of cardEls) {
        const id = el.dataset.taskId;
        if (!id || id === targetId) continue;
        const b = beforeRects[id];
        const a = afterRects[id];
        if (!b || !a) continue;
        const dy = b.top - a.top;
        if (Math.abs(dy) < 0.5) continue;
        el.style.transition = "none";
        el.style.transform = `translateY(${dy}px)`;
        movedEls.push(el);
      }

      if (movedEls.length === 0) {
        gridRaf1Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          setGridState({ phase: "opening-expand", targetId });
        });
        return;
      }

      // Force synchronous layout & style resolution so starting transform commits before double-rAF
      void ul.offsetHeight;
      void movedEls[0].offsetHeight;
      void window.getComputedStyle(movedEls[0]).transform;

      gridRaf1Ref.current = window.requestAnimationFrame(() => {
        if (gridTokenRef.current !== token) return;
        gridRaf2Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          for (const el of movedEls) {
            el.style.transition = `transform ${GRID_SHIFT_DURATION_MS}ms ${GRID_EASING}`;
            el.style.transform = "translateY(0px)";
          }
          waitForTransitionOrTimeout(
            movedEls[0],
            "transform",
            GRID_SHIFT_DURATION_MS,
            () => {
              for (const el of movedEls) {
                el.style.transition = "";
                el.style.transform = "";
              }
              setGridState({ phase: "opening-expand", targetId });
            }
          );
        });
      });
      return;
    }

    if (gridState.phase === "opening-expand") {
      const targetId = gridState.targetId;
      const targetLi = targetId ? byId.get(targetId) : undefined;
      const cardBox = targetLi?.querySelector<HTMLElement>(":scope > [data-grid-card-box]") ?? null;
      const detailsWrap = targetLi?.querySelector<HTMLElement>("[data-grid-details-wrap]") ?? null;
      const detailsInner = targetLi?.querySelector<HTMLElement>("[data-grid-details-inner]") ?? null;
      if (!targetId || !targetLi || !cardBox || !detailsWrap || !detailsInner) {
        setGridState({ phase: "idle", targetId: null });
        return;
      }

      const { colWidth, rowWidth, colOffsetStart } = computeColTrackMetrics(
        ul,
        targetLi,
        placeholderRef.current,
        gridCols
      );
      detailsInner.style.width = `${Math.max(0, rowWidth - 2)}px`;
      const detailsHeight =
        detailsInner.getBoundingClientRect().height || gridMetricsRef.current?.detailsHeight || 0;
      const headerEl = cardBox.firstElementChild as HTMLElement | null;
      const expandedHeight = headerEl
        ? headerEl.getBoundingClientRect().height + 2 + detailsHeight
        : gridMetricsRef.current?.expandedHeight || 0;

      const snap = liveBoxSnapshotRef.current;
      liveBoxSnapshotRef.current = null;
      const startW = snap ? snap.width : colWidth;
      const startMarginStart = snap ? snap.marginInlineStart : colOffsetStart;
      const startDetailsH = snap ? snap.detailsHeight : 0;
      const startOpacity = snap ? snap.opacity : 0;

      targetLi.style.zIndex = "10";
      targetLi.style.height = expandedHeight > 0 ? `${expandedHeight}px` : "";
      cardBox.style.transition = "none";
      cardBox.style.width = `${startW}px`;
      cardBox.style.marginInlineStart = `${startMarginStart}px`;
      detailsWrap.style.overflow = "hidden";
      detailsWrap.style.transition = "none";
      detailsWrap.style.height = `${startDetailsH}px`;
      detailsWrap.style.opacity = `${startOpacity}`;

      // Force synchronous layout & style resolution of starting px geometry before double-rAF
      void cardBox.offsetHeight;
      void detailsWrap.offsetHeight;
      void window.getComputedStyle(cardBox).width;
      void window.getComputedStyle(detailsWrap).height;

      gridRaf1Ref.current = window.requestAnimationFrame(() => {
        if (gridTokenRef.current !== token) return;
        gridRaf2Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          cardBox.style.transition = `width ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}, margin-inline-start ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}`;
          cardBox.style.width = `${rowWidth}px`;
          cardBox.style.marginInlineStart = "0px";
          detailsWrap.style.transition = `height ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}, opacity ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}`;
          detailsWrap.style.height = `${detailsHeight}px`;
          detailsWrap.style.opacity = "1";

          if (Math.abs(rowWidth - startW) >= 0.5) {
            waitForTransitionOrTimeout(
              cardBox,
              "width",
              GRID_EXPAND_DURATION_MS,
              () => {
                setGridState({ phase: "open", targetId });
              }
            );
          } else if (Math.abs(detailsHeight - startDetailsH) >= 0.5) {
            waitForTransitionOrTimeout(
              detailsWrap,
              "height",
              GRID_EXPAND_DURATION_MS,
              () => {
                setGridState({ phase: "open", targetId });
              }
            );
          } else {
            setGridState({ phase: "open", targetId });
          }
        });
      });
      return;
    }

    if (gridState.phase === "closing-shrink") {
      const targetId = gridState.targetId;
      const targetLi = targetId ? byId.get(targetId) : undefined;
      const cardBox = targetLi?.querySelector<HTMLElement>(":scope > [data-grid-card-box]") ?? null;
      const detailsWrap = targetLi?.querySelector<HTMLElement>("[data-grid-details-wrap]") ?? null;
      const detailsInner = targetLi?.querySelector<HTMLElement>("[data-grid-details-inner]") ?? null;
      if (!targetId || !targetLi || !cardBox || !detailsWrap || !detailsInner) {
        beforeRectsRef.current = measureAllCardRects(ul);
        setGridState({ phase: "closing-shift", targetId: targetId ?? null });
        return;
      }

      const { colWidth, rowWidth, colOffsetStart } = computeColTrackMetrics(
        ul,
        targetLi,
        placeholderRef.current,
        gridCols
      );

      detailsInner.style.width = `${Math.max(0, rowWidth - 2)}px`;
      const fullDetailsH = detailsInner.getBoundingClientRect().height;
      const headerEl = cardBox.firstElementChild as HTMLElement | null;
      const expandedHeight = headerEl
        ? headerEl.getBoundingClientRect().height + 2 + fullDetailsH
        : targetLi.getBoundingClientRect().height;

      const snap = liveBoxSnapshotRef.current;
      liveBoxSnapshotRef.current = null;
      const startW = snap ? snap.width : rowWidth;
      const startMarginStart = snap ? snap.marginInlineStart : 0;
      const startDetailsH = snap ? snap.detailsHeight : fullDetailsH;
      const startOpacity = snap ? snap.opacity : 1;

      // Hold outer slot height fixed and keep placeholder mounted so all Row R+1 siblings stay stationary
      targetLi.style.zIndex = "10";
      targetLi.style.height = `${expandedHeight}px`;
      cardBox.style.transition = "none";
      cardBox.style.width = `${startW}px`;
      cardBox.style.marginInlineStart = `${startMarginStart}px`;
      detailsWrap.style.overflow = "hidden";
      detailsWrap.style.transition = "none";
      detailsWrap.style.height = `${startDetailsH}px`;
      detailsWrap.style.opacity = `${startOpacity}`;

      // Force synchronous layout & style resolution of starting px geometry before double-rAF
      void cardBox.offsetHeight;
      void detailsWrap.offsetHeight;
      void window.getComputedStyle(cardBox).width;
      void window.getComputedStyle(detailsWrap).height;

      gridRaf1Ref.current = window.requestAnimationFrame(() => {
        if (gridTokenRef.current !== token) return;
        gridRaf2Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          cardBox.style.transition = `width ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}, margin-inline-start ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}`;
          cardBox.style.width = `${colWidth}px`;
          cardBox.style.marginInlineStart = `${colOffsetStart}px`;
          detailsWrap.style.transition = `height ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}, opacity ${GRID_EXPAND_DURATION_MS}ms ${GRID_EASING}`;
          detailsWrap.style.height = "0px";
          detailsWrap.style.opacity = "0";

          if (Math.abs(colWidth - startW) >= 0.5) {
            waitForTransitionOrTimeout(
              cardBox,
              "width",
              GRID_EXPAND_DURATION_MS,
              () => {
                beforeRectsRef.current = measureAllCardRects(ul);
                setGridState({ phase: "closing-shift", targetId });
              }
            );
          } else if (startDetailsH >= 0.5) {
            waitForTransitionOrTimeout(
              detailsWrap,
              "height",
              GRID_EXPAND_DURATION_MS,
              () => {
                beforeRectsRef.current = measureAllCardRects(ul);
                setGridState({ phase: "closing-shift", targetId });
              }
            );
          } else {
            beforeRectsRef.current = measureAllCardRects(ul);
            setGridState({ phase: "closing-shift", targetId });
          }
        });
      });
      return;
    }

    if (gridState.phase === "closing-shift") {
      clearAllGridInlineStyles(ul);
      const beforeRects = beforeRectsRef.current ?? {};
      beforeRectsRef.current = null;
      const afterRects = measureAllCardRects(ul);

      const movedEls: HTMLLIElement[] = [];
      for (const el of cardEls) {
        const id = el.dataset.taskId;
        if (!id) continue;
        const b = beforeRects[id];
        const a = afterRects[id];
        if (!b || !a) continue;
        const dy = b.top - a.top;
        if (Math.abs(dy) < 0.5) continue;
        el.style.transition = "none";
        el.style.transform = `translateY(${dy}px)`;
        movedEls.push(el);
      }

      if (movedEls.length === 0) {
        gridRaf1Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          setGridState({ phase: "idle", targetId: null });
        });
        return;
      }

      // Force synchronous layout & style resolution so starting transform commits before double-rAF
      void ul.offsetHeight;
      void movedEls[0].offsetHeight;
      void window.getComputedStyle(movedEls[0]).transform;

      gridRaf1Ref.current = window.requestAnimationFrame(() => {
        if (gridTokenRef.current !== token) return;
        gridRaf2Ref.current = window.requestAnimationFrame(() => {
          if (gridTokenRef.current !== token) return;
          for (const el of movedEls) {
            el.style.transition = `transform ${GRID_SHIFT_DURATION_MS}ms ${GRID_EASING}`;
            el.style.transform = "translateY(0px)";
          }
          waitForTransitionOrTimeout(
            movedEls[0],
            "transform",
            GRID_SHIFT_DURATION_MS,
            () => {
              for (const el of movedEls) {
                el.style.transition = "";
                el.style.transform = "";
              }
              setGridState({ phase: "idle", targetId: null });
            }
          );
        });
      });
    }

    return () => {
      cancelGridSchedule();
    };
  }, [gridState, viewMode, gridCols, cancelGridSchedule, scrollExpandedCardIntoView]);

  const activeGridLayoutId: string | null = useMemo(() => {
    if (!useGridTwoPhase) return null;
    switch (gridState.phase) {
      case "opening-shift":
      case "opening-expand":
      case "open":
      case "closing-shrink":
        return gridState.targetId;
      case "idle":
      case "closing-shift":
        return null;
    }
  }, [useGridTwoPhase, gridState]);

  const gridRenderItems = useMemo(() => {
    if (!useGridTwoPhase || !activeGridLayoutId) {
      return sortedTasks.map((task) => ({ kind: "task" as const, task }));
    }
    const targetIndex = sortedTasks.findIndex((t) => t._id === activeGridLayoutId);
    if (targetIndex < 0) {
      return sortedTasks.map((task) => ({ kind: "task" as const, task }));
    }

    const rowStart = Math.floor(targetIndex / gridCols) * gridCols;
    const rowEnd = Math.min(sortedTasks.length - 1, rowStart + gridCols - 1);
    const items: Array<
      | { kind: "task"; task: DownloadTask }
      | { kind: "placeholder" }
    > = [];

    // 1. Rows strictly above row R (untouched)
    for (let i = 0; i < rowStart; i++) {
      items.push({ kind: "task", task: sortedTasks[i] });
    }

    // 2. Target card anchored in its col-span-full track right below row R-1
    items.push({ kind: "task", task: sortedTasks[targetIndex] });

    // 3. Shifted row R with invisible placeholder at targetIndex's exact column slot
    for (let slot = rowStart; slot <= rowEnd; slot++) {
      if (slot === targetIndex) {
        if (rowStart < rowEnd) {
          items.push({ kind: "placeholder" });
        }
      } else {
        items.push({ kind: "task", task: sortedTasks[slot] });
      }
    }

    // 4. All subsequent rows below row R
    for (let i = rowEnd + 1; i < sortedTasks.length; i++) {
      items.push({ kind: "task", task: sortedTasks[i] });
    }

    return items;
  }, [useGridTwoPhase, activeGridLayoutId, sortedTasks, gridCols]);

  const {
    allCount,
    inProgressCount,
    completedCount,
    failedCount,
  } = useMemo(() => {
    let done = 0;
    let failed = 0;
    let inProgress = 0;
    for (const t of p.allTasks) {
      if (t.status === "complete") {
        done += 1;
      } else if (isTaskFailed(t)) {
        failed += 1;
      } else {
        inProgress += 1;
      }
    }
    return {
      allCount: p.allTasks.length,
      inProgressCount: inProgress,
      completedCount: done,
      failedCount: failed,
    };
  }, [p.allTasks]);

  const sortOptions: { mode: SortMode; label: string }[] = [
    { mode: "newest", label: ex.sortNewest },
    { mode: "progress", label: ex.sortProgress },
    { mode: "speed", label: ex.sortSpeed },
    { mode: "name", label: ex.sortName },
  ];

  const sortLabel =
    sortOptions.find((opt) => opt.mode === sortMode)?.label ?? ex.sortNewest;

  const statusPills: {
    key: StateFilter;
    label: string;
    count: number;
  }[] = [
    { key: "all", label: ex.allTasks, count: allCount },
    { key: "incomplete", label: ex.inProgress, count: inProgressCount },
    { key: "complete", label: ex.completed, count: completedCount },
    { key: "failed", label: ex.failed, count: failedCount },
  ];

  const ActiveCatIcon = p.categoryFilter ? CAT_ICON[p.categoryFilter] : Filter;
  const aggSpeedBps = p.aggregateSpeedBps ?? 0;
  const activeCount = p.activeDownloadsCount ?? 0;
  const telemetryOpen = Boolean(p.isTelemetryOpen);

  return (
    <div
      className="relative flex-1 flex flex-col min-h-0 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDragEnd={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const urls = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"))
          .split(/\s+/)
          .filter((u) => /^(https?:\/\/|magnet:\?)/i.test(u));
        if (urls.length) p.onDropUrls(urls);
      }}
    >
      {/* Fixed Header Zone: Top Toolbar + Horizontal Filter & Speed Row */}
      <div className="shrink-0 px-4 pt-3">
        {/* Top Toolbar: Start (Add / Start All / Pause All) · Center (Search) · End (View / Sort) */}
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--fl-stroke)] flex-nowrap">
          {/* Start side: Add URL, Start All, Pause All */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={p.onOpenAddUrl}
              title={ex.addUrl}
              aria-label={ex.addUrl}
              className="fl-focus h-8 w-8 rounded-lg grid place-items-center bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
            >
              <Plus size={15} />
            </button>

            {p.onResumeAll && (
              <button
                type="button"
                onClick={p.onResumeAll}
                title={ex.resumeAll}
                aria-label={ex.resumeAll}
                className="fl-focus h-8 w-8 rounded-lg grid place-items-center bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border border-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
              >
                <Play size={14} className="ms-0.5" />
              </button>
            )}

            {p.onPauseAll && (
              <button
                type="button"
                onClick={p.onPauseAll}
                title={ex.pauseAll}
                aria-label={ex.pauseAll}
                className="fl-focus h-8 w-8 rounded-lg grid place-items-center bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border border-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
              >
                <Pause size={14} />
              </button>
            )}
          </div>

          {/* Center: Rounded Search Input */}
          {p.onSearchChange && (
            <label className="relative flex-1 min-w-[110px] max-w-md">
              <Search
                size={14}
                className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--fl-sub)] pointer-events-none"
              />
              <input
                type="search"
                value={p.searchQuery ?? ""}
                onChange={(e) => p.onSearchChange?.(e.target.value)}
                placeholder={ex.search}
                aria-label={ex.search}
                className="fl-focus w-full h-8 ps-8.5 pe-3 text-xs rounded-full bg-[var(--fl-card)] border border-[var(--fl-stroke)] focus:bg-[var(--fl-input)] text-[var(--fl-text)] placeholder:text-[var(--fl-sub)] outline-none transition-colors"
              />
            </label>
          )}

          {/* End side: View Mode Toggle & Sort Button */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleViewMode}
              aria-pressed={viewMode === "columns"}
              aria-label={viewMode === "columns" ? ex.viewList : ex.viewColumns}
              title={viewMode === "columns" ? ex.viewList : ex.viewColumns}
              className="fl-focus h-8 w-8 rounded-lg grid place-items-center bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border border-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
            >
              {viewMode === "columns" ? <List size={14} /> : <LayoutGrid size={14} />}
            </button>

            <div ref={sortWrapRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setFilterMenuOpen(false);
                  setSortMenuOpen((o) => !o);
                }}
                aria-label={ex.sortBy}
                aria-expanded={sortMenuOpen}
                title={`${ex.sortBy}: ${sortLabel}`}
                className="fl-focus h-8 w-8 rounded-lg grid place-items-center bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border border-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
              >
                <ArrowDownUp size={14} />
              </button>

              <AnimatePresence>
                {sortMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: -4, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.97 }}
                    transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                    style={{ transformOrigin: isRtl ? "top left" : "top right" }}
                    className="absolute end-0 mt-1.5 z-30 w-44 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-modal)] fl-acrylic shadow-xl py-1.5 text-xs"
                  >
                    <div className="px-3 py-1 text-[11px] font-medium text-[var(--fl-sub)] border-b border-[var(--fl-stroke)] mb-1 text-start">
                      {ex.sortBy}
                    </div>
                    {sortOptions.map(({ mode, label }) => {
                      const active = sortMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setSortMode(mode);
                            setSortMenuOpen(false);
                          }}
                          className={`w-full px-3 py-1.5 flex items-center gap-2 text-start hover:bg-[var(--fl-card-hover)] transition-all duration-150 ease-out active:scale-[0.98] cursor-pointer ${
                            active ? "text-[var(--fl-accent)] font-semibold" : "text-[var(--fl-text)]"
                          }`}
                        >
                          <span className="flex-1 truncate">{label}</span>
                          {active && <Check size={13} className="shrink-0" />}
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* Single-Line Horizontal Filter & Action Row (no horizontal or vertical dividers) */}
        <div className="flex items-center justify-between gap-2.5 pt-3 pb-1 flex-nowrap">
          <div className="flex items-center gap-2.5 min-w-0 flex-1 flex-nowrap">
            <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto no-scrollbar">
              {statusPills.map(({ key, label, count }) => {
                const active = p.stateFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => p.onChangeStateFilter(key)}
                    aria-pressed={active}
                    className={`fl-focus shrink-0 h-8 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs border transition-colors duration-150 ease-out active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                      active
                        ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] border-[var(--fl-accent)]/35 font-semibold"
                        : "bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border-[var(--fl-stroke)] font-medium"
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      dir="ltr"
                      className={`px-1.5 py-0.5 rounded text-[10.5px] leading-none font-mono-tabular tabular-nums ${
                        active
                          ? "bg-[#6366F1]/18 text-[#6366F1] dark:text-[#A5B4FC]"
                          : "bg-[var(--fl-bg)]/80 text-[var(--fl-sub)]"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {(p.onSelectCategory || (completedCount > 0 && p.onClearCompleted)) && (
              <div className="flex items-center gap-1.5 shrink-0">
                {p.onSelectCategory && (
                  <div ref={filterWrapRef} className="relative inline-flex items-center shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSortMenuOpen(false);
                        setFilterMenuOpen((o) => !o);
                      }}
                      aria-expanded={filterMenuOpen}
                      aria-label={
                        p.categoryFilter
                          ? `${ex.categories}: ${CATEGORY_LABELS[p.categoryFilter][p.locale]}`
                          : ex.categories
                      }
                      title={
                        p.categoryFilter
                          ? `${ex.categories}: ${CATEGORY_LABELS[p.categoryFilter][p.locale]}`
                          : ex.categories
                      }
                      className={`fl-focus relative w-8 h-8 rounded-lg grid place-items-center border transition-colors duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0 ${
                        p.categoryFilter
                          ? "bg-[#6366F1] text-white border-[#6366F1]"
                          : "bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] border-[var(--fl-stroke)]"
                      }`}
                    >
                      <ActiveCatIcon size={14} />
                    </button>

                    <AnimatePresence>
                      {filterMenuOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -4, scale: 0.97 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.97 }}
                          transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                          style={{ transformOrigin: isRtl ? "top right" : "top left" }}
                          className="absolute start-0 top-full mt-1.5 z-30 w-52 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-modal)] fl-acrylic shadow-xl py-1.5 text-xs"
                        >
                          <div className="px-3 py-1 text-[11px] font-medium text-[var(--fl-sub)] border-b border-[var(--fl-stroke)] mb-1 text-start flex items-center justify-between gap-2">
                            <span>{ex.categories}</span>
                            {p.categoryFilter && (
                              <button
                                type="button"
                                onClick={() => {
                                  p.onSelectCategory?.(null);
                                  setFilterMenuOpen(false);
                                }}
                                title={ex.clearCategory}
                                aria-label={ex.clearCategory}
                                className="fl-focus inline-flex items-center gap-0.5 text-[10.5px] text-[var(--fl-accent)] hover:underline cursor-pointer"
                              >
                                <X size={11} />
                                <span>{ex.allCategories}</span>
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              p.onSelectCategory?.(null);
                              setFilterMenuOpen(false);
                            }}
                            className={`w-full px-3 py-1.5 flex items-center gap-2.5 text-start hover:bg-[var(--fl-card-hover)] transition-colors duration-150 cursor-pointer ${
                              !p.categoryFilter ? "text-[var(--fl-accent)] font-semibold" : "text-[var(--fl-text)]"
                            }`}
                          >
                            <Layers size={14} className="shrink-0" />
                            <span className="flex-1 truncate">{ex.allCategories}</span>
                            {!p.categoryFilter && <Check size={13} className="shrink-0" />}
                            <span className="ms-auto text-[11px] text-[var(--fl-sub)] tabular-nums">{p.allTasks.length}</span>
                          </button>
                          {ALL_CATEGORIES.map((cat) => {
                            const CatIcon = CAT_ICON[cat];
                            const active = p.categoryFilter === cat;
                            const count = p.allTasks.filter((t) => t.category === cat).length;
                            return (
                              <button
                                key={cat}
                                type="button"
                                onClick={() => {
                                  p.onSelectCategory?.(active ? null : cat);
                                  setFilterMenuOpen(false);
                                }}
                                className={`w-full px-3 py-1.5 flex items-center gap-2.5 text-start hover:bg-[var(--fl-card-hover)] transition-colors duration-150 cursor-pointer ${
                                  active ? "text-[var(--fl-accent)] font-semibold" : "text-[var(--fl-text)]"
                                }`}
                              >
                                <CatIcon size={14} className="shrink-0" />
                                <span className="flex-1 truncate">{CATEGORY_LABELS[cat][p.locale]}</span>
                                {active && <Check size={13} className="shrink-0" />}
                                <span className="ms-auto text-[11px] text-[var(--fl-sub)] tabular-nums">{count}</span>
                              </button>
                            );
                          })}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                {completedCount > 0 && p.onClearCompleted && (
                  <button
                    type="button"
                    onClick={p.onClearCompleted}
                    title={ex.clearDone}
                    aria-label={ex.clearDone}
                    className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--fl-sub)] hover:text-[#F43F5E] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] border border-[var(--fl-stroke)] transition-colors duration-150 ease-out active:scale-[0.97] cursor-pointer shrink-0"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Stationary Live Speed Trigger Button (icon + live speed only, steady width, color-only active feedback) */}
          {p.onToggleTelemetry && (
            <button
              ref={p.speedPillRef}
              type="button"
              onClick={p.onToggleTelemetry}
              aria-expanded={telemetryOpen}
              aria-label={telemetryOpen ? ex.telemetryOpen : ex.telemetryClosed}
              title={telemetryOpen ? ex.telemetryOpen : ex.telemetryClosed}
              className={`fl-focus relative shrink-0 h-8 min-w-[108px] ps-2.5 pe-3 rounded-lg inline-flex items-center justify-center gap-1.5 border text-[11.5px] font-semibold font-mono-tabular tabular-nums transition-colors duration-150 ease-out active:scale-[0.98] cursor-pointer select-none whitespace-nowrap ${
                telemetryOpen
                  ? "bg-[#6366F1] text-white border-[#6366F1]"
                  : "bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] border-[var(--fl-stroke)] hover:border-[var(--fl-accent)]/45"
              }`}
            >
              <Activity
                size={13.5}
                className={`shrink-0 ${telemetryOpen ? "text-white" : "text-[#6366F1]"}`}
              />

              <span dir="ltr" className="text-center whitespace-nowrap">
                {formatSpeed(aggSpeedBps)}
              </span>

              {activeCount > 0 && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1 end-1 w-1.5 h-1.5 aspect-square rounded-full animate-pulse ${
                    telemetryOpen ? "bg-[#22D3EE]" : "bg-[#10B981]"
                  }`}
                />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Task List Area (generous breathing room above first card, preserves scrollbar-gutter: stable) */}
      <div
        ref={scrollContainerRef}
        className={`flex-1 min-h-0 pt-4 overflow-y-auto [scrollbar-gutter:stable] ${
          viewMode === "columns" && p.isMaximized ? "px-5 pb-5" : "px-4 pb-4"
        }`}
      >
        {sortedTasks.length === 0 && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            onClick={p.onOpenAddUrl}
            className="mx-auto mt-20 flex flex-col items-center gap-3 text-sm text-[var(--fl-sub)] hover:text-[var(--fl-accent)] transition cursor-pointer"
          >
            <Inbox size={52} strokeWidth={1.25} />
            <span>{l.empty}</span>
          </motion.button>
        )}

        <motion.ul
          ref={listRef}
          key={viewMode}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className={
            viewMode === "columns"
              ? p.isMaximized
                ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-5 items-start"
                : "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-4 gap-y-4 items-start"
              : "space-y-3"
          }
        >
          {(() => {
            const renderedEntries = gridRenderItems.map((entry) => {
              if (entry.kind === "placeholder") {
                return (
                  <li
                    key="__grid-placeholder__"
                    ref={placeholderRef}
                    aria-hidden="true"
                    className="pointer-events-none select-none invisible m-0 p-0"
                    style={{ height: 1 }}
                  />
                );
              }

              const task = entry.task;
              const open = p.expandedId === task._id;
              const pct = task.totalBytes > 0 ? Math.min(100, (task.downloadedBytes / task.totalBytes) * 100) : 0;
              const Icon = CAT_ICON[task.category];
              const hasErrorMessage = Boolean(task.errorMessage?.trim());
              const isFailed = isTaskFailed(task);
              const displayStatus: DownloadTask["status"] =
                task.status === "error_410" ? "error_410" : isFailed ? "error" : task.status;
              const color = ST_COLOR[displayStatus];
              const running = task.status === "downloading";
              const selected = Boolean(p.selectedIds?.includes(task._id));
              const hasError = isFailed || hasErrorMessage;
              const errorTooltipText =
                task.errorMessage?.trim() ||
                l.st[displayStatus] ||
                (p.locale === "ar" ? "حدث خطأ أثناء التنزيل" : "Download error");

              const spanWide =
                viewMode === "columns" &&
                (useGridTwoPhase ? activeGridLayoutId === task._id : open);
              const gridDetailsMounted =
                viewMode === "columns" &&
                (useGridTwoPhase ? activeGridLayoutId === task._id : open);

            return (
              <FluxTaskCard
                key={task._id}
                task={task}
                viewMode={viewMode}
                useGridTwoPhase={useGridTwoPhase}
                open={open}
                gridDetailsMounted={gridDetailsMounted}
                spanWide={spanWide}
                selected={selected}
                p={p}
                l={l}
              >
                {viewMode === "columns" ? (
                  /* Multi-column Card Layout (compact footprint, full-card click-to-open, isolated controls) */
                  <div
                    onClick={(e) => {
                      const target = e.target as HTMLElement | null;
                      if (target?.closest("button, a, input, select, textarea, [data-no-card-expand]")) {
                        return;
                      }
                      p.onExpand(open ? null : task._id);
                    }}
                    className="px-3 py-2 flex flex-col gap-1.5 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        aria-pressed={selected}
                        title={
                          p.onToggleSelect
                            ? p.locale === "ar"
                              ? "تحديد / إلغاء التحديد"
                              : "Select / unselect"
                            : undefined
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          p.onToggleSelect?.(task._id);
                        }}
                        className={`fl-focus w-7 h-7 rounded-lg grid place-items-center shrink-0 transition-all duration-150 ease-out ${
                          p.onToggleSelect ? "cursor-pointer hover:brightness-110 active:scale-[0.97]" : "cursor-default"
                        }`}
                        style={
                          selected
                            ? { background: "var(--fl-accent)", color: "#fff" }
                            : { background: `${color}18`, color }
                        }
                      >
                        {selected ? <Check size={14.5} /> : <Icon size={14.5} />}
                      </button>

                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={open}
                        onClick={(e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest("button, a, input, select, textarea, [data-no-card-expand]")) {
                            return;
                          }
                          e.stopPropagation();
                          p.onExpand(open ? null : task._id);
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            p.onExpand(open ? null : task._id);
                          }
                        }}
                        className="fl-focus flex-1 min-w-0 text-start cursor-pointer rounded-md py-0.5"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <TruncatedFileName
                            fileName={task.fileName}
                            maxChars={TASK_TITLE_MAX_CHARS}
                            className="inline-block max-w-full min-w-0 truncate text-[12.5px] font-medium text-[var(--fl-text)]"
                          />
                          <span className="shrink-0 inline-flex items-center gap-1 text-[10.5px] leading-4 whitespace-nowrap">
                            <span style={{ color }} className="font-medium">
                              {l.st[displayStatus]}
                            </span>
                            {hasError && (
                              <TaskErrorBadge
                                message={errorTooltipText}
                                label={errorTooltipText}
                                locale={p.locale}
                              />
                            )}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px] leading-4 text-[var(--fl-sub)] tabular-nums">
                          <span dir="ltr" className="font-mono-tabular truncate text-start">
                            {formatBytes(task.downloadedBytes)}
                            {task.totalBytes > 0 ? ` / ${formatBytes(task.totalBytes)}` : ""}
                          </span>
                          {running && task.speedBps > 0 && (
                            <span dir="ltr" className="font-mono-tabular text-[var(--fl-sub)] shrink-0">
                              {formatSpeed(task.speedBps)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <TaskProgressBar pct={pct} status={displayStatus} />

                    <div className="pt-1.5 border-t border-[var(--fl-stroke)]/60 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {task.status === "complete" ? (
                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={l.openFile}
                            aria-label={l.openFile}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onSaveFile(task);
                            }}
                            className="fl-focus w-[26px] h-[26px] rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                          >
                            <FileOutput size={13} />
                          </motion.button>
                        ) : (
                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={running ? l.pause : l.resume}
                            aria-label={running ? l.pause : l.resume}
                            onClick={(e) => {
                              e.stopPropagation();
                              running ? p.onPauseTask(task) : p.onResumeTask(task);
                            }}
                            className={`fl-focus w-[26px] h-[26px] rounded-full grid place-items-center transition-colors cursor-pointer shrink-0 ${
                              running
                                ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] hover:bg-[var(--fl-accent)] hover:text-white"
                                : "bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)]"
                            }`}
                          >
                            {running ? <Pause size={12.5} /> : <Play size={12.5} className="ms-0.5" />}
                          </motion.button>
                        )}

                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.08 }}
                          whileTap={{ scale: 0.9 }}
                          title={l.showInFolder}
                          aria-label={l.showInFolder}
                          onClick={(e) => {
                            e.stopPropagation();
                            p.onOpenFolder?.(task);
                          }}
                          className="fl-focus w-[26px] h-[26px] rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                        >
                          <FolderSearch size={13} />
                        </motion.button>

                        {p.onOpenMiniMonitor && (
                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={l.miniWindow}
                            aria-label={l.miniWindow}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onOpenMiniMonitor?.(task);
                            }}
                            className="fl-focus w-[26px] h-[26px] rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                          >
                            <PictureInPicture2 size={13} />
                          </motion.button>
                        )}

                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.08 }}
                          whileTap={{ scale: 0.9 }}
                          title={l.props}
                          aria-label={l.props}
                          onClick={(e) => {
                            e.stopPropagation();
                            p.onOpenProperties(task);
                          }}
                          className="fl-focus w-[26px] h-[26px] rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                        >
                          <SlidersHorizontal size={13} />
                        </motion.button>

                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.08 }}
                          whileTap={{ scale: 0.9 }}
                          title={l.del}
                          aria-label={l.del}
                          onClick={(e) => {
                            e.stopPropagation();
                            p.onDeleteTask(task);
                          }}
                          className="fl-focus w-[26px] h-[26px] rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-sub)] hover:border-rose-500/60 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 size={13} />
                        </motion.button>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.08 }}
                          whileTap={{ scale: 0.9 }}
                          aria-expanded={open}
                          aria-label={open ? l.showLess : l.showMore}
                          title={open ? l.showLess : l.showMore}
                          onClick={(e) => {
                            e.stopPropagation();
                            p.onExpand(open ? null : task._id);
                          }}
                          className={`fl-focus w-[26px] h-[26px] rounded-full grid place-items-center transition-colors cursor-pointer shrink-0 ${
                            open
                              ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                              : "hover:bg-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                          }`}
                        >
                          <ChevronDown
                            size={14}
                            className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
                          />
                        </motion.button>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* List View: Full-card click-to-open with strictly isolated action controls */
                  <div
                    onClick={(e) => {
                      const target = e.target as HTMLElement | null;
                      if (target?.closest("button, a, input, select, textarea, [data-no-card-expand]")) {
                        return;
                      }
                      p.onExpand(open ? null : task._id);
                    }}
                    className="flex items-center gap-3 px-3.5 py-2 cursor-pointer"
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      title={
                        p.onToggleSelect
                          ? p.locale === "ar"
                            ? "تحديد / إلغاء التحديد"
                            : "Select / unselect"
                          : undefined
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onToggleSelect?.(task._id);
                      }}
                      className={`fl-focus w-9 h-9 rounded-lg grid place-items-center shrink-0 transition-all duration-150 ease-out ${
                        p.onToggleSelect ? "cursor-pointer hover:brightness-110 active:scale-[0.97]" : "cursor-default"
                      }`}
                      style={selected ? { background: "var(--fl-accent)", color: "#fff" } : { background: `${color}18`, color }}
                    >
                      {selected ? <Check size={17.5} /> : <Icon size={17.5} />}
                    </button>

                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      {/* Top Sub-Row: Character-capped Filename + Status directly beside it + Aligned File Size on end */}
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={open}
                        onClick={(e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest("button, a, input, select, textarea, [data-no-card-expand]")) {
                            return;
                          }
                          e.stopPropagation();
                          p.onExpand(open ? null : task._id);
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            p.onExpand(open ? null : task._id);
                          }
                        }}
                        className="fl-focus flex items-center justify-between gap-3.5 min-w-0 cursor-pointer rounded-md"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <TruncatedFileName
                            fileName={task.fileName}
                            maxChars={TASK_TITLE_MAX_CHARS}
                            className="inline-block max-w-full min-w-0 truncate text-[13.5px] font-medium text-[var(--fl-text)]"
                          />
                          <span className="shrink-0 inline-flex items-center gap-1 text-[11px] leading-4 whitespace-nowrap">
                            <span style={{ color }} className="font-medium">
                              {l.st[displayStatus]}
                            </span>
                            {hasError && (
                              <TaskErrorBadge
                                message={errorTooltipText}
                                label={errorTooltipText}
                                locale={p.locale}
                              />
                            )}
                          </span>
                        </div>
                        <span
                          dir="ltr"
                          className="shrink-0 text-[11px] leading-4 font-mono-tabular text-[var(--fl-sub)] tabular-nums whitespace-nowrap"
                        >
                          {formatBytes(task.downloadedBytes)}
                          {task.totalBytes > 0 ? ` / ${formatBytes(task.totalBytes)}` : ""}
                        </span>
                      </div>

                      {/* Bottom Sub-Row: Progress Bar + 5 Action Icons + Expand Chevron */}
                      <div className="flex items-center gap-3.5">
                        <div className="flex-1 min-w-0">
                              <TaskProgressBar pct={pct} status={displayStatus} />
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {task.status === "complete" ? (
                            <motion.button
                              type="button"
                              whileHover={{ scale: 1.08 }}
                              whileTap={{ scale: 0.9 }}
                              title={l.openFile}
                              aria-label={l.openFile}
                              onClick={(e) => {
                                e.stopPropagation();
                                p.onSaveFile(task);
                              }}
                              className="fl-focus w-7 h-7 rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                            >
                              <FileOutput size={13.5} />
                            </motion.button>
                          ) : (
                            <motion.button
                              type="button"
                              whileHover={{ scale: 1.08 }}
                              whileTap={{ scale: 0.9 }}
                              title={running ? l.pause : l.resume}
                              aria-label={running ? l.pause : l.resume}
                              onClick={(e) => {
                                e.stopPropagation();
                                running ? p.onPauseTask(task) : p.onResumeTask(task);
                              }}
                              className={`fl-focus w-7 h-7 rounded-full grid place-items-center transition-colors cursor-pointer shrink-0 ${
                                running
                                  ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] hover:bg-[var(--fl-accent)] hover:text-white"
                                  : "bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)]"
                              }`}
                            >
                              {running ? <Pause size={13} /> : <Play size={13} className="ms-0.5" />}
                            </motion.button>
                          )}

                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={l.showInFolder}
                            aria-label={l.showInFolder}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onOpenFolder?.(task);
                            }}
                            className="fl-focus w-7 h-7 rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                          >
                            <FolderSearch size={13.5} />
                          </motion.button>

                          {p.onOpenMiniMonitor && (
                            <motion.button
                              type="button"
                              whileHover={{ scale: 1.08 }}
                              whileTap={{ scale: 0.9 }}
                              title={l.miniWindow}
                              aria-label={l.miniWindow}
                              onClick={(e) => {
                                e.stopPropagation();
                                p.onOpenMiniMonitor?.(task);
                              }}
                              className="fl-focus w-7 h-7 rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                            >
                              <PictureInPicture2 size={13.5} />
                            </motion.button>
                          )}

                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={l.props}
                            aria-label={l.props}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onOpenProperties(task);
                            }}
                            className="fl-focus w-7 h-7 rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-text)] hover:border-[var(--fl-accent)] hover:text-[var(--fl-accent)] transition-colors cursor-pointer shrink-0"
                          >
                            <SlidersHorizontal size={13.5} />
                          </motion.button>

                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            title={l.del}
                            aria-label={l.del}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onDeleteTask(task);
                            }}
                            className="fl-focus w-7 h-7 rounded-full grid place-items-center bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-sub)] hover:border-rose-500/60 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 size={13.5} />
                          </motion.button>

                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            aria-expanded={open}
                            aria-label={open ? l.showLess : l.showMore}
                            title={open ? l.showLess : l.showMore}
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onExpand(open ? null : task._id);
                            }}
                            className={`fl-focus w-7 h-7 rounded-full grid place-items-center transition-colors cursor-pointer shrink-0 ${
                              open
                                ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                                : "hover:bg-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                            }`}
                          >
                            <ChevronDown
                              size={15}
                              className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
                            />
                          </motion.button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                </FluxTaskCard>
              );
            });
            return viewMode === "columns" ? (
              renderedEntries
            ) : (
              <AnimatePresence initial={false}>{renderedEntries}</AnimatePresence>
            );
          })()}
        </motion.ul>
      </div>

      <AnimatePresence>
        {dragging && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-3 rounded-2xl border-2 border-dashed border-[var(--fl-accent)] bg-[var(--fl-accent-soft)] grid place-items-center pointer-events-none"
          >
            <div className="flex items-center gap-2 text-[var(--fl-accent)] font-medium">
              <Link2 size={18} />
              <span>{l.drop}</span>
              <Sparkles size={15} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
