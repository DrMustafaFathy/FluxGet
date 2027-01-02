import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { FluxBar, FluxNav } from "./components/fluent/FluxNav";
import { FluxTasks } from "./components/fluent/FluxTasks";
import {
  TELEMETRY_WIDGET_WIDTH,
  TelemetryWidget,
} from "./components/fluent/TelemetryWidget";
import { AddUrlModal, CreateTaskParams } from "./components/AddUrlModal";
import { CustomTooltip } from "./components/CustomTooltip";
import { DeleteTaskModal } from "./components/DeleteTaskModal";
import { BulkActionsBar, BulkDeleteModal } from "./components/BulkActionsBar";
import { DuplicateFileModal, DuplicateFilePromptData } from "./components/DuplicateFileModal";
import {
  buildMiniWindowSnapshot,
  buildPreparingTaskForMiniWindow,
  getMiniTabStatusCategory,
  IncomingPromptItem,
  isActiveDownloadStatus,
  MiniWindowAction,
  MiniWindowSession,
  PendingStartEntry,
} from "./utils/miniWindow";
import { NetworksModal } from "./components/NetworksModal";
import { MiniWindowPreviewOverlay } from "./components/MiniWindowPreviewOverlay";
import { NetworkBondingView } from "./components/fluent/NetworkBondingView";
import { PropertiesModal } from "./components/PropertiesModal";
import { SchedulerView } from "./components/SchedulerView";
import { SettingsModal } from "./components/SettingsModal";
import { UpdateModal, StartAutoUpdateParams } from "./components/UpdateModal";
import { UpdateToast } from "./components/UpdateToast";
import {
  PostUpdateExtensionNotice,
  PostUpdateExtensionToast,
} from "./components/PostUpdateExtensionToast";
import { ExtensionInstallModal } from "./components/ExtensionInstallModal";
import {
  getStableNetworkColor,
  isTaskFailed,
  parseInterfaceStatsSafely,
  SparkSeries,
} from "./components/fluent/FluentTransfers";
import {
  buildInitialSegments,
  buildTaskSavePath,
  classifyFileCategory,
  DEFAULT_SETTINGS,
  realmDb,
  resetDataUsageStats,
  summarizeDataUsage,
} from "./db/realmDatabase";
import {
  fetchNetworkInterfaces,
  parseEnabledInterfaceIps,
  pauseDownloadTask,
  probeRemoteUrl,
  rebalanceSegmentsForConnections,
  resolveEffectiveInterfaceLimits,
  startOrResumeDownloadTask,
  stopDownloadTask,
  triggerDiskSave,
} from "./engine/downloadEngine";
import { UI_COPY } from "./i18n/translations";
import { getBlockedAdultErrorMessage, isBlockedAdultUrl } from "./utils/adultBlocklist";
import { openCompletedFile } from "./utils/openCompletedFile";
import {
  AppSettings,
  AppUpdateProgressPayload,
  DataUsageDay,
  DetectedBrowserInfo,
  DownloadCategory,
  DownloadStatus,
  DownloadTask,
  ExclusionRule,
  ScheduleJob,
  StateFilter,
  TelemetryPopupSnapshot,
  TorrentFileEntry,
  WorkspaceView,
} from "./types/app";
import {
  extractReadableUrlFilename,
  isHashOrGenericFilename,
  parseSegmentsSafely,
} from "./utils/formatters";
import { playDownloadCompleteSound, primeNotificationAudio } from "./utils/sound";
import {
  isTorrentOrMagnetInput,
  parseMagnetUri,
  sanitizeTorrentFolderName,
} from "./utils/torrentParser";
import { checkForFluxGetUpdate, getRunningAppVersion } from "./utils/updater";

function parseHhMmToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function parseScheduleDays(daysJson?: string): number[] | null {
  if (!daysJson) return null;
  try {
    const parsed = JSON.parse(daysJson);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter((d): d is number => typeof d === "number" && d >= 0 && d <= 6);
    return valid;
  } catch {
    return null;
  }
}

function isScheduleJobActiveNow(job: ScheduleJob, now: Date): boolean {
  if (!job.enabled) return false;
  const startMin = parseHhMmToMinutes(job.startTime);
  const stopMin = parseHhMmToMinutes(job.stopTime);
  if (startMin === null || stopMin === null) return false;

  const day = now.getDay(); // 0=Sun .. 6=Sat
  const curMin = now.getHours() * 60 + now.getMinutes();
  const scheduleDay = startMin > stopMin && curMin < stopMin ? (day + 6) % 7 : day;
  if (job.repeat === "weekdays" && (scheduleDay === 0 || scheduleDay === 6)) {
    return false;
  }
  if (job.repeat === "custom") {
    const customDays = parseScheduleDays(job.daysJson);
    if (!customDays || !customDays.includes(scheduleDay)) {
      return false;
    }
  }
  if (job.repeat === "once" && now.getTime() - job.createdAt > 24 * 3600 * 1000) {
    return false;
  }

  if (startMin <= stopMin) {
    return curMin >= startMin && curMin < stopMin;
  }
  // Overnight window (e.g. 23:00 -> 06:00)
  return curMin >= startMin || curMin < stopMin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isShowInMainWindowAction(
  value: unknown
): value is { type: "showInMainWindow"; downloadId?: string } {
  return (
    isRecord(value) &&
    value.type === "showInMainWindow" &&
    (value.downloadId === undefined || typeof value.downloadId === "string")
  );
}

function buildIndexedFileName(fileName: string, index: number): string {
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx > 0) {
    const stem = fileName.slice(0, dotIdx);
    const ext = fileName.slice(dotIdx);
    return `${stem} (${index})${ext}`;
  }
  return `${fileName} (${index})`;
}

function countActiveDownloads(
  tasks: DownloadTask[],
  startingIds: Set<string>,
  excludeId?: string
): number {
  const taskIds = new Set(tasks.map((task) => task._id));
  const persistedActiveCount = tasks.filter(
    (task) =>
      task._id !== excludeId &&
      (task.status === "downloading" ||
        task.status === "merging" ||
        startingIds.has(task._id))
  ).length;
  const transientReservations = Array.from(startingIds).filter(
    (id) => id !== excludeId && !taskIds.has(id)
  ).length;
  return persistedActiveCount + transientReservations;
}

interface EnqueueUrlParams {
  url: string;
  fileName?: string;
  connections?: number;
  bandwidthLimitKbps?: number;
  totalBytes?: number;
  referer?: string;
  cookiesJson?: string;
  headersJson?: string;
  mimeType?: string;
  isHls?: boolean;
  hlsAudioUrl?: string;
  convertToMp4?: boolean;
  mode?: "real";
  acceptRanges?: boolean;
  isTorrent?: boolean;
  torrentInfoHash?: string;
  torrentTrackersJson?: string;
  torrentFilesJson?: string;
  torrentSelectedFilesJson?: string;
  torrentBase64?: string;
  startedBySchedule?: boolean;
  formatId?: string;
  isAudioOnly?: boolean;
  subtitleUrls?: string[];
  streamType?: string;
  quality?: string;
  userAgent?: string;
  origin?: string;
  expectedSha256?: string;
}

function parseIncomingDownloadPayload(raw: Record<string, unknown>): IncomingPromptItem | null {
  if (typeof raw?.url !== "string" || !raw.url) return null;
  const baseHeaders: Record<string, string> =
    isRecord(raw.headers)
      ? Object.fromEntries(
          Object.entries(raw.headers).filter(
            (kv): kv is [string, string] => typeof kv[1] === "string"
          )
        )
      : {};
  const userAgent = typeof raw.userAgent === "string" ? raw.userAgent : undefined;
  const origin = typeof raw.origin === "string" ? raw.origin : undefined;
  if (userAgent && !baseHeaders["User-Agent"] && !baseHeaders["user-agent"]) {
    baseHeaders["User-Agent"] = userAgent;
  }
  if (origin && !baseHeaders["Origin"] && !baseHeaders["origin"]) {
    baseHeaders["Origin"] = origin;
  }
  const subtitleUrls = Array.isArray(raw.subtitleUrls)
    ? raw.subtitleUrls.filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u))
    : undefined;
  const validCategorySet = new Set<DownloadCategory>([
    "Videos",
    "Audio",
    "Compressed",
    "Documents",
    "Programs",
    "Torrent",
    "Other",
  ]);
  const rawCategory =
    typeof raw.category === "string" && validCategorySet.has(raw.category as DownloadCategory)
      ? (raw.category as DownloadCategory)
      : undefined;
  return {
    url: raw.url,
    fileName: typeof raw.filename === "string" ? raw.filename : undefined,
    referer: typeof raw.referer === "string" ? raw.referer : undefined,
    mimeType: typeof raw.mimeType === "string" ? raw.mimeType : undefined,
    totalBytes: typeof raw.fileSize === "number" ? raw.fileSize : undefined,
    cookiesJson: typeof raw.cookies === "string" ? raw.cookies : undefined,
    headersJson: Object.keys(baseHeaders).length > 0 ? JSON.stringify(baseHeaders) : undefined,
    isTorrent:
      Boolean(raw.isTorrent) ||
      isTorrentOrMagnetInput(raw.url) ||
      (typeof raw.mimeType === "string" && raw.mimeType.toLowerCase().includes("bittorrent")),
    formatId: typeof raw.formatId === "string" ? raw.formatId : undefined,
    isAudioOnly: Boolean(raw.isAudioOnly),
    isHls: Boolean(raw.isHls),
    hlsAudioUrl: typeof raw.hlsAudioUrl === "string" ? raw.hlsAudioUrl : undefined,
    subtitleUrls: subtitleUrls && subtitleUrls.length > 0 ? subtitleUrls : undefined,
    streamType: typeof raw.streamType === "string" ? raw.streamType : undefined,
    quality: typeof raw.quality === "string" ? raw.quality : undefined,
    userAgent,
    origin,
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined,
    savePath: typeof raw.savePath === "string" && raw.savePath.trim() ? raw.savePath.trim() : undefined,
    category: rawCategory,
    alreadyCompleted: Boolean(raw.alreadyCompleted),
  };
}

interface EnqueueUrlOptions {
  startImmediately?: boolean;
  silentToast?: boolean;
  autoRenameOnConflict?: boolean;
  conflictResolution?: "rename" | "overwrite";
  taskId?: string;
}

interface PendingDuplicateResolution extends DuplicateFilePromptData {
  params: EnqueueUrlParams;
  options?: EnqueueUrlOptions;
}

export default function App() {
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [exclusions, setExclusions] = useState<ExclusionRule[]>([]);
  const [schedules, setSchedules] = useState<ScheduleJob[]>([]);
  const [dataUsageDays, setDataUsageDays] = useState<DataUsageDay[]>([]);
  const [loaded, setLoaded] = useState(false);

  const [activeView, setActiveView] = useState<WorkspaceView>("downloads");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<DownloadCategory | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Standalone Popup / Maximized Fallback Telemetry Panel state
  const [isTelemetryOpen, setIsTelemetryOpen] = useState(false);
  const [telemetryMode, setTelemetryMode] = useState<"floating" | "docked">("floating");
  const [telemetryPopupReady, setTelemetryPopupReady] = useState(false);
  const [resolvedWingSide, setResolvedWingSide] = useState<"left" | "right">("left");
  const [telemetrySyncTick, setTelemetrySyncTick] = useState(0);
  const [popoverGeom, setPopoverGeom] = useState({
    top: 146,
    maxWidgetHeight: 420,
  });
  const telemetrySeqRef = useRef(0);
  const speedPillRef = useRef<HTMLButtonElement | null>(null);

  // Modals & Expandable Task Row state
  const [addUrlOpen, setAddUrlOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [networksOpen, setNetworksOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [hasUpdateAvailable, setHasUpdateAvailable] = useState(false);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateProgressPayload>({
    stage: "idle",
    version: "",
    pct: 0,
  });
  const [updateToastVisible, setUpdateToastVisible] = useState(false);
  const lastUpdateParamsRef = useRef<StartAutoUpdateParams | null>(null);
  const appUpdateStageRef = useRef<AppUpdateProgressPayload["stage"]>("idle");
  appUpdateStageRef.current = appUpdateState.stage;
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [propertiesTaskId, setPropertiesTaskId] = useState<string | null>(null);
  const [speedHistoryMap, setSpeedHistoryMap] = useState<Record<string, number[]>>({});
  const [ifaceSpeedHistoryMap, setIfaceSpeedHistoryMap] = useState<Record<string, SparkSeries[]>>({});
  const [globalIfaceSeries, setGlobalIfaceSeries] = useState<SparkSeries[]>([]);
  const [liveInterfaceIps, setLiveInterfaceIps] = useState<string[]>([]);

  // Unified Multi-Tab Mini Window state (transitions cleanly: start -> progress -> complete)
  const [miniSession, setMiniSession] = useState<MiniWindowSession>({ open: false });
  const [miniPreviewOpen, setMiniPreviewOpen] = useState(false);
  const [deleteTargetTask, setDeleteTargetTask] = useState<DownloadTask | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [duplicatePrompt, setDuplicatePrompt] = useState<PendingDuplicateResolution | null>(null);
  const duplicatePromptRef = useRef<PendingDuplicateResolution | null>(null);
  const duplicatePromptQueueRef = useRef<PendingDuplicateResolution[]>([]);

  // WebSocket & Extension Interception state
  const [wsConnected, setWsConnected] = useState(false);
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [localPort10007Active, setLocalPort10007Active] = useState(false);
  const [bridgePort, setBridgePort] = useState(45820);
  const [interceptionPaused, setInterceptionPaused] = useState(false);

  // First-run Browser Extension Onboarding Modal & Post-update Extension Reload Notice state
  const [extensionInstallModalOpen, setExtensionInstallModalOpen] = useState(false);
  const [detectedBrowsers, setDetectedBrowsers] = useState<DetectedBrowserInfo[]>([]);
  const [detectedExtensionDir, setDetectedExtensionDir] = useState("");
  const extensionOnboardingCheckedRef = useRef(false);
  const [postUpdateExtensionNotice, setPostUpdateExtensionNotice] =
    useState<PostUpdateExtensionNotice | null>(null);
  const versionUpgradeCheckedRef = useRef(false);

  // Frameless window state (Tauri v2 or browser fullscreen)
  const [isMaximized, setIsMaximized] = useState(false);

  // Toast notice
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const handlePauseAll = useCallback(
    async (allTasks?: DownloadTask[]) => {
      pausingAllRef.current = true;
      try {
        const currentTasks = allTasks ?? await realmDb.objects<DownloadTask>("DownloadTask");
        const results = await Promise.allSettled(
          currentTasks
            .filter((task) =>
              task.status === "downloading" ||
              task.status === "merging" ||
              task.status === "queued"
            )
            .map((task) => pauseDownloadTask(task))
        );
        if (results.some((result) => result.status === "rejected")) {
          console.error("One or more downloads could not be paused.");
        }
      } catch (err) {
        console.error("Failed to pause all downloads:", err);
      } finally {
        pausingAllRef.current = false;
      }
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const miniSessionRef = useRef<MiniWindowSession>(miniSession);
  miniSessionRef.current = miniSession;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const schedulesRef = useRef(schedules);
  schedulesRef.current = schedules;
  const exclusionsRef = useRef(exclusions);
  exclusionsRef.current = exclusions;
  const interceptionPausedRef = useRef(interceptionPaused);
  interceptionPausedRef.current = interceptionPaused;
  duplicatePromptRef.current = duplicatePrompt;

  const queueDuplicatePrompt = useCallback((prompt: PendingDuplicateResolution) => {
    if (duplicatePromptRef.current) {
      duplicatePromptQueueRef.current.push(prompt);
      return;
    }
    duplicatePromptRef.current = prompt;
    setDuplicatePrompt(prompt);
  }, []);

  const advanceDuplicatePrompt = useCallback(() => {
    const next = duplicatePromptQueueRef.current.shift() ?? null;
    duplicatePromptRef.current = next;
    setDuplicatePrompt(next);
  }, []);

  const prevStatusesRef = useRef<Map<string, DownloadStatus>>(new Map());
  const initializedStatusesRef = useRef(false);
  const promotingQueueRef = useRef(false);
  const startingIdsRef = useRef<Set<string>>(new Set());
  const reservedSavePathsRef = useRef(new Set<string>());
  const enqueueMutexRef = useRef(Promise.resolve());
  const loadRequestSeqRef = useRef(0);
  const scheduleEvaluationRef = useRef(false);
  const pausingAllRef = useRef(false);

  const openMiniMonitorForTask = useCallback((task: DownloadTask) => {
    const cur = miniSessionRef.current;
    if (task.status === "complete") {
      if (cur.open && cur.phase === "complete" && cur.task._id === task._id) {
        window.fluxRealm?.readyMiniWindow?.().catch(() => {});
      }
      setMiniSession((prev) => {
        const retainedTaskIds =
          prev.open && prev.phase === "progress"
            ? prev.openTaskIds.filter((id) => id !== task._id)
            : prev.open && (prev.phase === "start" || prev.phase === "complete")
            ? (prev.retainedTaskIds ?? []).filter((id) => id !== task._id)
            : undefined;
        const pendingStarts = prev.open ? prev.pendingStarts : undefined;
        const prevCompleted = prev.open ? prev.completedTasks ?? [] : [];
        const nextCompleted = [
          ...prevCompleted.filter((t) => t._id !== task._id),
          task,
        ];
        return {
          open: true,
          phase: "complete",
          task,
          retainedTaskIds: retainedTaskIds && retainedTaskIds.length > 0 ? retainedTaskIds : undefined,
          preparingTasks: prev.open ? prev.preparingTasks : undefined,
          pendingStarts,
          completedTasks: nextCompleted,
          focusedTabId: task._id,
          tabFilter: "all",
        };
      });
      return;
    }
    if (cur.open && cur.phase === "progress" && cur.focusedTaskId === task._id) {
      window.fluxRealm?.readyMiniWindow?.().catch(() => {});
    }
    setMiniSession((prev) => {
      const existingIds =
        prev.open && prev.phase === "progress"
          ? prev.openTaskIds
          : prev.open && (prev.phase === "start" || prev.phase === "complete")
          ? prev.retainedTaskIds ?? []
          : tasksRef.current
              .filter((t) => isActiveDownloadStatus(t.status) || t.status === "queued")
              .map((t) => t._id);
      const mergedIds = Array.from(new Set([...existingIds, task._id]));
      const prevPrep =
        prev.open && "preparingTasks" in prev && Array.isArray(prev.preparingTasks)
          ? prev.preparingTasks.filter((p) => p._id !== task._id)
          : [];
      const taskAlreadyPersisted = tasksRef.current.some((current) => current._id === task._id);
      return {
        open: true,
        phase: "progress",
        openTaskIds: mergedIds,
        focusedTaskId: task._id,
        preparingTasks: taskAlreadyPersisted ? prevPrep : [...prevPrep, task],
        pendingStarts: prev.open ? prev.pendingStarts : undefined,
        completedTasks: prev.open ? prev.completedTasks : undefined,
        focusedTabId: task._id,
        tabFilter: prev.open ? prev.tabFilter : "all",
      };
    });
  }, []);

  const loadAllFromRealm = useCallback(async () => {
    const requestSeq = ++loadRequestSeqRef.current;
    try {
      const [tList, sList, eList, jList, uList] = await Promise.all([
        realmDb.objects<DownloadTask>("DownloadTask"),
        realmDb.objects<AppSettings>("AppSettings"),
        realmDb.objects<ExclusionRule>("ExclusionRule"),
        realmDb.objects<ScheduleJob>("ScheduleJob"),
        realmDb.objects<DataUsageDay>("DataUsage"),
      ]);

      if (requestSeq !== loadRequestSeqRef.current) return;

      tList.sort((a, b) => b.createdAt - a.createdAt);
      const normalizedTasks = tList.map((t) =>
        t.status === "paused" && Boolean(t.errorMessage?.trim())
          ? { ...t, status: "error" as const }
          : t
      );
      const taskDataChanged = JSON.stringify(tasksRef.current) !== JSON.stringify(normalizedTasks);
      if (taskDataChanged) setTasks(normalizedTasks);
      setDataUsageDays((prev) =>
        JSON.stringify(prev) === JSON.stringify(uList) ? prev : uList
      );
      const liveTaskIds = new Set(tList.map((task) => task._id));
      setSpeedHistoryMap((prev) => {
        const next = Object.fromEntries(
          Object.entries(prev).filter(([id]) => liveTaskIds.has(id))
        ) as Record<string, number[]>;
        if (!taskDataChanged) return next;
        for (const task of tList) {
          const hist = next[task._id] ? [...next[task._id]] : [0];
          const sample = task.status === "downloading" ? task.speedBps : 0;
          if (hist[hist.length - 1] !== sample || task.status === "downloading") {
            hist.push(sample);
            if (hist.length > 24) hist.shift();
            next[task._id] = hist;
          }
        }
        return next;
      });
      setIfaceSpeedHistoryMap((prev) => {
        const next = Object.fromEntries(
          Object.entries(prev).filter(([id]) => liveTaskIds.has(id))
        ) as Record<string, SparkSeries[]>;
        if (!taskDataChanged) return next;
        for (const task of tList) {
          const stats = parseInterfaceStatsSafely(task.interfaceStatsJson);
          if (stats.length === 0) {
            delete next[task._id];
            continue;
          }
          const prevSeries = next[task._id] || [];
          next[task._id] = stats.map((st) => {
            const normName = (st.name || "").trim().toLowerCase();
            const existing = prevSeries.find(
              (s) =>
                s.id === st.ip ||
                (normName && s.name && s.name.trim().toLowerCase() === normName)
            );
            const color = getStableNetworkColor(st.name || st.ip, st.type);
            const hist = existing ? [...existing.data] : [0];
            const spd =
              task.status === "downloading" && st.online !== false ? st.speedBps : 0;
            if (hist[hist.length - 1] !== spd || task.status === "downloading") {
              hist.push(spd);
              if (hist.length > 24) hist.shift();
            }
            return {
              id: st.ip,
              name: st.name,
              type: st.type,
              color,
              data: hist,
              speedBps: spd,
              downloadedBytes: st.downloadedBytes,
              sharePct: st.sharePct,
              online: st.online,
            };
          });
        }
        return next;
      });
      if (sList[0]) {
        let nextSettings = { ...DEFAULT_SETTINGS, ...sList[0] };
        if (window.fluxRealm?.getAutostart) {
          const liveAutostart = await window.fluxRealm.getAutostart().catch(() => null);
          if (requestSeq !== loadRequestSeqRef.current) return;
          if (typeof liveAutostart === "boolean") {
            nextSettings = { ...nextSettings, launchAtStartup: liveAutostart };
          }
        }
        setSettings((prev) =>
          JSON.stringify(prev) === JSON.stringify(nextSettings) ? prev : nextSettings
        );
      }
      setExclusions((prev) =>
        JSON.stringify(prev) === JSON.stringify(eList) ? prev : eList
      );
      setSchedules((prev) =>
        JSON.stringify(prev) === JSON.stringify(jList) ? prev : jList
      );
    } catch (err) {
      if (requestSeq === loadRequestSeqRef.current) {
        console.error("Failed to load Realm DB:", err);
      }
    } finally {
      if (requestSeq === loadRequestSeqRef.current) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadAllFromRealm();
    const unsub = realmDb.subscribe(() => {
      loadAllFromRealm();
    });
    return () => {
      unsub();
    };
  }, [loadAllFromRealm]);

  // Check GitHub Releases for FluxGet updates (on startup and periodically)
  useEffect(() => {
    let active = true;
    const runUpdateCheck = () => {
      checkForFluxGetUpdate()
        .then((res) => {
          if (!active || !res.ok || !res.hasUpdate) return;
          setHasUpdateAvailable(true);
          try {
            const seenVer = window.localStorage.getItem("fluxget_notified_update_version");
            if (seenVer !== res.latestVersion) {
              window.localStorage.setItem("fluxget_notified_update_version", res.latestVersion);
              setUpdateModalOpen(true);
              const isAr = settingsRef.current.language === "ar";
              window.fluxRealm
                ?.notifyNative?.({
                  title: isAr ? "يتوفر تحديث جديد لبرنامج FluxGet" : "FluxGet Update Available",
                  body: isAr
                    ? `الإصدار v${res.latestVersion} متاح الآن للتنزيل من GitHub.`
                    : `Version v${res.latestVersion} is now available on GitHub.`,
                })
                .catch(() => {});
            }
          } catch {
            // ignore storage/notification errors
          }
        })
        .catch(() => {});
    };

    const startupTimer = window.setTimeout(runUpdateCheck, 3500);
    const periodicTimer = window.setInterval(runUpdateCheck, 6 * 3600 * 1000);
    return () => {
      active = false;
      window.clearTimeout(startupTimer);
      window.clearInterval(periodicTimer);
    };
  }, []);

  // Subscribe to native background self-updater progress and restore any staged update on startup
  useEffect(() => {
    let active = true;
    const unsub = window.fluxRealm?.onAppUpdateProgress?.((payload) => {
      if (!active || !payload) return;
      setAppUpdateState(payload);
      if (
        payload.stage === "downloading" &&
        payload.pct === 0
      ) {
        setUpdateToastVisible(true);
      } else if (
        payload.stage === "ready" ||
        payload.stage === "error" ||
        payload.stage === "restarting"
      ) {
        setUpdateToastVisible(true);
      }
    });

    window.fluxRealm
      ?.getStagedUpdate?.()
      .then((staged) => {
        if (!active || !staged?.ready || !staged.version) return;
        setHasUpdateAvailable(true);
        setAppUpdateState({
          stage: "ready",
          version: staged.version,
          pct: 100,
        });
        setUpdateToastVisible(true);
      })
      .catch(() => {});

    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  const handleStartAutoUpdate = useCallback(async (params: StartAutoUpdateParams) => {
    if (
      appUpdateStageRef.current === "downloading" ||
      appUpdateStageRef.current === "verifying" ||
      appUpdateStageRef.current === "extracting" ||
      appUpdateStageRef.current === "restarting"
    ) {
      setUpdateToastVisible(true);
      return;
    }

    lastUpdateParamsRef.current = params;
    setAppUpdateState({
      stage: "downloading",
      version: params.version,
      pct: 0,
      downloadedBytes: 0,
      speedBps: 0,
    });
    setUpdateToastVisible(true);

    // Desktop Tauri runtime: download, verify SHA-256, and stage in background without adding a task or opening MiniWindow
    if (window.fluxRealm?.downloadAndStageUpdate) {
      try {
        const res = await window.fluxRealm.downloadAndStageUpdate({
          url: params.url,
          version: params.version,
          expectedSha256: params.expectedSha256,
        });
        if (!res?.ok) {
          setAppUpdateState({
            stage: "error",
            version: params.version,
            pct: 0,
            error: res?.error || "Update download failed",
          });
          setUpdateToastVisible(true);
        }
      } catch (err) {
        setAppUpdateState({
          stage: "error",
          version: params.version,
          pct: 0,
          error: err instanceof Error ? err.message : String(err),
        });
        setUpdateToastVisible(true);
      }
      return;
    }

    // Web preview fallback: stream via Express proxy in memory without creating a DownloadTask or opening MiniWindow
    try {
      const probeRes = await fetch("/api/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: params.url }),
      });
      const probeData = (await probeRes.json()) as {
        ok?: boolean;
        finalUrl?: string;
        totalBytes?: number;
        acceptRanges?: boolean;
        error?: string;
      };
      if (!probeRes.ok || !probeData.ok) {
        throw new Error(probeData.error || `HTTP ${probeRes.status}`);
      }

      const targetUrl = probeData.finalUrl || params.url;
      const totalBytes = Number(probeData.totalBytes || 0);
      const startedAt = performance.now();

      if (probeData.acceptRanges && totalBytes > 0) {
        const chunkSize = 2 * 1024 * 1024;
        let downloaded = 0;
        while (downloaded < totalBytes) {
          const end = Math.min(totalBytes - 1, downloaded + chunkSize - 1);
          const chunkRes = await fetch("/api/stream-range", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: targetUrl, start: downloaded, end }),
          });
          if (!chunkRes.ok) {
            throw new Error(`HTTP ${chunkRes.status}`);
          }
          const buf = await chunkRes.arrayBuffer();
          downloaded += buf.byteLength;
          const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
          const speedBps = Math.round(downloaded / elapsedSec);
          const pct = Math.min(85, Math.round((downloaded * 85) / totalBytes));
          setAppUpdateState({
            stage: "downloading",
            version: params.version,
            pct,
            downloadedBytes: downloaded,
            totalBytes,
            speedBps,
          });
        }
      } else {
        const fullRes = await fetch("/api/stream-full", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: targetUrl }),
        });
        if (!fullRes.ok) {
          throw new Error(`HTTP ${fullRes.status}`);
        }
        const buf = await fullRes.arrayBuffer();
        setAppUpdateState({
          stage: "downloading",
          version: params.version,
          pct: 85,
          downloadedBytes: buf.byteLength,
          totalBytes: buf.byteLength,
          speedBps: 0,
        });
      }

      setAppUpdateState((prev) => ({ ...prev, stage: "verifying", pct: 90 }));
      await new Promise((r) => window.setTimeout(r, 250));
      setAppUpdateState((prev) => ({ ...prev, stage: "extracting", pct: 96 }));
      await new Promise((r) => window.setTimeout(r, 250));
      setAppUpdateState((prev) => ({ ...prev, stage: "ready", pct: 100 }));
      setUpdateToastVisible(true);
    } catch (err) {
      setAppUpdateState({
        stage: "error",
        version: params.version,
        pct: 0,
        error: err instanceof Error ? err.message : String(err),
      });
      setUpdateToastVisible(true);
    }
  }, []);

  const handleRestartToApplyUpdate = useCallback(async () => {
    const ver = appUpdateState.version;
    if (!ver) return;
    setAppUpdateState((prev) => ({ ...prev, stage: "restarting", pct: 100 }));
    setUpdateToastVisible(true);

    if (window.fluxRealm?.restartAndApplyUpdate) {
      try {
        const res = await window.fluxRealm.restartAndApplyUpdate(ver);
        if (res && res.ok === false) {
          setAppUpdateState({
            stage: "error",
            version: ver,
            pct: 0,
            error: res.error || "Failed to restart and apply update",
          });
        }
      } catch (err) {
        setAppUpdateState({
          stage: "error",
          version: ver,
          pct: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    window.setTimeout(() => {
      window.location.reload();
    }, 450);
  }, [appUpdateState.version]);

  // Aggregate per-network speed history across active Multi-WAN downloads every 1s for the sidebar chart
  useEffect(() => {
    const id = window.setInterval(() => {
      const active = tasksRef.current.filter((t) => t.status === "downloading");
      const aggMap = new Map<
        string,
        {
          id: string;
          name: string;
          type?: ReturnType<typeof parseInterfaceStatsSafely>[number]["type"];
          speedBps: number;
          downloadedBytes: number;
          online?: boolean;
        }
      >();
      for (const task of active) {
        for (const st of parseInterfaceStatsSafely(task.interfaceStatsJson)) {
          const normKey = (st.name || st.ip || "").trim().toLowerCase();
          const cur = aggMap.get(normKey);
          const spd = st.online === false ? 0 : st.speedBps || 0;
          if (cur) {
            cur.id = st.ip || cur.id;
            cur.speedBps += spd;
            cur.downloadedBytes += st.downloadedBytes || 0;
            cur.online = cur.online === true || st.online !== false;
          } else {
            aggMap.set(normKey, {
              id: st.ip,
              name: st.name,
              type: st.type,
              speedBps: spd,
              downloadedBytes: st.downloadedBytes || 0,
              online: st.online,
            });
          }
        }
      }

      setGlobalIfaceSeries((prev) => {
        if (aggMap.size === 0) {
          if (prev.length === 0) return prev;
          if (prev.every((s) => s.data.every((v) => v === 0))) return [];
          return prev.map((s) => ({
            ...s,
            speedBps: 0,
            data: [...s.data.slice(1), 0],
          }));
        }
        const entries = Array.from(aggMap.values()).sort(
          (a, b) => b.downloadedBytes - a.downloadedBytes
        );
        return entries.map((item) => {
          const normName = (item.name || "").trim().toLowerCase();
          const existing = prev.find(
            (p) =>
              p.id === item.id ||
              (normName && p.name && p.name.trim().toLowerCase() === normName)
          );
          const color = getStableNetworkColor(item.name || item.id, item.type);
          const base = existing ? existing.data : Array(30).fill(0);
          const nextData = [...base.slice(-29), item.speedBps];
          while (nextData.length < 30) nextData.unshift(0);
          return {
            id: item.id,
            name: item.name,
            type: item.type,
            color,
            data: nextData,
            speedBps: item.speedBps,
            downloadedBytes: item.downloadedBytes,
            online: item.online,
          };
        });
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Poll live active network interfaces so the topbar WAN count always reflects actual connected adapters
  useEffect(() => {
    let active = true;
    const refreshLiveIfaces = async () => {
      try {
        const list = await fetchNetworkInterfaces();
        if (!active) return;
        setLiveInterfaceIps(list.map((i) => i.address));
      } catch {
        // ignore transient lookup failures
      }
    };
    void refreshLiveIfaces();
    const timer = window.setInterval(() => {
      void refreshLiveIfaces();
    }, 8000);
    const onFocus = () => void refreshLiveIfaces();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [settings.multiWanEnabled, settings.enabledInterfaceIpsJson]);

  // Prime Web Audio context on first user gesture so completion chime always plays reliably
  useEffect(() => {
    const unlock = () => {
      primeNotificationAudio();
    };
    window.addEventListener("pointerdown", unlock, { once: true, passive: true });
    window.addEventListener("keydown", unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // Apply theme, RTL/LTR direction & native Tauri vibrancy tint
  useEffect(() => {
    const root = document.documentElement;
    const isDark = settings.theme === "dark";
    if (isDark) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    root.lang = settings.language;
    root.dir = settings.language === "ar" ? "rtl" : "ltr";
    window.fluxRealm?.setWindowTheme?.(isDark, settings.language).catch(() => {});
  }, [settings.theme, settings.language]);

  // Sync frameless window maximize/fullscreen state (rAF-throttled for smooth resize/maximize)
  useEffect(() => {
    let resizeRaf = 0;
    const syncMax = async () => {
      if (window.fluxRealm?.isWindowMaximized) {
        try {
          const max = Boolean(await window.fluxRealm.isWindowMaximized());
          setIsMaximized((prev) => (prev === max ? prev : max));
        } catch {
          // ignore
        }
      } else {
        const fs = Boolean(document.fullscreenElement);
        setIsMaximized((prev) => (prev === fs ? prev : fs));
      }
    };
    void syncMax();
    const unsubResize = window.fluxRealm?.onWindowResized?.(() => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        void syncMax();
      });
    });
    const onFs = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsMaximized((prev) => (prev === fs ? prev : fs));
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      unsubResize?.();
      document.removeEventListener("fullscreenchange", onFs);
    };
  }, []);

  const checkExclusionMatch = useCallback(
    (url: string, referer?: string): string | null => {
      const currentSettings = settingsRef.current;
      if (isBlockedAdultUrl(url, referer)) {
        return getBlockedAdultErrorMessage(currentSettings.language);
      }
      const activeRules = exclusionsRef.current.filter((r) => r.enabled);
      const lowerUrl = url.toLowerCase();
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        host = "";
      }

    for (const rule of activeRules) {
      if (rule.ruleType === "domain") {
        const pat = rule.pattern.trim().toLowerCase().replace(/^\*\./, "");
        if (pat && host && (host === pat || host.endsWith(`.${pat}`))) {
          return currentSettings.language === "ar"
            ? `تم تجاهل الرابط حسب قاعدة الاستبعاد (${rule.pattern})`
            : `Bypassed by exclusion rule (${rule.pattern})`;
        }
      }
      if (
        rule.ruleType === "extension" &&
        lowerUrl.split("?")[0].endsWith(rule.pattern.toLowerCase())
      ) {
        return currentSettings.language === "ar"
          ? `تم تجاهل الامتداد المستبعد (${rule.pattern})`
          : `Bypassed excluded extension (${rule.pattern})`;
      }
    }

    return null;
  }, []);

  const dismissTaskFromMiniSession = useCallback((taskId: string) => {
    setMiniSession((prev) => {
      if (!prev.open) return prev;
      const nextPendingStarts = (prev.pendingStarts ?? []).filter((s) => s.id !== taskId);
      const nextCompleted = (prev.completedTasks ?? []).filter((t) => t._id !== taskId);
      const prevProgressIds =
        prev.phase === "progress" ? prev.openTaskIds : prev.retainedTaskIds ?? [];
      const oldIdx = prevProgressIds.indexOf(taskId);
      const remainingProgressIds = prevProgressIds.filter((id) => id !== taskId);
      const remainingPrep = (prev.preparingTasks ?? []).filter((p) => p._id !== taskId);

      // Check if anything remains across any of the 3 stages
      const hasStart =
        nextPendingStarts.length > 0 ||
        (prev.phase === "start" && prev.sessionId !== taskId);
      const hasProgress = remainingProgressIds.length > 0;
      const hasComplete =
        nextCompleted.length > 0 ||
        (prev.phase === "complete" && prev.task._id !== taskId);

      if (!hasStart && !hasProgress && !hasComplete) {
        return { open: false };
      }

      if (prev.phase === "progress") {
        if (remainingProgressIds.length > 0) {
          const nextFocused =
            prev.focusedTaskId === taskId
              ? remainingProgressIds[
                  Math.min(Math.max(0, oldIdx), remainingProgressIds.length - 1)
                ]
              : prev.focusedTaskId;
          return {
            open: true,
            phase: "progress",
            openTaskIds: remainingProgressIds,
            focusedTaskId: nextFocused,
            preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
            pendingStarts: nextPendingStarts.length > 0 ? nextPendingStarts : undefined,
            completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
            tabFilter: prev.tabFilter,
            focusedTabId: prev.focusedTabId === taskId ? nextFocused : prev.focusedTabId,
          };
        }
        if (nextPendingStarts.length > 0) {
          return {
            open: true,
            phase: "start",
            sessionId: nextPendingStarts[0].id,
            item: nextPendingStarts[0].item,
            pendingStarts: nextPendingStarts,
            completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
            tabFilter: prev.tabFilter,
            focusedTabId: nextPendingStarts[0].id,
          };
        }
        if (nextCompleted.length > 0) {
          return {
            open: true,
            phase: "complete",
            task: nextCompleted[0],
            completedTasks: nextCompleted,
            tabFilter: prev.tabFilter,
            focusedTabId: nextCompleted[0]._id,
          };
        }
        return { open: false };
      }

      if (prev.phase === "start") {
        if (prev.sessionId !== taskId) {
          return {
            ...prev,
            retainedTaskIds:
              remainingProgressIds.length > 0 ? remainingProgressIds : undefined,
            preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
            pendingStarts: nextPendingStarts.length > 0 ? nextPendingStarts : undefined,
            completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
          };
        }
        if (nextPendingStarts.length > 0) {
          return {
            open: true,
            phase: "start",
            sessionId: nextPendingStarts[0].id,
            item: nextPendingStarts[0].item,
            retainedTaskIds:
              remainingProgressIds.length > 0 ? remainingProgressIds : undefined,
            preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
            pendingStarts: nextPendingStarts,
            completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
            tabFilter: prev.tabFilter,
            focusedTabId: nextPendingStarts[0].id,
          };
        }
        if (remainingProgressIds.length > 0) {
          return {
            open: true,
            phase: "progress",
            openTaskIds: remainingProgressIds,
            focusedTaskId: remainingProgressIds[0],
            preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
            completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
            tabFilter: prev.tabFilter,
            focusedTabId: remainingProgressIds[0],
          };
        }
        if (nextCompleted.length > 0) {
          return {
            open: true,
            phase: "complete",
            task: nextCompleted[0],
            completedTasks: nextCompleted,
            tabFilter: prev.tabFilter,
            focusedTabId: nextCompleted[0]._id,
          };
        }
        return { open: false };
      }

      // prev.phase === "complete"
      if (prev.task._id !== taskId) {
        return {
          ...prev,
          retainedTaskIds:
            remainingProgressIds.length > 0 ? remainingProgressIds : undefined,
          preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
          pendingStarts: nextPendingStarts.length > 0 ? nextPendingStarts : undefined,
          completedTasks: nextCompleted.length > 0 ? nextCompleted : undefined,
        };
      }
      if (nextCompleted.length > 0) {
        return {
          open: true,
          phase: "complete",
          task: nextCompleted[0],
          retainedTaskIds:
            remainingProgressIds.length > 0 ? remainingProgressIds : undefined,
          preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
          pendingStarts: nextPendingStarts.length > 0 ? nextPendingStarts : undefined,
          completedTasks: nextCompleted,
          tabFilter: prev.tabFilter,
          focusedTabId: nextCompleted[0]._id,
        };
      }
      if (remainingProgressIds.length > 0) {
        return {
          open: true,
          phase: "progress",
          openTaskIds: remainingProgressIds,
          focusedTaskId: remainingProgressIds[0],
          preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
          pendingStarts: nextPendingStarts.length > 0 ? nextPendingStarts : undefined,
          tabFilter: prev.tabFilter,
          focusedTabId: remainingProgressIds[0],
        };
      }
      if (nextPendingStarts.length > 0) {
        return {
          open: true,
          phase: "start",
          sessionId: nextPendingStarts[0].id,
          item: nextPendingStarts[0].item,
          pendingStarts: nextPendingStarts,
          tabFilter: prev.tabFilter,
          focusedTabId: nextPendingStarts[0].id,
        };
      }
      return { open: false };
    });
  }, []);

  const dismissMiniAfterAbortedStart = useCallback(
    (abortedTaskId?: string) => {
      setMiniSession((prev) => {
        if (!prev.open) return prev;
        if (prev.phase === "start") {
          if (prev.retainedTaskIds && prev.retainedTaskIds.length > 0) {
            return {
              open: true,
              phase: "progress",
              openTaskIds: prev.retainedTaskIds,
              focusedTaskId: prev.retainedTaskIds[0],
              preparingTasks: prev.preparingTasks,
            };
          }
          return { open: false };
        }
        if (
          prev.phase === "progress" &&
          abortedTaskId &&
          prev.preparingTasks?.some((p) => p._id === abortedTaskId)
        ) {
          const oldIdx = prev.openTaskIds.indexOf(abortedTaskId);
          const remainingIds = prev.openTaskIds.filter((id) => id !== abortedTaskId);
          const remainingPrep = prev.preparingTasks.filter((p) => p._id !== abortedTaskId);
          if (remainingIds.length === 0) {
            return { open: false };
          }
          const nextFocused =
            prev.focusedTaskId === abortedTaskId
              ? remainingIds[Math.min(Math.max(0, oldIdx), remainingIds.length - 1)]
              : prev.focusedTaskId;
          return {
            open: true,
            phase: "progress",
            openTaskIds: remainingIds,
            focusedTaskId: nextFocused,
            preparingTasks: remainingPrep.length > 0 ? remainingPrep : undefined,
          };
        }
        return prev;
      });
    },
    []
  );

  const enqueueIncomingUrlImpl = useCallback(
    async (params: EnqueueUrlParams, options?: EnqueueUrlOptions) => {
      const currentSettings = settingsRef.current;
      const excludedReason = checkExclusionMatch(params.url, params.referer);
      if (excludedReason) {
        dismissMiniAfterAbortedStart(options?.taskId);
        if (!options?.silentToast) showToast(excludedReason);
        return;
      }

      const startImmediately = options?.startImmediately ?? true;
      const isMagnet = /^magnet:\?/i.test(params.url);
      const isTorrent = Boolean(params.isTorrent || isTorrentOrMagnetInput(params.url));
      const magnetMeta = isMagnet ? parseMagnetUri(params.url) : null;

      const readableFromUrl = extractReadableUrlFilename(params.url);
      let derivedName =
        (params.fileName && !isHashOrGenericFilename(params.fileName) ? params.fileName : "") ||
        magnetMeta?.name ||
        (!isHashOrGenericFilename(readableFromUrl) ? readableFromUrl : "") ||
        params.fileName ||
        readableFromUrl ||
        `download_${Date.now()}.bin`;

      let totalBytes =
        params.totalBytes && params.totalBytes > 0
          ? params.totalBytes
          : 0;
      let resolvedMime = params.mimeType;
      let resolvedAcceptRanges = params.acceptRanges;

      const looksManifestUrl =
        Boolean(params.isHls || params.formatId) || /\.(m3u8|mpd)(?:[?#]|$)/i.test(params.url);
      if (
        !isTorrent &&
        !looksManifestUrl &&
        /^https?:\/\//i.test(params.url) &&
        (isHashOrGenericFilename(derivedName) || totalBytes <= 0)
      ) {
        try {
          const probed = await probeRemoteUrl(
            params.url,
            params.referer,
            params.cookiesJson,
            params.headersJson
          );
          if (probed.ok) {
            if (probed.fileName && !isHashOrGenericFilename(probed.fileName)) {
              derivedName = probed.fileName;
            }
            if (probed.totalBytes > 0 && totalBytes <= 0) {
              totalBytes = probed.totalBytes;
            }
            if (probed.contentType && !resolvedMime) {
              resolvedMime = probed.contentType;
            }
            if (probed.acceptRanges !== undefined) {
              resolvedAcceptRanges = probed.acceptRanges;
            }
          }
        } catch {
          // fall back cleanly
        }
      }

      const conns = Math.max(1, Math.min(32, params.connections ?? currentSettings.maxConnections));
      const isHls = Boolean(
        !isTorrent &&
          (params.isHls ||
            /\.m3u8(?:[?#]|$)/i.test(params.url) ||
            Boolean(resolvedMime?.toLowerCase().includes("mpegurl")))
      );
      const isProtected = /(?:youtube\.com|youtu\.be|googlevideo\.com|tiktok\.com|tiktokcdn|tiktokv|facebook\.com|fb\.watch|fbcdn\.net)/i.test(
        params.url
      );
      const resolvedConvertToMp4 = Boolean(
        params.convertToMp4 ?? (isHls && currentSettings.autoConvertMp4)
      );
      if (isHls && !isProtected && /\.m3u8$/i.test(derivedName)) {
        const targetExt = params.isAudioOnly ? ".m4a" : resolvedConvertToMp4 ? ".mp4" : ".ts";
        derivedName = derivedName.replace(/\.m3u8$/i, targetExt);
      }
      if (isHls && !isProtected && resolvedAcceptRanges === undefined) {
        resolvedAcceptRanges = true;
      }
      const taskId = options?.taskId || `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const sep = currentSettings.downloadDir.includes("\\") ? "\\" : "/";
      const category = isTorrent
        ? "Torrent"
        : classifyFileCategory(derivedName, resolvedMime);
      const organizeByCategory = currentSettings.organizeByCategory ?? true;

      const existingTasks = await realmDb.objects<DownloadTask>("DownloadTask");

      let finalFileName = isTorrent
        ? sanitizeTorrentFolderName(derivedName)
        : derivedName;
      let targetSavePath = buildTaskSavePath(
        currentSettings.downloadDir,
        category,
        finalFileName,
        organizeByCategory
      );

      const diskCheck = await window.fluxRealm
        ?.checkFileExists?.(targetSavePath)
        .catch(() => null);
      const existingTaskConflict = existingTasks.find(
        (t) => t.savePath.toLowerCase() === targetSavePath.toLowerCase()
      );
      const hasConflict = Boolean(
        diskCheck?.exists ||
          existingTaskConflict ||
          reservedSavePathsRef.current.has(targetSavePath.toLowerCase())
      );

      if (hasConflict) {
        let suggestedFileName = diskCheck?.suggestedFileName || finalFileName;
        let suggestedSavePath = diskCheck?.suggestedPath || targetSavePath;
        const nameMatchesConflict = (candPath: string) => {
          const normalizedPath = candPath.toLowerCase();
          return (
            existingTasks.some((t) => t.savePath.toLowerCase() === normalizedPath) ||
            reservedSavePathsRef.current.has(normalizedPath)
          );
        };

        if (
          suggestedSavePath.toLowerCase() === targetSavePath.toLowerCase() ||
          nameMatchesConflict(suggestedSavePath)
        ) {
          for (let i = 1; i < 1000; i++) {
            const candName = isTorrent
              ? `${sanitizeTorrentFolderName(derivedName)} (${i})`
              : buildIndexedFileName(derivedName, i);
            const candPath = buildTaskSavePath(
              currentSettings.downloadDir,
              category,
              candName,
              organizeByCategory
            );
            if (nameMatchesConflict(candPath)) continue;
            const candDisk = await window.fluxRealm
              ?.checkFileExists?.(candPath)
              .catch(() => null);
            if (!candDisk?.exists && !nameMatchesConflict(candPath)) {
              suggestedFileName = candName;
              suggestedSavePath = candPath;
              break;
            }
          }
        }

        if (!options?.conflictResolution) {
          if (options?.autoRenameOnConflict) {
            finalFileName = suggestedFileName;
            targetSavePath = suggestedSavePath;
          } else {
            queueDuplicatePrompt({
              params: {
                ...params,
                fileName: derivedName,
                totalBytes,
                mimeType: resolvedMime,
                acceptRanges: resolvedAcceptRanges,
                isTorrent,
                torrentInfoHash: params.torrentInfoHash || magnetMeta?.infoHash,
                torrentTrackersJson:
                  params.torrentTrackersJson ||
                  (magnetMeta ? JSON.stringify(magnetMeta.trackers) : undefined),
              },
              options,
              fileName: derivedName,
              savePath: targetSavePath,
              existingSizeBytes:
                diskCheck?.sizeBytes || existingTaskConflict?.totalBytes || 0,
              suggestedFileName,
              suggestedSavePath,
              isTorrent,
            });
            dismissMiniAfterAbortedStart(taskId);
            window.fluxRealm?.presentWindow?.().catch(() => {});
            return;
          }
        } else if (options.conflictResolution === "rename") {
          finalFileName = suggestedFileName;
          targetSavePath = suggestedSavePath;
        }
      }

      while (reservedSavePathsRef.current.has(targetSavePath.toLowerCase())) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      reservedSavePathsRef.current.add(targetSavePath.toLowerCase());

      const activeCount = countActiveDownloads(existingTasks, startingIdsRef.current);
      const maxConc = Math.max(1, currentSettings.maxConcurrentDownloads ?? 2);
      const canStartNow = startImmediately && activeCount < maxConc;

      const newTask: DownloadTask = {
        _id: taskId,
        fileName: finalFileName,
        url: params.url,
        category,
        status: startImmediately ? "queued" : "paused",
        totalBytes,
        downloadedBytes: 0,
        speedBps: 0,
        etaSeconds: 0,
        connections: conns,
        bandwidthLimitKbps: params.bandwidthLimitKbps ?? 0,
        lastTryAt: Date.now(),
        createdAt: Date.now(),
        savePath: targetSavePath,
        tempPath: `${currentSettings.tempDir}${currentSettings.tempDir.includes("\\") ? "\\" : "/"}${taskId}`,
        referer: params.referer,
        cookiesJson: params.cookiesJson,
        headersJson: params.headersJson,
        segmentsJson: JSON.stringify(buildInitialSegments(totalBytes, conns, 0)),
        isHls,
        hlsAudioUrl: params.hlsAudioUrl,
        convertToMp4: resolvedConvertToMp4,
        mode: "real",
        acceptRanges: resolvedAcceptRanges,
        isTorrent,
        torrentInfoHash: params.torrentInfoHash || magnetMeta?.infoHash,
        torrentTrackersJson:
          params.torrentTrackersJson ||
          (magnetMeta ? JSON.stringify(magnetMeta.trackers) : undefined),
        torrentFilesJson: params.torrentFilesJson,
        torrentSelectedFilesJson: params.torrentSelectedFilesJson,
        torrentBase64: params.torrentBase64,
        startedBySchedule: params.startedBySchedule,
        formatId: params.formatId,
        isAudioOnly: params.isAudioOnly,
        subtitleUrls: params.subtitleUrls,
        streamType: params.streamType,
        quality: params.quality,
        userAgent: params.userAgent,
        origin: params.origin,
        expectedSha256: params.expectedSha256,
        allowOverwrite: options?.conflictResolution === "overwrite",
      };

      if (canStartNow) {
        startingIdsRef.current.add(newTask._id);
      }

      try {
        await realmDb.upsert("DownloadTask", newTask);
      } finally {
        reservedSavePathsRef.current.delete(targetSavePath.toLowerCase());
      }

      if (canStartNow) {
        try {
          if (currentSettings.showProgressPopup !== false) {
            openMiniMonitorForTask(newTask);
          } else {
            dismissMiniAfterAbortedStart(taskId);
          }
          await startOrResumeDownloadTask(
            newTask,
            () => settingsRef.current,
            () => showToast(UI_COPY[settingsRef.current.language].ntlmWarning)
          );
        } finally {
          startingIdsRef.current.delete(newTask._id);
        }
      } else if (!startImmediately) {
        dismissMiniAfterAbortedStart(taskId);
        if (!options?.silentToast) {
          showToast(
            currentSettings.language === "ar"
              ? "تمت إضافة المهمة للتنزيل لاحقاً"
              : "Added for later download"
          );
        }
      } else {
        if (currentSettings.showProgressPopup === false) {
          dismissMiniAfterAbortedStart(taskId);
        } else if (options?.taskId) {
          openMiniMonitorForTask(newTask);
        }
        if (!options?.silentToast) {
          showToast(
            currentSettings.language === "ar"
              ? `أُضيفت إلى طابور الانتظار (الحد المتزامن: ${maxConc})`
              : `Added to queue (concurrent limit: ${maxConc})`
          );
        }
      }
    },
    [checkExclusionMatch, dismissMiniAfterAbortedStart, openMiniMonitorForTask, queueDuplicatePrompt, showToast]
  );

  const enqueueIncomingUrl = useCallback(
    (params: EnqueueUrlParams, options?: EnqueueUrlOptions) => {
      const next = enqueueMutexRef.current.then(() => enqueueIncomingUrlImpl(params, options));
      enqueueMutexRef.current = next.then(() => undefined, () => undefined);
      return next;
    },
    [enqueueIncomingUrlImpl]
  );

  const enqueueBatchItems = useCallback(
    async (items: EnqueueUrlParams[]) => {
      if (items.length === 0) return;
      let addedCount = 0;
      let blockedCount = 0;
      for (const item of items) {
        if (isBlockedAdultUrl(item.url, item.referer)) {
          blockedCount += 1;
          continue;
        }
        await enqueueIncomingUrl(item, {
          startImmediately: true,
          silentToast: true,
          autoRenameOnConflict: true,
        });
        addedCount += 1;
      }
      const lang = settingsRef.current.language;
      if (addedCount === 0 && blockedCount > 0) {
        showToast(getBlockedAdultErrorMessage(lang));
        return;
      }
      showToast(
        lang === "ar"
          ? `تمت إضافة ${addedCount} مهمة إلى قائمة التنزيل والانتظار`
          : `Enqueued ${addedCount} download(s)`
      );
    },
    [enqueueIncomingUrl, showToast]
  );

  const registerCompletedLocalDownload = useCallback(
    async (rawItem: IncomingPromptItem) => {
      const savePath = (rawItem.savePath || "").trim();
      if (!savePath) return;
      const taskId =
        rawItem.id ||
        `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const alreadyExists = tasksRef.current.some(
        (t) =>
          t._id === taskId ||
          (t.savePath && t.savePath.toLowerCase() === savePath.toLowerCase())
      );
      if (alreadyExists) return;

      const fileName =
        (rawItem.fileName || "").trim() ||
        savePath.split(/[\\/]/).pop() ||
        "download";
      const totalBytes = Math.max(0, Number(rawItem.totalBytes || 0));
      const category =
        rawItem.category || classifyFileCategory(fileName, rawItem.mimeType);
      const now = Date.now();

      const completedTask: DownloadTask = {
        _id: taskId,
        fileName,
        url: rawItem.url,
        category,
        status: "complete",
        totalBytes,
        downloadedBytes: totalBytes,
        speedBps: 0,
        etaSeconds: 0,
        connections: 1,
        bandwidthLimitKbps: 0,
        lastTryAt: now,
        createdAt: now,
        savePath,
        tempPath: "",
        referer: rawItem.referer || undefined,
        mimeType: rawItem.mimeType || undefined,
        isHls: false,
        convertToMp4: false,
        mode: "real",
        segmentsJson: "[]",
      };

      prevStatusesRef.current.set(taskId, "complete");
      await realmDb.upsert("DownloadTask", completedTask);

      playDownloadCompleteSound();
      const curSettings = settingsRef.current;
      if (curSettings.showCompletePopup !== false) {
        openMiniMonitorForTask(completedTask);
      } else {
        window.fluxRealm
          ?.notifyNative?.({
            title:
              curSettings.language === "ar"
                ? "اكتمل التنزيل"
                : "Download Complete",
            body: completedTask.fileName,
          })
          .catch(() => {});
      }
    },
    [openMiniMonitorForTask]
  );

  const routeIncomingExternalLink = useCallback(
    (rawItem: IncomingPromptItem) => {
      if (rawItem.alreadyCompleted && rawItem.savePath) {
        void registerCompletedLocalDownload(rawItem);
        return;
      }

      const excludedReason = checkExclusionMatch(rawItem.url, rawItem.referer);
      if (excludedReason) {
        showToast(excludedReason);
        return;
      }

      const isMagnet = /^magnet:\?/i.test(rawItem.url);
      const isTorrent = Boolean(rawItem.isTorrent || isTorrentOrMagnetInput(rawItem.url));
      const magnetMeta = isMagnet ? parseMagnetUri(rawItem.url) : null;
      const urlReadable = extractReadableUrlFilename(rawItem.url);
      const preferredFileName =
        rawItem.fileName && !isHashOrGenericFilename(rawItem.fileName)
          ? rawItem.fileName
          : !isHashOrGenericFilename(urlReadable)
          ? urlReadable
          : rawItem.fileName;

      const enriched: IncomingPromptItem = {
        ...rawItem,
        isTorrent,
        fileName: preferredFileName || magnetMeta?.name,
        torrentInfoHash: rawItem.torrentInfoHash || magnetMeta?.infoHash,
        torrentTrackersJson:
          rawItem.torrentTrackersJson ||
          (magnetMeta ? JSON.stringify(magnetMeta.trackers) : undefined),
      };

      if (settingsRef.current.showStartPopup !== false) {
        const cur = miniSessionRef.current;
        const retainedTaskIds =
          cur.open && cur.phase === "progress"
            ? cur.openTaskIds
            : cur.open && (cur.phase === "start" || cur.phase === "complete")
            ? cur.retainedTaskIds
            : undefined;
        const retainedPreparing =
          cur.open && "preparingTasks" in cur ? cur.preparingTasks : undefined;
        const sessionId = `start-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const prevPendingStarts: PendingStartEntry[] =
          cur.open && cur.pendingStarts
            ? cur.pendingStarts
            : cur.open && cur.phase === "start"
            ? [{ id: cur.sessionId, item: cur.item }]
            : [];
        const nextPendingStarts: PendingStartEntry[] = [
          { id: sessionId, item: enriched },
          ...prevPendingStarts.filter((e) => e.id !== sessionId),
        ];
        const prevCompleted =
          cur.open && cur.completedTasks
            ? cur.completedTasks
            : cur.open && cur.phase === "complete"
            ? [cur.task]
            : undefined;
        setMiniSession({
          open: true,
          phase: "start",
          sessionId,
          item: enriched,
          retainedTaskIds,
          preparingTasks: retainedPreparing,
          pendingStarts: nextPendingStarts,
          completedTasks: prevCompleted,
          focusedTabId: sessionId,
          tabFilter: "all",
        });
      } else {
        void enqueueIncomingUrl(enriched, { startImmediately: true });
      }
    },
    [checkExclusionMatch, enqueueIncomingUrl, registerCompletedLocalDownload, showToast]
  );

  // Derive single authoritative snapshot for Desktop Tauri popup-mini
  const miniSnapshot = useMemo(
    () => buildMiniWindowSnapshot(miniSession, tasks),
    [miniSession, tasks]
  );
  const miniSnapshotRef = useRef(miniSnapshot);
  miniSnapshotRef.current = miniSnapshot;

  // Drop preparing placeholders once live tasks enter Realm; prune vanished/completed tabs
  useEffect(() => {
    if (!miniSession.open) return;
    if (miniSession.phase !== "progress") return;

    const knownById = new Map<string, DownloadTask>();
    for (const t of tasks) knownById.set(t._id, t);

    const prevPrep = miniSession.preparingTasks ?? [];
    const nextPrep = prevPrep.filter((p) => !knownById.has(p._id));
    const prepIds = new Set(nextPrep.map((p) => p._id));

    const nextOpenIds = miniSession.openTaskIds.filter((id) => {
      const t = knownById.get(id);
      if (t) return t.status !== "complete";
      return prepIds.has(id);
    });

    if (nextOpenIds.length === 0) {
      if (miniSession.pendingStarts && miniSession.pendingStarts.length > 0) {
        const firstStart = miniSession.pendingStarts[0];
        setMiniSession({
          open: true,
          phase: "start",
          sessionId: firstStart.id,
          item: firstStart.item,
          pendingStarts: miniSession.pendingStarts,
          completedTasks: miniSession.completedTasks,
          tabFilter: miniSession.tabFilter,
          focusedTabId: firstStart.id,
        });
        return;
      }
      if (miniSession.completedTasks && miniSession.completedTasks.length > 0) {
        const firstDone = miniSession.completedTasks[0];
        setMiniSession({
          open: true,
          phase: "complete",
          task: firstDone,
          completedTasks: miniSession.completedTasks,
          tabFilter: miniSession.tabFilter,
          focusedTabId: firstDone._id,
        });
        return;
      }
      setMiniSession({ open: false });
      return;
    }

    const nextFocused = nextOpenIds.includes(miniSession.focusedTaskId)
      ? miniSession.focusedTaskId
      : nextOpenIds[0];

    const idsChanged =
      nextOpenIds.length !== miniSession.openTaskIds.length ||
      nextOpenIds.some((id, idx) => id !== miniSession.openTaskIds[idx]);
    const prepChanged = nextPrep.length !== prevPrep.length;

    if (idsChanged || prepChanged || nextFocused !== miniSession.focusedTaskId) {
      setMiniSession((prev) =>
        prev.open && prev.phase === "progress"
          ? {
              ...prev,
              openTaskIds: nextOpenIds,
              focusedTaskId: nextFocused,
              preparingTasks: nextPrep.length > 0 ? nextPrep : undefined,
            }
          : prev
      );
    }
  }, [miniSession, tasks]);

  // Sync MiniWindow snapshot cleanly to Tauri standalone popup-mini window
  const lastSyncedMiniJsonRef = useRef<string>(JSON.stringify({ open: false }));
  useEffect(() => {
    if (!loaded || !window.fluxRealm?.setMiniWindowSnapshot) return;
    const serialized = JSON.stringify(miniSnapshot);
    if (serialized === lastSyncedMiniJsonRef.current) return;
    lastSyncedMiniJsonRef.current = serialized;
    window.fluxRealm
      .setMiniWindowSnapshot(miniSnapshot)
      .catch(() => {});
  }, [loaded, miniSnapshot]);

  // Connect to Local WebSocket Bridge (/ws/download in Web preview or Native IPC in Tauri/Desktop)
  useEffect(() => {
    const isDesktopRuntime =
      Boolean(window.fluxRealm?.isElectron) || window.location.protocol === "file:";
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws/download`;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let bridgePollTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      if (isDesktopRuntime) {
        const pollStatus = () => {
          if (disposed || !window.fluxRealm?.getBridgeStatus) return;
          window.fluxRealm
            .getBridgeStatus()
            .then((st) => {
              if (!disposed) {
                setWsConnected(Boolean(st?.localPort10007Active));
                setLocalPort10007Active(Boolean(st?.localPort10007Active));
                setExtensionConnected(Boolean(st?.extensionConnected));
                if (typeof st?.bridgePort === "number" && st.bridgePort > 0) {
                  setBridgePort(st.bridgePort);
                }
              }
            })
            .catch(() => {});
        };
        pollStatus();
        bridgePollTimer = window.setInterval(pollStatus, 3000);
        return;
      }
      socket = new WebSocket(wsUrl);

      socket.onopen = () => setWsConnected(true);
      socket.onclose = () => {
        setWsConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
      socket.onmessage = (ev) => {
        try {
          const msg: unknown = JSON.parse(ev.data);
          if (!isRecord(msg)) return;
          if (msg.type === "bridge-status") {
            setLocalPort10007Active(Boolean(msg.localPort10007Active));
            if (typeof msg.bridgePort === "number" && msg.bridgePort > 0) {
              setBridgePort(msg.bridgePort);
            }
          } else if (msg.type === "incoming-download" && isRecord(msg.payload) && typeof msg.payload.url === "string") {
            if (interceptionPausedRef.current) return;
            const parsed = parseIncomingDownloadPayload(msg.payload);
            if (parsed) routeIncomingExternalLink(parsed);
          }
        } catch {
          // ignore malformed frame
        }
      };
    };

    connect();

    let unsubIncomingTask: (() => void) | undefined;
    if (window.fluxRealm?.onIncomingWebSocketTask) {
      unsubIncomingTask = window.fluxRealm.onIncomingWebSocketTask((payload: unknown) => {
        if (interceptionPausedRef.current) return;
        const parsed = isRecord(payload) ? parseIncomingDownloadPayload(payload) : null;
        if (parsed) routeIncomingExternalLink(parsed);
      });
    }

    if (window.fluxRealm?.consumePendingIncomingTasks) {
      window.fluxRealm.consumePendingIncomingTasks().then((pendingList) => {
        if (disposed || !Array.isArray(pendingList) || interceptionPausedRef.current) return;
        for (const payload of pendingList) {
          const parsed = isRecord(payload) ? parseIncomingDownloadPayload(payload) : null;
          if (parsed) routeIncomingExternalLink(parsed);
        }
      }).catch(() => {});
    }

    const unsubBridgeStatus = window.fluxRealm?.onBridgeStatus?.((st) => {
      setWsConnected(Boolean(st?.localPort10007Active));
      setLocalPort10007Active(Boolean(st?.localPort10007Active));
      setExtensionConnected(Boolean(st?.extensionConnected));
      if (typeof st?.bridgePort === "number" && st.bridgePort > 0) {
        setBridgePort(st.bridgePort);
      }
    });

    const unsubTrayPause = window.fluxRealm?.onTrayPauseAll?.(() => {
      void handlePauseAll().catch(() => {});
    });

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (bridgePollTimer !== null) window.clearInterval(bridgePollTimer);
      if (socket) socket.close();
      unsubIncomingTask?.();
      unsubBridgeStatus?.();
      unsubTrayPause?.();
    };
  }, [routeIncomingExternalLink, handlePauseAll]);

  // Mark extension onboarding complete automatically once paired with any browser
  useEffect(() => {
    if (!loaded || !extensionConnected) return;
    if (settingsRef.current.extensionOnboardingDone) return;
    const nextSettings = { ...settingsRef.current, extensionOnboardingDone: true };
    setSettings(nextSettings);
    void realmDb.upsert("AppSettings", nextSettings).catch(() => {});
  }, [loaded, extensionConnected]);

  // First-run Browser Extension Setup prompt (only after main window is visible, never silently on startup)
  const refreshDetectedBrowsers = useCallback(async () => {
    if (!window.fluxRealm?.detectBrowsers) return;
    try {
      const res = await window.fluxRealm.detectBrowsers();
      if (res) {
        setDetectedExtensionDir(res.extensionDir || "");
        setDetectedBrowsers(Array.isArray(res.browsers) ? res.browsers : []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!loaded || !window.fluxRealm?.isElectron) return;
    if (extensionOnboardingCheckedRef.current || settingsRef.current.extensionOnboardingDone) {
      return;
    }

    let cancelled = false;
    let delayTimer: number | null = null;
    let unsubPresented: (() => void) | undefined;

    const triggerCheck = () => {
      if (cancelled || extensionOnboardingCheckedRef.current) return;
      extensionOnboardingCheckedRef.current = true;
      delayTimer = window.setTimeout(async () => {
        if (cancelled || settingsRef.current.extensionOnboardingDone) return;
        const [bridgeSt, browserInfo] = await Promise.all([
          window.fluxRealm?.getBridgeStatus?.().catch(() => null),
          window.fluxRealm?.detectBrowsers?.().catch(() => null),
        ]);
        if (cancelled || settingsRef.current.extensionOnboardingDone) return;

        const connectedNow = Boolean(bridgeSt?.extensionConnected || bridgeSt?.extensionEverConnected);
        const browsers = Array.isArray(browserInfo?.browsers) ? browserInfo.browsers : [];
        const installedInBrowser = browsers.some((b) => b.extensionInstalled);

        if (connectedNow || installedInBrowser) {
          const next = { ...settingsRef.current, extensionOnboardingDone: true };
          setSettings(next);
          void realmDb.upsert("AppSettings", next).catch(() => {});
          return;
        }

        setDetectedExtensionDir(browserInfo?.extensionDir || "");
        setDetectedBrowsers(browsers);
        setExtensionInstallModalOpen(true);
      }, 1800);
    };

    const initCheck = async () => {
      const startedBg = await window.fluxRealm?.wasStartedInBackground?.().catch(() => false);
      if (cancelled) return;
      if (!startedBg) {
        triggerCheck();
      } else if (window.fluxRealm?.onWindowPresented) {
        unsubPresented = window.fluxRealm.onWindowPresented(() => {
          triggerCheck();
        });
      }
    };

    void initCheck();

    return () => {
      cancelled = true;
      if (delayTimer !== null) window.clearTimeout(delayTimer);
      unsubPresented?.();
    };
  }, [loaded]);

  // Post-update notice: remind users who have the browser extension installed to reload it or restart their browser
  useEffect(() => {
    if (!loaded || !window.fluxRealm?.isElectron) return;
    if (versionUpgradeCheckedRef.current) return;

    let cancelled = false;
    let delayTimer: number | null = null;
    let unsubPresented: (() => void) | undefined;

    const triggerUpgradeCheck = () => {
      if (cancelled || versionUpgradeCheckedRef.current) return;
      versionUpgradeCheckedRef.current = true;
      delayTimer = window.setTimeout(async () => {
        if (cancelled) return;
        const rawRunning = await getRunningAppVersion().catch(() => "");
        if (cancelled || !rawRunning) return;
        const cleanRunning = rawRunning.trim().replace(/^v/i, "");
        const cleanPrev = (settingsRef.current.lastKnownAppVersion || "")
          .trim()
          .replace(/^v/i, "");
        if (!cleanRunning || cleanPrev === cleanRunning) return;

        const nextSettings = {
          ...settingsRef.current,
          lastKnownAppVersion: cleanRunning,
        };
        setSettings(nextSettings);
        void realmDb.upsert("AppSettings", nextSettings).catch(() => {});

        const [bridgeSt, browserInfo] = await Promise.all([
          window.fluxRealm?.getBridgeStatus?.().catch(() => null),
          window.fluxRealm?.detectBrowsers?.().catch(() => null),
        ]);
        if (cancelled) return;

        const browsers = Array.isArray(browserInfo?.browsers) ? browserInfo.browsers : [];
        const installedBrowsers = browsers.filter((b) => b.extensionInstalled);
        const hasExt =
          installedBrowsers.length > 0 ||
          Boolean(bridgeSt?.extensionConnected || bridgeSt?.extensionEverConnected) ||
          Boolean(nextSettings.extensionOnboardingDone);

        if (hasExt) {
          setPostUpdateExtensionNotice({
            version: cleanRunning,
            browsers: installedBrowsers,
          });
        }
      }, 950);
    };

    const initUpgradeCheck = async () => {
      const startedBg = await window.fluxRealm?.wasStartedInBackground?.().catch(() => false);
      if (cancelled) return;
      if (!startedBg) {
        triggerUpgradeCheck();
      } else if (window.fluxRealm?.onWindowPresented) {
        unsubPresented = window.fluxRealm.onWindowPresented(() => {
          triggerUpgradeCheck();
        });
      }
    };

    void initUpgradeCheck();

    return () => {
      cancelled = true;
      if (delayTimer !== null) window.clearTimeout(delayTimer);
      unsubPresented?.();
    };
  }, [loaded]);

  // Sync proxy, exclusions & interception state through the desktop bridge
  useEffect(() => {
    if (!loaded || !window.fluxRealm?.isElectron) return;
    window.fluxRealm.applyProxy?.(settings).catch(() => {});
    window.fluxRealm
      .updateNativeDownloadParams?.({
        globalBandwidthLimitKbps: settings.globalBandwidthLimitKbps,
      })
      .catch(() => {});
    window.fluxRealm
      .syncBridgeState?.({
        interceptionPaused,
        excludedDomains: exclusions
          .filter((r) => r.enabled && r.ruleType === "domain")
          .map((r) => r.pattern),
        excludedExtensions: exclusions
          .filter((r) => r.enabled && r.ruleType === "extension")
          .map((r) => r.pattern),
        autoCaptureTorrentLinks: settings.autoCaptureTorrentLinks ?? true,
        videoButtonStyle: settings.videoButtonStyle === "tab" ? "tab" : "watermark",
        watermarkCorner: settings.watermarkCorner === "right" ? "right" : "left",
        videoTabTheme:
          settings.videoTabTheme === "light" || settings.videoTabTheme === "dark"
            ? settings.videoTabTheme
            : "auto",
        videoOverlayShape:
          settings.videoOverlayShape === "rounded-square" ? "rounded-square" : "circle",
        desktopTheme: settings.theme === "dark" ? "dark" : "light",
        downloadPath: settings.downloadDir,
        organizeByCategory: settings.organizeByCategory ?? true,
      })
      .catch(() => {});
  }, [loaded, settings, exclusions, interceptionPaused]);

  // Queue promotion, completion dialog trigger & post-download actions
  useEffect(() => {
    if (!loaded) return;

    if (!initializedStatusesRef.current) {
      const initMap = new Map<string, DownloadStatus>();
      for (const t of tasks) {
        initMap.set(t._id, t.status);
      }
      prevStatusesRef.current = initMap;
      initializedStatusesRef.current = true;
    } else {
      const justCompleted: DownloadTask[] = [];
      const nextMap = new Map<string, DownloadStatus>();

      for (const t of tasks) {
        const prev = prevStatusesRef.current.get(t._id);
        if ((prev === "downloading" || prev === "merging") && t.status === "complete") {
          justCompleted.push(t);
        }
        nextMap.set(t._id, t.status);
      }
      prevStatusesRef.current = nextMap;

      if (justCompleted.length > 0) {
        const latestDone = justCompleted[0];
        const curSettings = settingsRef.current;

        playDownloadCompleteSound();

        const doneIds = new Set(justCompleted.map((t) => t._id));
        if (curSettings.showCompletePopup !== false) {
          setMiniSession((prev) => {
            const prevProgressIds =
              prev.open && prev.phase === "progress"
                ? prev.openTaskIds
                : prev.open && (prev.phase === "start" || prev.phase === "complete")
                ? prev.retainedTaskIds ?? []
                : [];
            const remainingIds = prevProgressIds.filter((id) => !doneIds.has(id));
            const prevCompleted =
              prev.open && prev.completedTasks
                ? prev.completedTasks
                : prev.open && prev.phase === "complete"
                ? [prev.task]
                : [];
            const nextCompleted = [
              ...prevCompleted.filter((t) => !doneIds.has(t._id)),
              ...justCompleted,
            ];
            return {
              open: true,
              phase: "complete",
              task: latestDone,
              retainedTaskIds: remainingIds.length > 0 ? remainingIds : undefined,
              preparingTasks: prev.open ? prev.preparingTasks : undefined,
              pendingStarts: prev.open ? prev.pendingStarts : undefined,
              completedTasks: nextCompleted,
              focusedTabId: latestDone._id,
              tabFilter: "all",
            };
          });
        } else {
          setMiniSession((prev) => {
            if (prev.open && prev.phase === "progress") {
              const remainingIds = prev.openTaskIds.filter((id) => !doneIds.has(id));
              if (remainingIds.length === 0) {
                if (prev.pendingStarts && prev.pendingStarts.length > 0) {
                  return {
                    open: true,
                    phase: "start",
                    sessionId: prev.pendingStarts[0].id,
                    item: prev.pendingStarts[0].item,
                    pendingStarts: prev.pendingStarts,
                    completedTasks: prev.completedTasks,
                    focusedTabId: prev.pendingStarts[0].id,
                  };
                }
                return { open: false };
              }
              const nextFocused = doneIds.has(prev.focusedTaskId)
                ? remainingIds[0]
                : prev.focusedTaskId;
              return {
                ...prev,
                openTaskIds: remainingIds,
                focusedTaskId: nextFocused,
                focusedTabId: doneIds.has(prev.focusedTabId || "")
                  ? nextFocused
                  : prev.focusedTabId,
              };
            }
            return prev;
          });
          window.fluxRealm?.notifyNative?.({
            title: curSettings.language === "ar" ? "اكتمل التنزيل" : "Download Complete",
            body: latestDone.fileName,
          }).catch(() => {});
        }

        const anyRemainingActiveOrQueued = tasks.some(
          (t) =>
            t.status === "downloading" ||
            t.status === "merging" ||
            t.status === "queued"
        );
        const activeScheduleJob = schedulesRef.current.find((job) =>
          isScheduleJobActiveNow(job, new Date())
        );
        const postAction =
          (latestDone.startedBySchedule && activeScheduleJob?.postDownloadAction) ||
          curSettings.postDownloadAction ||
          "none";

        if (!anyRemainingActiveOrQueued && postAction !== "none") {
          if (postAction === "openFolder") {
            window.fluxRealm?.openContainingFolder?.(latestDone.savePath).catch(() => {});
            showToast(
              curSettings.language === "ar"
                ? "تم فتح مجلد التنزيلات بعد اكتمال جميع المهام"
                : "Opened downloads folder after all tasks completed"
            );
          } else if (postAction === "sleep" || postAction === "shutdown") {
            window.fluxRealm?.runPostDownloadAction?.(postAction).catch(() => {});
            showToast(
              curSettings.language === "ar"
                ? postAction === "sleep"
                  ? "اكتملت جميع التنزيلات — جارٍ تفعيل وضع السكون..."
                  : "اكتملت جميع التنزيلات — جارٍ إيقاف تشغيل الجهاز..."
                : postAction === "sleep"
                ? "All downloads finished — entering sleep mode..."
                : "All downloads finished — shutting down..."
            );
          }
        }
      }
    }

    // Auto-promote queued tasks when active slots free up
    const maxConc = Math.max(1, settingsRef.current.maxConcurrentDownloads ?? 2);
    const activeCount = countActiveDownloads(tasks, startingIdsRef.current);

    if (activeCount < maxConc && !promotingQueueRef.current && !pausingAllRef.current) {
      const queuedCandidates = tasks
        .filter((t) => t.status === "queued" && !startingIdsRef.current.has(t._id))
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, maxConc - activeCount);

      if (queuedCandidates.length > 0) {
        promotingQueueRef.current = true;
        Promise.all(
          queuedCandidates.map(async (candidate) => {
            startingIdsRef.current.add(candidate._id);
            try {
              await startOrResumeDownloadTask(
                candidate,
                () => settingsRef.current,
                () => showToast(UI_COPY[settingsRef.current.language].ntlmWarning)
              );
            } finally {
              startingIdsRef.current.delete(candidate._id);
            }
          })
        ).catch((err) => {
          console.error("Failed to promote queued downloads:", err);
        }).finally(() => {
          promotingQueueRef.current = false;
        });
      }
    }
  }, [tasks, loaded, showToast]);

  // Background Scheduler tick (checks active ScheduleJobs every 15s)
  useEffect(() => {
    if (!loaded) return;

    const evaluateSchedule = async () => {
      if (scheduleEvaluationRef.current) return;
      scheduleEvaluationRef.current = true;
      try {
      const curSettings = settingsRef.current;
      if (curSettings.schedulerEnabled === false) return;

      const jobs = schedulesRef.current;
      if (jobs.length === 0) return;

      const now = new Date();
      const activeJobs = jobs.filter((job) => isScheduleJobActiveNow(job, now));
      const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");

      if (activeJobs.length > 0) {
        const activeJob = activeJobs[0];
        const maxConc = Math.max(1, curSettings.maxConcurrentDownloads ?? 2);
        const activeCount = countActiveDownloads(allTasks, startingIdsRef.current);

        if (activeCount < maxConc) {
          const candidates = allTasks
            .filter(
              (t) =>
                (t.status === "queued" || t.status === "paused") &&
                !startingIdsRef.current.has(t._id)
            )
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(0, maxConc - activeCount);

          await Promise.all(candidates.map(async (candidate) => {
            startingIdsRef.current.add(candidate._id);
            try {
              const scheduledTask: DownloadTask = {
                ...candidate,
                startedBySchedule: true,
                bandwidthLimitKbps:
                  activeJob.bandwidthCapKbps > 0
                    ? activeJob.bandwidthCapKbps
                    : candidate.bandwidthLimitKbps,
              };
              await realmDb.upsert("DownloadTask", scheduledTask);
              await startOrResumeDownloadTask(
                scheduledTask,
                () => settingsRef.current,
                () => showToast(UI_COPY[settingsRef.current.language].ntlmWarning)
              );
            } finally {
              startingIdsRef.current.delete(candidate._id);
            }
          }));
        }
      } else {
        const toPause = allTasks.filter(
          (t) =>
            t.startedBySchedule &&
            (t.status === "downloading" || t.status === "queued")
        );
        for (const t of toPause) {
          await pauseDownloadTask(t);
        }
      }
      } finally {
        scheduleEvaluationRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      evaluateSchedule().catch(() => {});
    }, 15000);

    return () => window.clearInterval(timer);
  }, [loaded, showToast]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (stateFilter === "complete" && task.status !== "complete") return false;
      if (stateFilter === "failed" && !isTaskFailed(task)) return false;
      if (
        stateFilter === "incomplete" &&
        (task.status === "complete" || isTaskFailed(task))
      ) {
        return false;
      }
      if (categoryFilter && task.category !== categoryFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        if (!task.fileName.toLowerCase().includes(q) && !task.url.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [tasks, stateFilter, categoryFilter, searchQuery]);

  const propertiesTask = useMemo(
    () => tasks.find((t) => t._id === propertiesTaskId) || null,
    [tasks, propertiesTaskId]
  );

  const handlePauseTask = async (task: DownloadTask) => {
    await pauseDownloadTask(task);
  };

  const handleResumeTask = useCallback(async (task: DownloadTask) => {
    if (startingIdsRef.current.has(task._id)) return;
    const excludedReason = checkExclusionMatch(task.url, task.referer);
    if (excludedReason) {
      showToast(excludedReason);
      return;
    }
    if (task.status === "error_410") {
      setPropertiesTaskId(task._id);
      window.fluxRealm?.presentWindow?.().catch(() => {});
      return;
    }

    const curSettings = settingsRef.current;
    const maxConc = Math.max(1, curSettings.maxConcurrentDownloads ?? 2);
    const activeCount = countActiveDownloads(tasksRef.current, startingIdsRef.current, task._id);

    if (activeCount >= maxConc) {
      if (task.status !== "queued") {
      try {
        await realmDb.upsert("DownloadTask", {
          ...task,
          status: "queued",
          lastTryAt: Date.now(),
        });
      } catch {
        showToast(settingsRef.current.language === "ar" ? "تعذر استئناف التنزيل" : "Could not resume download");
        return;
      }
      }
      showToast(
        curSettings.language === "ar"
          ? `تمت الإضافة إلى طابور الانتظار (الحد المتزامن: ${maxConc})`
          : `Queued (concurrent limit: ${maxConc})`
      );
      return;
    }

    startingIdsRef.current.add(task._id);
    try {
      if (curSettings.showProgressPopup !== false) {
        openMiniMonitorForTask(task);
      }
      await startOrResumeDownloadTask(
        task,
        () => settingsRef.current,
        () => showToast(UI_COPY[settingsRef.current.language].ntlmWarning)
      );
    } catch {
      showToast(settingsRef.current.language === "ar" ? "تعذر استئناف التنزيل" : "Could not resume download");
    } finally {
      startingIdsRef.current.delete(task._id);
    }
  }, [checkExclusionMatch, openMiniMonitorForTask, showToast]);

  const handleResumeAll = async () => {
    const candidates = tasksRef.current
      .filter((t) => (t.status === "paused" || t.status === "queued") && !startingIdsRef.current.has(t._id))
      .sort((a, b) => a.createdAt - b.createdAt);
    if (candidates.length === 0) return;

    const maxConc = Math.max(1, settingsRef.current.maxConcurrentDownloads ?? 2);
    let activeCount = countActiveDownloads(tasksRef.current, startingIdsRef.current);

    const toStart: DownloadTask[] = [];
    for (const candidate of candidates) {
      if (activeCount < maxConc) {
        activeCount++;
        startingIdsRef.current.add(candidate._id);
        toStart.push(candidate);
      } else if (candidate.status !== "queued") {
        await realmDb.upsert("DownloadTask", {
          ...candidate,
          status: "queued",
          lastTryAt: Date.now(),
        });
      }
    }

    await Promise.all(
      toStart.map((candidate) =>
        startOrResumeDownloadTask(
          candidate,
          () => settingsRef.current,
          () => showToast(UI_COPY[settingsRef.current.language].ntlmWarning)
        ).finally(() => {
          startingIdsRef.current.delete(candidate._id);
        })
      )
    );
  };

  const handleDeleteTask = useCallback(
    async (task: DownloadTask) => {
      stopDownloadTask(task._id);
      await realmDb.remove("DownloadTask", task._id);
      setExpandedTaskId((prev) => (prev === task._id ? null : prev));
      dismissTaskFromMiniSession(task._id);
    },
    [dismissTaskFromMiniSession]
  );

  const handleConfirmDeleteTask = useCallback(async (task: DownloadTask, deleteFromDisk: boolean, silent = false) => {
    setDeleteTargetTask(null);
    const wasRunning = task.status === "downloading" || task.status === "merging";
    stopDownloadTask(task._id);
    let fileDeleted = false;
    if (deleteFromDisk) {
      if (wasRunning) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      fileDeleted = Boolean(await window.fluxRealm
        ?.deleteTaskFiles?.({
          savePath: task.savePath,
          tempPath: task.tempPath,
          isTorrent: task.isTorrent,
        })
        .catch(() => false));
    }
    await handleDeleteTask(task);
    if (!silent) {
      const language = settingsRef.current.language;
      showToast(
        language === "ar"
          ? deleteFromDisk
            ? fileDeleted ? "تم حذف المهمة والملف من الجهاز" : "تم حذف المهمة، وتعذر حذف الملف من الجهاز"
            : "تم حذف المهمة من القائمة"
          : deleteFromDisk
          ? fileDeleted ? "Deleted task and file from disk" : "Task removed, but the file could not be deleted"
          : "Removed task from list"
      );
    }
  }, [handleDeleteTask, showToast]);

  // ---- Multi-select + bulk actions (click the file-type icon of a row) ----
  const toggleTaskSelection = (id: string) =>
    setSelectedTaskIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  useEffect(() => {
    setSelectedTaskIds((prev) => {
      if (prev.length === 0) return prev;
      const alive = new Set(tasks.map((t) => t._id));
      const next = prev.filter((id) => alive.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [tasks]);

  const selectedTasks = useMemo(
    () => tasks.filter((t) => selectedTaskIds.includes(t._id)),
    [tasks, selectedTaskIds]
  );

  const handleBulkPause = async () => {
    for (const t of selectedTasks) {
      if (t.status === "downloading" || t.status === "queued") await handlePauseTask(t);
    }
  };

  const handleBulkResume = async () => {
    const targets = selectedTasks.filter(
      (t) => t.status === "paused" || t.status === "error" || t.status === "queued"
    );
    await Promise.all(targets.map((t) => handleResumeTask(t)));
  };

  const handleBulkDeleteConfirm = async (deleteFromDisk: boolean) => {
    const targets = [...selectedTasks];
    setBulkDeleteOpen(false);
    setSelectedTaskIds([]);
    for (const t of targets) {
      await handleConfirmDeleteTask(t, deleteFromDisk, true);
    }
    showToast(
      settingsRef.current.language === "ar"
        ? `تم حذف المهام (${targets.length})`
        : `Deleted ${targets.length} downloads`
    );
  };

  const handleClearCompleted = async () => {
    const doneTasks = tasks.filter((t) => t.status === "complete");
    if (doneTasks.length === 0) return;
    const doneIds = new Set(doneTasks.map((t) => t._id));
    for (const task of doneTasks) {
      stopDownloadTask(task._id);
      await realmDb.remove("DownloadTask", task._id);
      dismissTaskFromMiniSession(task._id);
    }
    setExpandedTaskId((prev) => (prev && doneIds.has(prev) ? null : prev));
    setSelectedTaskIds((prev) => prev.filter((id) => !doneIds.has(id)));
    showToast(
      settingsRef.current.language === "ar"
        ? `تم مسح ${doneTasks.length} تنزيل مكتمل`
        : `Cleared ${doneTasks.length} completed download(s)`
    );
  };

  const handleUpdateLiveParams = async (
    taskId: string,
    bandwidthKbps: number,
    connections: number,
    interfaceLimitsKbps?: Record<string, number>,
    notify = false
  ) => {
    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const task = allTasks.find((t) => t._id === taskId) || tasksRef.current.find((t) => t._id === taskId);
    if (!task) return;
    const currentSettings = settingsRef.current;
    let effectiveConns = Math.max(1, Math.min(32, connections));
    if (
      currentSettings.proxyEnabled &&
      currentSettings.proxyAuthEnabled &&
      currentSettings.proxyAuthMethod === "NTLM" &&
      effectiveConns > 16
    ) {
      effectiveConns = 12;
      showToast(UI_COPY[currentSettings.language].ntlmWarning);
    }

    const nextInterfaceLimitsJson =
      interfaceLimitsKbps !== undefined
        ? JSON.stringify(interfaceLimitsKbps)
        : task.interfaceBandwidthLimitsJson;
    const effectiveIfaceLimits = resolveEffectiveInterfaceLimits(
      nextInterfaceLimitsJson,
      currentSettings.interfaceBandwidthLimitsJson
    );

    await window.fluxRealm?.updateNativeDownloadParams?.({
      taskId,
      bandwidthLimitKbps: bandwidthKbps,
      globalBandwidthLimitKbps: currentSettings.globalBandwidthLimitKbps,
      interfaceLimitsKbps: effectiveIfaceLimits,
    }).catch(() => {});

    const latestTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const latestTask = latestTasks.find((t) => t._id === taskId) || tasksRef.current.find((t) => t._id === taskId);
    if (!latestTask) return;
    const latestInterfaceLimitsJson =
      interfaceLimitsKbps !== undefined
        ? nextInterfaceLimitsJson
        : latestTask.interfaceBandwidthLimitsJson;
    const updatedSegments =
      effectiveConns === latestTask.connections
        ? parseSegmentsSafely(latestTask.segmentsJson)
        : rebalanceSegmentsForConnections(latestTask, effectiveConns);
    try {
      await realmDb.upsert("DownloadTask", {
        ...latestTask,
        bandwidthLimitKbps: bandwidthKbps,
        interfaceBandwidthLimitsJson: latestInterfaceLimitsJson,
        connections: effectiveConns,
        segmentsJson: JSON.stringify(updatedSegments),
      });
    } catch (error) {
      showToast(
        currentSettings.language === "ar"
          ? "تعذر تحديث إعدادات التنزيل"
          : "Could not update download settings"
      );
      throw error;
    }
    const activeIfaceCapsCount = Object.values(effectiveIfaceLimits).filter((v) => v > 0).length;
    if (notify) {
      const speedLabel = bandwidthKbps > 0 ? `${bandwidthKbps} KB/s` : currentSettings.language === "ar" ? "غير محدود" : "Unlimited";
      showToast(
        currentSettings.language === "ar"
          ? activeIfaceCapsCount > 0
            ? `تم تحديث حدود السرعة (${speedLabel} · ${activeIfaceCapsCount} شبكة) وعدد الاتصالات (${effectiveConns})`
            : `تم تحديث حد السرعة (${speedLabel}) وعدد الاتصالات (${effectiveConns})`
          : activeIfaceCapsCount > 0
          ? `Updated limits (${speedLabel} · ${activeIfaceCapsCount} networks) & ${effectiveConns} connections`
          : `Updated speed limit (${speedLabel}) & ${effectiveConns} connections`
      );
    }
  };

  const handleUpdateTorrentFiles = useCallback(async (
    task: DownloadTask,
    selectedIndexes: number[],
    fetchedFiles?: TorrentFileEntry[],
    torrentBase64?: string
  ) => {
    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    let latest = allTasks.find((t) => t._id === task._id) || task;

    let filesList: TorrentFileEntry[] = fetchedFiles && fetchedFiles.length > 0 ? fetchedFiles : [];
    if (filesList.length === 0 && latest.torrentFilesJson) {
      try {
        const parsed = JSON.parse(latest.torrentFilesJson);
        if (Array.isArray(parsed)) filesList = parsed;
      } catch {
        filesList = [];
      }
    }

    const cleanSelected = Array.from(
      new Set(selectedIndexes.filter((n) => typeof n === "number" && n > 0))
    ).sort((a, b) => a - b);
    if (cleanSelected.length === 0) return;

    const allCount = filesList.length;
    const isPartial = allCount > 0 && cleanSelected.length < allCount;
    const selectedBytes =
      allCount > 0
        ? filesList
            .filter((f, idx) => cleanSelected.includes(f.index ?? idx + 1))
            .reduce((sum, f) => sum + (f.length || 0), 0)
        : latest.totalBytes;

    const wasActive =
      latest.status === "downloading" ||
      latest.status === "merging" ||
      latest.status === "queued";

    if (wasActive) {
      await pauseDownloadTask(latest);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const pausedTasks = await realmDb.objects<DownloadTask>("DownloadTask");
      const refreshedTask = pausedTasks.find((t) => t._id === task._id);
      if (!refreshedTask) return;
      latest = refreshedTask;
    }

    const updatedTask: DownloadTask = {
      ...latest,
      torrentFilesJson:
        filesList.length > 0 ? JSON.stringify(filesList) : latest.torrentFilesJson,
      torrentBase64: torrentBase64 || latest.torrentBase64,
      torrentSelectedFilesJson: isPartial ? JSON.stringify(cleanSelected) : undefined,
      totalBytes: selectedBytes > 0 ? selectedBytes : latest.totalBytes,
      status: "paused",
      speedBps: 0,
      errorMessage: undefined,
      lastTryAt: Date.now(),
    };

    await realmDb.upsert("DownloadTask", updatedTask);
    await handleResumeTask(updatedTask);

    showToast(
      settingsRef.current.language === "ar"
        ? `تم تحديث ملفات التورنت (${cleanSelected.length}${allCount > 0 ? `/${allCount}` : ""})`
        : `Updated torrent files (${cleanSelected.length}${allCount > 0 ? `/${allCount}` : ""})`
    );
  }, [handleResumeTask]);

  const handleSaveProperties = async (
    taskId: string,
    updates: {
      url: string;
      fileName: string;
      connections: number;
      bandwidthLimitKbps: number;
      referer?: string;
    },
    autoResume: boolean
  ) => {
    const latestTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    let task = latestTasks.find((t) => t._id === taskId) || tasksRef.current.find((t) => t._id === taskId);
    if (!task) return;
    if (isBlockedAdultUrl(updates.url, updates.referer)) {
      showToast(getBlockedAdultErrorMessage(settingsRef.current.language));
      return;
    }
    const wasActive = task.status === "downloading" || task.status === "merging";
    if (wasActive) {
      await pauseDownloadTask(task);
      const pausedTasks = await realmDb.objects<DownloadTask>("DownloadTask");
      const pausedTask = pausedTasks.find((t) => t._id === taskId);
      if (!pausedTask) return;
      task = pausedTask;
    }
    const nextCategory = task.isTorrent ? "Torrent" : classifyFileCategory(updates.fileName, task.mimeType);
    const resolvedSaveName = task.isTorrent
      ? sanitizeTorrentFolderName(updates.fileName)
      : updates.fileName;
    const updatedTask: DownloadTask = {
      ...task,
      url: updates.url,
      fileName: resolvedSaveName,
      category: nextCategory,
      savePath: buildTaskSavePath(
        settingsRef.current.downloadDir,
        nextCategory,
        resolvedSaveName,
        settingsRef.current.organizeByCategory ?? true
      ),
      connections: updates.connections,
      bandwidthLimitKbps: updates.bandwidthLimitKbps,
      referer: updates.referer,
      status: wasActive || task.status === "error_410" || task.status === "error" ? "paused" : task.status,
      errorMessage: undefined,
      segmentsJson: JSON.stringify(rebalanceSegmentsForConnections(task, updates.connections)),
    };
    await realmDb.upsert("DownloadTask", updatedTask);
    if (autoResume && updatedTask.status !== "complete") {
      await handleResumeTask(updatedTask);
    }
  };

  const handleApplySettings = async (updated: AppSettings) => {
    const autostartChanged =
      Boolean(updated.launchAtStartup) !== Boolean(settingsRef.current.launchAtStartup);
    let persistedSettings = updated;
    if (autostartChanged && window.fluxRealm?.setAutostart) {
      await window.fluxRealm.setAutostart(Boolean(updated.launchAtStartup)).catch(() => {});
      if (window.fluxRealm.getAutostart) {
        const verified = await window.fluxRealm.getAutostart().catch(() => null);
        if (typeof verified === "boolean") {
          persistedSettings = { ...updated, launchAtStartup: verified };
        }
      }
    }
    await realmDb.upsert("AppSettings", persistedSettings);
    setSettings(persistedSettings);
    const activeTasks = tasksRef.current.filter(
      (t) => t.status === "downloading" || t.status === "merging"
    );
    if (activeTasks.length > 0 && window.fluxRealm?.updateNativeDownloadParams) {
      for (const activeTask of activeTasks) {
        const effectiveIfaceLimits = resolveEffectiveInterfaceLimits(
          activeTask.interfaceBandwidthLimitsJson,
          updated.interfaceBandwidthLimitsJson
        );
        void window.fluxRealm
          .updateNativeDownloadParams({
            taskId: activeTask._id,
            bandwidthLimitKbps: activeTask.bandwidthLimitKbps,
            globalBandwidthLimitKbps: updated.globalBandwidthLimitKbps,
            interfaceLimitsKbps: effectiveIfaceLimits,
          })
          .catch(() => {});
      }
    }
    showToast(updated.language === "ar" ? "تم حفظ الإعدادات" : "Settings saved");
  };

  const handleChangeTaskViewMode = useCallback((mode: "list" | "columns") => {
    const nextSettings: AppSettings = {
      ...settingsRef.current,
      taskViewMode: mode,
    };
    setSettings(nextSettings);
    void realmDb.upsert("AppSettings", nextSettings);
  }, []);

  const handleSaveExclusionRules = useCallback(async (nextRules: ExclusionRule[]) => {
    const prevRules = exclusionsRef.current;
    const prevMap = new Map(prevRules.map((r) => [r._id, r]));
    const nextIds = new Set(nextRules.map((r) => r._id));

    for (const prev of prevRules) {
      if (!nextIds.has(prev._id)) {
        await realmDb.remove("ExclusionRule", prev._id);
      }
    }
    for (const next of nextRules) {
      const prev = prevMap.get(next._id);
      if (
        !prev ||
        prev.ruleType !== next.ruleType ||
        prev.pattern !== next.pattern ||
        prev.enabled !== next.enabled
      ) {
        await realmDb.upsert("ExclusionRule", next);
      }
    }
  }, []);

  const handleExportBackup = async () => {
    const snapshot = await realmDb.exportSnapshot();
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `fluxget_backup_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast(
      settingsRef.current.language === "ar"
        ? "تم تصدير النسخة الاحتياطية بنجاح"
        : "Backup exported"
    );
  };

  const handleResetDatabase = async () => {
    const language = settingsRef.current.language;
    tasksRef.current.forEach((t) => stopDownloadTask(t._id));
    await realmDb.resetDatabase();
    setActiveView("downloads");
    setSettings(DEFAULT_SETTINGS);
    setExclusions([]);
    setSchedules([]);
    setDataUsageDays([]);
    setMiniSession({ open: false });
    setSelectedTaskIds([]);
    setExpandedTaskId(null);
    setPropertiesTaskId(null);
    setDeleteTargetTask(null);
    setBulkDeleteOpen(false);
    setDuplicatePrompt(null);
    duplicatePromptRef.current = null;
    duplicatePromptQueueRef.current = [];
    setAddUrlOpen(false);
    setNetworksOpen(false);
    setUpdateModalOpen(false);
    setIsTelemetryOpen(false);
    setSpeedHistoryMap({});
    setIfaceSpeedHistoryMap({});
    setGlobalIfaceSeries([]);
    showToast(
      language === "ar"
        ? "تمت إعادة تهيئة قاعدة البيانات"
        : "Database reset"
    );
  };

  const handleOpenCompletedFolder = useCallback(async (task: DownloadTask) => {
    if (window.fluxRealm?.openContainingFolder) {
      await window.fluxRealm.openContainingFolder(task.savePath);
      return;
    }
    triggerDiskSave(task);
    showToast(
      settingsRef.current.language === "ar"
        ? `المسار المستهدف: ${task.savePath}`
        : `Target path: ${task.savePath}`
    );
  }, [showToast]);

  const handleOpenCompletedFile = useCallback(async (task: DownloadTask) => {
    try {
      await openCompletedFile(task);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || "");
      const isCancelled = /uac|cancel/i.test(detail);
      if (isCancelled) return;
      showToast(
        settingsRef.current.language === "ar"
          ? "تعذر فتح الملف — تأكد من وجوده على القرص"
          : "Could not open file — verify it still exists on disk"
      );
    }
  }, [showToast]);

  const [focusTaskRequest, setFocusTaskRequest] = useState<{
    taskId: string;
    nonce: number;
  } | null>(null);

  const focusDownloadInMainWindow = useCallback((downloadId?: string) => {
    window.fluxRealm?.presentWindow?.().catch(() => {});
    setActiveView("downloads");
    if (!downloadId) return;
    const targetTask = tasksRef.current.find((t) => t._id === downloadId);
    if (!targetTask) return;
    setStateFilter((prev) => {
      if (prev === "complete" && targetTask.status !== "complete") return "all";
      if (prev === "failed" && !isTaskFailed(targetTask)) return "all";
      if (
        prev === "incomplete" &&
        (targetTask.status === "complete" || isTaskFailed(targetTask))
      ) {
        return "all";
      }
      return prev;
    });
    setCategoryFilter((prev) => (prev && prev !== targetTask.category ? null : prev));
    setSearchQuery((prev) => {
      if (!prev.trim()) return prev;
      const q = prev.trim().toLowerCase();
      return targetTask.fileName.toLowerCase().includes(q) ||
        targetTask.url.toLowerCase().includes(q)
        ? prev
        : "";
    });
    setFocusTaskRequest({ taskId: downloadId, nonce: Date.now() });
  }, []);

  useEffect(() => {
    if (!focusTaskRequest) return;
    const targetTask = tasksRef.current.find((t) => t._id === focusTaskRequest.taskId);
    if (!targetTask) {
      setFocusTaskRequest(null);
      return;
    }
    let cancelled = false;
    let attempts = 0;
    let timerId: number | null = null;

    const tryHighlight = () => {
      if (cancelled) return;
      let matchedCard: HTMLElement | null = null;
      const cards = document.querySelectorAll<HTMLElement>("main ul li[data-task-id]");
      for (const el of cards) {
        if (el.dataset.taskId === targetTask._id) {
          matchedCard = el;
          break;
        }
      }
      if (matchedCard) {
        matchedCard.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof matchedCard.animate === "function") {
          matchedCard.animate(
            [
              {
                boxShadow: "0 0 0 2px var(--fl-accent), 0 0 0 6px var(--fl-accent-soft)",
                borderColor: "var(--fl-accent)",
              },
              {
                boxShadow: "0 0 0 2px var(--fl-accent), 0 0 0 6px var(--fl-accent-soft)",
                borderColor: "var(--fl-accent)",
                offset: 0.45,
              },
              {
                boxShadow: "0 0 0 0px transparent, 0 0 0 0px transparent",
                borderColor: "var(--fl-stroke)",
              },
            ],
            { duration: 1600, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
          );
        }
        setFocusTaskRequest(null);
        return;
      }
      attempts += 1;
      if (attempts < 16) {
        timerId = window.setTimeout(tryHighlight, 45);
      } else {
        setFocusTaskRequest(null);
      }
    };

    const rafId = window.requestAnimationFrame(tryHighlight);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [focusTaskRequest]);

  const handleMiniAction = useCallback(
    (action: MiniWindowAction) => {
      if (isShowInMainWindowAction(action)) {
        focusDownloadInMainWindow(action.downloadId);
        return;
      }
      switch (action.type) {
        case "close":
          setMiniSession({ open: false });
          return;

        case "closeTab": {
          dismissTaskFromMiniSession(action.taskId);
          return;
        }

        case "confirmStart": {
          const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const curMini = miniSessionRef.current;
          const dismissedStartId = action.confirmed.sessionId;
          const remainingStarts =
            curMini.open && curMini.pendingStarts
              ? curMini.pendingStarts.filter((e) => e.id !== dismissedStartId)
              : [];
          const retainedCompleted = curMini.open ? curMini.completedTasks : undefined;
          const retainedIds =
            curMini.open && curMini.phase === "start"
              ? curMini.retainedTaskIds ?? []
              : curMini.open && curMini.phase === "progress"
              ? curMini.openTaskIds
              : [];
          const retainedPrep =
            curMini.open && curMini.preparingTasks ? curMini.preparingTasks : [];

          if (action.startImmediately && settingsRef.current.showProgressPopup !== false) {
            const prepTask = buildPreparingTaskForMiniWindow(
              taskId,
              action.confirmed,
              settingsRef.current
            );
            const activeFallbackIds =
              retainedIds.length > 0
                ? retainedIds
                : tasksRef.current
                    .filter((t) => isActiveDownloadStatus(t.status) || t.status === "queued")
                    .map((t) => t._id);
            const mergedIds = Array.from(new Set([...activeFallbackIds, taskId]));
            setMiniSession({
              open: true,
              phase: "progress",
              openTaskIds: mergedIds,
              focusedTaskId: taskId,
              preparingTasks: [...retainedPrep.filter((p) => p._id !== taskId), prepTask],
              pendingStarts: remainingStarts.length > 0 ? remainingStarts : undefined,
              completedTasks: retainedCompleted,
              focusedTabId: taskId,
              tabFilter: "all",
            });
          } else if (remainingStarts.length > 0) {
            setMiniSession({
              open: true,
              phase: "start",
              sessionId: remainingStarts[0].id,
              item: remainingStarts[0].item,
              retainedTaskIds: retainedIds.length > 0 ? retainedIds : undefined,
              preparingTasks: retainedPrep.length > 0 ? retainedPrep : undefined,
              pendingStarts: remainingStarts,
              completedTasks: retainedCompleted,
              focusedTabId: remainingStarts[0].id,
              tabFilter: curMini.open ? curMini.tabFilter : "all",
            });
          } else if (retainedIds.length > 0) {
            setMiniSession({
              open: true,
              phase: "progress",
              openTaskIds: retainedIds,
              focusedTaskId: retainedIds[0],
              preparingTasks: retainedPrep.length > 0 ? retainedPrep : undefined,
              completedTasks: retainedCompleted,
              focusedTabId: retainedIds[0],
              tabFilter: curMini.open ? curMini.tabFilter : "all",
            });
          } else if (retainedCompleted && retainedCompleted.length > 0) {
            setMiniSession({
              open: true,
              phase: "complete",
              task: retainedCompleted[0],
              completedTasks: retainedCompleted,
              focusedTabId: retainedCompleted[0]._id,
              tabFilter: curMini.open ? curMini.tabFilter : "all",
            });
          } else {
            setMiniSession({ open: false });
          }
          void enqueueIncomingUrl(action.confirmed, {
            startImmediately: action.startImmediately,
            taskId,
          });
          return;
        }

        case "selectTask":
          setMiniSession((prev) => {
            if (!prev.open) return prev;
            if (prev.phase === "progress") {
              const openTaskIds = prev.openTaskIds.includes(action.taskId)
                ? prev.openTaskIds
                : [...prev.openTaskIds, action.taskId];
              return {
                ...prev,
                openTaskIds,
                focusedTaskId: action.taskId,
                focusedTabId: action.taskId,
              };
            }
            const baseIds = prev.retainedTaskIds ?? [];
            const openTaskIds = baseIds.includes(action.taskId)
              ? baseIds
              : [...baseIds, action.taskId];
            return {
              open: true,
              phase: "progress",
              openTaskIds,
              focusedTaskId: action.taskId,
              preparingTasks: prev.preparingTasks,
              pendingStarts: prev.pendingStarts,
              completedTasks: prev.completedTasks,
              tabFilter: prev.tabFilter,
              focusedTabId: action.taskId,
            };
          });
          return;

        case "selectTab": {
          setMiniSession((prev) => {
            if (!prev.open) return prev;
            const snapshot = buildMiniWindowSnapshot(prev, tasksRef.current);
            const targetTab = snapshot.open
              ? snapshot.tabs.find((tab) => tab.id === action.tabId)
              : undefined;
            if (!targetTab) {
              return { ...prev, focusedTabId: action.tabId };
            }
            if (targetTab.stage === "start") {
              const retainedIds =
                prev.phase === "progress" ? prev.openTaskIds : prev.retainedTaskIds;
              return {
                open: true,
                phase: "start",
                sessionId: targetTab.id,
                item: targetTab.item,
                retainedTaskIds: retainedIds,
                preparingTasks: prev.preparingTasks,
                pendingStarts: prev.pendingStarts,
                completedTasks: prev.completedTasks,
                tabFilter: prev.tabFilter,
                focusedTabId: targetTab.id,
              };
            }
            if (targetTab.stage === "complete") {
              const retainedIds =
                prev.phase === "progress" ? prev.openTaskIds : prev.retainedTaskIds;
              return {
                open: true,
                phase: "complete",
                task: targetTab.task,
                retainedTaskIds: retainedIds,
                preparingTasks: prev.preparingTasks,
                pendingStarts: prev.pendingStarts,
                completedTasks: prev.completedTasks,
                tabFilter: prev.tabFilter,
                focusedTabId: targetTab.id,
              };
            }
            const baseIds =
              prev.phase === "progress" ? prev.openTaskIds : prev.retainedTaskIds ?? [];
            const openTaskIds = baseIds.includes(targetTab.task._id)
              ? baseIds
              : [...baseIds, targetTab.task._id];
            return {
              open: true,
              phase: "progress",
              openTaskIds,
              focusedTaskId: targetTab.task._id,
              preparingTasks: prev.preparingTasks,
              pendingStarts: prev.pendingStarts,
              completedTasks: prev.completedTasks,
              tabFilter: prev.tabFilter,
              focusedTabId: targetTab.id,
            };
          });
          return;
        }

        case "setTabFilter": {
          setMiniSession((prev) => {
            if (!prev.open) return prev;
            const snapshot = buildMiniWindowSnapshot(prev, tasksRef.current);
            const matchingTab =
              snapshot.open && action.filter !== "all"
                ? snapshot.tabs.find((tab) => getMiniTabStatusCategory(tab) === action.filter)
                : undefined;
            if (!matchingTab) {
              return { ...prev, tabFilter: action.filter, initialCollapsed: false };
            }
            const retainedIds =
              prev.phase === "progress" ? prev.openTaskIds : prev.retainedTaskIds;
            if (matchingTab.stage === "start") {
              return {
                open: true,
                phase: "start",
                sessionId: matchingTab.id,
                item: matchingTab.item,
                retainedTaskIds: retainedIds,
                preparingTasks: prev.preparingTasks,
                pendingStarts: prev.pendingStarts,
                completedTasks: prev.completedTasks,
                tabFilter: action.filter,
                focusedTabId: matchingTab.id,
                initialCollapsed: false,
              };
            }
            if (matchingTab.stage === "complete") {
              return {
                open: true,
                phase: "complete",
                task: matchingTab.task,
                retainedTaskIds: retainedIds,
                preparingTasks: prev.preparingTasks,
                pendingStarts: prev.pendingStarts,
                completedTasks: prev.completedTasks,
                tabFilter: action.filter,
                focusedTabId: matchingTab.id,
                initialCollapsed: false,
              };
            }
            const baseIds = retainedIds ?? [];
            const openTaskIds = baseIds.includes(matchingTab.task._id)
              ? baseIds
              : [...baseIds, matchingTab.task._id];
            return {
              open: true,
              phase: "progress",
              openTaskIds,
              focusedTaskId: matchingTab.task._id,
              preparingTasks: prev.preparingTasks,
              pendingStarts: prev.pendingStarts,
              completedTasks: prev.completedTasks,
              tabFilter: action.filter,
              focusedTabId: matchingTab.id,
              initialCollapsed: false,
            };
          });
          return;
        }

        case "pauseTask": {
          const target = tasksRef.current.find((t) => t._id === action.taskId);
          if (target) void pauseDownloadTask(target);
          return;
        }

        case "stopTask": {
          const target = tasksRef.current.find((t) => t._id === action.taskId);
          if (target) {
            void pauseDownloadTask(target).finally(() => {
              dismissTaskFromMiniSession(action.taskId);
            });
          } else {
            stopDownloadTask(action.taskId);
            dismissTaskFromMiniSession(action.taskId);
          }
          return;
        }

        case "resumeTask": {
          const target = tasksRef.current.find((t) => t._id === action.taskId);
          if (target) void handleResumeTask(target);
          return;
        }

        case "cancelTask": {
          const target = tasksRef.current.find((t) => t._id === action.taskId);
          if (target) {
            if (action.deleteFile) {
              void handleConfirmDeleteTask(target, true);
            } else {
              void handleDeleteTask(target);
            }
          } else {
            dismissMiniAfterAbortedStart(action.taskId);
          }
          return;
        }

        case "setSpeedCap": {
          const cap = Math.max(0, Number(action.capKbps) || 0);
          const currentTask = tasksRef.current.find((t) => t._id === action.taskId);
          const nextIfaceJson =
            action.interfaceLimitsKbps !== undefined
              ? JSON.stringify(action.interfaceLimitsKbps)
              : currentTask?.interfaceBandwidthLimitsJson;
          const effectiveIfaceLimits = resolveEffectiveInterfaceLimits(
            nextIfaceJson,
            settingsRef.current.interfaceBandwidthLimitsJson
          );
          window.fluxRealm
            ?.updateNativeDownloadParams?.({
              taskId: action.taskId,
              bandwidthLimitKbps: cap,
              globalBandwidthLimitKbps: settingsRef.current.globalBandwidthLimitKbps,
              interfaceLimitsKbps: effectiveIfaceLimits,
            })
            .catch(() => {});
          void realmDb.objects<DownloadTask>("DownloadTask").then((allTasks) => {
            const target = allTasks.find((t) => t._id === action.taskId);
            if (target) {
              const targetIfaceJson =
                action.interfaceLimitsKbps !== undefined
                  ? JSON.stringify(action.interfaceLimitsKbps)
                  : target.interfaceBandwidthLimitsJson;
              return realmDb.upsert("DownloadTask", {
                ...target,
                bandwidthLimitKbps: cap,
                interfaceBandwidthLimitsJson: targetIfaceJson,
              });
            }
          });
          return;
        }

        case "updateTorrentFiles": {
          const target = tasksRef.current.find((t) => t._id === action.taskId);
          if (target) {
            void handleUpdateTorrentFiles(
              target,
              action.selectedIndexes,
              action.fetchedFiles,
              action.torrentBase64
            );
          }
          return;
        }

        case "openFile":
          void handleOpenCompletedFile(action.task);
          return;

        case "openFolder":
          void handleOpenCompletedFolder(action.task);
          return;

        case "disableCompletePopup": {
          const nextSettings: AppSettings = {
            ...settingsRef.current,
            showCompletePopup: false,
          };
          setSettings(nextSettings);
          void realmDb.upsert("AppSettings", nextSettings);
          return;
        }

        case "requestSync": {
          if (window.fluxRealm?.setMiniWindowSnapshot) {
            const snap = miniSnapshotRef.current;
            window.fluxRealm
              .setMiniWindowSnapshot(snap)
              .catch(() => {});
          }
          return;
        }
      }
    },
    [
      dismissMiniAfterAbortedStart,
      dismissTaskFromMiniSession,
      enqueueIncomingUrl,
      focusDownloadInMainWindow,
      handleConfirmDeleteTask,
      handleDeleteTask,
      handleOpenCompletedFolder,
      handleResumeTask,
      handleUpdateTorrentFiles,
      showToast,
    ]
  );

  // Subscribe to actions sent from standalone desktop popup-mini window
  useEffect(() => {
    if (!window.fluxRealm?.onMiniWindowAction) return;
    return window.fluxRealm.onMiniWindowAction((action) => {
      handleMiniAction(action);
    });
  }, [handleMiniAction]);

  const dataUsageSummary = useMemo(
    () => summarizeDataUsage(dataUsageDays),
    [dataUsageDays]
  );

  const aggregateSpeedBps = useMemo(
    () => tasks.reduce((sum, t) => sum + (t.status === "downloading" ? t.speedBps : 0), 0),
    [tasks]
  );

  const activeDownloadsCount = useMemo(
    () => tasks.filter((t) => t.status === "downloading" || t.status === "merging").length,
    [tasks]
  );

  const activeMultiWanCount = useMemo(() => {
    if (!settings.multiWanEnabled) return 0;
    const selected = parseEnabledInterfaceIps(settings);
    if (selected.length === 0) return 0;
    if (liveInterfaceIps.length === 0) return 0;
    const liveSet = new Set(liveInterfaceIps);
    return selected.filter((ip) => liveSet.has(ip)).length;
  }, [settings.multiWanEnabled, settings.enabledInterfaceIpsJson, liveInterfaceIps]);

  const handleMinimizeWindow = useCallback(() => {
    if (window.fluxRealm?.minimizeWindow) {
      window.fluxRealm.minimizeWindow().catch(() => {});
    } else {
      showToast(
        settingsRef.current.language === "ar"
          ? "زر التصغير يعمل في تطبيق سطح المكتب (Tauri)"
          : "Minimize works in the Tauri desktop app"
      );
    }
  }, [settings.language, showToast]);

  const handleToggleMaximizeWindow = useCallback(async () => {
    if (window.fluxRealm?.toggleMaximizeWindow) {
      try {
        if (!isMaximized) {
          telemetrySeqRef.current += 1;
          await window.fluxRealm?.telemetryWindowClose?.().catch(() => false);
        }
        const max = await window.fluxRealm.toggleMaximizeWindow();
        setIsMaximized(Boolean(max));
      } catch {
        // ignore
      }
    } else if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, [isMaximized]);

  const handleHideWindow = useCallback(() => {
    if (window.fluxRealm?.hideWindow) {
      void window.fluxRealm?.telemetryWindowClose?.().catch(() => false);
      window.fluxRealm.hideWindow().catch(() => {});
    } else {
      showToast(
        settingsRef.current.language === "ar"
          ? "إخفاء النافذة إلى شريط النظام متاح في تطبيق سطح المكتب (Tauri)"
          : "Hide to system tray works in the Tauri desktop app"
      );
    }
  }, [settings.language, showToast]);

  const handleQuitApp = useCallback(() => {
    if (window.fluxRealm?.quitApp) {
      window.fluxRealm.quitApp().catch(() => {});
    } else {
      showToast(
      settingsRef.current.language === "ar"
          ? "زر الإنهاء يغلق التطبيق بالكامل في تطبيق سطح المكتب (Tauri)"
          : "Quit closes the background process in the Tauri desktop app"
      );
    }
  }, [settings.language, showToast]);

  const handleChangeWorkspaceView = useCallback((view: WorkspaceView) => {
    setActiveView(view);
    if (view !== "downloads") {
      setIsTelemetryOpen(false);
    }
  }, []);

  const isPopoverActive =
    isTelemetryOpen &&
    telemetryMode === "docked" &&
    activeView === "downloads";

  const telemetryPopupSnapshot = useMemo<TelemetryPopupSnapshot>(
    () => ({
      open:
        isTelemetryOpen &&
        activeView === "downloads" &&
        telemetryMode === "floating" &&
        telemetryPopupReady,
      locale: settings.language,
      theme: settings.theme,
      wingSide: resolvedWingSide,
      tasks,
      ifaceSeries: globalIfaceSeries,
      dataUsage: dataUsageSummary,
    }),
    [
      isTelemetryOpen,
      activeView,
      telemetryMode,
      telemetryPopupReady,
      settings.language,
      settings.theme,
      resolvedWingSide,
      tasks,
      globalIfaceSeries,
      dataUsageSummary,
    ]
  );

  const telemetrySnapshotRef = useRef(telemetryPopupSnapshot);
  telemetrySnapshotRef.current = telemetryPopupSnapshot;

  const lastSyncedTelemetryJsonRef = useRef<string>("");
  useEffect(() => {
    if (!loaded || !window.fluxRealm?.setTelemetryWindowSnapshot) return;
    const serialized = JSON.stringify(telemetryPopupSnapshot);
    if (serialized === lastSyncedTelemetryJsonRef.current) return;
    lastSyncedTelemetryJsonRef.current = serialized;
    window.fluxRealm.setTelemetryWindowSnapshot(telemetryPopupSnapshot).catch(() => {});
  }, [loaded, telemetryPopupSnapshot]);

  const computePopoverGeom = useCallback(() => {
    const pillRect = speedPillRef.current?.getBoundingClientRect();
    const anchorTop = pillRect ? Math.round(pillRect.bottom + 8) : 154;
    const preferredExpandedHeight = 520;
    const top = Math.max(
      48,
      Math.min(anchorTop, Math.max(48, window.innerHeight - preferredExpandedHeight - 12))
    );
    const maxWidgetHeight = Math.max(220, window.innerHeight - top - 12);
    setPopoverGeom((prev) =>
      prev.top === top && prev.maxWidgetHeight === maxWidgetHeight
        ? prev
        : { top, maxWidgetHeight }
    );
  }, []);

  // Coordinate standalone popup-telemetry window vs inside-window popover fallback (zero main-window resize/shift)
  useEffect(() => {
    const seq = ++telemetrySeqRef.current;
    const openApi = window.fluxRealm?.telemetryWindowOpen;
    const closeApi = window.fluxRealm?.telemetryWindowClose;

    if (!isTelemetryOpen || activeView !== "downloads") {
      setTelemetryMode("floating");
      setTelemetryPopupReady(false);
      void closeApi?.().catch(() => false);
      return;
    }

    const dir: "rtl" | "ltr" = settings.language === "ar" ? "rtl" : "ltr";
    const pillRect = speedPillRef.current?.getBoundingClientRect();
    const triggerTop = pillRect ? Math.round(pillRect.top) : 114;

    void (async () => {
      const isBrowserFs = Boolean(document.fullscreenElement);
      let liveMax = isMaximized;
      if (window.fluxRealm?.isWindowMaximized) {
        try {
          liveMax = Boolean(await window.fluxRealm.isWindowMaximized());
          if (telemetrySeqRef.current !== seq) return;
          if (liveMax !== isMaximized) {
            setIsMaximized(liveMax);
          }
        } catch {
          // ignore
        }
      }

      if (liveMax || isBrowserFs || !openApi) {
        await closeApi?.().catch(() => false);
        if (telemetrySeqRef.current !== seq) return;
        setTelemetryPopupReady(false);
        computePopoverGeom();
        setTelemetryMode("docked");
        return;
      }

      if (window.fluxRealm?.setTelemetryWindowSnapshot) {
        const nextSnap: TelemetryPopupSnapshot = {
          ...telemetrySnapshotRef.current,
          open: true,
          locale: settings.language,
          theme: settings.theme,
        };
        lastSyncedTelemetryJsonRef.current = JSON.stringify(nextSnap);
        await window.fluxRealm.setTelemetryWindowSnapshot(nextSnap).catch(() => false);
        if (telemetrySeqRef.current !== seq) return;
      }

      try {
        const res = await openApi(dir, TELEMETRY_WIDGET_WIDTH, 430, triggerTop);
        if (telemetrySeqRef.current !== seq) return;
        if (res?.ok && res?.side) {
          setResolvedWingSide(res.side === "right" ? "right" : "left");
          setTelemetryMode("floating");
          setTelemetryPopupReady(true);
        } else {
          setTelemetryPopupReady(false);
          computePopoverGeom();
          setTelemetryMode("docked");
        }
      } catch {
        if (telemetrySeqRef.current !== seq) return;
        setTelemetryPopupReady(false);
        computePopoverGeom();
        setTelemetryMode("docked");
      }
    })();
  }, [
    isTelemetryOpen,
    isMaximized,
    settings.language,
    settings.theme,
    activeView,
    computePopoverGeom,
    telemetrySyncTick,
  ]);

  // Listen to actions sent from standalone popup-telemetry window
  useEffect(() => {
    if (!window.fluxRealm?.onTelemetryWindowAction) return;
    return window.fluxRealm.onTelemetryWindowAction((action) => {
      if (!action) return;
      switch (action.type) {
        case "close":
          setIsTelemetryOpen(false);
          break;
        case "openNetworks":
          window.fluxRealm?.presentWindow?.().catch(() => {});
          setActiveView("networks");
          break;
        case "resetDataUsage":
          void resetDataUsageStats();
          break;
        case "sideChanged":
          setResolvedWingSide(action.side === "right" ? "right" : "left");
          break;
        case "fallbackDocked":
          computePopoverGeom();
          setTelemetryMode("docked");
          break;
        case "resync":
          computePopoverGeom();
          setTelemetrySyncTick((t) => t + 1);
          break;
      }
    });
  }, [computePopoverGeom]);

  // Keep inside-window popover bounds synced when open in maximized or fallback mode
  useEffect(() => {
    if (!isPopoverActive) return;
    computePopoverGeom();
    let raf = 0;
    const onResize = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        computePopoverGeom();
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [isPopoverActive, computePopoverGeom]);

  // Allow Escape key to close Telemetry widget when no modal is open
  useEffect(() => {
    if (!isTelemetryOpen) return;
    const anyModalOpen =
      addUrlOpen ||
      optionsOpen ||
      networksOpen ||
      updateModalOpen ||
      Boolean(propertiesTaskId) ||
      Boolean(deleteTargetTask) ||
      bulkDeleteOpen ||
      Boolean(duplicatePrompt);
    if (anyModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[role="dialog"][aria-modal="true"], [role="listbox"]')) return;
        setIsTelemetryOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isTelemetryOpen,
    addUrlOpen,
    optionsOpen,
    networksOpen,
    updateModalOpen,
    propertiesTaskId,
    deleteTargetTask,
    bulkDeleteOpen,
    duplicatePrompt,
  ]);

  // Close standalone telemetry popup cleanly if main component unmounts
  useEffect(() => {
    return () => {
      void window.fluxRealm?.telemetryWindowClose?.().catch(() => false);
    };
  }, []);

  if (!loaded) {
    return (
      <div className="fl-root mx-root mx-main-surface fl-glass-shell h-screen flex items-center justify-center text-sm text-[var(--fl-sub)]">
        {settings.language === "ar" ? "جارٍ تحميل FluxGet..." : "Loading FluxGet..."}
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="fl-root mx-root !bg-transparent h-screen w-screen overflow-hidden flex">
        {/* Static Main App Frame (never resizes or shifts when standalone telemetry popup opens/closes) */}
        <div
          style={{ transform: "translate3d(0, 0, 0)" }}
          className="relative flex-1 flex min-w-0 h-full overflow-hidden mx-main-surface"
        >
          <FluxNav
            locale={settings.language}
            theme={settings.theme}
            activeView={activeView}
            multiWanEnabled={Boolean(settings.multiWanEnabled)}
            multiWanCount={activeMultiWanCount}
            hasUpdateAvailable={hasUpdateAvailable}
            onChangeView={handleChangeWorkspaceView}
            onOpenNetworks={() => setActiveView("networks")}
            onToggleTheme={() =>
              void handleApplySettings({
                ...settingsRef.current,
                theme: settingsRef.current.theme === "dark" ? "light" : "dark",
              })
            }
            onToggleLanguage={() =>
              void handleApplySettings({
                ...settingsRef.current,
                language: settingsRef.current.language === "ar" ? "en" : "ar",
              })
            }
            onOpenSettings={() => setOptionsOpen(true)}
          />

          <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
            <FluxBar
              locale={settings.language}
              activeView={activeView}
              detailTitle={
                expandedTaskId
                  ? settings.language === "ar"
                    ? "تفاصيل التحميل"
                    : "Download Details"
                  : null
              }
              multiWanCount={activeMultiWanCount}
              hasUpdateAvailable={hasUpdateAvailable}
              onOpenUpdates={() => setUpdateModalOpen(true)}
              onOpenNetworks={() => setActiveView("networks")}
              onOpenMiniPreview={
                !window.fluxRealm?.isElectron ? () => setMiniPreviewOpen(true) : undefined
              }
              isMaximized={isMaximized}
              onMinimizeWindow={handleMinimizeWindow}
              onToggleMaximizeWindow={handleToggleMaximizeWindow}
              onHideWindow={handleHideWindow}
              onQuitApp={handleQuitApp}
            />

            <main className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
              <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={activeView}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="flex-1 flex flex-col min-w-0 min-h-0"
                  >
                    {activeView === "downloads" && (
                      <FluxTasks
                        locale={settings.language}
                        settings={settings}
                        tasks={filteredTasks}
                        allTasks={tasks}
                        stateFilter={stateFilter}
                        categoryFilter={categoryFilter}
                        expandedId={expandedTaskId}
                        speedHistoryMap={speedHistoryMap}
                        ifaceSpeedHistoryMap={ifaceSpeedHistoryMap}
                        onChangeStateFilter={setStateFilter}
                        onSelectCategory={setCategoryFilter}
                        onExpand={setExpandedTaskId}
                        onOpenProperties={(task) => setPropertiesTaskId(task._id)}
                        onPauseTask={handlePauseTask}
                        onResumeTask={handleResumeTask}
                        onDeleteTask={(task) => setDeleteTargetTask(task)}
                        selectedIds={selectedTaskIds}
                        onToggleSelect={toggleTaskSelection}
                        onSaveFile={handleOpenCompletedFile}
                        onOpenFolder={handleOpenCompletedFolder}
                        onCopyUrl={async (url) => {
                          try {
                            await navigator.clipboard.writeText(url);
                            showToast(settings.language === "ar" ? "تم نسخ الرابط" : "URL copied");
                            return true;
                          } catch {
                            showToast(settings.language === "ar" ? "تعذر نسخ الرابط" : "Could not copy URL");
                            return false;
                          }
                        }}
                        onUpdateLiveParams={handleUpdateLiveParams}
                        onUpdateTorrentFiles={handleUpdateTorrentFiles}
                        onOpenAddUrl={() => setAddUrlOpen(true)}
                         onPauseAll={() => void handlePauseAll(tasks)}
                        onResumeAll={handleResumeAll}
                        searchQuery={searchQuery}
                        onSearchChange={setSearchQuery}
                        onChangeViewMode={handleChangeTaskViewMode}
                        onDropUrls={(urls) => {
                          if (urls.length === 1) {
                            routeIncomingExternalLink({ url: urls[0] });
                          } else if (urls.length > 1) {
                            void enqueueBatchItems(urls.map((u) => ({ url: u })));
                          }
                        }}
                        onClearCompleted={handleClearCompleted}
                        onOpenMiniMonitor={(task) => openMiniMonitorForTask(task)}
                        isTelemetryOpen={isTelemetryOpen}
                        telemetryMode={telemetryMode}
                        aggregateSpeedBps={aggregateSpeedBps}
                        activeDownloadsCount={activeDownloadsCount}
                        onToggleTelemetry={() => setIsTelemetryOpen((v) => !v)}
                        speedPillRef={speedPillRef}
                        isMaximized={isMaximized}
                      />
                    )}

                    {activeView === "scheduler" && (
                      <SchedulerView
                        locale={settings.language}
                        jobs={schedules}
                        schedulerEnabled={settings.schedulerEnabled ?? true}
                        onToggleSchedulerEnabled={(enabled) =>
                          void handleApplySettings({
                            ...settingsRef.current,
                            schedulerEnabled: enabled,
                          })
                        }
                        postDownloadAction={settings.postDownloadAction ?? "none"}
                        onChangePostDownloadAction={(action) =>
                          void handleApplySettings({
                            ...settingsRef.current,
                            postDownloadAction: action,
                          })
                        }
                        onCreateJob={async (job) => {
                          await realmDb.upsert("ScheduleJob", {
                            ...job,
                            _id: `sched-${Date.now()}`,
                            createdAt: Date.now(),
                          });
                        }}
                        onToggleJob={async (job) => {
                          await realmDb.upsert("ScheduleJob", {
                            ...job,
                            enabled: !job.enabled,
                          });
                        }}
                        onDeleteJob={(id) => realmDb.remove("ScheduleJob", id)}
                      />
                    )}

                    {activeView === "networks" && (
                      <NetworkBondingView
                        locale={settings.language}
                        settings={settings}
                        ifaceSeries={globalIfaceSeries}
                        dataUsage={dataUsageSummary}
                        onApplySettings={handleApplySettings}
                        onResetDataUsage={() => void resetDataUsageStats()}
                      />
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>

              {/* Lightweight Maximized / Fallback Inside-Window Telemetry Popover (opacity + transform only, zero reflow) */}
              <AnimatePresence>
                {isPopoverActive && (
                  <motion.div
                    key="telemetry-popover"
                    initial={{ opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                    style={{
                      top: popoverGeom.top,
                      width: TELEMETRY_WIDGET_WIDTH,
                      maxHeight: popoverGeom.maxWidgetHeight,
                      transformOrigin:
                        settings.language === "ar" ? "top left" : "top right",
                    }}
                    className="fl-telemetry-layer pointer-events-auto absolute end-3 z-40 flex flex-col"
                  >
                    <TelemetryWidget
                      locale={settings.language}
                      tasks={tasks}
                      ifaceSeries={globalIfaceSeries}
                      dataUsage={dataUsageSummary}
                      onResetDataUsage={() => void resetDataUsageStats()}
                      onClose={() => setIsTelemetryOpen(false)}
                      onOpenNetworks={() => {
                        setIsTelemetryOpen(false);
                        setActiveView("networks");
                      }}
                      mode="popover"
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </main>
          </div>

          {/* Modals stay inside the main frame so their backdrops do not dim the transparent wing */}
          <AddUrlModal
            locale={settings.language}
            isOpen={addUrlOpen}
            settings={settings}
            onClose={() => setAddUrlOpen(false)}
            onCreateTask={(params) => enqueueIncomingUrl(params)}
            onCreateBatch={enqueueBatchItems}
          />

          <PropertiesModal
            locale={settings.language}
            task={propertiesTask}
            onClose={() => setPropertiesTaskId(null)}
            onSaveProperties={handleSaveProperties}
          />

          <SettingsModal
            locale={settings.language}
            isOpen={optionsOpen}
            settings={settings}
            onClose={() => setOptionsOpen(false)}
            onApplySettings={handleApplySettings}
            onExportBackup={handleExportBackup}
            onResetDatabase={handleResetDatabase}
            onCheckUpdates={() => setUpdateModalOpen(true)}
            hasUpdateAvailable={hasUpdateAvailable}
            wsConnected={wsConnected}
            extensionConnected={extensionConnected}
            localPort10007Active={localPort10007Active}
            bridgePort={bridgePort}
            interceptionPaused={interceptionPaused}
            onToggleInterceptionPaused={() => setInterceptionPaused((p) => !p)}
            exclusions={exclusions}
            onSaveExclusions={handleSaveExclusionRules}
          />

          <ExtensionInstallModal
            locale={settings.language}
            isOpen={extensionInstallModalOpen}
            extensionConnected={extensionConnected}
            browsers={detectedBrowsers}
            extensionDir={detectedExtensionDir}
            isFirstRun={true}
            onClose={() => setExtensionInstallModalOpen(false)}
            onDontShowAgain={() => {
              const next = { ...settingsRef.current, extensionOnboardingDone: true };
              setSettings(next);
              void realmDb.upsert("AppSettings", next).catch(() => {});
              setExtensionInstallModalOpen(false);
            }}
            onRefreshBrowsers={refreshDetectedBrowsers}
          />

          <UpdateModal
            locale={settings.language}
            isOpen={updateModalOpen}
            onClose={() => setUpdateModalOpen(false)}
            updateState={appUpdateState}
            onStatusResolved={setHasUpdateAvailable}
            onStartAutoUpdate={(params) => {
              void handleStartAutoUpdate(params);
            }}
            onRestartToApply={() => {
              void handleRestartToApplyUpdate();
            }}
          />

          <NetworksModal
            locale={settings.language}
            isOpen={networksOpen}
            settings={settings}
            onClose={() => setNetworksOpen(false)}
            onApplySettings={handleApplySettings}
          />

          {/* Delete Confirmation Modal with optional disk file cleanup */}
          <DeleteTaskModal
            locale={settings.language}
            task={deleteTargetTask}
            onClose={() => setDeleteTargetTask(null)}
            onConfirmDelete={handleConfirmDeleteTask}
          />

          {/* Bulk actions (2+ selected downloads) */}
          <BulkActionsBar
            locale={settings.language}
            selectedTasks={selectedTasks}
            onPause={() => void handleBulkPause()}
            onResume={() => void handleBulkResume()}
            onDelete={() => setBulkDeleteOpen(true)}
            onClear={() => setSelectedTaskIds([])}
          />
          <BulkDeleteModal
            locale={settings.language}
            open={bulkDeleteOpen}
            tasks={selectedTasks}
            onClose={() => setBulkDeleteOpen(false)}
            onConfirm={(del) => void handleBulkDeleteConfirm(del)}
          />

          {/* Duplicate / Existing File Conflict Modal */}
          <DuplicateFileModal
            locale={settings.language}
            prompt={duplicatePrompt}
            onCancel={advanceDuplicatePrompt}
            onAutoRename={() => {
              const p = duplicatePrompt;
              advanceDuplicatePrompt();
              if (p) {
                void enqueueIncomingUrl(p.params, {
                  ...p.options,
                  conflictResolution: "rename",
                });
              }
            }}
            onOverwrite={() => {
              const p = duplicatePrompt;
              advanceDuplicatePrompt();
              if (p) {
                void enqueueIncomingUrl(p.params, {
                  ...p.options,
                  conflictResolution: "overwrite",
                });
              }
            }}
          />

          <UpdateToast
            locale={settings.language}
            state={appUpdateState}
            visible={updateToastVisible}
            onDismiss={() => setUpdateToastVisible(false)}
            onRestart={() => void handleRestartToApplyUpdate()}
            onRetry={
              lastUpdateParamsRef.current
                ? () => {
                    if (lastUpdateParamsRef.current) {
                      void handleStartAutoUpdate(lastUpdateParamsRef.current);
                    }
                  }
                : undefined
            }
            onOpenModal={() => setUpdateModalOpen(true)}
          />

          <PostUpdateExtensionToast
            locale={settings.language}
            notice={postUpdateExtensionNotice}
            offsetAboveUpdateToast={updateToastVisible && appUpdateState.stage !== "idle"}
            onDismiss={() => setPostUpdateExtensionNotice(null)}
            onOpenExtensionsPage={(browserId) => {
              void window.fluxRealm
                ?.launchExtensionSetup?.({
                  browserId,
                  openFolder: false,
                  showHelper: false,
                })
                .catch(() => {});
            }}
            onOpenBrowserSettings={() => {
              setPostUpdateExtensionNotice(null);
              setOptionsOpen(true);
            }}
          />

          <AnimatePresence>
            {toast && (
              <motion.div
                key="app-toast"
                initial={{
                  opacity: 0,
                  y: 12,
                  x: settings.language === "ar" ? -12 : 12,
                  scale: 0.96,
                }}
                animate={{ opacity: 1, y: 0, x: 0, scale: 1 }}
                exit={{
                  opacity: 0,
                  y: 10,
                  x: settings.language === "ar" ? -10 : 10,
                  scale: 0.96,
                }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className={`pointer-events-none fixed bottom-4 ${
                  settings.language === "ar" ? "left-4" : "right-4"
                } z-[60] max-w-sm px-4 py-2.5 rounded-xl fl-acrylic border border-[var(--fl-stroke)] bg-[var(--fl-card-hover)] text-[var(--fl-text)] text-[13px] font-medium shadow-xl`}
              >
                {toast}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {!window.fluxRealm?.isElectron && (
          <MiniWindowPreviewOverlay
            locale={settings.language}
            settings={settings}
            isOpen={miniPreviewOpen}
            onClose={() => setMiniPreviewOpen(false)}
          />
        )}

        <CustomTooltip />
      </div>
    </MotionConfig>
  );
}
