import {
  AppSettings,
  AppUpdateProgressPayload,
  DataUsageDay,
  DataUsageNetworkEntry,
  DataUsageNetworkType,
  DataUsageSummary,
  DetectedBrowserInfo,
  DownloadCategory,
  DownloadTask,
  ExclusionRule,
  InterfaceTrafficStat,
  Locale,
  NetworkInterfaceInfo,
  ScheduleJob,
  SegmentProgress,
  TelemetryPopupAction,
  TelemetryPopupSnapshot,
} from "../types/app";
import type { MiniWindowAction, MiniWindowSnapshot } from "../utils/miniWindow";

export type SchemaName = "DownloadTask" | "AppSettings" | "ExclusionRule" | "ScheduleJob" | "DataUsage";

export interface RealmSchemaDefinition {
  name: SchemaName;
  primaryKey: string;
  properties: Record<string, string>;
}

export const REALM_SCHEMAS: RealmSchemaDefinition[] = [
  {
    name: "DownloadTask",
    primaryKey: "_id",
    properties: {
      _id: "string",
      fileName: "string",
      url: "string",
      category: "string",
      status: "string",
      totalBytes: "int",
      downloadedBytes: "int",
      speedBps: "int",
      etaSeconds: "int",
      connections: "int",
      bandwidthLimitKbps: "int",
      lastTryAt: "int",
      createdAt: "int",
      savePath: "string",
      tempPath: "string",
      referer: "string?",
      cookiesJson: "string?",
      headersJson: "string?",
      segmentsJson: "string",
      interfaceStatsJson: "string?",
      interfaceBandwidthLimitsJson: "string?",
      isHls: "bool",
      convertToMp4: "bool",
      errorMessage: "string?",
      scheduledAt: "int?",
      mode: "string?",
      sha256: "string?",
      isTorrent: "bool?",
      torrentInfoHash: "string?",
      torrentTrackersJson: "string?",
      torrentFilesJson: "string?",
      torrentSelectedFilesJson: "string?",
      torrentBase64: "string?",
      peersCount: "int?",
      seedsCount: "int?",
      uploadSpeedBps: "int?",
      uploadedBytes: "int?",
      shareRatio: "float?",
      torrentSequential: "bool?",
      torrentSeedAfterComplete: "bool?",
      torrentUploadLimitKbps: "int?",
      acceptRanges: "bool?",
      startedBySchedule: "bool?",
      formatId: "string?",
      isAudioOnly: "bool?",
      hlsAudioUrl: "string?",
      allowOverwrite: "bool?",
    },
  },
  {
    name: "AppSettings",
    primaryKey: "_id",
    properties: {
      _id: "string",
      maxConnections: "int",
      downloadDir: "string",
      tempDir: "string",
      globalBandwidthLimitKbps: "int",
      theme: "string",
      language: "string",
      uiVariant: "string?",
      proxyEnabled: "bool",
      proxyType: "string",
      proxyHost: "string",
      proxyPort: "int",
      proxyAuthEnabled: "bool",
      proxyAuthMethod: "string",
      proxyUsername: "string",
      proxyPassword: "string",
      systemProxyPac: "bool",
      pacUrl: "string",
      autoConvertMp4: "bool",
      organizeByCategory: "bool?",
      developerMode: "bool?",
      multiWanEnabled: "bool?",
      enabledInterfaceIpsJson: "string?",
      interfaceBandwidthLimitsJson: "string?",
      maxConcurrentDownloads: "int?",
      schedulerEnabled: "bool?",
      clipboardMonitorEnabled: "bool?",
      postDownloadAction: "string?",
      showStartPopup: "bool?",
      showProgressPopup: "bool?",
      showCompletePopup: "bool?",
      launchAtStartup: "bool?",
      taskViewMode: "string?",
      autoCaptureTorrentLinks: "bool?",
      videoButtonStyle: "string?",
      watermarkCorner: "string?",
      videoTabTheme: "string?",
      videoOverlayShape: "string?",
      videoOverlayDefaultMigrated: "bool?",
      extensionOnboardingDone: "bool?",
      lastKnownAppVersion: "string?",
    },
  },
  {
    name: "ExclusionRule",
    primaryKey: "_id",
    properties: {
      _id: "string",
      ruleType: "string",
      pattern: "string",
      enabled: "bool",
      createdAt: "int",
    },
  },
  {
    name: "ScheduleJob",
    primaryKey: "_id",
    properties: {
      _id: "string",
      name: "string",
      startTime: "string",
      stopTime: "string",
      bandwidthCapKbps: "int",
      repeat: "string",
      daysJson: "string?",
      enabled: "bool",
      taskIdsJson: "string",
      createdAt: "int",
    },
  },
  {
    name: "DataUsage",
    primaryKey: "_id",
    properties: {
      _id: "string",
      date: "string",
      monthKey: "string",
      totalBytes: "int",
      networksJson: "string",
      updatedAt: "int",
    },
  },
];

declare global {
  interface Window {
    fluxRealm?: {
      isElectron: boolean;
      queryAll: <T>(schemaName: SchemaName) => Promise<T[]>;
      upsert: <T>(schemaName: SchemaName, doc: T) => Promise<T>;
      remove: (schemaName: SchemaName, id: string) => Promise<boolean>;
      clearSchema: (schemaName: SchemaName) => Promise<boolean>;
      exportSnapshot: () => Promise<Record<string, unknown[]>>;
      onIncomingWebSocketTask: (cb: (payload: unknown) => void) => () => void;
      onBridgeStatus?: (
        cb: (payload: {
          localPort10007Active: boolean;
          bridgePort?: number;
          extensionConnected?: boolean;
          extensionEverConnected?: boolean;
          connectedBrowsers?: string[];
        }) => void
      ) => () => void;
      onTrayPauseAll?: (cb: () => void) => () => void;
      onWindowPresented?: (cb: () => void) => () => void;
      getBridgeStatus?: () => Promise<{
        localPort10007Active: boolean;
        bridgePort?: number;
        extensionConnected?: boolean;
        extensionEverConnected?: boolean;
        connectedBrowsers?: string[];
      }>;
      consumePendingIncomingTasks?: () => Promise<unknown[]>;
      syncBridgeState?: (state: {
        interceptionPaused?: boolean;
        excludedDomains?: string[];
        excludedExtensions?: string[];
        autoCaptureTorrentLinks?: boolean;
        videoButtonStyle?: "tab" | "watermark";
        watermarkCorner?: "left" | "right";
        videoTabTheme?: "auto" | "light" | "dark";
        videoOverlayShape?: "circle" | "rounded-square";
        desktopTheme?: "light" | "dark";
        downloadPath?: string;
        organizeByCategory?: boolean;
      }) => Promise<boolean>;
      getDefaultPaths?: () => Promise<{
        downloadDir: string;
        tempDir: string;
        extensionDir: string;
        preferredLanguage?: Locale | null;
      }>;
      presentWindow?: () => Promise<boolean>;
      wasStartedInBackground?: () => Promise<boolean>;
      quitApp?: () => Promise<boolean>;
      openExtensionFolder?: () => Promise<boolean>;
      detectBrowsers?: () => Promise<{ extensionDir: string; browsers: DetectedBrowserInfo[] }>;
      launchExtensionSetup?: (params: {
        browserId: string;
        openFolder?: boolean;
        showHelper?: boolean;
      }) => Promise<{ ok: boolean; copiedPath?: string; browserName?: string; extensionsUrl?: string; error?: string }>;
      closeExtensionHelper?: () => Promise<boolean>;
      notifyNative?: (payload: { title?: string; body?: string }) => Promise<boolean>;
      applyProxy?: (cfg: AppSettings) => Promise<boolean>;
      selectDirectory: (defaultPath?: string) => Promise<string | null>;
      extractVideoFormats?: (url: string) => Promise<{
        isPlaylist?: boolean;
        title?: string;
        entries?: Array<{
          id?: string;
          title?: string;
          url?: string;
          duration?: number;
        }>;
        formats?: Array<{
          format_id?: string;
          ext?: string;
          height?: number;
          filesize?: number;
          url?: string;
          hasVideo?: boolean;
          hasAudio?: boolean;
          isAudioOnly?: boolean;
          isHls?: boolean;
          hlsAudioUrl?: string;
        }>;
      }>;
      getNetworkInterfaces?: () => Promise<NetworkInterfaceInfo[]>;
      probeUrl?: (params: {
        url: string;
        referer?: string;
        cookiesJson?: string;
        headersJson?: string;
      }) => Promise<{
        ok: boolean;
        status: number;
        finalUrl?: string;
        totalBytes: number;
        acceptRanges: boolean;
        contentType: string;
        fileName: string;
        error?: string;
      }>;
      streamRange?: (params: {
        url: string;
        start: number;
        end: number;
        referer?: string;
        localAddress?: string;
      }) => Promise<{ ok: boolean; status: number; dataBase64?: string; error?: string }>;
      startNativeDownload?: (params: {
        taskId: string;
        url: string;
        fileName: string;
        savePath: string;
        tempDir: string;
        connections: number;
        bandwidthLimitKbps: number;
        globalBandwidthLimitKbps: number;
        totalBytes?: number;
        referer?: string;
        cookiesJson?: string;
        headersJson?: string;
        formatId?: string;
        isAudioOnly?: boolean;
        isHls?: boolean;
        hlsAudioUrl?: string;
        subtitleUrls?: string[];
        streamType?: string;
        quality?: string;
        userAgent?: string;
        origin?: string;
        convertToMp4?: boolean;
        segments?: SegmentProgress[];
        boundInterfaceIps?: string[];
        interfaceLimitsKbps?: Record<string, number>;
        allowOverwrite?: boolean;
        expectedSha256?: string;
      }) => Promise<{ ok: boolean; engine?: string; error?: string }>;
      updateNativeDownloadParams?: (params: {
        taskId?: string;
        bandwidthLimitKbps?: number;
        globalBandwidthLimitKbps?: number;
        interfaceLimitsKbps?: Record<string, number>;
      }) => Promise<boolean>;
      pauseNativeDownload?: (taskId: string) => Promise<boolean>;
      cancelNativeDownload?: (taskId: string) => Promise<boolean>;
      onNativeDownloadProgress?: (
        cb: (payload: {
          taskId: string;
          downloadedBytes?: number;
          totalBytes?: number;
          acceptRanges?: boolean;
          speedBps?: number;
          etaSeconds?: number;
          segments?: SegmentProgress[];
          checking?: boolean;
          sessionDownloadedBytes?: number;
          interfaceStats?: InterfaceTrafficStat[];
          done?: boolean;
          savePath?: string;
          fileName?: string;
          sha256?: string;
          errorCode?: number;
          error?: string;
        }) => void
      ) => () => void;
      prepareTempFile?: (params: {
        taskId: string;
        tempDir: string;
        savePath: string;
      }) => Promise<{ ok: boolean; tempFilePath?: string; error?: string }>;
      writeChunkAt?: (params: {
        tempFilePath: string;
        offset: number;
        dataBase64: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      finalizeDiskFile?: (params: {
        tempFilePath: string;
        savePath: string;
      }) => Promise<{ ok: boolean; savePath?: string; sha256?: string; error?: string }>;
      openDownloadedFile?: (filePath: string) => Promise<void | boolean>;
      openContainingFolder?: (filePath: string) => Promise<boolean>;
      deleteTaskFiles?: (params: {
        savePath: string;
        tempPath?: string;
        isTorrent?: boolean;
      }) => Promise<boolean>;
      checkFileExists?: (filePath: string) => Promise<{
        exists: boolean;
        isDir: boolean;
        sizeBytes: number;
        suggestedPath: string;
        suggestedFileName: string;
      }>;
      checkSimultaneousConnections?: () => Promise<{
        supported: boolean;
        isFixed: boolean;
        rawValue?: number | null;
      }>;
      fixSimultaneousConnections?: () => Promise<{
        ok: boolean;
        isFixed: boolean;
        error?: string;
      }>;
      disableSimultaneousConnections?: () => Promise<{
        ok: boolean;
        isFixed: boolean;
        error?: string;
      }>;
      getAppVersion?: () => Promise<string>;
      checkMagnetHandler?: () => Promise<{
        isDefault: boolean;
        currentHandler: string;
        hasUserChoiceLock: boolean;
      }>;
      registerMagnetHandler?: () => Promise<{
        ok: boolean;
        isDefault: boolean;
        currentHandler: string;
        hasUserChoiceLock: boolean;
        needsWindowsDefaultPick?: boolean;
      }>;
      unregisterMagnetHandler?: () => Promise<{
        ok: boolean;
        isDefault: boolean;
        currentHandler: string;
        hasUserChoiceLock: boolean;
        needsWindowsDefaultPick?: boolean;
      }>;
      openDefaultAppsSettings?: () => Promise<boolean>;
      runPostDownloadAction?: (action: string) => Promise<boolean>;
      readClipboardText?: () => Promise<string>;
      writeClipboardText?: (text: string) => Promise<boolean>;
      startTorrentDownload?: (params: {
        taskId: string;
        sourceUri: string;
        saveDir: string;
        parentDir?: string;
        torrentName?: string;
        torrentBase64?: string;
        bandwidthLimitKbps?: number;
        selectedFileIndexes?: number[];
        sequential?: boolean;
        seedAfterComplete?: boolean;
        uploadLimitKbps?: number;
        boundInterfaceIps?: string[];
        interfaceLimitsKbps?: Record<string, number>;
      }) => Promise<{
        ok: boolean;
        engine: "librqbit" | "fallback";
        error?: string;
        boundInterface?: { ip: string; name: string; type: string } | null;
        boundInterfaces?: Array<{ ip: string; name: string; type: string }>;
        multiWanSingleAdapter?: boolean;
      }>;
      stopTorrentDownload?: (taskId: string) => Promise<boolean>;
      fetchTorrentMetadata?: (sourceUri: string) => Promise<{
        ok: boolean;
        infoHash?: string;
        torrentBase64?: string;
        error?: string;
      }>;
      setMiniWindowSnapshot?: (snapshot: MiniWindowSnapshot) => Promise<boolean>;
      getMiniWindowSnapshot?: () => Promise<MiniWindowSnapshot | null>;
      getMiniWindowActiveState?: () => Promise<MiniWindowSnapshot | null>;
      readyMiniWindow?: () => Promise<boolean>;
      setMiniWindowMinimized?: (minimized: boolean) => Promise<boolean>;
      getMiniWindowSnapSide?: () => Promise<"left" | "right">;
      clampMiniWindowBounds?: () => Promise<boolean>;
      setMiniWindowHitRect?: (
        x: number,
        y: number,
        width: number,
        height: number
      ) => Promise<boolean>;
      setMiniWindowWidgetState?: (
        isMinimized: boolean,
        snapSide: "left" | "right"
      ) => Promise<boolean>;
      setMiniWindowDragging?: (dragging: boolean) => Promise<boolean>;
      miniDragPrepare?: () => Promise<boolean>;
      miniDragStart?: () => Promise<{ ok: boolean; inRange?: boolean; distDp?: number }>;
      miniDragUpdate?: () => Promise<{
        active: boolean;
        inRange?: boolean;
        distDp?: number;
        pointerUp?: boolean;
      }>;
      miniDragCancel?: () => Promise<boolean>;
      miniDragEnd?: (cancelled?: boolean) => Promise<{
        action: "dismiss" | "snap" | "none";
        releaseX?: number;
        releaseY?: number;
        targetX?: number;
        targetY?: number;
        finalWinX?: number;
        snapSide?: "left" | "right";
        distDp?: number;
      }>;
      setMiniWindowPhysPos?: (
        x: number,
        y: number,
        persist?: boolean,
        snapSide?: "left" | "right"
      ) => Promise<boolean>;
      enforceMiniMinimizedEdge?: () => Promise<boolean>;
      getMiniDismissTargetState?: () => Promise<{
        visible: boolean;
        inRange: boolean;
        distDp?: number;
      }>;
      onMiniDismissTargetState?: (
        cb: (payload: { visible: boolean; inRange: boolean; distDp?: number }) => void
      ) => () => void;
      getAutostart?: () => Promise<boolean>;
      setAutostart?: (enabled: boolean) => Promise<boolean>;
      sendMiniWindowAction?: (action: MiniWindowAction) => Promise<boolean>;
      onMiniWindowSnapshot?: (cb: (snapshot: MiniWindowSnapshot) => void) => () => void;
      onMiniWindowAction?: (cb: (action: MiniWindowAction) => void) => () => void;
      closeCurrentWindow?: () => Promise<void>;
      downloadAndStageUpdate?: (params: {
        url: string;
        version: string;
        expectedSha256?: string;
      }) => Promise<{ ok: boolean; version?: string; error?: string }>;
      restartAndApplyUpdate?: (version: string) => Promise<{ ok: boolean; error?: string }>;
      getStagedUpdate?: () => Promise<{ version: string; ready: boolean } | null>;
      onAppUpdateProgress?: (cb: (payload: AppUpdateProgressPayload) => void) => () => void;
      isTauri?: boolean;
      minimizeWindow?: () => Promise<void>;
      toggleMaximizeWindow?: () => Promise<boolean>;
      isWindowMaximized?: () => Promise<boolean>;
      hideWindow?: () => Promise<void>;
      showWindow?: () => Promise<void>;
      startDragging?: () => Promise<void>;
      onWindowResized?: (cb: () => void) => () => void;
      telemetryWindowOpen?: (
        direction: "rtl" | "ltr",
        widgetWidth: number,
        widgetHeight: number,
        triggerTop: number
      ) => Promise<{ ok: boolean; side?: "left" | "right" | null }>;
      telemetryWindowClose?: () => Promise<boolean>;
      telemetryWindowReady?: () => Promise<boolean>;
      telemetryWindowResize?: (height: number) => Promise<boolean>;
      setTelemetryWindowSnapshot?: (snapshot: TelemetryPopupSnapshot) => Promise<boolean>;
      getTelemetryWindowSnapshot?: () => Promise<TelemetryPopupSnapshot | null>;
      onTelemetryWindowSnapshot?: (
        cb: (snapshot: TelemetryPopupSnapshot) => void
      ) => () => void;
      sendTelemetryWindowAction?: (action: TelemetryPopupAction) => Promise<boolean>;
      onTelemetryWindowAction?: (
        cb: (action: TelemetryPopupAction) => void
      ) => () => void;
      onTelemetrySideChanged?: (
        cb: (ev: { side: "left" | "right" }) => void
      ) => () => void;
      setWindowTheme?: (dark: boolean, language?: Locale) => Promise<boolean>;
      getWindowTheme?: () => Promise<{ dark: boolean; theme: "dark" | "light" }>;
      onWindowThemeChanged?: (
        cb: (ev: { dark: boolean; theme: "dark" | "light"; language?: Locale }) => void
      ) => () => void;
      onTorrentProgress?: (
        cb: (payload: {
          taskId: string;
          downloadedBytes: number;
          totalBytes: number;
          speedBps: number;
          etaSeconds?: number;
          peersCount: number;
          seedsCount?: number;
          uploadSpeedBps?: number;
          uploadedBytes?: number;
          shareRatio?: number;
          done?: boolean;
          sha256?: string;
          error?: string;
          sessionDownloadedBytes?: number;
          checking?: boolean;
          interfaceStats?: InterfaceTrafficStat[];
        }) => void
      ) => () => void;
    };
  }
}

export function classifyFileCategory(fileName: string, mimeType?: string): DownloadCategory {
  const lower = fileName.trim().toLowerCase();
  const mime = (mimeType || "").toLowerCase();

  if (
    /^magnet:\?/i.test(lower) ||
    /\.torrent(?:[?#]|$)/.test(lower) ||
    mime.includes("bittorrent")
  ) {
    return "Torrent";
  }
  if (
    /\.(mp4|mkv|webm|avi|mov|flv|ts|m3u8|m4v)$/.test(lower) ||
    mime.startsWith("video/")
  ) {
    return "Videos";
  }
  if (/\.(mp3|wav|flac|aac|ogg|m4a|opus)$/.test(lower) || mime.startsWith("audio/")) {
    return "Audio";
  }
  if (/\.(zip|rar|7z|tar|gz|bz2|xz|iso)$/.test(lower) || mime.includes("zip") || mime.includes("compressed")) {
    return "Compressed";
  }
  if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|md|epub)$/.test(lower) || mime.includes("pdf") || mime.startsWith("text/")) {
    return "Documents";
  }
  if (/\.(exe|msi|dmg|pkg|deb|rpm|appimage|apk|bat|sh)$/.test(lower)) {
    return "Programs";
  }
  return "Other";
}

export const CATEGORY_FOLDERS: Record<DownloadCategory, string> = {
  Videos: "Videos",
  Audio: "Audio",
  Compressed: "Compressed",
  Documents: "Documents",
  Programs: "Programs",
  Torrent: "Torrent",
  Other: "Other",
};

export function buildTaskSavePath(
  baseDir: string,
  category: DownloadCategory,
  fileName: string,
  organizeByCategory = true
): string {
  const sep = baseDir.includes("\\") ? "\\" : "/";
  const cleanBase = baseDir.replace(/[\\/]+$/, "");
  if (category === "Torrent") {
    return `${cleanBase}${sep}${CATEGORY_FOLDERS.Torrent}${sep}${fileName}`;
  }
  if (!organizeByCategory) {
    return `${cleanBase}${sep}${fileName}`;
  }
  const folder = CATEGORY_FOLDERS[category] || "Other";
  return `${cleanBase}${sep}${folder}${sep}${fileName}`;
}

export function buildInitialSegments(totalBytes: number, connections: number, completedRatio = 0): SegmentProgress[] {
  const count = Math.max(1, Math.min(32, connections));
  const safeTotal = Math.max(count * 1024, totalBytes || 1024 * 1024);
  const chunkSize = Math.floor(safeTotal / count);
  const segments: SegmentProgress[] = [];

  for (let i = 0; i < count; i++) {
    const startByte = i * chunkSize;
    const endByte = i === count - 1 ? safeTotal - 1 : (i + 1) * chunkSize - 1;
    const segLen = endByte - startByte + 1;
    const downloadedBytes = Math.floor(segLen * Math.max(0, Math.min(1, completedRatio)));
    segments.push({
      index: i,
      startByte,
      endByte,
      downloadedBytes,
      state: completedRatio >= 1 ? "done" : completedRatio > 0 ? "paused" : "idle",
    });
  }
  return segments;
}

export const DEFAULT_SETTINGS: AppSettings = {
  _id: "default",
  maxConnections: 16,
  downloadDir: "C:\\Users\\User\\Downloads",
  tempDir: "C:\\Users\\User\\AppData\\Roaming\\FluxGet",
  globalBandwidthLimitKbps: 0,
  theme: "light",
  language: "ar",
  uiVariant: "precision",
  proxyEnabled: false,
  proxyType: "None",
  proxyHost: "127.0.0.1",
  proxyPort: 8080,
  proxyAuthEnabled: false,
  proxyAuthMethod: "Basic",
  proxyUsername: "DOMAIN\\user",
  proxyPassword: "",
  systemProxyPac: false,
  pacUrl: "",
  autoConvertMp4: true,
  organizeByCategory: true,
  developerMode: false,
  multiWanEnabled: false,
  enabledInterfaceIpsJson: "[]",
  maxConcurrentDownloads: 2,
  schedulerEnabled: true,
  clipboardMonitorEnabled: true,
  postDownloadAction: "none",
  showStartPopup: true,
  showProgressPopup: true,
  showCompletePopup: true,
  launchAtStartup: true,
  taskViewMode: "list",
  autoCaptureTorrentLinks: true,
  videoButtonStyle: "watermark",
  watermarkCorner: "left",
  videoTabTheme: "auto",
  videoOverlayShape: "circle",
  videoOverlayDefaultMigrated: true,
  extensionOnboardingDone: false,
};

function createDefaultExclusions(): ExclusionRule[] {
  const now = Date.now();
  return [
    {
      _id: "rule-dat",
      ruleType: "extension",
      pattern: ".dat",
      enabled: true,
      createdAt: now,
    },
    {
      _id: "rule-json",
      ruleType: "extension",
      pattern: ".json",
      enabled: true,
      createdAt: now,
    },
  ];
}

const DB_NAME = "fluxget_realm_local_v1";
const DB_VERSION = 2;

class RealmLocalDatabase {
  private idb: IDBDatabase | null = null;
  private memoryFallback: Map<SchemaName, Map<string, unknown>> | null = null;
  private listeners = new Set<() => void>();
  private initPromise: Promise<void> | null = null;

  public get runtimeMode(): "flux-realm" | "browser-indexeddb-realm" {
    return typeof window !== "undefined" && window.fluxRealm?.isElectron
      ? "flux-realm"
      : "browser-indexeddb-realm";
  }

  public async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._openAndSeed();
    return this.initPromise;
  }

  private rawIdbGetAll<T>(schemaName: SchemaName): Promise<T[]> {
    if (!this.idb) return Promise.resolve([]);
    return new Promise<T[]>((resolve, reject) => {
      const tx = this.idb!.transaction(schemaName, "readonly");
      const store = tx.objectStore(schemaName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result || []) as T[]);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }

  private rawIdbPut<T>(schemaName: SchemaName, doc: T): Promise<void> {
    if (!this.idb) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const tx = this.idb!.transaction(schemaName, "readwrite");
      tx.objectStore(schemaName).put(doc);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }

  private initMemoryFallback() {
    this.memoryFallback = new Map();
    for (const schema of REALM_SCHEMAS) {
      this.memoryFallback.set(schema.name, new Map());
    }
    this.memoryFallback.get("AppSettings")!.set(DEFAULT_SETTINGS._id, DEFAULT_SETTINGS);
    for (const rule of createDefaultExclusions()) {
      this.memoryFallback.get("ExclusionRule")!.set(rule._id, rule);
    }
  }

  private async _openAndSeed(): Promise<void> {
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      let defaultDownloadDir = DEFAULT_SETTINGS.downloadDir;
      let defaultTempDir = DEFAULT_SETTINGS.tempDir;
      let defaultLanguage: Locale = DEFAULT_SETTINGS.language;
      if (window.fluxRealm.getDefaultPaths) {
        try {
          const osPaths = await window.fluxRealm.getDefaultPaths();
          if (osPaths?.downloadDir) defaultDownloadDir = osPaths.downloadDir;
          if (osPaths?.tempDir) defaultTempDir = osPaths.tempDir;
          if (osPaths?.preferredLanguage === "ar" || osPaths?.preferredLanguage === "en") {
            defaultLanguage = osPaths.preferredLanguage;
          }
        } catch {
          // ignore
        }
      }
      const runningAppVer =
        (await window.fluxRealm.getAppVersion?.().catch(() => null)) || undefined;
      const existingSettings = await window.fluxRealm.queryAll<AppSettings>("AppSettings");
      if (existingSettings.length === 0) {
        if (window.fluxRealm.setAutostart) {
          await window.fluxRealm.setAutostart(true).catch(() => {});
        }
        await window.fluxRealm.upsert("AppSettings", {
          ...DEFAULT_SETTINGS,
          language: defaultLanguage,
          downloadDir: defaultDownloadDir,
          tempDir: defaultTempDir,
          ...(runningAppVer ? { lastKnownAppVersion: runningAppVer } : {}),
        });
      } else {
        const cur = existingSettings[0];
        const needsDirFix = cur.downloadDir === DEFAULT_SETTINGS.downloadDir;
        const needsOverlayMigration = !cur.videoOverlayDefaultMigrated;
        if (needsDirFix || needsOverlayMigration) {
          await window.fluxRealm.upsert("AppSettings", {
            ...cur,
            ...(needsDirFix
              ? {
                  downloadDir: defaultDownloadDir,
                  tempDir: defaultTempDir,
                }
              : {}),
            ...(needsOverlayMigration
              ? {
                  videoButtonStyle: "watermark",
                  videoOverlayDefaultMigrated: true,
                }
              : {}),
          });
        }
      }
      const existingExclusions = await window.fluxRealm.queryAll<ExclusionRule>("ExclusionRule");
      if (existingExclusions.length === 0) {
        for (const rule of createDefaultExclusions()) {
          await window.fluxRealm.upsert("ExclusionRule", rule);
        }
      }
      return;
    }

    try {
      this.idb = await new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
          reject(new Error("IndexedDB unavailable"));
          return;
        }
        const timer = window.setTimeout(() => reject(new Error("IndexedDB open timeout")), 2500);
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const schema of REALM_SCHEMAS) {
            if (!db.objectStoreNames.contains(schema.name)) {
              db.createObjectStore(schema.name, { keyPath: schema.primaryKey });
            }
          }
        };
        req.onsuccess = () => {
          window.clearTimeout(timer);
          resolve(req.result);
        };
        req.onerror = () => {
          window.clearTimeout(timer);
          reject(req.error || new Error("IndexedDB error"));
        };
      });

      const settings = await this.rawIdbGetAll<AppSettings>("AppSettings");
      if (settings.length === 0) {
        await this.rawIdbPut("AppSettings", DEFAULT_SETTINGS);
        for (const rule of createDefaultExclusions()) {
          await this.rawIdbPut("ExclusionRule", rule);
        }
      } else if (!settings[0].videoOverlayDefaultMigrated) {
        await this.rawIdbPut("AppSettings", {
          ...settings[0],
          videoButtonStyle: "watermark",
          videoOverlayDefaultMigrated: true,
        });
      }
    } catch {
      this.idb = null;
      this.initMemoryFallback();
    }
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  public async objects<T>(schemaName: SchemaName): Promise<T[]> {
    await this.init();
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      return window.fluxRealm.queryAll<T>(schemaName);
    }
    if (this.memoryFallback) {
      return Array.from(this.memoryFallback.get(schemaName)?.values() || []) as T[];
    }
    return this.rawIdbGetAll<T>(schemaName);
  }

  public async upsert<T>(schemaName: SchemaName, doc: T, silent = false): Promise<T> {
    await this.init();
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      const res = await window.fluxRealm.upsert<T>(schemaName, doc);
      if (!silent) this.notify();
      return res;
    }
    if (this.memoryFallback) {
      const key = String((doc as Record<string, unknown>)._id || "");
      this.memoryFallback.get(schemaName)?.set(key, doc);
      if (!silent) this.notify();
      return doc;
    }
    await this.rawIdbPut(schemaName, doc);
    if (!silent) this.notify();
    return doc;
  }

  public async remove(schemaName: SchemaName, id: string): Promise<void> {
    await this.init();
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      await window.fluxRealm.remove(schemaName, id);
      this.notify();
      return;
    }
    if (this.memoryFallback) {
      this.memoryFallback.get(schemaName)?.delete(id);
      this.notify();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = this.idb!.transaction(schemaName, "readwrite");
      tx.objectStore(schemaName).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    this.notify();
  }

  public async clearSchema(schemaName: SchemaName): Promise<void> {
    await this.init();
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      await window.fluxRealm.clearSchema(schemaName);
      this.notify();
      return;
    }
    if (this.memoryFallback) {
      this.memoryFallback.get(schemaName)?.clear();
      this.notify();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = this.idb!.transaction(schemaName, "readwrite");
      tx.objectStore(schemaName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    this.notify();
  }

  public async exportSnapshot(): Promise<Record<string, unknown[]>> {
    await this.init();
    if (this.runtimeMode === "flux-realm" && window.fluxRealm) {
      return window.fluxRealm.exportSnapshot();
    }
    const snapshot: Record<string, unknown[]> = {};
    for (const schema of REALM_SCHEMAS) {
      snapshot[schema.name] = await this.objects(schema.name);
    }
    return snapshot;
  }

  public async resetDatabase(): Promise<void> {
    for (const schema of REALM_SCHEMAS) {
      await this.clearSchema(schema.name);
    }
    let nextSettings = { ...DEFAULT_SETTINGS };
    if (this.runtimeMode === "flux-realm" && window.fluxRealm?.getDefaultPaths) {
      try {
        const osPaths = await window.fluxRealm.getDefaultPaths();
        if (osPaths?.downloadDir) nextSettings.downloadDir = osPaths.downloadDir;
        if (osPaths?.tempDir) nextSettings.tempDir = osPaths.tempDir;
      } catch {
        // ignore
      }
    }
    if (this.runtimeMode === "flux-realm" && window.fluxRealm?.getAppVersion) {
      try {
        const ver = await window.fluxRealm.getAppVersion();
        if (ver) nextSettings.lastKnownAppVersion = ver;
      } catch {
        // ignore
      }
    }
    if (this.runtimeMode === "flux-realm" && window.fluxRealm?.setAutostart) {
      await window.fluxRealm.setAutostart(Boolean(nextSettings.launchAtStartup)).catch(() => {});
    }
    await this.upsert("AppSettings", nextSettings, true);
    for (const rule of createDefaultExclusions()) {
      await this.upsert("ExclusionRule", rule, true);
    }
    this.notify();
  }
}

export const realmDb = new RealmLocalDatabase();

export function getLocalDateKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getLocalMonthKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function parseDataUsageNetworks(raw?: string): DataUsageNetworkEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is DataUsageNetworkEntry =>
          Boolean(x) &&
          typeof x.id === "string" &&
          typeof x.name === "string" &&
          typeof x.bytes === "number" &&
          Number.isFinite(x.bytes) &&
          x.bytes > 0
      )
      .sort((a, b) => b.bytes - a.bytes);
  } catch {
    return [];
  }
}

export function summarizeDataUsage(days: DataUsageDay[], now = new Date()): DataUsageSummary {
  const todayKey = getLocalDateKey(now);
  const monthKey = getLocalMonthKey(now);

  let todayBytes = 0;
  let monthBytes = 0;
  const todayMap = new Map<string, DataUsageNetworkEntry>();
  const monthMap = new Map<string, DataUsageNetworkEntry>();

  const mergeInto = (target: Map<string, DataUsageNetworkEntry>, entry: DataUsageNetworkEntry) => {
    const prev = target.get(entry.id);
    if (prev) {
      prev.bytes += entry.bytes;
      if (!prev.ip && entry.ip) prev.ip = entry.ip;
    } else {
      target.set(entry.id, { ...entry });
    }
  };

  for (const day of days) {
    if (!day || typeof day.totalBytes !== "number") continue;
    const isToday = day.date === todayKey;
    const isMonth = day.monthKey === monthKey || (typeof day.date === "string" && day.date.startsWith(monthKey));
    if (!isToday && !isMonth) continue;

    const nets = parseDataUsageNetworks(day.networksJson);
    if (isToday) {
      todayBytes += Math.max(0, day.totalBytes);
      for (const n of nets) mergeInto(todayMap, n);
    }
    if (isMonth) {
      monthBytes += Math.max(0, day.totalBytes);
      for (const n of nets) mergeInto(monthMap, n);
    }
  }

  const todayNetworks = Array.from(todayMap.values()).sort((a, b) => b.bytes - a.bytes);
  const monthNetworks = Array.from(monthMap.values()).sort((a, b) => b.bytes - a.bytes);

  return { todayBytes, monthBytes, todayNetworks, monthNetworks };
}

export interface DataUsageDeltaInput {
  id: string;
  name: string;
  type: DataUsageNetworkType;
  ip?: string;
  bytes: number;
}

const pendingUsageDeltas = new Map<string, DataUsageNetworkEntry>();
let usageFlushTimer: ReturnType<typeof setTimeout> | null = null;
let usageFlushPromise: Promise<void> = Promise.resolve();

export function queueDataUsageDelta(entries: DataUsageDeltaInput[]) {
  let added = false;
  for (const e of entries) {
    const cleanBytes = Math.round(e.bytes);
    if (!cleanBytes || cleanBytes <= 0 || !Number.isFinite(cleanBytes)) continue;
    added = true;
    const cur = pendingUsageDeltas.get(e.id);
    if (cur) {
      cur.bytes += cleanBytes;
      if (e.ip) cur.ip = e.ip;
    } else {
      pendingUsageDeltas.set(e.id, {
        id: e.id,
        name: e.name,
        type: e.type,
        ip: e.ip,
        bytes: cleanBytes,
      });
    }
  }
  if (!added) return;
  if (!usageFlushTimer) {
    usageFlushTimer = setTimeout(() => {
      usageFlushTimer = null;
      void flushPendingDataUsage();
    }, 900);
  }
}

export function flushPendingDataUsage(): Promise<void> {
  if (usageFlushTimer) {
    clearTimeout(usageFlushTimer);
    usageFlushTimer = null;
  }
  if (pendingUsageDeltas.size === 0) return usageFlushPromise;

  const batch = Array.from(pendingUsageDeltas.values());
  pendingUsageDeltas.clear();

  usageFlushPromise = usageFlushPromise
    .then(async () => {
      const now = new Date();
      const dateKey = getLocalDateKey(now);
      const monthKey = getLocalMonthKey(now);
      const docId = `day-${dateKey}`;

      const allDays = await realmDb.objects<DataUsageDay>("DataUsage");
      const existing = allDays.find((d) => d._id === docId);

      const netMap = new Map<string, DataUsageNetworkEntry>();
      if (existing) {
        for (const n of parseDataUsageNetworks(existing.networksJson)) {
          netMap.set(n.id, { ...n });
        }
      }

      let addedTotal = 0;
      for (const delta of batch) {
        addedTotal += delta.bytes;
        const cur = netMap.get(delta.id);
        if (cur) {
          cur.bytes += delta.bytes;
          if (delta.ip) cur.ip = delta.ip;
        } else {
          netMap.set(delta.id, { ...delta });
        }
      }

      const nextDoc: DataUsageDay = {
        _id: docId,
        date: dateKey,
        monthKey,
        totalBytes: (existing?.totalBytes || 0) + addedTotal,
        networksJson: JSON.stringify(Array.from(netMap.values()).sort((a, b) => b.bytes - a.bytes)),
        updatedAt: now.getTime(),
      };

      await realmDb.upsert("DataUsage", nextDoc);

      // Keep local history compact (~65 days)
      const cutoffMs = now.getTime() - 65 * 24 * 3600 * 1000;
      for (const day of allDays) {
        if (day._id !== docId && typeof day.updatedAt === "number" && day.updatedAt > 0 && day.updatedAt < cutoffMs) {
          await realmDb.remove("DataUsage", day._id);
        }
      }
    })
    .catch(() => {
      // keep engine resilient if storage fails momentarily
    });

  return usageFlushPromise;
}

export async function resetDataUsageStats(): Promise<void> {
  if (usageFlushTimer) {
    clearTimeout(usageFlushTimer);
    usageFlushTimer = null;
  }
  pendingUsageDeltas.clear();
  await realmDb.clearSchema("DataUsage");
}
