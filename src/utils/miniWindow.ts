import { buildInitialSegments, buildTaskSavePath, classifyFileCategory } from "../db/realmDatabase";
import { AppSettings, DownloadCategory, DownloadTask, TorrentFileEntry } from "../types/app";
import { extractReadableUrlFilename, isHashOrGenericFilename } from "./formatters";
import {
  isTorrentOrMagnetInput,
  parseMagnetUri,
  sanitizeTorrentFolderName,
} from "./torrentParser";

export interface IncomingPromptItem {
  url: string;
  fileName?: string;
  referer?: string;
  mimeType?: string;
  totalBytes?: number;
  cookiesJson?: string;
  headersJson?: string;
  isHls?: boolean;
  hlsAudioUrl?: string;
  isTorrent?: boolean;
  torrentInfoHash?: string;
  torrentTrackersJson?: string;
  torrentFilesJson?: string;
  torrentSelectedFilesJson?: string;
  torrentBase64?: string;
  formatId?: string;
  isAudioOnly?: boolean;
  subtitleUrls?: string[];
  streamType?: string;
  quality?: string;
  userAgent?: string;
  origin?: string;
  id?: string;
  savePath?: string;
  category?: DownloadCategory;
  alreadyCompleted?: boolean;
}

export type MiniWindowPhase = "start" | "progress" | "complete";

export type MiniTabFilter = "all" | "active" | "start" | "complete" | "error" | "paused";

export type MiniWindowTab =
  | {
      id: string;
      stage: "start";
      fileName: string;
      item: IncomingPromptItem;
      isTorrent?: boolean;
    }
  | {
      id: string;
      stage: "progress";
      task: DownloadTask;
    }
  | {
      id: string;
      stage: "complete";
      task: DownloadTask;
    };

export interface MiniTabCategoryCounts {
  active: number;
  start: number;
  complete: number;
  error: number;
  paused: number;
  total: number;
}

export interface ConfirmedStartPayload extends IncomingPromptItem {
  fileName: string;
  totalBytes: number;
  mode: "real";
  acceptRanges?: boolean;
  connections?: number;
  sessionId?: string;
}

export interface PendingStartEntry {
  id: string;
  item: IncomingPromptItem;
}

export type MiniWindowSession =
  | { open: false }
  | {
      open: true;
      phase: "start";
      sessionId: string;
      item: IncomingPromptItem;
      retainedTaskIds?: string[];
      preparingTasks?: DownloadTask[];
      pendingStarts?: PendingStartEntry[];
      completedTasks?: DownloadTask[];
      tabFilter?: MiniTabFilter;
      focusedTabId?: string;
      initialCollapsed?: boolean;
    }
  | {
      open: true;
      phase: "progress";
      openTaskIds: string[];
      focusedTaskId: string;
      preparingTasks?: DownloadTask[];
      pendingStarts?: PendingStartEntry[];
      completedTasks?: DownloadTask[];
      tabFilter?: MiniTabFilter;
      focusedTabId?: string;
      initialCollapsed?: boolean;
    }
  | {
      open: true;
      phase: "complete";
      task: DownloadTask;
      retainedTaskIds?: string[];
      preparingTasks?: DownloadTask[];
      pendingStarts?: PendingStartEntry[];
      completedTasks?: DownloadTask[];
      tabFilter?: MiniTabFilter;
      focusedTabId?: string;
      initialCollapsed?: boolean;
    };

export type MiniWindowSnapshot =
  | { open: false }
  | {
      open: true;
      phase: "start";
      sessionId: string;
      startItem: IncomingPromptItem;
      tabs: MiniWindowTab[];
      focusedTabId: string;
      tabFilter: MiniTabFilter;
      initialCollapsed?: boolean;
    }
  | {
      open: true;
      phase: "progress";
      focusedTaskId: string;
      progressTasks: DownloadTask[];
      tabs: MiniWindowTab[];
      focusedTabId: string;
      tabFilter: MiniTabFilter;
      initialCollapsed?: boolean;
    }
  | {
      open: true;
      phase: "complete";
      completeTask: DownloadTask;
      tabs: MiniWindowTab[];
      focusedTabId: string;
      tabFilter: MiniTabFilter;
      initialCollapsed?: boolean;
    };

export type MiniWindowAction =
  | { type: "close" }
  | {
      type: "confirmStart";
      confirmed: ConfirmedStartPayload;
      startImmediately: boolean;
    }
  | { type: "selectTask"; taskId: string }
  | { type: "selectTab"; tabId: string }
  | { type: "setTabFilter"; filter: MiniTabFilter }
  | { type: "closeTab"; taskId: string }
  | { type: "pauseTask"; taskId: string }
  | { type: "stopTask"; taskId: string }
  | { type: "resumeTask"; taskId: string }
  | { type: "cancelTask"; taskId: string; deleteFile?: boolean }
  | {
      type: "setSpeedCap";
      taskId: string;
      capKbps: number;
      connections: number;
      interfaceLimitsKbps?: Record<string, number>;
    }
  | { type: "openFile"; task: DownloadTask }
  | { type: "openFolder"; task: DownloadTask }
  | {
      type: "updateTorrentFiles";
      taskId: string;
      selectedIndexes: number[];
      fetchedFiles?: TorrentFileEntry[];
      torrentBase64?: string;
    }
  | { type: "disableCompletePopup" }
  | { type: "requestSync" }
  | { type: "showInMainWindow"; downloadId?: string };

export function buildPreparingTaskForMiniWindow(
  taskId: string,
  confirmed: ConfirmedStartPayload,
  settings: AppSettings
): DownloadTask {
  const isMagnet = /^magnet:\?/i.test(confirmed.url);
  const isTorrent = Boolean(confirmed.isTorrent || isTorrentOrMagnetInput(confirmed.url));
  const magnetMeta = isMagnet ? parseMagnetUri(confirmed.url) : null;
  const readableFromUrl = extractReadableUrlFilename(confirmed.url);
  const derivedName =
    (confirmed.fileName && !isHashOrGenericFilename(confirmed.fileName)
      ? confirmed.fileName
      : "") ||
    magnetMeta?.name ||
    (!isHashOrGenericFilename(readableFromUrl) ? readableFromUrl : "") ||
    confirmed.fileName ||
    readableFromUrl ||
    "download.bin";

  const category = isTorrent
    ? "Torrent"
    : classifyFileCategory(derivedName, confirmed.mimeType);
  const sep = settings.downloadDir.includes("\\") ? "\\" : "/";
  const conns = Math.max(1, Math.min(32, confirmed.connections ?? settings.maxConnections));
  const totalBytes = Math.max(0, Number(confirmed.totalBytes) || 0);
  const isHls = Boolean(
    !isTorrent && (confirmed.isHls || /\.m3u8(?:[?#]|$)/i.test(confirmed.url))
  );

  const resolvedName = isTorrent ? sanitizeTorrentFolderName(derivedName) : derivedName;

  return {
    _id: taskId,
    fileName: resolvedName,
    url: confirmed.url,
    category,
    status: "downloading",
    totalBytes,
    downloadedBytes: 0,
    speedBps: 0,
    etaSeconds: 0,
    connections: conns,
    bandwidthLimitKbps: 0,
    lastTryAt: Date.now(),
    createdAt: Date.now(),
    savePath: buildTaskSavePath(
      settings.downloadDir,
      category,
      resolvedName,
      settings.organizeByCategory ?? true
    ),
    tempPath: `${settings.tempDir}${sep}${taskId}`,
    referer: confirmed.referer,
    cookiesJson: confirmed.cookiesJson,
    headersJson: confirmed.headersJson,
    segmentsJson: JSON.stringify(buildInitialSegments(totalBytes, conns, 0)),
    isHls,
    hlsAudioUrl: confirmed.hlsAudioUrl,
    convertToMp4: Boolean(isHls && settings.autoConvertMp4),
    mode: confirmed.mode,
    acceptRanges: confirmed.acceptRanges ?? (isHls ? true : undefined),
    isTorrent,
    torrentInfoHash: confirmed.torrentInfoHash || magnetMeta?.infoHash,
    torrentTrackersJson:
      confirmed.torrentTrackersJson ||
      (magnetMeta ? JSON.stringify(magnetMeta.trackers) : undefined),
    torrentFilesJson: confirmed.torrentFilesJson,
    torrentSelectedFilesJson: confirmed.torrentSelectedFilesJson,
    torrentBase64: confirmed.torrentBase64,
    formatId: confirmed.formatId,
    isAudioOnly: confirmed.isAudioOnly,
    subtitleUrls: confirmed.subtitleUrls,
    streamType: confirmed.streamType,
    quality: confirmed.quality,
    userAgent: confirmed.userAgent,
    origin: confirmed.origin,
  };
}

export function isActiveDownloadStatus(status: DownloadTask["status"]): boolean {
  return status === "downloading" || status === "merging";
}

export function getMiniTabStatusCategory(
  tab: MiniWindowTab
): Exclude<MiniTabFilter, "all"> {
  if (tab.stage === "start") return "start";
  if (tab.stage === "complete") return "complete";
  const isActiveOrQueuedOrDone =
    tab.task.status === "downloading" ||
    tab.task.status === "merging" ||
    tab.task.status === "complete" ||
    tab.task.status === "queued";
  if (
    tab.task.status === "error" ||
    tab.task.status === "error_410" ||
    (!isActiveOrQueuedOrDone && Boolean(tab.task.errorMessage?.trim()))
  ) {
    return "error";
  }
  if (tab.task.status === "queued" || tab.task.status === "paused") return "paused";
  return "active";
}

export function countMiniTabsByCategory(tabs: MiniWindowTab[]): MiniTabCategoryCounts {
  const counts: MiniTabCategoryCounts = {
    active: 0,
    start: 0,
    complete: 0,
    error: 0,
    paused: 0,
    total: tabs.length,
  };
  for (const tab of tabs) {
    const cat = getMiniTabStatusCategory(tab);
    counts[cat] += 1;
  }
  return counts;
}

export function getMiniCategoryColor(
  category: Exclude<MiniTabFilter, "all">
): string {
  switch (category) {
    case "active":
      return "#6366F1";
    case "start":
      return "#06B6D4";
    case "paused":
      return "#F59E0B";
    case "complete":
      return "#10B981";
    case "error":
      return "#EF4444";
  }
}

function resolveStartTabDisplayName(item: IncomingPromptItem): string {
  const isMagnet = /^magnet:\?/i.test(item.url);
  const magnetMeta = isMagnet ? parseMagnetUri(item.url) : null;
  const readableFromUrl = extractReadableUrlFilename(item.url);
  return (
    (item.fileName && !isHashOrGenericFilename(item.fileName) ? item.fileName : "") ||
    magnetMeta?.name ||
    (!isHashOrGenericFilename(readableFromUrl) ? readableFromUrl : "") ||
    item.fileName ||
    readableFromUrl ||
    "download.bin"
  );
}

export function buildMiniWindowSnapshot(
  session: MiniWindowSession,
  tasks: DownloadTask[]
): MiniWindowSnapshot {
  if (!session.open) {
    return { open: false };
  }

  const taskById = new Map<string, DownloadTask>();
  if (session.preparingTasks) {
    for (const prep of session.preparingTasks) {
      taskById.set(prep._id, prep);
    }
  }
  for (const t of tasks) {
    taskById.set(t._id, t);
  }

  // 1. Collect Start tabs
  const startMap = new Map<string, PendingStartEntry>();
  if (session.pendingStarts) {
    for (const entry of session.pendingStarts) {
      if (entry?.id && entry?.item) startMap.set(entry.id, entry);
    }
  }
  if (session.phase === "start" && !startMap.has(session.sessionId)) {
    startMap.set(session.sessionId, { id: session.sessionId, item: session.item });
  }

  // 2. Collect Progress tabs (active, paused, queued, or error)
  const rawProgressIds =
    session.phase === "progress"
      ? session.openTaskIds
      : session.retainedTaskIds ?? [];
  const progressMap = new Map<string, DownloadTask>();
  for (const id of rawProgressIds) {
    const t = taskById.get(id);
    if (t && t.status !== "complete") {
      progressMap.set(t._id, t);
    }
  }
  if (session.phase === "progress" && !progressMap.has(session.focusedTaskId)) {
    const focused = taskById.get(session.focusedTaskId);
    if (focused && focused.status !== "complete") {
      progressMap.set(focused._id, focused);
    }
  }
  const progressTasks = Array.from(progressMap.values());

  // 3. Collect Complete tabs
  const completeMap = new Map<string, DownloadTask>();
  if (session.completedTasks) {
    for (const ct of session.completedTasks) {
      const live = taskById.get(ct._id) || ct;
      completeMap.set(live._id, live);
    }
  }
  if (session.phase === "complete") {
    const liveTask = taskById.get(session.task._id) || session.task;
    completeMap.set(liveTask._id, liveTask);
  }

  // Assemble unified 3-stage tabs list: start -> progress -> complete (preserving insertion order)
  const tabs: MiniWindowTab[] = [];
  for (const entry of startMap.values()) {
    tabs.push({
      id: entry.id,
      stage: "start",
      fileName: resolveStartTabDisplayName(entry.item),
      item: entry.item,
      isTorrent: Boolean(entry.item.isTorrent || isTorrentOrMagnetInput(entry.item.url)),
    });
  }
  for (const t of progressTasks) {
    tabs.push({
      id: t._id,
      stage: "progress",
      task: t,
    });
  }
  for (const ct of completeMap.values()) {
    tabs.push({
      id: ct._id,
      stage: "complete",
      task: ct,
    });
  }

  if (tabs.length === 0) {
    return { open: false };
  }

  const rawFilter: MiniTabFilter = session.tabFilter ?? "all";
  const hasMatchingForFilter =
    rawFilter === "all" || tabs.some((t) => getMiniTabStatusCategory(t) === rawFilter);
  const tabFilter: MiniTabFilter = hasMatchingForFilter ? rawFilter : "all";
  const visibleTabs =
    tabFilter === "all"
      ? tabs
      : tabs.filter((t) => getMiniTabStatusCategory(t) === tabFilter);

  const preferredTabId =
    session.focusedTabId ||
    (session.phase === "start"
      ? session.sessionId
      : session.phase === "complete"
      ? session.task._id
      : session.focusedTaskId);

  const focusedTab =
    visibleTabs.find((t) => t.id === preferredTabId) ||
    visibleTabs[0] ||
    tabs[0];

  if (focusedTab.stage === "start") {
    return {
      open: true,
      phase: "start",
      sessionId: focusedTab.id,
      startItem: focusedTab.item,
      tabs,
      focusedTabId: focusedTab.id,
      tabFilter,
      initialCollapsed: session.initialCollapsed,
    };
  }

  if (focusedTab.stage === "complete") {
    return {
      open: true,
      phase: "complete",
      completeTask: focusedTab.task,
      tabs,
      focusedTabId: focusedTab.id,
      tabFilter,
      initialCollapsed: session.initialCollapsed,
    };
  }

  return {
    open: true,
    phase: "progress",
    focusedTaskId: focusedTab.task._id,
    progressTasks,
    tabs,
    focusedTabId: focusedTab.id,
    tabFilter,
    initialCollapsed: session.initialCollapsed,
  };
}

export const MINI_ENVELOPE_WIDTH = 404;
export const MINI_ENVELOPE_HEIGHT = 480;
export const MINI_EXPANDED_WIDTH = 356;
export const MINI_WIDGET_SIZE = 46;
export const MINI_WIDGET_EDGE_INSET = 24;
export const MINI_WIDGET_BOTTOM_INSET = 8;

