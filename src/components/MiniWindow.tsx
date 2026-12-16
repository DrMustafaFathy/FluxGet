import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileText,
  Files,
  Film,
  Folder,
  FolderOpen,
  Gauge,
  Layers,
  Loader2,
  Magnet,
  Minimize2,
  Music,
  Package,
  Pause,
  Play,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { buildTaskSavePath, classifyFileCategory } from "../db/realmDatabase";
import {
  fetchNetworkInterfaces,
  parseEnabledInterfaceIps,
  probeRemoteUrl,
  resolveEffectiveInterfaceLimits,
} from "../engine/downloadEngine";
import { openCompletedFile } from "../utils/openCompletedFile";
import {
  AppSettings,
  DownloadCategory,
  DownloadTask,
  InterfaceTrafficStat,
  Locale,
  NetworkInterfaceInfo,
  TorrentFileEntry,
} from "../types/app";
import { BrandMark } from "./fluent/BrandMark";
import {
  extractReadableUrlFilename,
  formatBytes,
  formatEta,
  formatSpeed,
  isHashOrGenericFilename,
} from "../utils/formatters";
import {
  countMiniTabsByCategory,
  getMiniTabStatusCategory,
  IncomingPromptItem,
  isActiveDownloadStatus,
  MiniTabFilter,
  MiniWindowAction,
  MiniWindowSnapshot,
  MiniWindowTab,
} from "../utils/miniWindow";
import {
  base64ToArrayBuffer,
  isTorrentOrMagnetInput,
  parseMagnetUri,
  parseTorrentBuffer,
  sanitizeTorrentFolderName,
} from "../utils/torrentParser";
import { TorrentFileTreePicker } from "./TorrentFileTree";
import { TorrentMiniWindow } from "./TorrentMiniWindow";

interface MiniWindowProps {
  locale: Locale;
  settings: AppSettings;
  snapshot: MiniWindowSnapshot;
  standalone?: boolean;
  onAction: (action: MiniWindowAction) => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

function TruncatedMiniText({
  text,
  className,
  dir,
}: {
  text: string;
  className: string;
  dir?: "auto" | "ltr" | "rtl";
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [truncated, setTruncated] = useState(false);
  const resolvedDir = dir && dir !== "auto" ? dir : detectTextDirection(text);

  const checkTruncation = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = el.scrollWidth > el.clientWidth;
    setTruncated((prev) => (prev === next ? prev : next));
  }, []);

  useLayoutEffect(() => {
    checkTruncation();
  }, [text, checkTruncation]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => checkTruncation());
    ro.observe(el);
    return () => ro.disconnect();
  }, [checkTruncation]);

  return (
    <span
      ref={ref}
      dir={resolvedDir}
      onMouseEnter={checkTruncation}
      data-tooltip={truncated ? text : undefined}
      className={className}
    >
      {text}
    </span>
  );
}

function renderCategoryIcon(category: DownloadCategory, isTorrent?: boolean, className = "w-4 h-4") {
  if (isTorrent || category === "Torrent") return <Magnet className={`${className} text-[var(--fl-accent)]`} />;
  switch (category) {
    case "Compressed":
      return <FileArchive className={`${className} text-[var(--fl-accent)]`} />;
    case "Videos":
      return <Film className={`${className} text-[var(--fl-accent)]`} />;
    case "Audio":
      return <Music className={`${className} text-[var(--fl-accent)]`} />;
    case "Documents":
      return <FileText className={`${className} text-[var(--fl-accent)]`} />;
    case "Programs":
      return <Package className={`${className} text-[var(--fl-accent)]`} />;
    default:
      return <File className={`${className} text-[var(--fl-accent)]`} />;
  }
}

function getCategoryLabel(category: DownloadCategory, locale: Locale, isTorrent?: boolean): string {
  if (isTorrent || category === "Torrent") return locale === "ar" ? "تورنت" : "Torrent";
  if (locale === "en") return category;
  switch (category) {
    case "Compressed":
      return "مضغوط";
    case "Videos":
      return "فيديو";
    case "Audio":
      return "صوت";
    case "Documents":
      return "مستندات";
    case "Programs":
      return "برامج";
    default:
      return "أخرى";
  }
}

function resolveStartDefaults(item: IncomingPromptItem) {
  const isMagnet = /^magnet:\?/i.test(item.url);
  const isTorrent = Boolean(item.isTorrent || isTorrentOrMagnetInput(item.url));
  const magnetMeta = isMagnet ? parseMagnetUri(item.url) : null;
  const readableFromUrl = extractReadableUrlFilename(item.url);
  const fileName =
    (item.fileName && !isHashOrGenericFilename(item.fileName) ? item.fileName : "") ||
    magnetMeta?.name ||
    (!isHashOrGenericFilename(readableFromUrl) ? readableFromUrl : "") ||
    item.fileName ||
    readableFromUrl ||
    `download_${Date.now()}.bin`;

  return {
    fileName,
    isTorrent,
    totalBytes: item.totalBytes && item.totalBytes > 0 ? item.totalBytes : 0,
    mimeType: item.mimeType || "",
  };
}

export const MiniWindow: React.FC<MiniWindowProps> = ({
  locale,
  settings,
  snapshot,
  standalone = false,
  onAction,
}) => {
  const isAr = locale === "ar";
  const cutoutMaskId = `mini-badge-cutout-${useId().replace(/:/g, "")}`;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const tabStateHistoryRef = useRef<
    Record<
      string,
      { category: Exclude<MiniTabFilter, "all">; lastStateChangedAt: number; seq: number }
    >
  >({});
  const stateChangeSeqRef = useRef(0);
  const tabStateSeededRef = useRef(false);
  const [tabStateTimestamps, setTabStateTimestamps] = useState<
    Record<
      string,
      { category: Exclude<MiniTabFilter, "all">; lastStateChangedAt: number; seq: number }
    >
  >({});
  const [collapsed, setCollapsed] = useState(() =>
    Boolean(snapshot.open && snapshot.initialCollapsed)
  );
  const [snappedSide, setSnappedSide] = useState<"left" | "right">("right");
  const [badgeBox, setBadgeBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);
  const suppressClickAfterDragRef = useRef(false);
  const pendingScrollPriorityTabRef = useRef(false);
  const prevOpenRef = useRef(snapshot.open);
  const iconDragRef = useRef<{
    x: number;
    y: number;
    moved: boolean;
    pointerId: number;
  } | null>(null);
  const capturedBtnRef = useRef<{ el: HTMLElement; pointerId: number } | null>(null);
  const restoredFromPointerUpRef = useRef(false);
  const snapGlideRafRef = useRef<number | null>(null);
  const dragLoopRafRef = useRef<number | null>(null);
  const dragInFlightRef = useRef(false);
  const isDraggingRef = useRef(false);
  const dragStartPromiseRef = useRef<Promise<unknown> | null>(null);
  const dragEndingRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const lastSentHitRectRef = useRef<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const lastSentDraggingRef = useRef<boolean | null>(null);
  const lastSentWidgetStateRef = useRef<{
    isMinimized: boolean;
    snapSide: "left" | "right";
  } | null>(null);
  const lastRestoreAtRef = useRef<number>(0);
  const headerDragCleanupRef = useRef<(() => void) | null>(null);

  const cancelDragLoop = useCallback(() => {
    if (dragLoopRafRef.current !== null) {
      window.cancelAnimationFrame(dragLoopRafRef.current);
      dragLoopRafRef.current = null;
    }
  }, []);

  const cancelSnapGlide = useCallback(() => {
    if (snapGlideRafRef.current !== null) {
      window.cancelAnimationFrame(snapGlideRafRef.current);
      snapGlideRafRef.current = null;
    }
  }, []);

  const releaseWidgetPointerCapture = useCallback(
    (el?: HTMLElement | null, pointerId?: number) => {
      const targetEl = el ?? capturedBtnRef.current?.el ?? null;
      const targetPid = pointerId ?? capturedBtnRef.current?.pointerId;
      if (targetEl && typeof targetPid === "number") {
        try {
          if (targetEl.hasPointerCapture(targetPid)) {
            targetEl.releasePointerCapture(targetPid);
          }
        } catch {
          // ignore if capture already ended
        }
      }
      capturedBtnRef.current = null;
    },
    []
  );

  const sendWidgetState = useCallback(
    (isMinimized: boolean, side: "left" | "right", force = false) => {
      if (!standalone) return;
      const prev = lastSentWidgetStateRef.current;
      if (!force && prev && prev.isMinimized === isMinimized && prev.snapSide === side) {
        return;
      }
      lastSentWidgetStateRef.current = { isMinimized, snapSide: side };
      window.fluxRealm?.setMiniWindowWidgetState?.(isMinimized, side).catch(() => {});
    },
    [standalone]
  );

  const sendDraggingState = useCallback(
    (dragging: boolean, force = false) => {
      if (!standalone) return;
      if (!force && lastSentDraggingRef.current === dragging) {
        return;
      }
      lastSentDraggingRef.current = dragging;
      window.fluxRealm?.setMiniWindowDragging?.(dragging).catch(() => {});
    },
    [standalone]
  );

  const sendHitRect = useCallback(
    (x: number, y: number, width: number, height: number) => {
      if (!standalone) return;
      const nx = Number.isFinite(x) ? Math.max(0, x) : 0;
      const ny = Number.isFinite(y) ? Math.max(0, y) : 0;
      const nw = Number.isFinite(width) && width > 0 ? width : 0;
      const nh = Number.isFinite(height) && height > 0 ? height : 0;
      const prev = lastSentHitRectRef.current;
      if (
        prev &&
        Math.abs(prev.x - nx) <= 0.5 &&
        Math.abs(prev.y - ny) <= 0.5 &&
        Math.abs(prev.width - nw) <= 0.5 &&
        Math.abs(prev.height - nh) <= 0.5
      ) {
        return;
      }
      lastSentHitRectRef.current = { x: nx, y: ny, width: nw, height: nh };
      window.fluxRealm?.setMiniWindowHitRect?.(nx, ny, nw, nh).catch(() => {});
    },
    [standalone]
  );

  const syncHitRect = useCallback(() => {
    if (!standalone) return;
    if (!snapshot.open) {
      sendHitRect(0, 0, 0, 0);
      return;
    }
    if (collapsed) {
      const iconEl = pillRef.current;
      if (!iconEl) return;
      const r = iconEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      let left = r.left;
      let top = r.top;
      let right = r.right;
      let bottom = r.bottom;
      const bEl = badgeRef.current;
      if (bEl) {
        const br = bEl.getBoundingClientRect();
        if (br.width > 0 && br.height > 0) {
          left = Math.min(left, br.left);
          top = Math.min(top, br.top);
          right = Math.max(right, br.right);
          bottom = Math.max(bottom, br.bottom);
        }
      }
      const x = Math.max(0, left);
      const y = Math.max(0, top);
      const w = right - x;
      const h = bottom - y;
      if (w > 0 && h > 0) {
        sendHitRect(x, y, w, h);
      }
      return;
    }
    const el = shellRef.current || containerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    let left = r.left;
    let top = r.top;
    let right = r.right;
    let bottom = r.bottom;
    const menuEl = overflowMenuRef.current;
    if (menuEl) {
      const mr = menuEl.getBoundingClientRect();
      if (mr.width > 0 && mr.height > 0) {
        left = Math.min(left, mr.left);
        top = Math.min(top, mr.top);
        right = Math.max(right, mr.right);
        bottom = Math.max(bottom, mr.bottom);
      }
    }
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const w = right - x;
    const h = bottom - y;
    if (w > 0 && h > 0) {
      sendHitRect(x, y, w, h);
    }
  }, [collapsed, sendHitRect, snapshot.open, standalone]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      cancelDragLoop();
      cancelSnapGlide();
      releaseWidgetPointerCapture();
      headerDragCleanupRef.current?.();
      if (isDraggingRef.current && standalone) {
        window.fluxRealm?.miniDragCancel?.().catch(() => {});
      }
      isDraggingRef.current = false;
      iconDragRef.current = null;
      sendDraggingState(false, true);
      sendHitRect(0, 0, 0, 0);
    };
  }, [
    cancelDragLoop,
    cancelSnapGlide,
    releaseWidgetPointerCapture,
    sendDraggingState,
    sendHitRect,
    standalone,
  ]);

  const currentInitialCollapsed = Boolean(snapshot.open && snapshot.initialCollapsed);

  useEffect(() => {
    if (!standalone) return;
    let active = true;
    window.fluxRealm
      ?.getMiniWindowSnapSide?.()
      .then((side) => {
        if (active && (side === "left" || side === "right")) {
          setSnappedSide(side);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [standalone, snapshot.open]);

  useEffect(() => {
    const openingFresh = snapshot.open && !prevOpenRef.current;

    if (openingFresh) {
      cancelDragLoop();
      cancelSnapGlide();
      isDraggingRef.current = false;
      iconDragRef.current = null;
      sendDraggingState(false, true);
      setCollapsed(currentInitialCollapsed);
      setOverflowMenuOpen(false);
    } else if (!snapshot.open) {
      cancelDragLoop();
      cancelSnapGlide();
      headerDragCleanupRef.current?.();
      if (isDraggingRef.current && standalone) {
        window.fluxRealm?.miniDragCancel?.().catch(() => {});
      }
      isDraggingRef.current = false;
      iconDragRef.current = null;
      setOverflowMenuOpen(false);
      setIsSelectingTorrentFiles(false);
      setTorrentFilesExpanded(false);
      sendDraggingState(false, true);
      sendHitRect(0, 0, 0, 0);
    }
    prevOpenRef.current = snapshot.open;
  }, [
    cancelDragLoop,
    cancelSnapGlide,
    currentInitialCollapsed,
    sendDraggingState,
    sendHitRect,
    snapshot.open,
    standalone,
  ]);

  const requestCollapse = useCallback(() => {
    if (collapsed) return;
    setOverflowMenuOpen(false);
    setShowCloseAllConfirm(false);
    setConfirmingCancel(false);
    setSpeedModalOpen(false);
    setTorrentFilesExpanded(false);
    setIsSelectingTorrentFiles(false);
    sendDraggingState(false);
    sendWidgetState(true, snappedSide);
    setCollapsed(true);
    if (standalone) {
      window.fluxRealm?.setMiniWindowMinimized?.(true).catch(() => {});
    }
  }, [collapsed, sendDraggingState, sendWidgetState, snappedSide, standalone]);

  const requestExpand = useCallback(() => {
    lastRestoreAtRef.current = performance.now();
    cancelDragLoop();
    cancelSnapGlide();
    releaseWidgetPointerCapture();
    setOverflowMenuOpen(false);
    setShowCloseAllConfirm(false);
    setConfirmingCancel(false);
    setSpeedModalOpen(false);
    setTorrentFilesExpanded(false);
    setIsSelectingTorrentFiles(false);
    sendDraggingState(false);
    sendWidgetState(false, snappedSide);
    if (standalone) {
      window.fluxRealm?.miniDragCancel?.().catch(() => {});
      window.fluxRealm?.setMiniWindowMinimized?.(false).catch(() => {});
    }
    isDraggingRef.current = false;
    iconDragRef.current = null;
    setCollapsed(false);
  }, [
    cancelDragLoop,
    cancelSnapGlide,
    releaseWidgetPointerCapture,
    sendDraggingState,
    sendWidgetState,
    snappedSide,
    standalone,
  ]);

  const requestClose = useCallback(
    (postAction: MiniWindowAction, preAction?: MiniWindowAction) => {
      if (preAction) {
        onAction(preAction);
      }
      onAction(postAction);
    },
    [onAction]
  );

  const startSnapGlide = useCallback(
    (
      startX: number,
      startY: number,
      glideTargetX: number,
      finalWinX: number,
      targetY: number,
      snapSide: "left" | "right"
    ) => {
      cancelSnapGlide();
      if (!standalone) return;
      if (
        prefersReducedMotion() ||
        (Math.abs(glideTargetX - startX) <= 1 && Math.abs(targetY - startY) <= 1)
      ) {
        flushSync(() => setSnappedSide(snapSide));
        window.fluxRealm
          ?.setMiniWindowPhysPos?.(Math.round(finalWinX), Math.round(targetY), true, snapSide)
          .then(() => syncHitRect())
          .catch(() => {});
        return;
      }

      const durationMs = 220;
      let startTs: number | null = null;
      let posInFlight = false;
      let lastSentX = Math.round(startX);
      let lastSentY = Math.round(startY);

      const step = (now: number) => {
        if (startTs === null) startTs = now;
        const rawT = Math.min(1, (now - startTs) / durationMs);
        const eased = 1 - Math.pow(1 - rawT, 3);
        const nx = Math.round(startX + (glideTargetX - startX) * eased);
        const ny = Math.round(startY + (targetY - startY) * eased);

        if (rawT >= 1) {
          snapGlideRafRef.current = null;
          flushSync(() => setSnappedSide(snapSide));
          window.fluxRealm
            ?.setMiniWindowPhysPos?.(Math.round(finalWinX), Math.round(targetY), true, snapSide)
            .then(() => syncHitRect())
            .catch(() => {});
          return;
        }

        if (!posInFlight && (nx !== lastSentX || ny !== lastSentY)) {
          lastSentX = nx;
          lastSentY = ny;
          posInFlight = true;
          window.fluxRealm
            ?.setMiniWindowPhysPos?.(nx, ny, false)
            .catch(() => {})
            .finally(() => {
              posInFlight = false;
            });
        }

        snapGlideRafRef.current = window.requestAnimationFrame(step);
      };

      snapGlideRafRef.current = window.requestAnimationFrame(step);
    },
    [cancelSnapGlide, standalone, syncHitRect]
  );

  const finishIconDrag = useCallback(
    async (cancelled: boolean) => {
      const orig = iconDragRef.current;
      iconDragRef.current = null;
      cancelDragLoop();
      if (!orig) {
        sendDraggingState(false);
        return;
      }

      if (!orig.moved) {
        isDraggingRef.current = false;
        sendDraggingState(false);
        if (standalone) {
          window.fluxRealm?.miniDragCancel?.().catch(() => {});
        }
        return;
      }

      if (dragEndingRef.current) return;
      dragEndingRef.current = true;
      try {
        if (standalone) {
          if (dragStartPromiseRef.current) {
            await dragStartPromiseRef.current.catch(() => {});
            dragStartPromiseRef.current = null;
          }
          const res = await window.fluxRealm?.miniDragEnd?.(cancelled).catch(() => null);
          isDraggingRef.current = false;
          sendDraggingState(false);
          if (res && res.action === "dismiss" && !cancelled) {
            setShowCloseAllConfirm(false);
            setSnappedSide("right");
            requestClose({ type: "close" });
            return;
          }
          if (
            res &&
            res.action === "snap" &&
            typeof res.releaseX === "number" &&
            typeof res.releaseY === "number" &&
            typeof res.targetX === "number" &&
            typeof res.targetY === "number"
          ) {
            const resolvedSide: "left" | "right" = res.snapSide === "left" ? "left" : "right";
            const finalWinX =
              typeof res.finalWinX === "number" ? res.finalWinX : res.targetX;
            startSnapGlide(
              res.releaseX,
              res.releaseY,
              res.targetX,
              finalWinX,
              res.targetY,
              resolvedSide
            );
            return;
          }
          await window.fluxRealm?.clampMiniWindowBounds?.().catch(() => {});
          syncHitRect();
        } else {
          isDraggingRef.current = false;
          sendDraggingState(false);
        }
      } finally {
        isDraggingRef.current = false;
        dragEndingRef.current = false;
        sendDraggingState(false);
      }
    },
    [cancelDragLoop, requestClose, sendDraggingState, standalone, startSnapGlide, syncHitRect]
  );

  // Start phase local state (keyed per sessionId so new links reset cleanly)
  const startSnapshot = snapshot.open && snapshot.phase === "start" ? snapshot : null;
  const startSessionId = startSnapshot?.sessionId ?? "";
  const startItem = startSnapshot?.startItem ?? null;

  const [fileName, setFileName] = useState("");
  const [totalBytes, setTotalBytes] = useState(0);
  const [mimeType, setMimeType] = useState("");
  const [acceptRanges, setAcceptRanges] = useState<boolean | undefined>(undefined);
  const [probing, setProbing] = useState(false);
  const [isSelectingTorrentFiles, setIsSelectingTorrentFiles] = useState(false);
  const [torrentFiles, setTorrentFiles] = useState<TorrentFileEntry[]>([]);
  const [selectedFileIndexes, setSelectedFileIndexes] = useState<number[]>([]);
  const [torrentBase64, setTorrentBase64] = useState<string | undefined>(undefined);
  const [torrentInfoHash, setTorrentInfoHash] = useState<string | undefined>(undefined);
  const [fetchingTorrentMeta, setFetchingTorrentMeta] = useState(false);
  const [torrentMetaError, setTorrentMetaError] = useState<string | null>(null);
  const userEditedNameRef = useRef(false);

  // Progress phase local state
  const progressSnapshot = snapshot.open && snapshot.phase === "progress" ? snapshot : null;
  const focusedTask: DownloadTask | null = useMemo(() => {
    if (!progressSnapshot || progressSnapshot.progressTasks.length === 0) return null;
    return (
      progressSnapshot.progressTasks.find((t) => t._id === progressSnapshot.focusedTaskId) ||
      progressSnapshot.progressTasks[0]
    );
  }, [progressSnapshot]);

  const [speedModalOpen, setSpeedModalOpen] = useState(false);
  const [torrentFilesExpanded, setTorrentFilesExpanded] = useState(false);
  const [multiIfaces, setMultiIfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [draftTotalCap, setDraftTotalCap] = useState(0);
  const [draftIfaceLimits, setDraftIfaceLimits] = useState<Record<string, number>>({});

  // Complete phase local state
  const completeTask = snapshot.open && snapshot.phase === "complete" ? snapshot.completeTask : null;
  const [dontShowCompleteAgain, setDontShowCompleteAgain] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);

  // Initialize / reset start fields only when sessionId changes
  useEffect(() => {
    if (!startItem || !startSessionId) return;
    let active = true;
    userEditedNameRef.current = false;
    setCollapsed(false);
    const defaults = resolveStartDefaults(startItem);
    setIsSelectingTorrentFiles(false);
    setFetchingTorrentMeta(false);
    setTorrentMetaError(null);

    const defaultsCleanName = defaults.isTorrent
      ? sanitizeTorrentFolderName(defaults.fileName)
      : defaults.fileName;
    setFileName(defaultsCleanName);
    setTotalBytes(defaults.totalBytes);
    setMimeType(defaults.mimeType);
    setAcceptRanges(undefined);

    let parsedTorrentFiles: TorrentFileEntry[] = [];
    if (startItem.torrentFilesJson) {
      try {
        const arr = JSON.parse(startItem.torrentFilesJson);
        if (Array.isArray(arr)) {
          parsedTorrentFiles = arr.map((f, idx) => ({
            index: typeof f.index === "number" ? f.index : idx + 1,
            path: String(f.path || `file_${idx + 1}`),
            length: Math.max(0, Number(f.length) || 0),
          }));
        }
      } catch {
        // ignore
      }
    }
    let preSelected: number[] = parsedTorrentFiles.map((f, idx) => f.index ?? idx + 1);
    if (startItem.torrentSelectedFilesJson && parsedTorrentFiles.length > 0) {
      try {
        const sel = JSON.parse(startItem.torrentSelectedFilesJson);
        if (Array.isArray(sel)) {
          const valid = new Set(preSelected);
          const filtered = sel.filter((n): n is number => typeof n === "number" && valid.has(n));
          if (filtered.length > 0) preSelected = filtered;
        }
      } catch {
        // ignore
      }
    }
    setTorrentFiles(parsedTorrentFiles);
    setSelectedFileIndexes(preSelected);
    setTorrentBase64(startItem.torrentBase64);
    setTorrentInfoHash(startItem.torrentInfoHash);

    if (defaults.isTorrent) {
      setProbing(false);
      if (parsedTorrentFiles.length === 0 && startItem.torrentBase64) {
        void parseTorrentBuffer(
          base64ToArrayBuffer(startItem.torrentBase64),
          defaultsCleanName
        )
          .then((meta) => {
            if (!active) return;
            setTorrentFiles(meta.files);
            setSelectedFileIndexes(meta.files.map((f, idx) => f.index ?? idx + 1));
            setTorrentInfoHash(meta.infoHash);
            if (!userEditedNameRef.current && meta.name) {
              setFileName(sanitizeTorrentFolderName(meta.name));
            }
            if (meta.totalSize > 0) setTotalBytes(meta.totalSize);
          })
          .catch(() => {});
      } else if (
        parsedTorrentFiles.length === 0 &&
        window.fluxRealm?.fetchTorrentMetadata
      ) {
        setFetchingTorrentMeta(true);
        void window.fluxRealm
          .fetchTorrentMetadata(startItem.url)
          .then(async (res) => {
            if (!active) return;
            if (!res?.ok || !res.torrentBase64) {
              setTorrentMetaError(
                res?.error ||
                  (isAr
                    ? "تعذر جلب قائمة الملفات من الأقران حالياً"
                    : "Could not retrieve file list from peers yet")
              );
              return;
            }
            const meta = await parseTorrentBuffer(
              base64ToArrayBuffer(res.torrentBase64),
              defaultsCleanName
            );
            if (!active) return;
            setTorrentBase64(res.torrentBase64);
            setTorrentInfoHash(meta.infoHash);
            setTorrentFiles(meta.files);
            setSelectedFileIndexes(meta.files.map((f, idx) => f.index ?? idx + 1));
            if (!userEditedNameRef.current && meta.name) {
              setFileName(sanitizeTorrentFolderName(meta.name));
            }
            if (meta.totalSize > 0) setTotalBytes(meta.totalSize);
          })
          .catch(() => {})
          .finally(() => {
            if (active) setFetchingTorrentMeta(false);
          });
      }
      return () => {
        active = false;
      };
    }

    const isManifest = Boolean(
      startItem.isHls || /\.m3u8(?:[?#]|$)/i.test(startItem.url) || startItem.formatId
    );
    const shouldProbe =
      !defaults.isTorrent &&
      !isManifest &&
      /^https?:\/\//i.test(startItem.url) &&
      (defaults.totalBytes <= 0 || isHashOrGenericFilename(defaults.fileName));

    if (!shouldProbe) {
      setProbing(false);
      return;
    }

    setProbing(true);
    probeRemoteUrl(
      startItem.url,
      startItem.referer,
      startItem.cookiesJson,
      startItem.headersJson
    )
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          if (res.totalBytes > 0) setTotalBytes(res.totalBytes);
          if (res.contentType) setMimeType(res.contentType);
          if (res.acceptRanges !== undefined) setAcceptRanges(res.acceptRanges);
          if (
            !userEditedNameRef.current &&
            res.fileName &&
            !isHashOrGenericFilename(res.fileName)
          ) {
            setFileName(res.fileName);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setProbing(false);
      });

    return () => {
      active = false;
    };
  }, [isAr, startSessionId, startItem]);

  // Reset complete state cleanly when entering complete phase
  useEffect(() => {
    if (!completeTask) return;
    setDontShowCompleteAgain(false);
    setCopiedHash(false);
  }, [completeTask?._id]);

  // Cancel confirmation, Close-All confirmation & Speed Limit overlay state
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [showCloseAllConfirm, setShowCloseAllConfirm] = useState(false);
  useEffect(() => {
    setConfirmingCancel(false);
    setSpeedModalOpen(false);
    setTorrentFilesExpanded(false);
    setOverflowMenuOpen(false);
  }, [focusedTask?._id]);

  const allTabs: MiniWindowTab[] = useMemo(
    () => (snapshot.open ? snapshot.tabs ?? [] : []),
    [snapshot]
  );

  useLayoutEffect(() => {
    const prev = tabStateHistoryRef.current;
    const next: Record<
      string,
      { category: Exclude<MiniTabFilter, "all">; lastStateChangedAt: number; seq: number }
    > = {};
    const now = Date.now();
    const isInitialSeed = !tabStateSeededRef.current;
    let changed = Object.keys(prev).length !== allTabs.length;

    for (let idx = 0; idx < allTabs.length; idx += 1) {
      const tab = allTabs[idx];
      const category = getMiniTabStatusCategory(tab);
      const existing = prev[tab.id];
      if (!existing) {
        changed = true;
        const seedTs =
          isInitialSeed && tab.stage !== "start"
            ? tab.task.lastTryAt || tab.task.createdAt || now
            : now;
        const seq = isInitialSeed ? idx + 1 : ++stateChangeSeqRef.current;
        if (isInitialSeed) {
          stateChangeSeqRef.current = Math.max(stateChangeSeqRef.current, idx + 1);
        }
        next[tab.id] = {
          category,
          lastStateChangedAt: seedTs,
          seq,
        };
      } else if (existing.category !== category) {
        changed = true;
        next[tab.id] = {
          category,
          lastStateChangedAt: now,
          seq: ++stateChangeSeqRef.current,
        };
      } else {
        next[tab.id] = existing;
      }
    }

    tabStateSeededRef.current = true;
    if (changed) {
      tabStateHistoryRef.current = next;
      setTabStateTimestamps(next);
    }
  }, [allTabs]);

  useEffect(() => {
    if (collapsed || !snapshot.open || allTabs.length <= 1) {
      setShowCloseAllConfirm(false);
    }
  }, [collapsed, snapshot.open, allTabs.length]);
  const activeFilter: MiniTabFilter = snapshot.open ? snapshot.tabFilter ?? "all" : "all";
  const visibleTabs: MiniWindowTab[] = useMemo(() => {
    if (activeFilter === "all") return allTabs;
    const filtered = allTabs.filter((t) => getMiniTabStatusCategory(t) === activeFilter);
    return filtered.length > 0 ? filtered : allTabs;
  }, [activeFilter, allTabs]);
  const hasHiddenTabs = activeFilter !== "all" && visibleTabs.length < allTabs.length;
  const focusedTabId = snapshot.open ? snapshot.focusedTabId : "";

  const protrudingVisibleTabs: MiniWindowTab[] = useMemo(() => {
    if (visibleTabs.length <= 2) return visibleTabs;
    const focusedIdx = visibleTabs.findIndex((t) => t.id === focusedTabId);
    if (focusedIdx <= 0) return visibleTabs.slice(0, 2);
    if (focusedIdx >= visibleTabs.length - 1) return visibleTabs.slice(-2);
    return visibleTabs.slice(focusedIdx - 1, focusedIdx + 1);
  }, [focusedTabId, visibleTabs]);

  useEffect(() => {
    if (collapsed || !pendingScrollPriorityTabRef.current) return;
    pendingScrollPriorityTabRef.current = false;
    const strip = tabStripRef.current;
    if (!strip) return;
    const activePill = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    activePill?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [collapsed, focusedTabId]);

  // Close overflow popover when tab count drops <= 2, collapsed, or outside click / Escape
  useEffect(() => {
    if (!overflowMenuOpen) return;
    if (collapsed || !snapshot.open || visibleTabs.length <= 2) {
      setOverflowMenuOpen(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      const inMenu = overflowMenuRef.current && path.includes(overflowMenuRef.current);
      const inBtn = overflowTriggerRef.current && path.includes(overflowTriggerRef.current);
      if (!inMenu && !inBtn) {
        setOverflowMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOverflowMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [collapsed, overflowMenuOpen, snapshot.open, visibleTabs.length]);

  useEffect(() => {
    if (!speedModalOpen && !settings.multiWanEnabled) {
      setMultiIfaces([]);
      return;
    }
    let active = true;
    void fetchNetworkInterfaces().then((list) => {
      if (active) setMultiIfaces(list);
    });
    return () => {
      active = false;
    };
  }, [speedModalOpen, settings.multiWanEnabled, settings.enabledInterfaceIpsJson]);

  const networkRows = useMemo(() => {
    const byIp = new Map<string, { ip: string; name: string }>();
    if (focusedTask?.interfaceStatsJson) {
      try {
        const parsed = JSON.parse(focusedTask.interfaceStatsJson) as InterfaceTrafficStat[];
        if (Array.isArray(parsed)) {
          for (const st of parsed) {
            if (st?.ip && !byIp.has(st.ip)) {
              byIp.set(st.ip, { ip: st.ip, name: st.name || st.ip });
            }
          }
        }
      } catch {
        // ignore malformed stats
      }
    }
    if (settings.multiWanEnabled) {
      const enabledIps = parseEnabledInterfaceIps(settings);
      const enabledSet = new Set(enabledIps);
      for (const iface of multiIfaces) {
        if ((enabledSet.size === 0 || enabledSet.has(iface.address)) && !byIp.has(iface.address)) {
          byIp.set(iface.address, { ip: iface.address, name: iface.name || iface.address });
        }
      }
      for (const ip of enabledIps) {
        if (!byIp.has(ip)) {
          byIp.set(ip, { ip, name: ip });
        }
      }
    }
    return Array.from(byIp.values());
  }, [focusedTask?.interfaceStatsJson, multiIfaces, settings]);

  const showPerNetworkSection =
    networkRows.length > 1 || (Boolean(settings.multiWanEnabled) && networkRows.length > 0);

  useEffect(() => {
    if (!confirmingCancel && !speedModalOpen && !showCloseAllConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmingCancel(false);
        setSpeedModalOpen(false);
        setShowCloseAllConfirm(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmingCancel, speedModalOpen, showCloseAllConfirm]);

  const isTorrentMode = useMemo(() => {
    if (!snapshot.open) return false;
    if (snapshot.phase === "start") {
      return Boolean(
        snapshot.startItem.isTorrent || isTorrentOrMagnetInput(snapshot.startItem.url)
      );
    }
    if (snapshot.phase === "complete") {
      return Boolean(snapshot.completeTask.isTorrent);
    }
    return Boolean(focusedTask?.isTorrent);
  }, [
    snapshot.open,
    snapshot.open ? snapshot.phase : "",
    startItem?.isTorrent,
    startItem?.url,
    completeTask?.isTorrent,
    focusedTask?.isTorrent,
  ]);

  const hasProtrudingTabs = Boolean(
    !collapsed && snapshot.open && (visibleTabs.length > 1 || hasHiddenTabs)
  );

  // Measure count badge dimensions cleanly so the 2.5px SVG mask cutout aligns pixel-for-pixel
  const collapsedTabsCount = snapshot.open ? snapshot.tabs?.length ?? 0 : 0;
  useLayoutEffect(() => {
    if (!collapsed || collapsedTabsCount <= 1) {
      setBadgeBox(null);
      return;
    }
    const el = badgeRef.current;
    if (!el) return;
    setBadgeBox({
      left: el.offsetLeft,
      top: el.offsetTop,
      width: el.offsetWidth,
      height: el.offsetHeight,
    });
  }, [collapsed, collapsedTabsCount]);

  // Synchronize Win32 hit-rect and widget minimized/snap state via ResizeObserver without ever resizing the OS window
  useLayoutEffect(() => {
    if (!standalone) return;
    if (!snapshot.open) {
      sendWidgetState(false, snappedSide);
      sendHitRect(0, 0, 0, 0);
      return;
    }
    sendWidgetState(collapsed, snappedSide);
    syncHitRect();
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            syncHitRect();
          })
        : null;
    if (ro) {
      if (collapsed) {
        if (pillRef.current) ro.observe(pillRef.current);
        if (badgeRef.current) ro.observe(badgeRef.current);
      } else {
        if (shellRef.current) ro.observe(shellRef.current);
        if (containerRef.current && containerRef.current !== shellRef.current) {
          ro.observe(containerRef.current);
        }
        if (bodyRef.current) ro.observe(bodyRef.current);
        if (overflowMenuRef.current) ro.observe(overflowMenuRef.current);
      }
      ro.observe(document.documentElement);
    }
    const onWinChange = () => {
      syncHitRect();
    };
    window.addEventListener("resize", onWinChange);
    window.addEventListener("focus", onWinChange);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onWinChange);
      window.removeEventListener("focus", onWinChange);
    };
  }, [
    collapsed,
    snappedSide,
    overflowMenuOpen,
    confirmingCancel,
    speedModalOpen,
    showCloseAllConfirm,
    isSelectingTorrentFiles,
    torrentFilesExpanded,
    torrentFiles.length,
    fetchingTorrentMeta,
    allTabs.length,
    visibleTabs.length,
    snapshot.open,
    snapshot.open ? snapshot.phase : "",
    focusedTabId,
    standalone,
    sendHitRect,
    sendWidgetState,
    syncHitRect,
  ]);

  if (!snapshot.open) return null;

  const expandedCardWidthClass = standalone
    ? "w-[356px] max-w-[356px]"
    : "w-[356px] max-w-[calc(100vw-2rem)]";

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, label, a")) return;
    headerDragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUpOrCancel, true);
      window.removeEventListener("pointercancel", onUpOrCancel, true);
      if (headerDragCleanupRef.current === cleanup) {
        headerDragCleanupRef.current = null;
      }
    };
    const onUpOrCancel = () => {
      cleanup();
      if (!started) {
        sendDraggingState(false);
      }
    };
    const onMove = (moveEv: PointerEvent) => {
      if (started) return;
      if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) >= 4) {
        started = true;
        cleanup();
        sendDraggingState(true);
        window.fluxRealm
          ?.startDragging?.()
          .then(() => window.fluxRealm?.clampMiniWindowBounds?.())
          .catch(() => {})
          .finally(() => {
            sendDraggingState(false);
            syncHitRect();
          });
      }
    };
    headerDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUpOrCancel, true);
    window.addEventListener("pointercancel", onUpOrCancel, true);
  };

  const handleExpandedCloseClick = () => {
    if (allTabs.length > 1) {
      setConfirmingCancel(false);
      setSpeedModalOpen(false);
      setOverflowMenuOpen(false);
      setShowCloseAllConfirm(true);
      return;
    }
    if (snapshot.open && snapshot.phase === "complete") {
      requestClose(
        { type: "close" },
        dontShowCompleteAgain ? { type: "disableCompletePopup" } : undefined
      );
      return;
    }
    requestClose({ type: "close" });
  };

  const handleConfirmCloseAll = () => {
    setShowCloseAllConfirm(false);
    requestClose(
      { type: "close" },
      snapshot.open && snapshot.phase === "complete" && dontShowCompleteAgain
        ? { type: "disableCompletePopup" }
        : undefined
    );
  };

  const handleShowInMainWindow = (downloadId?: string) => {
    window.fluxRealm?.presentWindow?.().catch(() => {});
    onAction({
      type: "showInMainWindow",
      downloadId,
    } as unknown as MiniWindowAction);
  };

  const renderCollapsedContent = () => {
    const tabCounts = countMiniTabsByCategory(allTabs);

    // Local minimized-widget 5-state colors:
    // 1. Failed / Error: badgeBg="#EF4444", ringStroke="#EF4444", 100%
    // 2. Start:          badgeBg="#06B6D4", ringStroke="#06B6D4", 100%
    // 3. Most recent lastStateChangedAt among Downloading / Paused / Completed:
    //    - Downloading:  badgeBg="#6366F1", ringStroke="#6366F1", aggregate active %
    //    - Paused:       badgeBg="#F59E0B", ringStroke="#F59E0B", paused tab %
    //    - Completed:    badgeBg="#10B981", ringStroke="#10B981", 100%
    // 4. Idle fallback:  badgeBg="#1E293B", neutral track at 0%
    const progressTabs = allTabs.filter(
      (t): t is Extract<MiniWindowTab, { stage: "progress" }> => t.stage === "progress"
    );
    const activeTabs = progressTabs.filter((t) => isActiveDownloadStatus(t.task.status));

    const pickMostRecentTab = (
      allowed: ReadonlyArray<Exclude<MiniTabFilter, "all">>
    ): MiniWindowTab | null => {
      let bestTab: MiniWindowTab | null = null;
      let bestTs = -1;
      let bestSeq = -1;

      for (let idx = 0; idx < allTabs.length; idx += 1) {
        const tab = allTabs[idx];
        const category = getMiniTabStatusCategory(tab);
        if (!allowed.includes(category)) {
          continue;
        }
        const tracked = tabStateTimestamps[tab.id];
        const ts =
          tracked && tracked.category === category
            ? tracked.lastStateChangedAt
            : tab.stage !== "start"
            ? tab.task.lastTryAt || tab.task.createdAt || 0
            : 0;
        const seq = tracked && tracked.category === category ? tracked.seq : idx + 1;
        if (ts > bestTs || (ts === bestTs && seq > bestSeq)) {
          bestTs = ts;
          bestSeq = seq;
          bestTab = tab;
        }
      }

      return bestTab;
    };

    const priorityTab: MiniWindowTab | null =
      tabCounts.error > 0
        ? pickMostRecentTab(["error"])
        : tabCounts.start > 0
        ? pickMostRecentTab(["start"])
        : pickMostRecentTab(["active", "paused", "complete"]) ||
          allTabs.find((t) => t.id === focusedTabId) ||
          allTabs[allTabs.length - 1] ||
          null;

    let ringPct = 0;
    let ringStroke = "#6366F1";
    let badgeBg = "#1E293B";

    if (tabCounts.error > 0) {
      ringPct = 100;
      ringStroke = "#EF4444";
      badgeBg = "#EF4444";
    } else if (tabCounts.start > 0) {
      ringPct = 100;
      ringStroke = "#06B6D4";
      badgeBg = "#06B6D4";
    } else if (priorityTab) {
      const priorityCategory = getMiniTabStatusCategory(priorityTab);
      if (priorityCategory === "active") {
        const activeTotalBytes = activeTabs.reduce(
          (sum, t) => sum + (t.task.totalBytes > 0 ? t.task.totalBytes : 0),
          0
        );
        const activeDownloadedBytes = activeTabs.reduce(
          (sum, t) =>
            sum +
            (t.task.totalBytes > 0 ? Math.min(t.task.downloadedBytes, t.task.totalBytes) : 0),
          0
        );
        const activeAggregatePct =
          activeTotalBytes > 0
            ? Math.min(100, Math.round((activeDownloadedBytes / activeTotalBytes) * 100))
            : 0;
        ringPct = Math.max(activeAggregatePct, 2);
        ringStroke = "#6366F1";
        badgeBg = "#6366F1";
      } else if (priorityCategory === "paused") {
        const pausedTask = priorityTab.stage === "progress" ? priorityTab.task : null;
        const pausedPct =
          pausedTask && pausedTask.totalBytes > 0
            ? Math.min(
                100,
                Math.round((pausedTask.downloadedBytes / pausedTask.totalBytes) * 100)
              )
            : 0;
        ringPct = Math.max(pausedPct, 2);
        ringStroke = "#F59E0B";
        badgeBg = "#F59E0B";
      } else if (priorityCategory === "complete") {
        ringPct = 100;
        ringStroke = "#10B981";
        badgeBg = "#10B981";
      }
    }

    const openDownloadsCount = allTabs.length;
    const showProgressRing = openDownloadsCount > 0;
    const showCountBadge = openDownloadsCount > 1;
    const dashOffset = Math.max(0, Math.min(100, 100 - ringPct));
    const badgeText = openDownloadsCount > 99 ? "99+" : String(openDownloadsCount);

    const handleRestoreAll = () => {
      if (activeFilter !== "all") {
        onAction({ type: "setTabFilter", filter: "all" });
      }
      if (priorityTab && priorityTab.id !== focusedTabId) {
        onAction({ type: "selectTab", tabId: priorityTab.id });
      }
      pendingScrollPriorityTabRef.current = true;
      requestExpand();
    };

    const tooltipLabel = isAr ? "انقر للفتح" : "Click to open";
    const fallbackBadgeW = badgeText.length >= 3 ? 25 : badgeText.length === 2 ? 20 : 16;
    const bx = badgeBox ? badgeBox.left : 51 - fallbackBadgeW;
    const by = badgeBox ? badgeBox.top : -3;
    const bw = badgeBox ? badgeBox.width : fallbackBadgeW;
    const bh = badgeBox ? badgeBox.height : 16;
    const cutoutPad = 2.5;
    const cutoutX = bx - cutoutPad;
    const cutoutY = by - cutoutPad;
    const cutoutW = bw + cutoutPad * 2;
    const cutoutH = bh + cutoutPad * 2;
    const cutoutRx = cutoutH / 2;

    return (
      <div
        dir="ltr"
        className={`pointer-events-none w-full h-full flex flex-col justify-end pb-[8px] ${
          snappedSide === "left" ? "items-start pl-[24px]" : "items-end pr-[24px]"
        }`}
      >
        <div
          ref={pillRef}
          dir="ltr"
          className="group relative pointer-events-auto w-[48px] h-[48px] shrink-0 overflow-visible"
        >
          {/* CSS-only centered tooltip directly above widget centerline */}
          <div
            role="tooltip"
            dir={isAr ? "rtl" : "ltr"}
            className="pointer-events-none opacity-0 group-hover:opacity-100 group-active:opacity-0 transition-opacity duration-150 absolute left-1/2 -translate-x-1/2 bottom-[calc(100%+6px)] z-30 px-2 py-0.5 rounded-full border border-[#E2E8F0] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#18181B] text-[#0F172A] dark:text-[#F4F4F5] text-[10.5px] leading-[1.25] font-medium whitespace-nowrap shadow-md"
          >
            {tooltipLabel}
          </div>

          <button
            type="button"
            aria-label={
              isAr
                ? `فتح FluxGet (${openDownloadsCount})`
                : `Open FluxGet (${openDownloadsCount})`
            }
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              cancelSnapGlide();
              restoredFromPointerUpRef.current = false;
              suppressClickAfterDragRef.current = false;
              iconDragRef.current = {
                x: e.clientX,
                y: e.clientY,
                moved: false,
                pointerId: e.pointerId,
              };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
                capturedBtnRef.current = { el: e.currentTarget, pointerId: e.pointerId };
              } catch {
                capturedBtnRef.current = null;
              }
              if (standalone) {
                window.fluxRealm?.miniDragPrepare?.().catch(() => {});
              }
            }}
            onPointerMove={(e) => {
              const orig = iconDragRef.current;
              if (!orig || orig.pointerId !== e.pointerId || orig.moved) return;
              if (Math.hypot(e.clientX - orig.x, e.clientY - orig.y) >= 4) {
                orig.moved = true;
                isDraggingRef.current = true;
                suppressClickAfterDragRef.current = true;
                sendDraggingState(true);
                cancelSnapGlide();
                if (standalone) {
                  dragStartPromiseRef.current =
                    window.fluxRealm?.miniDragStart?.().catch(() => null) ?? null;
                  const runDragFrame = () => {
                    if (!isDraggingRef.current || !iconDragRef.current?.moved) {
                      dragLoopRafRef.current = null;
                      return;
                    }
                    if (!dragInFlightRef.current) {
                      dragInFlightRef.current = true;
                      window.fluxRealm
                        ?.miniDragUpdate?.()
                        .then((res) => {
                          if (res?.pointerUp && isDraggingRef.current && iconDragRef.current?.moved) {
                            void finishIconDrag(false);
                          }
                        })
                        .catch(() => {})
                        .finally(() => {
                          dragInFlightRef.current = false;
                        });
                    }
                    if (isDraggingRef.current && iconDragRef.current?.moved) {
                      dragLoopRafRef.current = window.requestAnimationFrame(runDragFrame);
                    }
                  };
                  cancelDragLoop();
                  dragLoopRafRef.current = window.requestAnimationFrame(runDragFrame);
                }
              }
            }}
            onPointerUp={(e) => {
              const orig = iconDragRef.current;
              if (orig && orig.pointerId !== e.pointerId) return;
              releaseWidgetPointerCapture(e.currentTarget, e.pointerId);
              if (!orig || !orig.moved) {
                e.preventDefault();
                e.stopPropagation();
                cancelDragLoop();
                cancelSnapGlide();
                iconDragRef.current = null;
                isDraggingRef.current = false;
                sendDraggingState(false);
                suppressClickAfterDragRef.current = true;
                restoredFromPointerUpRef.current = true;
                lastRestoreAtRef.current = performance.now();
                handleRestoreAll();
                return;
              }
              void finishIconDrag(false);
            }}
            onPointerCancel={(e) => {
              if (iconDragRef.current && iconDragRef.current.pointerId !== e.pointerId) return;
              releaseWidgetPointerCapture(e.currentTarget, e.pointerId);
              sendDraggingState(false);
              void finishIconDrag(true);
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (restoredFromPointerUpRef.current || suppressClickAfterDragRef.current) {
                restoredFromPointerUpRef.current = false;
                suppressClickAfterDragRef.current = false;
                return;
              }
              lastRestoreAtRef.current = performance.now();
              handleRestoreAll();
            }}
            className="fl-focus relative w-full h-full bg-transparent flex items-center justify-center cursor-pointer pointer-events-auto overflow-visible"
          >
            <div className="pointer-events-none relative w-[48px] h-[48px] flex items-center justify-center transition-transform duration-150 group-hover:scale-[1.03] active:scale-[0.96] overflow-visible">
              {/* 48x48 Outer Concentric Progress Ring (12 o'clock, 3px stroke) + Inner 36x36 BrandMark with exact 2.5px concentric gap & SVG mask cutout */}
              <svg
                className="pointer-events-none w-[48px] h-[48px] overflow-visible"
                viewBox="0 0 48 48"
                style={{ filter: "drop-shadow(0 3px 8px rgba(0, 0, 0, 0.28))" }}
                aria-hidden="true"
              >
                {showCountBadge && (
                  <defs>
                    <mask
                      id={cutoutMaskId}
                      maskUnits="userSpaceOnUse"
                      x="-12"
                      y="-12"
                      width="72"
                      height="72"
                    >
                      <rect x="-12" y="-12" width="72" height="72" fill="#FFFFFF" />
                      <rect
                        x={cutoutX}
                        y={cutoutY}
                        width={cutoutW}
                        height={cutoutH}
                        rx={cutoutRx}
                        fill="#000000"
                      />
                    </mask>
                  </defs>
                )}
                <g mask={showCountBadge ? `url(#${cutoutMaskId})` : undefined}>
                  <g transform="translate(6, 6)">
                    <BrandMark variant="brand" size={36} />
                  </g>
                  {showProgressRing && (
                    <>
                      <path
                        d="M 24 2 H 33.75 A 12.25 12.25 0 0 1 46 14.25 V 33.75 A 12.25 12.25 0 0 1 33.75 46 H 14.25 A 12.25 12.25 0 0 1 2 33.75 V 14.25 A 12.25 12.25 0 0 1 14.25 2 Z"
                        fill="none"
                        stroke="rgba(148, 163, 184, 0.28)"
                        strokeWidth="3"
                        strokeLinecap="round"
                      />
                      {ringPct > 0 && (
                        <path
                          d="M 24 2 H 33.75 A 12.25 12.25 0 0 1 46 14.25 V 33.75 A 12.25 12.25 0 0 1 33.75 46 H 14.25 A 12.25 12.25 0 0 1 2 33.75 V 14.25 A 12.25 12.25 0 0 1 14.25 2 Z"
                          pathLength={100}
                          fill="none"
                          stroke={ringStroke}
                          strokeOpacity={1}
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeDasharray={100}
                          strokeDashoffset={dashOffset}
                          className="transition-[stroke-dashoffset,stroke] duration-300 ease-out"
                        />
                      )}
                    </>
                  )}
                </g>
              </svg>

              {/* Borderless Top-Right Count Badge Seated Inside the 2.5px Transparent Notch */}
              {showCountBadge && (
                <span
                  ref={badgeRef}
                  dir="ltr"
                  aria-hidden="true"
                  style={{
                    backgroundColor: badgeBg,
                    color: "#FFFFFF",
                    boxShadow: "0 2px 6px rgba(0, 0, 0, 0.45)",
                  }}
                  className="pointer-events-auto absolute -top-[3px] -right-[3px] z-20 min-w-[16px] h-[16px] px-[4px] rounded-full flex items-center justify-center text-[9.5px] font-bold font-mono-tabular leading-none"
                >
                  {badgeText}
                </span>
              )}
            </div>
          </button>
        </div>
      </div>
    );
  };

  const renderStartContent = () => {
    if (!startItem) return null;
    const isTorrent = Boolean(startItem.isTorrent || isTorrentOrMagnetInput(startItem.url));
    const cleanFileName = fileName.trim() || extractReadableUrlFilename(startItem.url) || "download.bin";
    const resolvedSaveName = isTorrent
      ? sanitizeTorrentFolderName(cleanFileName)
      : cleanFileName;
    const category: DownloadCategory = isTorrent
      ? "Torrent"
      : classifyFileCategory(cleanFileName, mimeType);
    const computedSavePath = buildTaskSavePath(
      settings.downloadDir,
      category,
      resolvedSaveName,
      settings.organizeByCategory ?? true
    );
    const selectedTorrentBytes =
      isTorrent && torrentFiles.length > 0
        ? torrentFiles
            .filter((f, idx) => selectedFileIndexes.includes(f.index ?? idx + 1))
            .reduce((acc, f) => acc + f.length, 0)
        : 0;
    const effectiveTotalBytes =
      isTorrent && torrentFiles.length > 0 ? selectedTorrentBytes : totalBytes;
    const sizeText = probing || fetchingTorrentMeta
      ? isAr
        ? "جارٍ الفحص..."
        : "Loading..."
      : effectiveTotalBytes > 0
      ? formatBytes(effectiveTotalBytes)
      : isAr
      ? "غير معروف"
      : "Unknown";

    const retryFetchStartTorrentMeta = async () => {
      if (!window.fluxRealm?.fetchTorrentMetadata) return;
      setFetchingTorrentMeta(true);
      setTorrentMetaError(null);
      try {
        const res = await window.fluxRealm.fetchTorrentMetadata(startItem.url);
        if (!res?.ok || !res.torrentBase64) {
          setTorrentMetaError(
            res?.error ||
              (isAr
                ? "تعذر جلب قائمة الملفات من الأقران حالياً"
                : "Could not retrieve file list from peers yet")
          );
          return;
        }
        const meta = await parseTorrentBuffer(
          base64ToArrayBuffer(res.torrentBase64),
          resolvedSaveName
        );
        setTorrentBase64(res.torrentBase64);
        setTorrentInfoHash(meta.infoHash);
        setTorrentFiles(meta.files);
        setSelectedFileIndexes(meta.files.map((f, idx) => f.index ?? idx + 1));
        if (!userEditedNameRef.current && meta.name) {
          setFileName(sanitizeTorrentFolderName(meta.name));
        }
        if (meta.totalSize > 0) setTotalBytes(meta.totalSize);
      } catch {
        setTorrentMetaError(
          isAr ? "تعذر قراءة ملف التورنت" : "Failed to parse torrent metadata"
        );
      } finally {
        setFetchingTorrentMeta(false);
      }
    };

    const startBlockedByEmptyTorrent =
      isTorrent && torrentFiles.length > 0 && selectedFileIndexes.length === 0;

    const submitStart = (startImmediately: boolean) => {
      if (startBlockedByEmptyTorrent) return;
      const isPartialSelection =
        isTorrent &&
        torrentFiles.length > 0 &&
        selectedFileIndexes.length < torrentFiles.length;
      const selectedJson =
        isTorrent && isPartialSelection
          ? JSON.stringify(selectedFileIndexes)
          : undefined;
      const action: MiniWindowAction = {
        type: "confirmStart",
        startImmediately,
        confirmed: {
          url: startItem.url,
          fileName: resolvedSaveName,
          totalBytes: effectiveTotalBytes,
          referer: startItem.referer,
          mimeType: mimeType || startItem.mimeType,
          cookiesJson: startItem.cookiesJson,
          headersJson: startItem.headersJson,
          isHls: startItem.isHls,
          hlsAudioUrl: startItem.hlsAudioUrl,
          mode: "real",
          acceptRanges,
          isTorrent,
          torrentInfoHash: torrentInfoHash || startItem.torrentInfoHash,
          torrentTrackersJson: startItem.torrentTrackersJson,
          torrentFilesJson:
            torrentFiles.length > 0 ? JSON.stringify(torrentFiles) : startItem.torrentFilesJson,
          torrentSelectedFilesJson: selectedJson,
          torrentBase64: torrentBase64 || startItem.torrentBase64,
          formatId: startItem.formatId,
          isAudioOnly: startItem.isAudioOnly,
          subtitleUrls: startItem.subtitleUrls,
          streamType: startItem.streamType,
          quality: startItem.quality,
          userAgent: startItem.userAgent,
          origin: startItem.origin,
          sessionId: startSessionId,
        },
      };
      if (startImmediately || allTabs.length > 1) {
        onAction(action);
      } else {
        requestClose(action);
      }
    };

    return (
      <>
        {/* Header */}
        <div
          onPointerDown={handleHeaderPointerDown}
          className={`shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 ${
            hasProtrudingTabs
              ? "bg-[#FFFFFF] dark:bg-[#18181B]"
              : "bg-[var(--fl-card)]"
          } border-b border-[var(--fl-stroke)] ${
            standalone ? "cursor-grab active:cursor-grabbing" : ""
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {renderCategoryIcon(category, isTorrent, "w-4 h-4 shrink-0")}
            <span className="text-[12.5px] font-semibold truncate">
              {isAr ? "معلومات ملف التنزيل" : "Download File Info"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11.5px] font-mono-tabular text-[var(--fl-sub)] inline-flex items-center gap-1">
              {(probing || fetchingTorrentMeta) && (
                <Loader2 className="w-3 h-3 animate-spin text-[var(--fl-accent)]" />
              )}
              <span dir={effectiveTotalBytes > 0 && !probing && !fetchingTorrentMeta ? "ltr" : undefined}>
                {sizeText}
              </span>
            </span>
            <button
              type="button"
              data-tauri-drag-region="false"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => handleShowInMainWindow(undefined)}
              title={isAr ? "عرض في البرنامج" : "Show in Main App"}
              aria-label={isAr ? "عرض في البرنامج" : "Show in Main App"}
              className="no-drag fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={requestCollapse}
              title={isAr ? "تصغير لأيقونة" : "Minimize to icon"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleExpandedCloseClick}
              title={isAr ? "إغلاق" : "Close"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body (Default Metadata View + Inner Slide-Up File Selection Drawer) */}
        <div
          ref={bodyRef}
          className={`relative min-h-0 overflow-hidden min-w-0 ${
            isSelectingTorrentFiles
              ? hasProtrudingTabs
                ? "h-[336px] shrink"
                : "h-[370px] shrink"
              : "flex-1"
          }`}
        >
          <div
            aria-hidden={isSelectingTorrentFiles}
            inert={isSelectingTorrentFiles}
            className={`h-full overflow-y-auto px-3.5 py-3 space-y-2.5 text-xs min-w-0 ${
              isSelectingTorrentFiles ? "pointer-events-none select-none" : ""
            }`}
          >
            {/* Type badge & Size */}
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[11px] font-medium text-[var(--fl-sub)] shrink-0">
                {getCategoryLabel(category, locale, isTorrent)}
              </span>
              <span
                dir={effectiveTotalBytes > 0 && !probing && !fetchingTorrentMeta ? "ltr" : undefined}
                className="text-[11.5px] font-mono-tabular text-[var(--fl-sub)] truncate"
              >
                {sizeText}
              </span>
            </div>

            {/* Editable File Name */}
            <div className="space-y-1 min-w-0">
              <label className="block text-[11px] font-medium text-[var(--fl-sub)]">
                {isAr ? "الملف" : "File"}
              </label>
              <input
                type="text"
                value={fileName}
                onChange={(e) => {
                  userEditedNameRef.current = true;
                  setFileName(e.target.value);
                }}
                dir="ltr"
                className="fl-focus w-full min-w-0 px-2.5 py-1.5 text-[12px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus:border-[var(--fl-accent)] text-[var(--fl-text)] outline-none"
              />
            </div>

            {/* Download Link */}
            <div
              dir="ltr"
              title={startItem.url}
              className="w-full max-w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[11px] font-mono-tabular text-[var(--fl-sub)] truncate"
            >
              {startItem.url}
            </div>

            {/* Save Path */}
            <div
              dir="ltr"
              title={computedSavePath}
              className="flex items-center gap-2 px-0.5 text-[11px] text-[var(--fl-sub)] w-full max-w-full min-w-0"
            >
              <Folder className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
              <span className="font-mono-tabular truncate min-w-0 flex-1">{computedSavePath}</span>
            </div>

            {/* Torrent File Checklist Toggle */}
            {isTorrent && (
              <div className="space-y-1.5 min-w-0">
                {torrentFiles.length > 0 ? (
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setIsSelectingTorrentFiles(true)}
                      className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] text-[11px] font-medium cursor-pointer transition"
                    >
                      <Files className="w-3.5 h-3.5 shrink-0 text-[var(--fl-accent)]" />
                      <span>
                        {isAr ? "تحديد ملفات التورنت" : "Select torrent files"}
                      </span>
                      <span dir="ltr" className="text-[10px] font-mono-tabular opacity-80">
                        ({selectedFileIndexes.length}/{torrentFiles.length})
                      </span>
                      <ChevronDown className="w-3 h-3 shrink-0" />
                    </button>
                  </div>
                ) : fetchingTorrentMeta ? (
                  <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[11px] text-[var(--fl-sub)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)] shrink-0" />
                    <span>
                      {isAr ? "جارٍ جلب ملفات التورنت..." : "Fetching torrent file list..."}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[10.5px] text-[var(--fl-sub)]">
                    <span className="truncate">
                      {torrentMetaError ||
                        (isAr
                          ? "اضغط لجلب قائمة ملفات التورنت"
                          : "Fetch torrent file list")}
                    </span>
                    {window.fluxRealm?.fetchTorrentMetadata && (
                      <button
                        type="button"
                        onClick={() => void retryFetchStartTorrentMeta()}
                        className="fl-focus px-2 py-0.5 rounded border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] font-medium shrink-0 cursor-pointer transition"
                      >
                        {isAr ? "جلب الملفات" : "Fetch Files"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Inner Slide-Up Primary File Selector Drawer */}
          {isTorrent && torrentFiles.length > 0 && (
            <div
              aria-hidden={!isSelectingTorrentFiles}
              inert={!isSelectingTorrentFiles}
              className={`absolute inset-0 z-10 flex flex-col bg-[#FFFFFF] dark:bg-[#18181B] transition-transform duration-200 ease-out motion-reduce:transition-none ${
                isSelectingTorrentFiles
                  ? "translate-y-0 pointer-events-auto"
                  : "translate-y-full pointer-events-none"
              }`}
            >
              {/* Pinned Toggle Header */}
              <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2 border-b border-[var(--fl-stroke)] bg-[var(--fl-card)]">
                <button
                  type="button"
                  onClick={() => setIsSelectingTorrentFiles(false)}
                  className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--fl-accent)]/55 bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] text-[11px] font-medium cursor-pointer transition"
                >
                  <Files className="w-3.5 h-3.5 shrink-0 text-[var(--fl-accent)]" />
                  <span>{isAr ? "إخفاء الملفات" : "Hide files"}</span>
                  <span dir="ltr" className="text-[10px] font-mono-tabular opacity-80">
                    ({selectedFileIndexes.length}/{torrentFiles.length})
                  </span>
                  <ChevronUp className="w-3 h-3 shrink-0" />
                </button>
                <span
                  dir={effectiveTotalBytes > 0 ? "ltr" : undefined}
                  className="text-[11px] font-mono-tabular text-[var(--fl-sub)] truncate"
                >
                  {sizeText}
                </span>
              </div>

              {/* Spacious Scrollable File Tree */}
              <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col">
                <TorrentFileTreePicker
                  locale={locale}
                  files={torrentFiles}
                  selectedIndexes={selectedFileIndexes}
                  onChangeSelected={setSelectedFileIndexes}
                  maxHeightClass={hasProtrudingTabs ? "max-h-[192px]" : "max-h-[226px]"}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="shrink-0 px-3.5 py-2.5 border-t border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              if (allTabs.length > 1) {
                onAction({ type: "closeTab", taskId: startSessionId });
              } else {
                requestClose({ type: "close" });
              }
            }}
            className="fl-focus whitespace-nowrap px-3 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11.5px] font-medium text-[var(--fl-text)] cursor-pointer transition"
          >
            {isAr ? "إلغاء" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={startBlockedByEmptyTorrent}
            onClick={() => submitStart(false)}
            className="fl-focus whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] disabled:opacity-45 disabled:pointer-events-none text-[11.5px] font-medium text-[var(--fl-text)] cursor-pointer transition"
          >
            <Clock className="w-3.5 h-3.5 text-[var(--fl-sub)] shrink-0" />
            <span>{isAr ? "لاحقاً" : "Later"}</span>
          </button>
          <button
            type="button"
            disabled={startBlockedByEmptyTorrent}
            onClick={() => submitStart(true)}
            className="fl-focus whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] disabled:opacity-45 disabled:pointer-events-none text-white text-[11.5px] font-semibold cursor-pointer transition"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>{isAr ? "بدء التنزيل" : "Start Download"}</span>
          </button>
        </div>
      </>
    );
  };

  const renderProgressContent = () => {
    if (!focusedTask || !progressSnapshot) return null;
    const task = focusedTask;
    const isActiveOrQueuedOrDone =
      task.status === "downloading" ||
      task.status === "merging" ||
      task.status === "complete" ||
      task.status === "queued";
    const isFailed =
      task.status === "error" ||
      task.status === "error_410" ||
      (!isActiveOrQueuedOrDone && Boolean(task.errorMessage?.trim()));
    const isPaused = !isFailed && task.status === "paused";
    const isQueued = task.status === "queued";
    const isComplete = task.status === "complete";
    const isActive = task.status === "downloading" || task.status === "merging";
    const isConnecting =
      task.status === "downloading" && task.speedBps <= 0 && task.downloadedBytes === 0;

    const pct =
      task.totalBytes > 0
        ? Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
        : 0;

    const progressFillClass = isFailed
      ? "bg-[#EF4444]"
      : isPaused || isQueued
      ? "bg-[#F59E0B]"
      : isComplete
      ? "bg-[#10B981]"
      : isConnecting || isActive
      ? "bg-[#6366F1]"
      : "bg-[#6366F1]";

    const primaryTelemetry = isFailed
      ? isAr
        ? "فشل"
        : "Failed"
      : isPaused
      ? isAr
        ? "متوقف"
        : "Paused"
      : isQueued
      ? isAr
        ? "قيد الانتظار"
        : "Queued"
      : task.status === "merging"
      ? isAr
        ? "جارٍ الدمج..."
        : "Merging..."
      : task.speedBps > 0
      ? formatSpeed(task.speedBps)
      : isAr
      ? "جارٍ الاتصال..."
      : "Connecting...";

    const canResume = Boolean(task.acceptRanges || task.isTorrent || task.isHls);
    const showLtrTelemetry =
      !isFailed && !isPaused && !isQueued && task.status !== "merging" && task.speedBps > 0;
    const fileCategory = task.isTorrent
      ? "Torrent"
      : task.category || classifyFileCategory(task.fileName || "");

    const effectiveIfaceLimits = resolveEffectiveInterfaceLimits(
      task.interfaceBandwidthLimitsJson,
      settings.interfaceBandwidthLimitsJson
    );
    const speedLimitKbps = Math.max(0, Number(task.bandwidthLimitKbps) || 0);
    const hasSpeedLimit = speedLimitKbps > 0;
    const formattedSpeedLimit = hasSpeedLimit ? formatSpeed(speedLimitKbps * 1024) : "";
    const hasAnyCap =
      hasSpeedLimit ||
      networkRows.some((r) => (effectiveIfaceLimits[r.ip] || 0) > 0);

    const openSpeedModal = () => {
      setConfirmingCancel(false);
      setDraftTotalCap(task.bandwidthLimitKbps || 0);
      const nextLimits: Record<string, number> = { ...effectiveIfaceLimits };
      for (const row of networkRows) {
        if (!(row.ip in nextLimits)) {
          nextLimits[row.ip] = 0;
        }
      }
      setDraftIfaceLimits(nextLimits);
      setSpeedModalOpen(true);
    };

    const progressOverlays = (
      <>
        {confirmingCancel && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isAr ? "تأكيد إلغاء التنزيل" : "Confirm cancel download"}
            className="absolute inset-0 z-20 p-2 flex items-center justify-center bg-[#FFFFFF] dark:bg-[#18181B]"
          >
            <div className="w-full min-w-0 rounded-xl border border-[#EF4444]/45 bg-[var(--fl-card)] px-3 py-2 flex flex-col gap-1.5">
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-semibold text-[var(--fl-text)] leading-tight">
                    {isAr ? "إلغاء التنزيل؟" : "Cancel download?"}
                  </div>
                  <div className="text-[10.5px] text-[var(--fl-sub)] leading-snug mt-0.5">
                    {isAr
                      ? "يمكنك إيقاف التنزيل وإغلاق هذه النافذة، أو حذف الملف، أو الإبقاء عليه."
                      : "Stop and close this window, delete the file, or keep it open."}
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-1 w-full min-w-0">
                <button
                  type="button"
                  onClick={() => setConfirmingCancel(false)}
                  className="fl-focus w-full min-w-0 px-2.5 py-1 rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.97]"
                >
                  <Check className="w-3 h-3 shrink-0" />
                  <span className="truncate">{isAr ? "إبقاء التنزيل" : "Keep"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmingCancel(false);
                    onAction({ type: "stopTask", taskId: task._id });
                  }}
                  className="fl-focus w-full min-w-0 px-2.5 py-1 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 text-[#F59E0B] text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.97]"
                >
                  <Square className="w-3 h-3 shrink-0" />
                  <span className="truncate">{isAr ? "إيقاف" : "Stop"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmingCancel(false);
                    onAction({ type: "cancelTask", taskId: task._id, deleteFile: true });
                  }}
                  className="fl-focus w-full min-w-0 px-2.5 py-1 rounded-lg bg-[#EF4444] hover:brightness-95 text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.97]"
                >
                  <Trash2 className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {isAr ? "إلغاء وحذف الملف" : "Cancel & Delete File"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
        {speedModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isAr ? "حد السرعة للتنزيل" : "Download speed limit"}
            className="absolute inset-0 z-20 p-2 flex items-center justify-center bg-[#FFFFFF] dark:bg-[#18181B]"
          >
            <div className="w-full rounded-xl border border-[var(--fl-accent)]/45 bg-[var(--fl-card)] px-3 py-2 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Gauge className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                  <span className="text-[11.5px] font-semibold text-[var(--fl-text)] truncate">
                    {isAr ? "تحديد حد السرعة (KB/s)" : "Speed Limit (KB/s)"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSpeedModalOpen(false)}
                  className="fl-focus p-0.5 rounded text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Total Download Cap */}
              <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)]">
                <span className="text-[11px] font-medium text-[var(--fl-text)]">
                  {isAr ? "الإجمالي" : "Total"}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <input
                    type="number"
                    min={0}
                    step={50}
                    value={draftTotalCap}
                    onChange={(e) =>
                      setDraftTotalCap(Math.max(0, Math.round(Number(e.target.value) || 0)))
                    }
                    aria-label={isAr ? "الحد الإجمالي KB/s" : "Total limit KB/s"}
                    className="fl-focus w-16 px-2 py-0.5 text-[11px] font-mono-tabular rounded-md border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus:border-[var(--fl-accent)] text-[var(--fl-text)] outline-none"
                  />
                  <span dir="ltr" className="text-[10px] text-[var(--fl-sub)]">
                    KB/s
                  </span>
                </div>
              </div>

              {/* Per-Network Caps */}
              {showPerNetworkSection && (
                <div className="space-y-1 max-h-[84px] overflow-y-auto pe-0.5">
                  {networkRows.map((row) => {
                    const val = draftIfaceLimits[row.ip] ?? 0;
                    return (
                      <div
                        key={row.ip}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[10.5px] font-medium text-[var(--fl-text)] truncate" dir="auto">
                            {row.name}
                          </div>
                          <div className="text-[9.5px] font-mono-tabular text-[var(--fl-sub)] truncate" dir="ltr">
                            {row.ip}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <input
                            type="number"
                            min={0}
                            step={50}
                            value={val}
                            onChange={(e) => {
                              const nextVal = Math.max(
                                0,
                                Math.round(Number(e.target.value) || 0)
                              );
                              setDraftIfaceLimits((prev) => ({
                                ...prev,
                                [row.ip]: nextVal,
                              }));
                            }}
                            aria-label={`${row.name} limit KB/s`}
                            className="fl-focus w-16 px-2 py-0.5 text-[11px] font-mono-tabular rounded-md border border-[var(--fl-stroke)] bg-[var(--fl-input)] focus:border-[var(--fl-accent)] text-[var(--fl-text)] outline-none"
                          />
                          <span dir="ltr" className="text-[10px] text-[var(--fl-sub)]">
                            KB/s
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[10px] text-[var(--fl-sub)]">
                  {isAr ? "0 = غير محدود" : "0 = unlimited"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSpeedModalOpen(false)}
                    className="fl-focus whitespace-nowrap px-2.5 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
                  >
                    {isAr ? "إلغاء" : "Cancel"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onAction({
                        type: "setSpeedCap",
                        taskId: task._id,
                        capKbps: draftTotalCap,
                        connections: task.connections || settings.maxConnections,
                        interfaceLimitsKbps: showPerNetworkSection ? draftIfaceLimits : undefined,
                      });
                      setSpeedModalOpen(false);
                    }}
                    className="fl-focus whitespace-nowrap px-3 py-1 rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white text-[11px] font-semibold cursor-pointer transition"
                  >
                    {isAr ? "تطبيق" : "Apply"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );

    return (
      <>
        {/* Header */}
        <div
          onPointerDown={handleHeaderPointerDown}
          className={`shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 ${
            hasProtrudingTabs
              ? "bg-[#FFFFFF] dark:bg-[#18181B]"
              : "bg-[var(--fl-card)]"
          } border-b border-[var(--fl-stroke)] ${
            standalone ? "cursor-grab active:cursor-grabbing" : ""
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 pe-1">
            {renderCategoryIcon(fileCategory, task.isTorrent, "w-4 h-4 shrink-0")}
            <TruncatedMiniText
              text={task.fileName}
              className={`inline-block min-w-0 text-[12.5px] font-semibold truncate ${
                task.isTorrent ? "max-w-[144px]" : "max-w-[180px]"
              }`}
            />
            {task.isTorrent && (
              <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] text-[9.5px] font-semibold">
                {isAr ? "تورنت" : "Torrent"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-tauri-drag-region="false"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => handleShowInMainWindow(task._id)}
              title={isAr ? "عرض في البرنامج" : "Show in Main App"}
              aria-label={isAr ? "عرض في البرنامج" : "Show in Main App"}
              className="no-drag fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={requestCollapse}
              title={isAr ? "تصغير لأيقونة" : "Minimize to icon"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleExpandedCloseClick}
              title={isAr ? "إغلاق" : "Close"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {task.isTorrent ? (
          <TorrentMiniWindow
            locale={locale}
            task={task}
            bodyRef={bodyRef}
            confirmingCancel={confirmingCancel}
            speedModalOpen={speedModalOpen}
            hasAnyCap={hasAnyCap}
            hasSpeedLimit={hasSpeedLimit}
            formattedSpeedLimit={formattedSpeedLimit}
            onOpenSpeedModal={openSpeedModal}
            onRequestConfirmCancel={() => setConfirmingCancel(true)}
            onAction={onAction}
            onFilesPanelToggle={setTorrentFilesExpanded}
            overlays={progressOverlays}
          />
        ) : (
          <>
            {/* Body + Floating Overlays */}
            <div
              ref={bodyRef}
              className={`relative flex-1 min-w-0 flex flex-col justify-center overflow-y-auto ${
                confirmingCancel || speedModalOpen ? "min-h-[192px]" : "min-h-[116px]"
              }`}
            >
              <div className="px-3.5 py-3 space-y-2.5 text-xs min-w-0">
                {/* Primary Metric Hero: Speed / State & % */}
                <div className="flex items-baseline justify-between gap-2 min-w-0">
                  <span
                    className="text-[14.5px] font-semibold font-mono-tabular inline-flex items-center gap-1.5 tracking-tight min-w-0 truncate"
                    style={{
                      color: isFailed
                        ? "#EF4444"
                        : isPaused || isQueued
                        ? "#F59E0B"
                        : isConnecting
                        ? "#6366F1"
                        : isComplete
                        ? "#10B981"
                        : "var(--fl-text)",
                    }}
                    title={task.errorMessage || undefined}
                  >
                    {isFailed && <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
                    <span className="truncate" dir={showLtrTelemetry ? "ltr" : undefined}>{primaryTelemetry}</span>
                  </span>
                  <span
                    dir="ltr"
                    className="text-[14.5px] font-bold font-mono-tabular text-slate-900 dark:text-[#F4F4F5]"
                  >
                    {pct}%
                  </span>
                </div>

                {/* Clean Single Progress Bar */}
                <div
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-[#27272A] overflow-hidden"
                >
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ease-out ${progressFillClass}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                {/* Downloaded / Total Size (LTR isolated so RTL never reverses numbers) + ETA */}
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span dir="ltr" className="inline-flex items-baseline gap-1 font-mono-tabular">
                    <span className="text-[12.5px] font-bold text-[var(--fl-text)]">
                      {formatBytes(task.downloadedBytes)}
                    </span>
                    {task.totalBytes > 0 && (
                      <>
                        <span className="text-[var(--fl-sub)]/60">/</span>
                        <span className="text-[11.5px] font-medium text-[var(--fl-sub)]">
                          {formatBytes(task.totalBytes)}
                        </span>
                      </>
                    )}
                  </span>
                  {isActive && task.etaSeconds > 0 && (
                    <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--fl-sub)] shrink-0">
                      <span>{isAr ? "المتبقي" : "ETA"}</span>
                      <span dir="ltr">{formatEta(task.etaSeconds)}</span>
                    </span>
                  )}
                </div>

                {/* Explicit Concise Resume Status + Error */}
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`font-medium ${
                      canResume
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-[var(--fl-sub)]"
                    }`}
                  >
                    {isAr
                      ? canResume
                        ? "الاستئناف: متاح"
                        : "الاستئناف: غير متاح"
                      : canResume
                      ? "Resume: Yes"
                      : "Resume: No"}
                  </span>
                  {isFailed && task.errorMessage && (
                    <span
                      className="text-[#EF4444] truncate max-w-[180px] font-medium"
                      title={task.errorMessage}
                    >
                      {task.errorMessage}
                    </span>
                  )}
                </div>
              </div>

              {progressOverlays}
            </div>

            {/* Footer: Speed Limit + Open Folder + Pause/Resume + Cancel */}
            <div className="shrink-0 px-3.5 py-2 border-t border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={confirmingCancel || speedModalOpen}
                  onClick={openSpeedModal}
                  title={isAr ? "تحديد حد السرعة" : "Set speed limits"}
                  className={`fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none ${
                    hasSpeedLimit
                      ? "border-[var(--fl-accent)]/50 bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                      : "border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
                  }`}
                >
                  <Gauge className="w-3.5 h-3.5 shrink-0" />
                  {hasSpeedLimit ? (
                    <span dir="ltr" className="font-mono-tabular">
                      {formattedSpeedLimit}
                    </span>
                  ) : (
                    <span>{isAr ? "حد السرعة" : "Speed Limit"}</span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={confirmingCancel || speedModalOpen}
                  onClick={() => onAction({ type: "openFolder", task })}
                  title={isAr ? "فتح مجلد التنزيل" : "Open download folder"}
                  className="fl-focus p-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isActive || isQueued ? (
                  <button
                    type="button"
                    onClick={() => onAction({ type: "pauseTask", taskId: task._id })}
                    className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
                  >
                    <Pause className="w-3 h-3 shrink-0" />
                    <span>{isAr ? "إيقاف" : "Pause"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onAction({ type: "resumeTask", taskId: task._id })}
                    className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
                  >
                    <Play className="w-3 h-3 shrink-0" />
                    <span>{isAr ? "استئناف" : "Resume"}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={confirmingCancel}
                  onClick={() => setConfirmingCancel(true)}
                  className="fl-focus whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer transition disabled:opacity-45 disabled:pointer-events-none"
                >
                  <Square className="w-3 h-3 shrink-0" />
                  <span>{isAr ? "إلغاء" : "Cancel"}</span>
                </button>
              </div>
            </div>
          </>
        )}
      </>
    );
  };

  const renderCompleteContent = () => {
    if (!completeTask) return null;
    const sizeBytes = completeTask.totalBytes || completeTask.downloadedBytes;

    const handleCopySha = async () => {
      if (!completeTask.sha256) return;
      try {
        await navigator.clipboard.writeText(completeTask.sha256);
        setCopiedHash(true);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => setCopiedHash(false), 1800);
      } catch {
        // ignore clipboard failure
      }
    };

    const handleCloseComplete = () => {
      if (allTabs.length > 1) {
        if (dontShowCompleteAgain) onAction({ type: "disableCompletePopup" });
        onAction({ type: "closeTab", taskId: completeTask._id });
        return;
      }
      requestClose(
        { type: "close" },
        dontShowCompleteAgain ? { type: "disableCompletePopup" } : undefined
      );
    };

    return (
      <>
        {/* Header */}
        <div
          onPointerDown={handleHeaderPointerDown}
          className={`shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 ${
            hasProtrudingTabs
              ? "bg-[#FFFFFF] dark:bg-[#18181B]"
              : "bg-[var(--fl-card)]"
          } border-b border-[var(--fl-stroke)] ${
            standalone ? "cursor-grab active:cursor-grabbing" : ""
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
            <span className="text-[12.5px] font-semibold truncate">
              {isAr ? "اكتمل التنزيل" : "Download Complete"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span dir="ltr" className="text-[12px] font-mono-tabular font-semibold text-[#10B981]">
              100%
            </span>
            <button
              type="button"
              data-tauri-drag-region="false"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => handleShowInMainWindow(completeTask._id)}
              title={isAr ? "عرض في البرنامج" : "Show in Main App"}
              aria-label={isAr ? "عرض في البرنامج" : "Show in Main App"}
              className="no-drag fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={requestCollapse}
              title={isAr ? "تصغير لأيقونة" : "Minimize to icon"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleExpandedCloseClick}
              title={isAr ? "إغلاق" : "Close"}
              className="fl-focus p-1 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-2.5 text-xs min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <TruncatedMiniText
              text={completeTask.fileName}
              className="inline-block max-w-full font-semibold text-[12.5px] truncate min-w-0"
            />
            <span
              dir={sizeBytes > 0 ? "ltr" : undefined}
              className="font-mono-tabular text-[11.5px] text-[var(--fl-sub)] shrink-0"
            >
              {sizeBytes > 0 ? formatBytes(sizeBytes) : "—"}
            </span>
          </div>

          {/* Saved Path */}
          <div
            dir="ltr"
            title={completeTask.savePath}
            className="w-full max-w-full min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[11px] font-mono-tabular text-[var(--fl-sub)] truncate"
          >
            {completeTask.savePath}
          </div>

          {/* SHA-256 Verification */}
          {completeTask.sha256 && (
            <div className="flex items-center justify-between gap-2 min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)]">
              <div className="flex items-center gap-1.5 min-w-0">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span
                  dir="ltr"
                  title={completeTask.sha256}
                  className="text-[11px] font-mono-tabular text-[var(--fl-sub)] truncate"
                >
                  SHA-256: {completeTask.sha256}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopySha}
                title={isAr ? "نسخ" : "Copy"}
                className="fl-focus p-1 rounded hover:bg-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer shrink-0 transition"
              >
                {copiedHash ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          )}

          {/* Don't show again */}
          <label className="inline-flex items-center gap-2 text-[11.5px] text-[var(--fl-sub)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontShowCompleteAgain}
              onChange={(e) => setDontShowCompleteAgain(e.target.checked)}
              className="rounded accent-[var(--fl-accent)] cursor-pointer"
            />
            <span>
              {isAr ? "عدم إظهار هذه النافذة مرة أخرى" : "Don't show this dialog again"}
            </span>
          </label>
        </div>

        {/* Footer */}
        <div className="shrink-0 px-3.5 py-2.5 border-t border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              if (dontShowCompleteAgain) onAction({ type: "disableCompletePopup" });
              if (allTabs.length > 1) {
                onAction({ type: "openFolder", task: completeTask });
                onAction({ type: "closeTab", taskId: completeTask._id });
              } else {
                requestClose({ type: "close" }, { type: "openFolder", task: completeTask });
              }
            }}
            className="fl-focus whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11.5px] font-medium text-[var(--fl-text)] cursor-pointer transition"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
            <span>{isAr ? "فتح المجلد" : "Open Folder"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (dontShowCompleteAgain) onAction({ type: "disableCompletePopup" });
              const hasTauri =
                typeof window !== "undefined" &&
                ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
              if (hasTauri) {
                void openCompletedFile(completeTask).catch(() => {});
                if (allTabs.length > 1) {
                  onAction({ type: "closeTab", taskId: completeTask._id });
                } else {
                  requestClose({ type: "close" });
                }
                return;
              }
              if (allTabs.length > 1) {
                onAction({ type: "openFile", task: completeTask });
                onAction({ type: "closeTab", taskId: completeTask._id });
              } else {
                requestClose({ type: "close" }, { type: "openFile", task: completeTask });
              }
            }}
            className="fl-focus whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white text-[11.5px] font-semibold cursor-pointer transition"
          >
            <span>{isAr ? "فتح" : "Open"}</span>
          </button>
          <button
            type="button"
            onClick={handleCloseComplete}
            className="fl-focus whitespace-nowrap px-3 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[11.5px] font-medium text-[var(--fl-text)] cursor-pointer transition"
          >
            {isAr ? "إغلاق" : "Close"}
          </button>
        </div>
      </>
    );
  };

  const renderProtrudingTabs = () => {
    if (!hasProtrudingTabs) return null;
    const showOverflow = visibleTabs.length > 2;

    return (
      <div className="relative z-20 flex items-end gap-1 px-4 pt-1 select-none">
        <div
          ref={tabStripRef}
          role="tablist"
          aria-label={isAr ? "التنزيلات المفتوحة" : "Open downloads"}
          className="flex-1 min-w-0 flex items-end gap-1 overflow-hidden"
        >
          {hasHiddenTabs && (
            <button
              type="button"
              onClick={() => {
                setOverflowMenuOpen(false);
                onAction({ type: "setTabFilter", filter: "all" });
              }}
              title={isAr ? `عرض الكل (${allTabs.length})` : `Show all (${allTabs.length})`}
              className="fl-focus shrink-0 h-[28px] mb-0 px-2.5 rounded-t-xl border border-b-0 border-[#e2e8f0] dark:border-[#27272A] bg-[#eef2ff] dark:bg-[#6366F1]/14 hover:bg-[#ffffff] dark:hover:bg-[#18181B] text-[var(--fl-accent)] text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <span>{isAr ? `الكل (${allTabs.length})` : `All (${allTabs.length})`}</span>
            </button>
          )}

          {protrudingVisibleTabs.map((tab) => {
            const selected = tab.id === focusedTabId;
            const tabCat = getMiniTabStatusCategory(tab);
            const tabName = tab.stage === "start" ? tab.fileName : tab.task.fileName;
            const isTabTorrent = tab.stage === "start" ? tab.isTorrent : tab.task.isTorrent;
            const fileCategory = isTabTorrent
              ? "Torrent"
              : tab.stage === "start"
              ? classifyFileCategory(tabName, tab.item.mimeType)
              : tab.task.category || classifyFileCategory(tabName || "");

            let shortStatus = "";
            let statusClass = selected
              ? "text-[#6366F1] font-semibold"
              : "text-[#6366F1]/90 font-semibold";

            if (tab.stage === "start") {
              shortStatus = isAr ? "بدء" : "Start";
              statusClass = "text-[#06B6D4] font-semibold";
            } else if (tab.stage === "complete") {
              shortStatus = "100%";
              statusClass = "text-[#10B981] font-semibold";
            } else {
              const item = tab.task;
              const itemPct =
                item.totalBytes > 0
                  ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
                  : 0;
              const itemHasFailed =
                item.status === "error" ||
                item.status === "error_410" ||
                (item.status === "paused" && Boolean(item.errorMessage?.trim()));
              if (itemHasFailed) {
                shortStatus = isAr ? "فشل" : "Failed";
                statusClass = "text-[#EF4444] font-semibold";
              } else if (item.status === "paused") {
                shortStatus = isAr ? "متوقف" : "Paused";
                statusClass = "text-[#F59E0B] font-medium";
              } else if (item.status === "queued") {
                shortStatus = isAr ? "انتظار" : "Queued";
                statusClass = "text-[#F59E0B] font-medium";
              } else {
                shortStatus = `${itemPct}%`;
              }
            }

            const tabTitleTooltip = `${tabName} · ${shortStatus}`;

            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={selected}
                title={tabTitleTooltip}
                onClick={() => {
                  setConfirmingCancel(false);
                  setSpeedModalOpen(false);
                  setTorrentFilesExpanded(false);
                  setOverflowMenuOpen(false);
                  onAction({ type: "selectTab", tabId: tab.id });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setConfirmingCancel(false);
                    setSpeedModalOpen(false);
                    setTorrentFilesExpanded(false);
                    setOverflowMenuOpen(false);
                    onAction({ type: "selectTab", tabId: tab.id });
                  }
                }}
                className={`fl-focus group relative flex items-center gap-1 flex-1 min-w-0 max-w-[196px] px-2 rounded-t-xl border border-b-0 cursor-pointer transition-colors ${
                  selected
                    ? "h-[31px] -mb-[1px] z-20 bg-[#FFFFFF] dark:bg-[#18181B] border-[#e2e8f0] dark:border-[#27272A] text-[#0f172a] dark:text-[#F4F4F5]"
                    : "h-[28px] mb-0 z-10 bg-[#eef2f6] dark:bg-[#111113] border-[#e2e8f0] dark:border-[#27272A] text-[#475569] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
                }`}
              >
                {tab.stage === "complete" ? (
                  <CheckCircle2 className="w-3 h-3 text-[#10B981] shrink-0" />
                ) : (
                  renderCategoryIcon(fileCategory, isTabTorrent, "w-3 h-3 shrink-0")
                )}
                <div className="min-w-0 flex-1 flex">
                  <span
                    dir={detectTextDirection(tabName)}
                    className="inline-block max-w-full text-[10.5px] font-medium truncate"
                  >
                    {tabName}
                  </span>
                </div>
                <span
                  dir={tabCat === "active" || tabCat === "complete" ? "ltr" : undefined}
                  className={`text-[9.5px] font-mono-tabular shrink-0 ${statusClass}`}
                >
                  {shortStatus}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOverflowMenuOpen(false);
                    onAction({ type: "closeTab", taskId: tab.id });
                  }}
                  title={isAr ? "إغلاق التبويب" : "Close tab"}
                  aria-label={isAr ? `إغلاق ${tabName}` : `Close ${tabName}`}
                  className="fl-focus p-0.5 rounded hover:bg-[#e2e8f0] dark:hover:bg-[#27272A] text-[#475569] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5] shrink-0 cursor-pointer transition-colors"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
        </div>

        {showOverflow && (
          <button
            ref={overflowTriggerRef}
            type="button"
            onClick={() => {
              if (performance.now() - lastRestoreAtRef.current < 180) {
                return;
              }
              setOverflowMenuOpen((v) => !v);
            }}
            aria-expanded={overflowMenuOpen}
            aria-haspopup="listbox"
            title={
              isAr
                ? `كل التنزيلات المفتوحة (${visibleTabs.length})`
                : `All open downloads (${visibleTabs.length})`
            }
            aria-label={
              isAr
                ? `كل التنزيلات المفتوحة (${visibleTabs.length})`
                : `All open downloads (${visibleTabs.length})`
            }
            className={`fl-focus shrink-0 w-[28px] h-[28px] rounded-t-xl border border-b-0 flex items-center justify-center cursor-pointer transition-colors ${
              overflowMenuOpen
                ? "bg-[#ffffff] dark:bg-[#18181B] border-[#e2e8f0] dark:border-[#27272A] text-[var(--fl-accent)]"
                : "bg-[#eef2f6] dark:bg-[#111113] border-[#e2e8f0] dark:border-[#27272A] text-[#475569] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  const renderOverflowPopover = () => {
    if (!overflowMenuOpen || !hasProtrudingTabs || visibleTabs.length <= 2) {
      return null;
    }
    return (
      <div
        ref={overflowMenuRef}
        role="listbox"
        aria-label={isAr ? "قائمة التنزيلات المفتوحة" : "Open downloads list"}
        className="fl-mini-surface absolute top-[35px] end-3 z-30 w-[288px] max-w-[calc(100%-24px)] rounded-xl border border-[var(--fl-stroke-strong)] bg-[#ffffff] dark:bg-[#18181B] text-[#0f172a] dark:text-[#F4F4F5] shadow-sm overflow-hidden"
      >
        <div className="px-3 py-2 border-b border-[var(--fl-stroke)] bg-[#f8fafc] dark:bg-[#111113] flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold">
            {isAr
              ? `التنزيلات المفتوحة (${visibleTabs.length})`
              : `Open downloads (${visibleTabs.length})`}
          </span>
          <button
            type="button"
            onClick={() => setOverflowMenuOpen(false)}
            aria-label={isAr ? "إغلاق القائمة" : "Close list"}
            className="fl-focus p-0.5 rounded text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] cursor-pointer transition"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
        <div className="max-h-[168px] overflow-y-auto divide-y divide-[var(--fl-stroke)]/60">
          {visibleTabs.map((tab) => {
            const selected = tab.id === focusedTabId;
            const tabCat = getMiniTabStatusCategory(tab);
            const tabName = tab.stage === "start" ? tab.fileName : tab.task.fileName;
            const isTabTorrent = tab.stage === "start" ? tab.isTorrent : tab.task.isTorrent;
            const itemCategory = isTabTorrent
              ? "Torrent"
              : tab.stage === "start"
              ? classifyFileCategory(tabName, tab.item.mimeType)
              : tab.task.category || classifyFileCategory(tabName || "");

            let statusText = "";
            let statusCls = "text-[#6366F1] font-semibold";
            if (tab.stage === "start") {
              statusText = isAr ? "بانتظار البدء" : "Waiting";
              statusCls = "text-[#06B6D4] font-semibold";
            } else if (tab.stage === "complete") {
              statusText = isAr ? "مكتمل · 100%" : "Complete · 100%";
              statusCls = "text-[#10B981] font-semibold";
            } else {
              const item = tab.task;
              const itemPct =
                item.totalBytes > 0
                  ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
                  : 0;
              const itemHasFailed =
                item.status === "error" ||
                item.status === "error_410" ||
                (item.status === "paused" && Boolean(item.errorMessage?.trim()));
              if (itemHasFailed) {
                statusText = isAr ? "فشل" : "Failed";
                statusCls = "text-[#EF4444] font-semibold";
              } else if (item.status === "paused") {
                statusText = isAr ? `متوقف · ${itemPct}%` : `Paused · ${itemPct}%`;
                statusCls = "text-[#F59E0B] font-medium";
              } else if (item.status === "queued") {
                statusText = isAr ? `انتظار · ${itemPct}%` : `Queued · ${itemPct}%`;
                statusCls = "text-[#F59E0B] font-medium";
              } else {
                statusText = `${itemPct}%`;
              }
            }

            return (
              <div
                key={tab.id}
                role="option"
                aria-selected={selected}
                tabIndex={0}
                onClick={() => {
                  setConfirmingCancel(false);
                  setSpeedModalOpen(false);
                  setTorrentFilesExpanded(false);
                  setOverflowMenuOpen(false);
                  onAction({ type: "selectTab", tabId: tab.id });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setConfirmingCancel(false);
                    setSpeedModalOpen(false);
                    setTorrentFilesExpanded(false);
                    setOverflowMenuOpen(false);
                    onAction({ type: "selectTab", tabId: tab.id });
                  }
                }}
                className={`fl-focus flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors ${
                  selected
                    ? "bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#0f172a] dark:text-[#F4F4F5]"
                    : "bg-[#FFFFFF] dark:bg-[#18181B] hover:bg-[#f1f5f9] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5]"
                }`}
              >
                {tab.stage === "complete" ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                ) : (
                  renderCategoryIcon(itemCategory, isTabTorrent, "w-3.5 h-3.5 shrink-0")
                )}
                <div className="min-w-0 flex-1 flex">
                  <TruncatedMiniText
                    text={tabName}
                    className="inline-block max-w-full text-[11.5px] font-medium truncate"
                  />
                </div>
                <span
                  dir={tabCat === "active" ? "ltr" : undefined}
                  className={`text-[10.5px] font-mono-tabular shrink-0 ${statusCls}`}
                >
                  {statusText}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAction({ type: "closeTab", taskId: tab.id });
                  }}
                  title={isAr ? "إغلاق التبويب" : "Close tab"}
                  aria-label={isAr ? `إغلاق ${tabName}` : `Close ${tabName}`}
                  className="fl-focus p-1 rounded hover:bg-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] shrink-0 cursor-pointer transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const innerContent = collapsed
    ? renderCollapsedContent()
    : snapshot.phase === "start"
    ? renderStartContent()
    : snapshot.phase === "progress"
    ? renderProgressContent()
    : snapshot.phase === "complete"
    ? renderCompleteContent()
    : null;

  if (!innerContent) return null;

  if (collapsed) {
    return (
      <div
        dir="ltr"
        className="pointer-events-none w-full h-full flex flex-col justify-end select-none bg-transparent"
      >
        {innerContent}
      </div>
    );
  }

  return (
    <div
      dir="ltr"
      className={`pointer-events-none w-full h-full flex flex-col justify-end pt-[8px] pb-[8px] select-none bg-transparent ${
        snappedSide === "left" ? "items-start pl-[24px]" : "items-end pr-[24px]"
      }`}
    >
      <div
        ref={shellRef}
        dir={isAr ? "rtl" : "ltr"}
        className={`pointer-events-auto relative ${expandedCardWidthClass} max-h-full flex flex-col items-stretch justify-end select-none bg-transparent`}
      >
        {renderProtrudingTabs()}
        {renderOverflowPopover()}
        <div
          ref={containerRef}
          className="fl-mini-surface relative z-10 w-full min-h-0 shrink rounded-2xl border border-[var(--fl-stroke-strong)] bg-[#FFFFFF] dark:bg-[#18181B] text-[var(--fl-text)] overflow-hidden flex flex-col justify-between"
        >
          {innerContent}
          <AnimatePresence>
            {showCloseAllConfirm && (
              <motion.div
                key="close-all-confirm-overlay"
                role="dialog"
                aria-modal="true"
                aria-label={
                  isAr
                    ? `إغلاق جميع النوافذ المصغرة (${allTabs.length})؟`
                    : `Close all ${allTabs.length} mini windows?`
                }
                data-tauri-drag-region="false"
                onPointerDown={(e) => e.stopPropagation()}
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: 0.16, ease: "easeOut" },
                }}
                exit={{
                  opacity: 0,
                  transition: { duration: 0.13, ease: "easeIn" },
                }}
                className="no-drag absolute inset-0 z-30 p-3 flex items-center justify-center bg-white/70 dark:bg-black/65 backdrop-blur-[2px]"
              >
                <motion.div
                  data-tauri-drag-region="false"
                  initial={{ opacity: 0, y: 6, scale: 0.94 }}
                  animate={{
                    opacity: 1,
                    y: 0,
                    scale: 1,
                    transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] },
                  }}
                  exit={{
                    opacity: 0,
                    y: 4,
                    scale: 0.96,
                    transition: { duration: 0.13, ease: "easeIn" },
                  }}
                  className="no-drag w-full max-w-[296px] rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] px-3.5 py-3 flex flex-col gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertCircle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-semibold text-[var(--fl-text)] leading-snug">
                        {isAr
                          ? `إغلاق جميع النوافذ المصغرة (${allTabs.length})؟`
                          : `Close all ${allTabs.length} mini windows?`}
                      </div>
                      <div className="text-[11px] text-[var(--fl-sub)] leading-snug mt-0.5">
                        {isAr
                          ? "ستبقى مهام التنزيل في الخلفية كما هي دون تغيير."
                          : "Background tasks will remain untouched."}
                      </div>
                    </div>
                  </div>
                  <div
                    data-tauri-drag-region="false"
                    className="no-drag flex items-center justify-end gap-2"
                  >
                    <button
                      type="button"
                      data-tauri-drag-region="false"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setShowCloseAllConfirm(false)}
                      className="no-drag fl-focus px-3 py-1.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-modal)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] text-[11.5px] font-medium cursor-pointer transition active:scale-[0.97]"
                    >
                      {isAr ? "إلغاء" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      data-tauri-drag-region="false"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleConfirmCloseAll}
                      style={{ backgroundColor: "#EF4444", color: "#FFFFFF" }}
                      className="no-drag fl-focus px-3 py-1.5 rounded-lg hover:brightness-95 text-[11.5px] font-semibold cursor-pointer transition active:scale-[0.97]"
                    >
                      {isAr ? "إغلاق الكل" : "Close All"}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
};
