import {
  buildInitialSegments,
  DataUsageDeltaInput,
  flushPendingDataUsage,
  queueDataUsageDelta,
  realmDb,
} from "../db/realmDatabase";
import {
  AppSettings,
  DataUsageNetworkType,
  DownloadTask,
  InterfaceTrafficStat,
  NetworkInterfaceInfo,
  SegmentProgress,
} from "../types/app";
import { getBlockedAdultErrorMessage, isBlockedAdultUrl } from "../utils/adultBlocklist";

interface ActiveRunner {
  taskId: string;
  aborted: boolean;
  realBuffers: Map<number, Uint8Array>;
  unsubTorrent?: () => void;
  unsubNative?: () => void;
}

const activeRunners = new Map<string, ActiveRunner>();
const completedBlobs = new Map<string, Blob>();

const MAX_STREAM_CHUNK_BYTES = 6 * 1024 * 1024;
const BROWSER_RAM_REAL_LIMIT_BYTES = 80 * 1024 * 1024;

type NetworkTarget = Omit<DataUsageDeltaInput, "bytes">;
const taskLastDlBytes = new Map<string, number>();
const taskLastIfaceBytes = new Map<string, Map<string, number>>();
let cachedPrimaryNet: { target: NetworkTarget; fetchedAt: number } | null = null;

function networkKeyFor(type: DataUsageNetworkType, name: string): string {
  const cleanName = (name || "").trim() || "Default";
  return `${type}:${cleanName.toLowerCase()}`;
}

async function resolveFallbackNetworkTarget(boundInterfaces: NetworkInterfaceInfo[]): Promise<NetworkTarget> {
  if (boundInterfaces.length > 0) {
    const first = boundInterfaces[0];
    return {
      id: networkKeyFor(first.type, first.name),
      name: first.name,
      type: first.type,
      ip: first.address,
    };
  }
  const now = Date.now();
  if (cachedPrimaryNet && now - cachedPrimaryNet.fetchedAt < 30_000) {
    return cachedPrimaryNet.target;
  }
  const available = await fetchNetworkInterfaces();
  if (available.length > 0) {
    const rank = (t: NetworkInterfaceInfo["type"]) =>
      t === "wifi" ? 0 : t === "ethernet" ? 1 : t === "usb" ? 2 : 3;
    const sorted = [...available].sort((a, b) => rank(a.type) - rank(b.type));
    const best = sorted[0];
    const target: NetworkTarget = {
      id: networkKeyFor(best.type, best.name),
      name: best.name,
      type: best.type,
      ip: best.address,
    };
    cachedPrimaryNet = { target, fetchedAt: now };
    return target;
  }
  return { id: "default:system", name: "System Network", type: "default" };
}

function seedUsageBaseline(task: DownloadTask) {
  const prevDl = Math.max(0, task.downloadedBytes || 0);
  taskLastDlBytes.set(task._id, prevDl);
  const ifaceMap = new Map<string, number>();
  if (task.interfaceStatsJson) {
    try {
      const parsed = JSON.parse(task.interfaceStatsJson);
      if (Array.isArray(parsed)) {
        for (const s of parsed) {
          if (s && typeof s.downloadedBytes === "number") {
            const key = networkKeyFor(s.type || "other", s.name || s.ip || "Network");
            ifaceMap.set(key, (ifaceMap.get(key) || 0) + Math.max(0, s.downloadedBytes));
          }
        }
      }
    } catch {
      // ignore malformed baseline JSON
    }
  }
  taskLastIfaceBytes.set(task._id, ifaceMap);
}

function clearUsageBaseline(taskId: string) {
  taskLastDlBytes.delete(taskId);
  taskLastIfaceBytes.delete(taskId);
}

function recordUsageProgress(
  taskId: string,
  downloadedBytes: number,
  ifaceStats: InterfaceTrafficStat[] | undefined,
  fallbackNet: NetworkTarget
) {
  const safeTotal = Math.max(0, downloadedBytes || 0);
  const prevTotal = taskLastRecordedOrZero(taskId);
  const totalDelta = Math.max(0, safeTotal - prevTotal);
  if (safeTotal > prevTotal) {
    taskLastDlBytes.set(taskId, safeTotal);
  }

  const prevIface = taskLastIfaceBytes.get(taskId) || new Map<string, number>();
  const deltas: DataUsageDeltaInput[] = [];
  let attributedFromIfaces = 0;

  if (ifaceStats && ifaceStats.length > 0) {
    // Merge by adapter key first so multiple IPs on the same interface combine cleanly
    const curTotals = new Map<string, { target: NetworkTarget; bytes: number }>();
    for (const s of ifaceStats) {
      if (!s || typeof s.downloadedBytes !== "number") continue;
      const nType: DataUsageNetworkType = s.type || "other";
      const nName = s.name || s.ip || "Network";
      const key = networkKeyFor(nType, nName);
      const prevEntry = curTotals.get(key);
      if (prevEntry) {
        prevEntry.bytes += Math.max(0, s.downloadedBytes);
      } else {
        curTotals.set(key, {
          target: { id: key, name: nName, type: nType, ip: s.ip },
          bytes: Math.max(0, s.downloadedBytes),
        });
      }
    }
    for (const [key, cur] of curTotals) {
      const old = prevIface.get(key) || 0;
      const d = Math.max(0, cur.bytes - old);
      if (cur.bytes > old) prevIface.set(key, cur.bytes);
      if (d > 0) {
        attributedFromIfaces += d;
        deltas.push({ ...cur.target, bytes: d });
      }
    }
    taskLastIfaceBytes.set(taskId, prevIface);
  }

  if (deltas.length === 0 && totalDelta > 0) {
    deltas.push({ ...fallbackNet, bytes: totalDelta });
  } else if (totalDelta > attributedFromIfaces) {
    deltas.push({ ...fallbackNet, bytes: totalDelta - attributedFromIfaces });
  }

  if (deltas.length > 0) {
    queueDataUsageDelta(deltas);
  }
}

function taskLastRecordedOrZero(taskId: string): number {
  return taskLastDlBytes.get(taskId) || 0;
}

export function parseEnabledInterfaceIps(settings: AppSettings): string[] {
  if (!settings.enabledInterfaceIpsJson) return [];
  try {
    const parsed = JSON.parse(settings.enabledInterfaceIpsJson);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function parseInterfaceBandwidthLimits(raw?: string): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const ip = k.trim();
      const num = Math.max(0, Math.round(Number(v) || 0));
      if (ip && Number.isFinite(num)) {
        out[ip] = num;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function resolveEffectiveInterfaceLimits(
  taskLimitsJson?: string,
  settingsLimitsJson?: string
): Record<string, number> {
  const defaults = parseInterfaceBandwidthLimits(settingsLimitsJson);
  const overrides = parseInterfaceBandwidthLimits(taskLimitsJson);
  return { ...defaults, ...overrides };
}

export async function fetchNetworkInterfaces(): Promise<NetworkInterfaceInfo[]> {
  try {
    if (typeof window !== "undefined" && window.fluxRealm?.getNetworkInterfaces) {
      const list = await window.fluxRealm.getNetworkInterfaces();
      return Array.isArray(list) ? list : [];
    }
    const res = await fetch("/api/network-interfaces");
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.interfaces) ? data.interfaces : [];
  } catch {
    return [];
  }
}

async function resolveActiveSelectedInterfaces(settings: AppSettings): Promise<NetworkInterfaceInfo[]> {
  if (!settings.multiWanEnabled) return [];
  const selectedIps = new Set(parseEnabledInterfaceIps(settings));
  if (selectedIps.size === 0) return [];
  const available = await fetchNetworkInterfaces();
  return available.filter((iface) => selectedIps.has(iface.address));
}

async function computeBlobSha256(blob: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return undefined;
  }
}

async function fetchRangeSubChunk(params: {
  url: string;
  start: number;
  end: number;
  referer?: string;
  cookiesJson?: string;
  headersJson?: string;
  localAddress?: string;
}): Promise<{ ok: boolean; status: number; bytes?: Uint8Array; error?: string }> {
  const res = await fetch("/api/stream-range", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const json = await res.json();
      if (json?.error) errText = String(json.error);
    } catch {
      // ignore non-json error body
    }
    return { ok: false, status: res.status, error: errText };
  }
  return {
    ok: true,
    status: res.status,
    bytes: new Uint8Array(await res.arrayBuffer()),
  };
}

async function fetchFullStream(params: {
  url: string;
  referer?: string;
  cookiesJson?: string;
  headersJson?: string;
  byteRange?: { offset: number; length: number };
}): Promise<{ ok: boolean; status: number; bytes?: Uint8Array; error?: string }> {
  const res = await fetch("/api/stream-full", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const json = await res.json();
      if (json?.error) errText = String(json.error);
    } catch {
      // ignore non-json error body
    }
    return { ok: false, status: res.status, error: errText };
  }
  return {
    ok: true,
    status: res.status,
    bytes: new Uint8Array(await res.arrayBuffer()),
  };
}

export function getCompletedBlob(taskId: string): Blob | undefined {
  return completedBlobs.get(taskId);
}

export function clearCompletedBlob(taskId: string) {
  completedBlobs.delete(taskId);
}

function parseSegmentsJsonSafely(raw?: string): SegmentProgress[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SegmentProgress[]) : [];
  } catch {
    return [];
  }
}

export function triggerDiskSave(task: DownloadTask) {
  if (typeof window !== "undefined" && window.fluxRealm?.openDownloadedFile && task.savePath) {
    window.fluxRealm.openDownloadedFile(task.savePath);
    return;
  }
  const blob = completedBlobs.get(task._id);
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = task.isHls && task.convertToMp4
    ? task.fileName.replace(/\.ts$/i, ".mp4")
    : task.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function probeRemoteUrl(
  url: string,
  referer?: string,
  cookiesJson?: string,
  headersJson?: string
): Promise<{
  ok: boolean;
  status: number;
  finalUrl?: string;
  totalBytes: number;
  acceptRanges: boolean;
  contentType: string;
  fileName: string;
  error?: string;
}> {
  try {
    if (isBlockedAdultUrl(url, referer)) {
      return {
        ok: false,
        status: 403,
        totalBytes: 0,
        acceptRanges: false,
        contentType: "application/octet-stream",
        fileName: "download.bin",
        error: getBlockedAdultErrorMessage("en"),
      };
    }
    if (typeof window !== "undefined" && window.fluxRealm?.probeUrl) {
      return await window.fluxRealm.probeUrl({ url, referer, cookiesJson, headersJson });
    }
    const res = await fetch("/api/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, referer, cookiesJson, headersJson }),
    });
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      status: 0,
      totalBytes: 0,
      acceptRanges: false,
      contentType: "application/octet-stream",
      fileName: url.split("/").pop()?.split("?")[0] || "download.bin",
      error: err instanceof Error ? err.message : "Probe unreachable",
    };
  }
}

export function rebalanceSegmentsForConnections(
  task: DownloadTask,
  newConnections: number
): SegmentProgress[] {
  const clamped = Math.max(1, Math.min(32, newConnections));
  let segments: SegmentProgress[] = [];
  try {
    segments = JSON.parse(task.segmentsJson);
  } catch {
    segments = [];
  }
  if (!segments.length) {
    const ratio = task.totalBytes > 0 ? task.downloadedBytes / task.totalBytes : 0;
    return buildInitialSegments(task.totalBytes, clamped, ratio);
  }
  if (segments.length === clamped) return segments;
  if (segments.some((s) => (s.downloadedBytes || 0) > 0)) return segments;

  const ratio = task.totalBytes > 0 ? task.downloadedBytes / task.totalBytes : 0;
  return buildInitialSegments(task.totalBytes, clamped, ratio);
}

const webHlsResumeCache = new Map<string, Map<string, Uint8Array>>();

export function stopDownloadTask(taskId: string) {
  const runner = activeRunners.get(taskId);
  if (runner) {
    runner.aborted = true;
    runner.unsubTorrent?.();
    runner.unsubNative?.();
    activeRunners.delete(taskId);
  }
  clearUsageBaseline(taskId);
  clearCompletedBlob(taskId);
  void flushPendingDataUsage();
  webHlsResumeCache.delete(taskId);
  if (typeof window !== "undefined") {
    window.fluxRealm?.cancelNativeDownload?.(taskId).catch(() => {});
    window.fluxRealm?.stopTorrentDownload?.(taskId).catch(() => {});
  }
}

export async function pauseDownloadTask(task: DownloadTask) {
  const runner = activeRunners.get(task._id);
  if (runner) {
    runner.aborted = true;
    runner.unsubTorrent?.();
    runner.unsubNative?.();
    activeRunners.delete(task._id);
  }
  clearUsageBaseline(task._id);
  void flushPendingDataUsage();
  if (typeof window !== "undefined") {
    await window.fluxRealm?.pauseNativeDownload?.(task._id).catch(() => {});
    await window.fluxRealm?.stopTorrentDownload?.(task._id).catch(() => {});
  }
  const latestAll = await realmDb.objects<DownloadTask>("DownloadTask");
  const latest = latestAll.find((t) => t._id === task._id);
  const baseTask =
    latest && (latest.downloadedBytes || 0) >= (task.downloadedBytes || 0) ? latest : task;
  const segs: SegmentProgress[] = parseSegmentsJsonSafely(baseTask.segmentsJson).map((s) => ({
    ...s,
    state: s.state === "done" ? "done" : "paused",
  }));
  await realmDb.upsert("DownloadTask", {
    ...baseTask,
    status: "paused",
    speedBps: 0,
    errorMessage: undefined,
    startedBySchedule: false,
    lastTryAt: Date.now(),
    segmentsJson: JSON.stringify(segs),
  });
}

export async function startOrResumeDownloadTask(
  initialTask: DownloadTask,
  getLatestSettings: () => AppSettings,
  onNtlmAutoThrottle?: (taskId: string) => void
) {
  if (activeRunners.has(initialTask._id)) return;

  const settings = getLatestSettings();
  if (isBlockedAdultUrl(initialTask.url, initialTask.referer)) {
    await realmDb.upsert("DownloadTask", {
      ...initialTask,
      status: "error",
      speedBps: 0,
      errorMessage: getBlockedAdultErrorMessage(settings.language),
      lastTryAt: Date.now(),
    });
    return;
  }
  let effectiveConnections = Math.max(1, Math.min(32, initialTask.connections));

  // Auto-throttle threads when NTLM proxy auth is active
  if (
    settings.proxyEnabled &&
    settings.proxyAuthEnabled &&
    settings.proxyAuthMethod === "NTLM" &&
    effectiveConnections > 16
  ) {
    effectiveConnections = 12;
    onNtlmAutoThrottle?.(initialTask._id);
  }

  const rebalanced = rebalanceSegmentsForConnections(initialTask, effectiveConnections);
  const workingTask: DownloadTask = {
    ...initialTask,
    connections: effectiveConnections,
    status: "downloading",
    mode: "real",
    errorMessage: undefined,
    lastTryAt: Date.now(),
    segmentsJson: JSON.stringify(rebalanced),
  };

  await realmDb.upsert("DownloadTask", workingTask);
  seedUsageBaseline(workingTask);
  const activeInterfaces = await resolveActiveSelectedInterfaces(settings);
  const fallbackNet = await resolveFallbackNetworkTarget(activeInterfaces);

  // 1. BitTorrent / Magnet handler
  if (workingTask.isTorrent) {
    if (
      typeof window !== "undefined" &&
      window.fluxRealm?.startTorrentDownload &&
      window.fluxRealm?.onTorrentProgress
    ) {
      const parentDir =
        workingTask.savePath.replace(/[\\/][^\\/]+$/, "") || settings.downloadDir;
      let selectedFileIndexes: number[] | undefined;
      if (workingTask.torrentSelectedFilesJson) {
        try {
          const parsed = JSON.parse(workingTask.torrentSelectedFilesJson);
          if (Array.isArray(parsed) && parsed.length > 0) {
            selectedFileIndexes = parsed.filter((n): n is number => typeof n === "number" && n > 0);
          }
        } catch {
          selectedFileIndexes = undefined;
        }
      }
      // Subscribe before invoking startTorrentDownload so double-clicks cannot spawn duplicates
      // and early progress/error events from aria2c are never missed.
      runElectronTorrentTracker(workingTask, fallbackNet);
      const started = await window.fluxRealm.startTorrentDownload({
        taskId: workingTask._id,
        sourceUri: workingTask.url,
        saveDir: workingTask.savePath,
        parentDir,
        torrentName: workingTask.fileName,
        torrentBase64: workingTask.torrentBase64,
        bandwidthLimitKbps: workingTask.bandwidthLimitKbps,
        selectedFileIndexes,
        sequential:
          workingTask.torrentSequential ?? settings.torrentSequentialDefault ?? true,
        seedAfterComplete: false,
        uploadLimitKbps: workingTask.torrentUploadLimitKbps ?? 0,
        boundInterfaceIps:
          settings.multiWanEnabled && activeInterfaces.length > 0
            ? activeInterfaces.map((i) => i.address).filter(Boolean)
            : undefined,
      });
      if (started.ok && started.engine === "aria2c") {
        return;
      }
      const prevRunner = activeRunners.get(workingTask._id);
      if (prevRunner) {
        prevRunner.aborted = true;
        prevRunner.unsubTorrent?.();
        activeRunners.delete(workingTask._id);
      }
      clearUsageBaseline(workingTask._id);
      await realmDb.upsert("DownloadTask", {
        ...workingTask,
        status: "error",
        speedBps: 0,
        errorMessage: started.error || "BitTorrent engine unavailable",
      });
      return;
    }

    clearUsageBaseline(workingTask._id);
    await realmDb.upsert("DownloadTask", {
      ...workingTask,
      status: "error",
      speedBps: 0,
      errorMessage:
        settings.language === "ar"
          ? "تنزيل التورنت المباشر متاح في نسخة سطح المكتب (Windows)"
          : "BitTorrent downloads require the Windows desktop app",
    });
    return;
  }

  // 2. Native Direct-to-Disk Downloader (Zero Renderer Buffer RAM)
  if (
    typeof window !== "undefined" &&
    window.fluxRealm?.startNativeDownload &&
    window.fluxRealm?.onNativeDownloadProgress
  ) {
    await runElectronNativeDownload(workingTask, settings, activeInterfaces, fallbackNet);
    return;
  }

  // 3. Web Sandbox Fallback: Probe first, then download real HTTP bytes via /api/stream-range
  await runWebRealDownload(workingTask, getLatestSettings, activeInterfaces, fallbackNet);
}

async function runElectronNativeDownload(
  task: DownloadTask,
  settings: AppSettings,
  boundInterfaces: NetworkInterfaceInfo[],
  fallbackNet: NetworkTarget
) {
  if (!window.fluxRealm?.startNativeDownload || !window.fluxRealm?.onNativeDownloadProgress) {
    return;
  }

  const runner: ActiveRunner = {
    taskId: task._id,
    aborted: false,
    realBuffers: new Map(),
  };

  let existingSegments: SegmentProgress[] = [];
  try {
    existingSegments = JSON.parse(task.segmentsJson || "[]");
  } catch {
    existingSegments = [];
  }

  let updating = false;
  type NativeEv = Parameters<
    Parameters<
      NonNullable<NonNullable<typeof window.fluxRealm>["onNativeDownloadProgress"]>
    >[0]
  >[0];
  let queuedProgress: NativeEv | null = null;
  let terminalEvent: NativeEv | null = null;

  const processNativeEvent = async (ev: NativeEv) => {
    if (runner.aborted) return;

    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const latest = allTasks.find((t) => t._id === task._id) || task;

    if (ev.done) {
      runner.aborted = true;
      runner.unsubNative?.();
      activeRunners.delete(task._id);
      clearUsageBaseline(task._id);
      void flushPendingDataUsage();
      if (latest.expectedSha256) {
        const expected = latest.expectedSha256.trim().replace(/^sha256:/i, "").toLowerCase();
        const actual = (ev.sha256 || "").trim().toLowerCase();
        if (!actual || actual !== expected) {
          await realmDb.upsert("DownloadTask", {
            ...latest,
            status: "error",
            speedBps: 0,
            errorMessage: `SHA-256 verification failed (expected ${expected.slice(0, 12)}…)`,
            lastTryAt: Date.now(),
          });
          return;
        }
      }
      const finalDl = ev.downloadedBytes ?? ev.totalBytes ?? latest.totalBytes;
      recordUsageProgress(task._id, finalDl, ev.interfaceStats, fallbackNet);
      const finalSegs: SegmentProgress[] = (
        ev.segments || parseSegmentsJsonSafely(latest.segmentsJson)
      ).map((s: SegmentProgress) => ({
        ...s,
        downloadedBytes: s.endByte >= s.startByte ? s.endByte - s.startByte + 1 : 0,
        state: "done" as const,
      }));
      await realmDb.upsert("DownloadTask", {
        ...latest,
        status: "complete",
        savePath: ev.savePath || latest.savePath,
        fileName: ev.fileName || latest.fileName,
        totalBytes: ev.totalBytes ?? latest.totalBytes,
        downloadedBytes: finalDl,
        speedBps: 0,
        etaSeconds: 0,
        sha256: ev.sha256 || latest.sha256,
        segmentsJson: JSON.stringify(finalSegs),
        interfaceStatsJson:
          ev.interfaceStats && ev.interfaceStats.length > 0
            ? JSON.stringify(ev.interfaceStats.map((s) => ({ ...s, speedBps: 0 })))
            : latest.interfaceStatsJson,
        lastTryAt: Date.now(),
      });
      return;
    }

    if (ev.errorCode === 410 || ev.error) {
      runner.aborted = true;
      runner.unsubNative?.();
      activeRunners.delete(task._id);
      clearUsageBaseline(task._id);
      void flushPendingDataUsage();
      await realmDb.upsert("DownloadTask", {
        ...latest,
        status: ev.errorCode === 410 ? "error_410" : "error",
        speedBps: 0,
        errorMessage: ev.error || "Download failed",
        lastTryAt: Date.now(),
      });
      return;
    }

    const nextDlBytes = ev.downloadedBytes ?? latest.downloadedBytes;
    recordUsageProgress(task._id, nextDlBytes, ev.interfaceStats, fallbackNet);

    const nextTotalBytes = (() => {
      if (latest.totalBytes > 0) {
        if (latest.isHls || latest.formatId) {
          return Math.max(latest.totalBytes, nextDlBytes);
        }
        return ev.totalBytes && ev.totalBytes > latest.totalBytes
          ? Math.max(ev.totalBytes, nextDlBytes)
          : Math.max(latest.totalBytes, nextDlBytes);
      }
      return ev.totalBytes && ev.totalBytes > 0 ? Math.max(ev.totalBytes, nextDlBytes) : 0;
    })();

    await realmDb.upsert("DownloadTask", {
      ...latest,
      downloadedBytes: nextDlBytes,
      totalBytes: nextTotalBytes,
      acceptRanges: ev.acceptRanges ?? latest.acceptRanges,
      speedBps: ev.speedBps ?? 0,
      etaSeconds: ev.etaSeconds ?? 0,
      segmentsJson: ev.segments ? JSON.stringify(ev.segments) : latest.segmentsJson,
      interfaceStatsJson:
        ev.interfaceStats && ev.interfaceStats.length > 0
          ? JSON.stringify(ev.interfaceStats)
          : latest.interfaceStatsJson,
      lastTryAt: Date.now(),
    });
  };

  const unsub = window.fluxRealm.onNativeDownloadProgress((ev) => {
    if (ev.taskId !== task._id || runner.aborted) return;
    const isTerminal = Boolean(ev.done || ev.errorCode === 410 || ev.error);
    if (updating) {
      if (isTerminal) {
        terminalEvent = ev;
        queuedProgress = null;
      } else if (!terminalEvent) {
        queuedProgress = ev;
      }
      return;
    }
    updating = true;
    void (async () => {
      try {
        await processNativeEvent(ev);
        while ((terminalEvent || queuedProgress) && !runner.aborted) {
          const nextEv = terminalEvent ?? queuedProgress!;
          if (terminalEvent) {
            terminalEvent = null;
            queuedProgress = null;
          } else {
            queuedProgress = null;
          }
          await processNativeEvent(nextEv);
        }
      } finally {
        updating = false;
      }
    })();
  });

  runner.unsubNative = unsub;
  activeRunners.set(task._id, runner);

  const res = await window.fluxRealm.startNativeDownload({
    taskId: task._id,
    url: task.url,
    fileName: task.fileName,
    savePath: task.savePath,
    tempDir: settings.tempDir,
    connections: task.connections,
    bandwidthLimitKbps: task.bandwidthLimitKbps,
    globalBandwidthLimitKbps: settings.globalBandwidthLimitKbps,
    totalBytes: task.totalBytes,
    referer: task.referer,
    cookiesJson: task.cookiesJson,
    headersJson: task.headersJson,
    formatId: task.formatId,
    isAudioOnly: task.isAudioOnly,
    isHls: task.isHls,
    convertToMp4: task.convertToMp4,
    hlsAudioUrl: task.hlsAudioUrl,
    subtitleUrls: task.subtitleUrls,
    streamType: task.streamType,
    quality: task.quality,
    userAgent: task.userAgent,
    origin: task.origin,
    segments: existingSegments,
    boundInterfaceIps: boundInterfaces.map((i) => i.address),
    interfaceLimitsKbps: resolveEffectiveInterfaceLimits(
      task.interfaceBandwidthLimitsJson,
      settings.interfaceBandwidthLimitsJson
    ),
    allowOverwrite: task.allowOverwrite,
    expectedSha256: task.expectedSha256,
  });

  if (!res.ok) {
    runner.aborted = true;
    runner.unsubNative?.();
    activeRunners.delete(task._id);
    clearUsageBaseline(task._id);
    await realmDb.upsert("DownloadTask", {
      ...task,
      status: "error",
      speedBps: 0,
      errorMessage: res.error || "Failed to start native download",
      lastTryAt: Date.now(),
    });
  }
}

function runElectronTorrentTracker(task: DownloadTask, fallbackNet: NetworkTarget) {
  if (!window.fluxRealm?.onTorrentProgress) return;
  const runner: ActiveRunner = {
    taskId: task._id,
    aborted: false,
    realBuffers: new Map(),
  };

  let updatingTorrent = false;
  type TorrentEv = Parameters<
    Parameters<
      NonNullable<NonNullable<typeof window.fluxRealm>["onTorrentProgress"]>
    >[0]
  >[0];
  let queuedTorrent: TorrentEv | null = null;
  let terminalTorrent: TorrentEv | null = null;

  const processTorrentEvent = async (ev: TorrentEv) => {
    if (runner.aborted) return;
    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const latest = allTasks.find((t) => t._id === task._id) || task;

    if (ev.done) {
      runner.aborted = true;
      runner.unsubTorrent?.();
      activeRunners.delete(task._id);
      const finalTorrentBytes = ev.downloadedBytes ?? ev.totalBytes ?? latest.totalBytes;
      recordUsageProgress(task._id, finalTorrentBytes, undefined, fallbackNet);
      clearUsageBaseline(task._id);
      void flushPendingDataUsage();
      const segs: SegmentProgress[] = parseSegmentsJsonSafely(latest.segmentsJson).map((s) => ({
        ...s,
        downloadedBytes: s.endByte >= s.startByte ? s.endByte - s.startByte + 1 : 0,
        state: "done" as const,
      }));
      let completedFilesJson = latest.torrentFilesJson;
      if (latest.torrentFilesJson) {
        try {
          const existing = JSON.parse(latest.torrentFilesJson);
          if (Array.isArray(existing)) {
            let selectedSet: Set<number> | null = null;
            if (latest.torrentSelectedFilesJson) {
              try {
                const parsedSel = JSON.parse(latest.torrentSelectedFilesJson);
                if (Array.isArray(parsedSel) && parsedSel.length > 0) {
                  selectedSet = new Set(parsedSel.filter((n): n is number => typeof n === "number"));
                }
              } catch {
                selectedSet = null;
              }
            }
            completedFilesJson = JSON.stringify(
              existing.map((f: Record<string, unknown>, idx: number) => {
                const fIdx = typeof f.index === "number" ? f.index : idx + 1;
                const isSelected = selectedSet ? selectedSet.has(fIdx) : f.selected !== false;
                const len = typeof f.length === "number" ? f.length : 0;
                return {
                  ...f,
                  index: fIdx,
                  selected: isSelected,
                  completedBytes: isSelected ? len : typeof f.completedBytes === "number" ? f.completedBytes : 0,
                  status: isSelected ? "complete" : "skipped",
                  pct: isSelected ? 100 : 0,
                };
              })
            );
          }
        } catch {
          completedFilesJson = latest.torrentFilesJson;
        }
      }
      await realmDb.upsert("DownloadTask", {
        ...latest,
        status: "complete",
        totalBytes: ev.totalBytes ?? latest.totalBytes,
        downloadedBytes: finalTorrentBytes,
        speedBps: 0,
        etaSeconds: 0,
        sha256: ev.sha256 || latest.sha256,
        segmentsJson: JSON.stringify(segs),
        torrentFilesJson: completedFilesJson,
        lastTryAt: Date.now(),
      });
      return;
    }

    if (ev.error) {
      runner.aborted = true;
      runner.unsubTorrent?.();
      activeRunners.delete(task._id);
      clearUsageBaseline(task._id);
      void flushPendingDataUsage();
      await realmDb.upsert("DownloadTask", {
        ...latest,
        status: "error",
        speedBps: 0,
        errorMessage: ev.error,
        lastTryAt: Date.now(),
      });
      return;
    }

    const total = ev.totalBytes > 0 ? ev.totalBytes : latest.totalBytes;
    const clampedDl = total > 0 ? Math.min(total, ev.downloadedBytes) : ev.downloadedBytes;
    recordUsageProgress(task._id, clampedDl, undefined, fallbackNet);
    const ratio = total > 0 ? Math.min(1, ev.downloadedBytes / total) : 0;
    const segs = buildInitialSegments(total, latest.connections, ratio);
    const remaining = Math.max(0, total - ev.downloadedBytes);
    const stableEta =
      typeof ev.etaSeconds === "number"
        ? ev.etaSeconds
        : ev.speedBps > 0
        ? Math.ceil(remaining / ev.speedBps)
        : 0;
    let nextTorrentFilesJson = latest.torrentFilesJson;
    if (Array.isArray(ev.files) && ev.files.length > 0) {
      let existingList: Array<Record<string, unknown>> = [];
      if (latest.torrentFilesJson) {
        try {
          const parsed = JSON.parse(latest.torrentFilesJson);
          if (Array.isArray(parsed)) existingList = parsed;
        } catch {
          existingList = [];
        }
      }
      if (existingList.length === 0) {
        const normSave = latest.savePath.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
        nextTorrentFilesJson = JSON.stringify(
          ev.files.map((f) => {
            const fp = (f.path || "").replace(/\\/g, "/");
            const rel =
              normSave && fp.toLowerCase().startsWith(normSave + "/")
                ? fp.slice(normSave.length + 1)
                : fp.replace(/^[A-Za-z]:\//, "");
            return { ...f, path: rel || f.path };
          })
        );
      } else {
        const byIndex = new Map<number, (typeof ev.files)[number]>();
        for (const f of ev.files) {
          if (typeof f.index === "number" && f.index > 0) byIndex.set(f.index, f);
        }
        nextTorrentFilesJson = JSON.stringify(
          existingList.map((entry, idx) => {
            const fIdx = typeof entry.index === "number" ? entry.index : idx + 1;
            const live = byIndex.get(fIdx);
            if (!live) return entry;
            return {
              ...entry,
              index: fIdx,
              length:
                typeof live.length === "number" && live.length > 0
                  ? live.length
                  : entry.length,
              completedBytes: live.completedBytes ?? 0,
              selected: live.selected ?? true,
              status: live.status,
              pct: live.pct,
            };
          })
        );
      }
    }
    await realmDb.upsert("DownloadTask", {
      ...latest,
      totalBytes: total,
      downloadedBytes: clampedDl,
      speedBps: ev.speedBps,
      peersCount: ev.peersCount,
      seedsCount: ev.seedsCount ?? latest.seedsCount ?? 0,
      uploadSpeedBps: ev.uploadSpeedBps ?? latest.uploadSpeedBps ?? 0,
      uploadedBytes: ev.uploadedBytes ?? latest.uploadedBytes ?? 0,
      shareRatio: ev.shareRatio ?? latest.shareRatio ?? 0,
      etaSeconds: stableEta,
      segmentsJson: JSON.stringify(segs),
      torrentFilesJson: nextTorrentFilesJson,
      lastTryAt: Date.now(),
    });
  };

  const unsub = window.fluxRealm.onTorrentProgress((ev) => {
    if (ev.taskId !== task._id || runner.aborted) return;
    const isTerminal = Boolean(ev.done || ev.error);
    if (updatingTorrent) {
      if (isTerminal) {
        terminalTorrent = ev;
        queuedTorrent = null;
      } else if (!terminalTorrent) {
        queuedTorrent = ev;
      }
      return;
    }
    updatingTorrent = true;
    void (async () => {
      try {
        await processTorrentEvent(ev);
        while ((terminalTorrent || queuedTorrent) && !runner.aborted) {
          const nextEv = terminalTorrent ?? queuedTorrent!;
          if (terminalTorrent) {
            terminalTorrent = null;
            queuedTorrent = null;
          } else {
            queuedTorrent = null;
          }
          await processTorrentEvent(nextEv);
        }
      } finally {
        updatingTorrent = false;
      }
    })();
  });

  runner.unsubTorrent = unsub;
  activeRunners.set(task._id, runner);
}

interface WebHlsSegmentSpec {
  index: number;
  url: string;
  byteRange?: { offset: number; length: number };
  initSegment?: { url: string; byteRange?: { offset: number; length: number } };
  key?: { method: "NONE" | "AES-128" | "SAMPLE-AES"; url?: string; ivHex?: string };
}

function hexToUint8Array(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "").padStart(32, "0").slice(-32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function decryptAes128Cbc(
  cipherBytes: Uint8Array,
  keyBytes: Uint8Array,
  ivHex: string
): Promise<Uint8Array> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error("WebCrypto unavailable for AES-128 HLS decryption");
  }
  const keyBuf = new Uint8Array(keyBytes).buffer;
  const ivBuf = new Uint8Array(hexToUint8Array(ivHex)).buffer;
  const dataBuf = new Uint8Array(cipherBytes).buffer;
  const cryptoKey = await crypto.subtle.importKey("raw", keyBuf, { name: "AES-CBC" }, false, ["decrypt"]);
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-CBC", iv: ivBuf }, cryptoKey, dataBuf);
  return new Uint8Array(plainBuf);
}

async function runWebHlsDownload(
  initialTask: DownloadTask,
  runner: ActiveRunner,
  getLatestSettings: () => AppSettings,
  fallbackNet: NetworkTarget
) {
  const manifestRes = await fetch("/api/hls-manifest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: initialTask.url,
      audioUrl: initialTask.hlsAudioUrl,
      referer: initialTask.referer,
      cookiesJson: initialTask.cookiesJson,
      headersJson: initialTask.headersJson,
    }),
  });
  let manifest: {
    ok?: boolean;
    error?: string;
    videoTrack?: { segments?: WebHlsSegmentSpec[] };
    audioTrack?: { segments?: WebHlsSegmentSpec[] };
    keysByUrl?: Record<string, string>;
  } | null = null;
  try {
    manifest = await manifestRes.json();
  } catch {
    throw new Error(`HLS manifest request failed (HTTP ${manifestRes.status})`);
  }
  if (runner.aborted) return;

  const videoSegs: WebHlsSegmentSpec[] = Array.isArray(manifest?.videoTrack?.segments)
    ? manifest.videoTrack.segments
    : [];
  const audioSegs: WebHlsSegmentSpec[] = Array.isArray(manifest?.audioTrack?.segments)
    ? manifest.audioTrack.segments
    : [];
  if (!manifestRes.ok || !manifest?.ok || videoSegs.length === 0) {
    throw new Error(manifest?.error || `No HLS segments found in playlist (HTTP ${manifestRes.status})`);
  }

  const keyCryptoCache = new Map<string, Uint8Array>();
  const rawKeys = (manifest.keysByUrl || {}) as Record<string, string>;
  for (const [kUrl, b64] of Object.entries(rawKeys)) {
    keyCryptoCache.set(kUrl, base64ToUint8Array(b64));
  }

  let segCache = webHlsResumeCache.get(initialTask._id);
  if (!segCache) {
    segCache = new Map<string, Uint8Array>();
    webHlsResumeCache.set(initialTask._id, segCache);
  }

  type FetchUnit = {
    cacheKey: string;
    track: "v" | "a";
    segIndex: number;
    isInit: boolean;
    url: string;
    byteRange?: { offset: number; length: number };
    key?: WebHlsSegmentSpec["key"];
  };

  const units: FetchUnit[] = [];
  const seenInitKeys = new Set<string>();
  const addTrackUnits = (track: "v" | "a", specs: WebHlsSegmentSpec[]) => {
    for (const seg of specs) {
      if (seg.initSegment?.url) {
        const initCacheKey = `${track}:init:${seg.initSegment.url}:${seg.initSegment.byteRange?.offset ?? 0}:${seg.initSegment.byteRange?.length ?? 0}`;
        if (!seenInitKeys.has(initCacheKey)) {
          seenInitKeys.add(initCacheKey);
          units.push({
            cacheKey: initCacheKey,
            track,
            segIndex: -1,
            isInit: true,
            url: seg.initSegment.url,
            byteRange: seg.initSegment.byteRange,
          });
        }
      }
      units.push({
        cacheKey: `${track}:seg:${seg.index}`,
        track,
        segIndex: seg.index,
        isInit: false,
        url: seg.url,
        byteRange: seg.byteRange,
        key: seg.key,
      });
    }
  };
  addTrackUnits("v", videoSegs);
  if (audioSegs.length > 0) addTrackUnits("a", audioSegs);

  const totalCount = units.length;
  const visualCount = Math.min(32, Math.max(1, totalCount));
  const segProgress: SegmentProgress[] = Array.from({ length: visualCount }, (_, idx) => ({
    index: idx,
    startByte: idx * 1000,
    endByte: (idx + 1) * 1000 - 1,
    downloadedBytes: 0,
    state: "idle",
  }));

  let completedCount = 0;
  let totalRealBytes = 0;
  for (let i = 0; i < units.length; i++) {
    const cached = segCache.get(units[i].cacheKey);
    if (cached) {
      completedCount++;
      totalRealBytes += cached.byteLength;
      const bucket = Math.min(visualCount - 1, Math.floor((i * visualCount) / totalCount));
      segProgress[bucket].downloadedBytes = 1000;
      segProgress[bucket].state = "done";
    }
  }

  const initialEst =
    completedCount > 0
      ? Math.max(totalRealBytes, Math.round((totalRealBytes / completedCount) * totalCount))
      : totalCount * 1000;

  let task: DownloadTask = {
    ...initialTask,
    totalBytes: initialEst,
    downloadedBytes: totalRealBytes,
    segmentsJson: JSON.stringify(segProgress),
  };
  await realmDb.upsert("DownloadTask", task);

  let nextIdx = 0;
  let lastDbSync = 0;
  let speedWinStart = performance.now();
  let speedWinBytes = 0;
  let cachedSpeedBps = 0;
  let cachedEtaSec = 0;

  const worker = async () => {
    while (!runner.aborted) {
      const idx = nextIdx++;
      if (idx >= totalCount) break;
      const unit = units[idx];
      if (segCache!.has(unit.cacheKey)) continue;

      const bucket = Math.min(visualCount - 1, Math.floor((idx * visualCount) / totalCount));
      if (segProgress[bucket].state === "idle") {
        segProgress[bucket].state = "active";
      }

      const t0 = performance.now();
      let plainBytes: Uint8Array | undefined;
      let lastErr = "Segment download failed";
      for (let attempt = 0; attempt < 3 && !runner.aborted; attempt++) {
        const res = await fetchFullStream({
          url: unit.url,
          referer: task.referer,
          cookiesJson: task.cookiesJson,
          headersJson: task.headersJson,
          byteRange: unit.byteRange,
        });
        if (runner.aborted) return;
        if (res.ok && res.bytes) {
          plainBytes = res.bytes;
          break;
        }
        lastErr = res.error || `Segment HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
      if (runner.aborted) return;
      if (!plainBytes) {
        throw new Error(lastErr);
      }

      if (unit.key?.method === "AES-128" && unit.key.url) {
        const keyBytes = keyCryptoCache.get(unit.key.url);
        if (!keyBytes) {
          throw new Error("Missing AES-128 decryption key");
        }
        plainBytes = await decryptAes128Cbc(plainBytes, keyBytes, unit.key.ivHex || "0");
      }

      segCache!.set(unit.cacheKey, plainBytes);
      totalRealBytes += plainBytes.byteLength;
      if (totalRealBytes > BROWSER_RAM_REAL_LIMIT_BYTES) {
        throw new Error("HLS stream exceeds 80 MB browser limit; use desktop app for large streams");
      }

      completedCount++;
      segProgress[bucket].downloadedBytes = 1000;
      segProgress[bucket].state = "done";

      const sampleEst = Math.max(
        totalRealBytes,
        Math.round((totalRealBytes / Math.max(1, completedCount)) * totalCount)
      );
      const lockThreshold = Math.min(3, totalCount);
      const estTotal =
        task.totalBytes > totalCount * 1000 && completedCount >= lockThreshold
          ? Math.max(task.totalBytes, totalRealBytes)
          : sampleEst;
      const remainingBytes = Math.max(0, estTotal - totalRealBytes);
      speedWinBytes += plainBytes.byteLength;
      const winElapsedMs = performance.now() - speedWinStart;
      if (winElapsedMs >= 2000) {
        cachedSpeedBps = Math.round(speedWinBytes / (winElapsedMs / 1000));
        cachedEtaSec = cachedSpeedBps > 0 ? Math.ceil(remainingBytes / cachedSpeedBps) : 0;
        speedWinBytes = 0;
        speedWinStart = performance.now();
      }

      const settings = getLatestSettings();
      const capKbps =
        task.bandwidthLimitKbps > 0
          ? task.bandwidthLimitKbps
          : settings.globalBandwidthLimitKbps > 0
          ? settings.globalBandwidthLimitKbps
          : 0;
      if (capKbps > 0) {
        const targetMs = (plainBytes.byteLength / (capKbps * 1024)) * 1000;
        const actualMs = performance.now() - t0;
        if (targetMs > actualMs + 10) {
          await new Promise((r) => setTimeout(r, Math.min(2000, targetMs - actualMs)));
        }
      }

      const now = Date.now();
      if (now - lastDbSync >= 220 || completedCount === totalCount) {
        lastDbSync = now;
        recordUsageProgress(task._id, totalRealBytes, undefined, fallbackNet);
        const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
        const latest = allTasks.find((t) => t._id === task._id) || task;
        task = {
          ...latest,
          totalBytes: estTotal,
          downloadedBytes: totalRealBytes,
          speedBps: cachedSpeedBps,
          etaSeconds: cachedEtaSec,
          segmentsJson: JSON.stringify(segProgress),
          lastTryAt: now,
        };
        await realmDb.upsert("DownloadTask", task);
      }
    }
  };

  const workerCount = Math.min(Math.max(1, task.connections), Math.min(8, totalCount));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (runner.aborted) return;

  const assembleTrack = (track: "v" | "a", specs: WebHlsSegmentSpec[]): { bytes: Uint8Array; isFmp4: boolean } => {
    const parts: Uint8Array[] = [];
    let lastInit = "";
    let isFmp4 = false;
    for (const seg of specs) {
      if (seg.initSegment?.url) {
        isFmp4 = true;
        const initKey = `${track}:init:${seg.initSegment.url}:${seg.initSegment.byteRange?.offset ?? 0}:${seg.initSegment.byteRange?.length ?? 0}`;
        if (initKey !== lastInit) {
          lastInit = initKey;
          const initBuf = segCache!.get(initKey);
          if (initBuf) parts.push(initBuf);
        }
      }
      const segBuf = segCache!.get(`${track}:seg:${seg.index}`);
      if (segBuf) parts.push(segBuf);
    }
    return { bytes: concatUint8Arrays(parts), isFmp4 };
  };

  const videoTrackData = assembleTrack("v", videoSegs);
  const audioTrackData = audioSegs.length > 0 ? assembleTrack("a", audioSegs) : null;
  const wantMp4 = Boolean(task.convertToMp4 || /\.mp4$/i.test(task.fileName) || audioTrackData || videoTrackData.isFmp4);

  const allPreMux = await realmDb.objects<DownloadTask>("DownloadTask");
  const latestPreMux = allPreMux.find((t) => t._id === task._id) || task;
  await realmDb.upsert("DownloadTask", {
    ...latestPreMux,
    status: "merging",
    speedBps: 0,
    etaSeconds: 0,
    lastTryAt: Date.now(),
  });

  let finalBytes: Uint8Array = videoTrackData.bytes;
  let finalMime = videoTrackData.isFmp4 ? "video/mp4" : "video/mp2t";
  let finalFileName = task.fileName;

  if (wantMp4 || audioTrackData) {
    try {
      const metaBytes = new TextEncoder().encode(
        JSON.stringify({
          videoLen: videoTrackData.bytes.byteLength,
          audioLen: audioTrackData?.bytes.byteLength || 0,
          convertToMp4: wantMp4,
          videoExt: videoTrackData.isFmp4 ? "mp4" : "ts",
          audioExt: audioTrackData?.isFmp4 ? "mp4" : "ts",
        })
      );
      const packet = new Uint8Array(
        4 + metaBytes.byteLength + videoTrackData.bytes.byteLength + (audioTrackData?.bytes.byteLength || 0)
      );
      new DataView(packet.buffer).setUint32(0, metaBytes.byteLength, true);
      packet.set(metaBytes, 4);
      packet.set(videoTrackData.bytes, 4 + metaBytes.byteLength);
      if (audioTrackData) {
        packet.set(audioTrackData.bytes, 4 + metaBytes.byteLength + videoTrackData.bytes.byteLength);
      }

      const muxRes = await fetch("/api/hls-mux", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: packet,
      });
      if (muxRes.ok) {
        finalBytes = new Uint8Array(await muxRes.arrayBuffer());
        finalMime = wantMp4 ? "video/mp4" : "video/mp2t";
        if (wantMp4 && /\.(ts|m3u8)$/i.test(finalFileName)) {
          finalFileName = finalFileName.replace(/\.(ts|m3u8)$/i, ".mp4");
        }
      }
    } catch {
      // Fall back cleanly to concatenated bytes if server mux is unavailable
    }
  }

  if (runner.aborted) return;

  const blob = new Blob([new Uint8Array(finalBytes)], { type: finalMime });
  webHlsResumeCache.delete(task._id);
  const sha256 = await computeBlobSha256(blob);

  const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
  const latest = allTasks.find((t) => t._id === task._id) || task;
  if (latest.expectedSha256) {
    const expected = latest.expectedSha256.trim().replace(/^sha256:/i, "").toLowerCase();
    if (!sha256 || sha256.toLowerCase() !== expected) {
      throw new Error(`SHA-256 verification failed (expected ${expected.slice(0, 12)}…)`);
    }
  }
  completedBlobs.set(task._id, blob);
  recordUsageProgress(task._id, blob.size, undefined, fallbackNet);
  clearUsageBaseline(task._id);
  void flushPendingDataUsage();
  await realmDb.upsert("DownloadTask", {
    ...latest,
    fileName: finalFileName,
    status: "complete",
    downloadedBytes: blob.size,
    totalBytes: blob.size,
    speedBps: 0,
    etaSeconds: 0,
    sha256,
    segmentsJson: JSON.stringify(segProgress.map((s) => ({ ...s, state: "done", downloadedBytes: 1000 }))),
    lastTryAt: Date.now(),
  });
  activeRunners.delete(task._id);
}

async function runWebRealDownload(
  initialTask: DownloadTask,
  getLatestSettings: () => AppSettings,
  boundInterfaces: NetworkInterfaceInfo[],
  fallbackNet: NetworkTarget
) {
  const runner: ActiveRunner = {
    taskId: initialTask._id,
    aborted: false,
    realBuffers: new Map(),
  };
  activeRunners.set(initialTask._id, runner);

  let task = initialTask;
  try {
    if (task.isHls || /\.m3u8(?:[?#]|$)/i.test(task.url) || /(?:dailymotion\.com|dai\.ly)\//i.test(task.url)) {
      await runWebHlsDownload(task, runner, getLatestSettings, fallbackNet);
      return;
    }

    if (!task.totalBytes || task.totalBytes <= 0 || !task.acceptRanges) {
      const probe = await probeRemoteUrl(
        task.url,
        task.referer,
        task.cookiesJson,
        task.headersJson
      );
      if (runner.aborted) return;
      if (!probe.ok) {
        throw new Error(probe.error || `HTTP ${probe.status || "Connection failed"}`);
      }
      const total = probe.totalBytes > 0 ? probe.totalBytes : task.totalBytes;
      const conns = probe.acceptRanges && total > 0 ? task.connections : 1;
      const segs = buildInitialSegments(total, conns, 0);
      task = {
        ...task,
        fileName: probe.fileName || task.fileName,
        totalBytes: total,
        acceptRanges: probe.acceptRanges,
        connections: conns,
        segmentsJson: JSON.stringify(segs),
      };
      await realmDb.upsert("DownloadTask", task);
    }

    if (task.totalBytes > BROWSER_RAM_REAL_LIMIT_BYTES) {
      throw new Error(
        getLatestSettings().language === "ar"
          ? "الملف أكبر من 80 ميجابايت؛ استخدم تطبيق Windows للحفظ المباشر على القرص"
          : "File exceeds 80 MB browser limit; use Windows desktop app for direct disk download"
      );
    }

    // Fallback when server does not support Range or Content-Length is unknown
    if (!task.acceptRanges || !task.totalBytes || task.totalBytes <= 0) {
      const fullRes = await fetchFullStream({
        url: task.url,
        referer: task.referer,
        cookiesJson: task.cookiesJson,
        headersJson: task.headersJson,
      });
      if (runner.aborted) return;
      if (!fullRes.ok || !fullRes.bytes) {
        throw new Error(fullRes.error || `HTTP ${fullRes.status}`);
      }
      const blob = new Blob([new Uint8Array(fullRes.bytes)]);
      const sha256 = await computeBlobSha256(blob);
      const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
      const latest = allTasks.find((t) => t._id === task._id) || task;
      if (latest.expectedSha256) {
        const expected = latest.expectedSha256.trim().replace(/^sha256:/i, "").toLowerCase();
        if (!sha256 || sha256.toLowerCase() !== expected) {
          throw new Error(`SHA-256 verification failed (expected ${expected.slice(0, 12)}…)`);
        }
      }
      completedBlobs.set(task._id, blob);
      recordUsageProgress(task._id, blob.size, undefined, fallbackNet);
      clearUsageBaseline(task._id);
      void flushPendingDataUsage();
      await realmDb.upsert("DownloadTask", {
        ...latest,
        status: "complete",
        downloadedBytes: blob.size,
        totalBytes: blob.size,
        speedBps: 0,
        etaSeconds: 0,
        sha256,
        segmentsJson: JSON.stringify(
          buildInitialSegments(blob.size, 1, 1)
        ),
        lastTryAt: Date.now(),
      });
      activeRunners.delete(task._id);
      return;
    }

    const segments: SegmentProgress[] = parseSegmentsJsonSafely(task.segmentsJson);
    let nextSegIdx = 0;
    const ifaceSpeedMap = new Map<string, number>();
    let speedWinStart = performance.now();
    let speedWinBytes = 0;
    const ifaceWinBytes = new Map<string, number>();
    let cachedTotalSpeedBps = 0;
    let cachedEtaSec = 0;
    let dbWriteChain = Promise.resolve();

    const buildWebInterfaceStats = (resetSpeed = false): InterfaceTrafficStat[] => {
      if (boundInterfaces.length === 0) return [];
      const totalsByIp = new Map<string, number>();
      for (const iface of boundInterfaces) {
        totalsByIp.set(iface.address, 0);
      }
      for (const s of segments) {
        if (s.interfaceIp) {
          totalsByIp.set(s.interfaceIp, (totalsByIp.get(s.interfaceIp) || 0) + s.downloadedBytes);
        }
      }
      const grandTotal = Math.max(
        1,
        Array.from(totalsByIp.values()).reduce((sum, n) => sum + n, 0)
      );
      return boundInterfaces
        .map((iface) => {
          const downloadedBytes = totalsByIp.get(iface.address) || 0;
          return {
            ip: iface.address,
            name: iface.name,
            type: iface.type,
            speedBps: resetSpeed ? 0 : ifaceSpeedMap.get(iface.address) || 0,
            downloadedBytes,
            sharePct: Math.round((downloadedBytes / grandTotal) * 100),
          };
        })
        .sort((a, b) => b.downloadedBytes - a.downloadedBytes);
    };

    const fetchNextSegment = async (workerIdx: number): Promise<void> => {
      const primaryIface =
        boundInterfaces.length > 0 ? boundInterfaces[workerIdx % boundInterfaces.length] : undefined;

      while (!runner.aborted && nextSegIdx < segments.length) {
        const idx = nextSegIdx++;
        const seg = segments[idx];
        if (seg.state === "done") continue;

        let activeIface = primaryIface;
        seg.state = "active";
        seg.interfaceIp = activeIface?.address;
        seg.interfaceName = activeIface?.name;

        const t0 = performance.now();
        const subChunks: Uint8Array[] = [];
        const segLen = seg.endByte - seg.startByte + 1;
        let cursor = seg.startByte;
        let segTotalLen = 0;

        while (cursor <= seg.endByte && !runner.aborted) {
          const subEnd = Math.min(seg.endByte, cursor + MAX_STREAM_CHUNK_BYTES - 1);
          let res = await fetchRangeSubChunk({
            url: task.url,
            start: cursor,
            end: subEnd,
            referer: task.referer,
            cookiesJson: task.cookiesJson,
            headersJson: task.headersJson,
            localAddress: activeIface?.address,
          });

          if (!res.ok && res.status !== 410 && activeIface) {
            activeIface = boundInterfaces.find((i) => i.address !== activeIface?.address);
            seg.interfaceIp = activeIface?.address;
            seg.interfaceName = activeIface?.name;
            res = await fetchRangeSubChunk({
              url: task.url,
              start: cursor,
              end: subEnd,
              referer: task.referer,
              cookiesJson: task.cookiesJson,
              headersJson: task.headersJson,
              localAddress: activeIface?.address,
            });
          }

          if (res.status === 410) {
            runner.aborted = true;
            activeRunners.delete(task._id);
            await realmDb.upsert("DownloadTask", {
              ...task,
              status: "error_410",
              speedBps: 0,
              errorMessage: "HTTP 410 Gone — Link expired",
            });
            return;
          }

          if (!res.ok || !res.bytes) {
            throw new Error(res.error || `HTTP ${res.status}`);
          }

          const expectedChunkLen = subEnd - cursor + 1;
          const remainingSegBytes = Math.max(0, segLen - segTotalLen);
          const boundedChunk =
            res.bytes.byteLength > remainingSegBytes
              ? res.bytes.subarray(0, remainingSegBytes)
              : res.bytes.byteLength > expectedChunkLen
              ? res.bytes.subarray(0, expectedChunkLen)
              : res.bytes;
          if (boundedChunk.byteLength <= 0) {
            throw new Error("Server returned empty chunk before segment end");
          }
          subChunks.push(boundedChunk);
          segTotalLen += boundedChunk.byteLength;
          cursor += boundedChunk.byteLength;
          seg.downloadedBytes = Math.min(segLen, segTotalLen);
        }

        if (runner.aborted) return;

        const mergedSeg = new Uint8Array(segTotalLen);
        let offset = 0;
        for (const c of subChunks) {
          mergedSeg.set(c, offset);
          offset += c.byteLength;
        }
        runner.realBuffers.set(idx, mergedSeg);
        seg.downloadedBytes = segLen;
        seg.state = "done";

        const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
        speedWinBytes += segLen;
        if (activeIface?.address) {
          ifaceWinBytes.set(
            activeIface.address,
            (ifaceWinBytes.get(activeIface.address) || 0) + segLen
          );
        }
        const settings = getLatestSettings();
        const allTasksPre = await realmDb.objects<DownloadTask>("DownloadTask");
        const latestPre = allTasksPre.find((t) => t._id === task._id) || task;
        const limitKbps =
          latestPre.bandwidthLimitKbps > 0
            ? latestPre.bandwidthLimitKbps
            : settings.globalBandwidthLimitKbps;
        const effectiveIfaceLimits = resolveEffectiveInterfaceLimits(
          latestPre.interfaceBandwidthLimitsJson,
          settings.interfaceBandwidthLimitsJson
        );
        const ifaceLimitKbps = activeIface?.address
          ? effectiveIfaceLimits[activeIface.address] || 0
          : 0;
        const totalTargetSec = limitKbps > 0 ? segLen / (limitKbps * 1024) : 0;
        const ifaceTargetSec = ifaceLimitKbps > 0 ? segLen / (ifaceLimitKbps * 1024) : 0;
        const targetSec = Math.max(totalTargetSec, ifaceTargetSec);
        if (targetSec > elapsedSec) {
          await new Promise((r) => setTimeout(r, Math.min(2000, (targetSec - elapsedSec) * 1000)));
        }
        if (runner.aborted) return;

        const totalDone = segments.reduce((acc, s) => acc + s.downloadedBytes, 0);
        const remaining = Math.max(0, latestPre.totalBytes - totalDone);
        const winElapsedMs = performance.now() - speedWinStart;
        if (winElapsedMs >= 2000) {
          const winSec = winElapsedMs / 1000;
          cachedTotalSpeedBps = Math.round(speedWinBytes / winSec);
          for (const iface of boundInterfaces) {
            const wb = ifaceWinBytes.get(iface.address) || 0;
            ifaceSpeedMap.set(iface.address, Math.round(wb / winSec));
          }
          cachedEtaSec =
            cachedTotalSpeedBps > 0 ? Math.ceil(remaining / cachedTotalSpeedBps) : 0;
          speedWinBytes = 0;
          ifaceWinBytes.clear();
          speedWinStart = performance.now();
        }
        const webIfaceStats = buildWebInterfaceStats(false);
        const clampedDone = Math.min(latestPre.totalBytes, totalDone);
        recordUsageProgress(task._id, clampedDone, webIfaceStats, fallbackNet);
        const serializedSegments = JSON.stringify(segments);
        const writeTask = async () => {
          if (runner.aborted) return;
          const currentTasks = await realmDb.objects<DownloadTask>("DownloadTask");
          const currentTask = currentTasks.find((t) => t._id === task._id) || task;
          if (currentTask.status === "paused" || currentTask.status === "complete") return;
          await realmDb.upsert("DownloadTask", {
            ...currentTask,
            downloadedBytes: Math.max(currentTask.downloadedBytes || 0, clampedDone),
            speedBps: cachedTotalSpeedBps,
            etaSeconds: cachedEtaSec,
            segmentsJson: serializedSegments,
            interfaceStatsJson:
              webIfaceStats.length > 0 ? JSON.stringify(webIfaceStats) : currentTask.interfaceStatsJson,
            lastTryAt: Date.now(),
          });
        };
        dbWriteChain = dbWriteChain.then(writeTask, writeTask);
        await dbWriteChain;
      }
    };

    const workerCount = Math.min(task.connections, segments.length);
    await Promise.all(Array.from({ length: workerCount }, (_, workerIdx) => fetchNextSegment(workerIdx)));
    await dbWriteChain;

    if (runner.aborted) return;

    const orderedParts: BlobPart[] = [];
    for (let i = 0; i < segments.length; i++) {
      const chunk = runner.realBuffers.get(i);
      if (chunk) orderedParts.push(new Uint8Array(chunk));
    }
    const blob = new Blob(orderedParts);
    const sha256 = await computeBlobSha256(blob);

    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const latest = allTasks.find((t) => t._id === task._id) || task;
    if (latest.expectedSha256) {
      const expected = latest.expectedSha256.trim().replace(/^sha256:/i, "").toLowerCase();
      if (!sha256 || sha256.toLowerCase() !== expected) {
        throw new Error(`SHA-256 verification failed (expected ${expected.slice(0, 12)}…)`);
      }
    }
    completedBlobs.set(task._id, blob);
    const finalWebIfaceStats = buildWebInterfaceStats(true);
    const finalDone = blob.size || latest.totalBytes;
    recordUsageProgress(task._id, finalDone, finalWebIfaceStats, fallbackNet);
    clearUsageBaseline(task._id);
    void flushPendingDataUsage();
    await realmDb.upsert("DownloadTask", {
      ...latest,
      status: "complete",
      downloadedBytes: finalDone,
      totalBytes: finalDone,
      speedBps: 0,
      etaSeconds: 0,
      sha256,
      segmentsJson: JSON.stringify(segments.map((s) => ({ ...s, state: "done" }))),
      interfaceStatsJson:
        finalWebIfaceStats.length > 0
          ? JSON.stringify(finalWebIfaceStats)
          : latest.interfaceStatsJson,
      lastTryAt: Date.now(),
    });
    activeRunners.delete(task._id);
  } catch (err) {
    activeRunners.delete(task._id);
    clearUsageBaseline(task._id);
    void flushPendingDataUsage();
    if (runner.aborted) return;
    const allTasks = await realmDb.objects<DownloadTask>("DownloadTask");
    const latest = allTasks.find((t) => t._id === task._id) || task;
    await realmDb.upsert("DownloadTask", {
      ...latest,
      status: "error",
      speedBps: 0,
      errorMessage: err instanceof Error ? err.message : "Download failed",
      lastTryAt: Date.now(),
    });
  }
}
