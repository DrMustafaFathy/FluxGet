import {
  AppSettings,
  AppUpdateProgressPayload,
  DetectedBrowserInfo,
  Locale,
  NetworkInterfaceInfo,
  SegmentProgress,
  TelemetryPopupAction,
  TelemetryPopupSnapshot,
} from "../types/app";
import type { SchemaName } from "../db/realmDatabase";
import type { MiniWindowAction, MiniWindowSnapshot } from "../utils/miniWindow";

export function isTauriEnvironment(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function initDesktopBridge(): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.fluxRealm?.isElectron) return;
  if (!isTauriEnvironment()) return;

  const [{ invoke }, { listen }, { getCurrentWindow }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/window"),
  ]);

  const appWindow = getCurrentWindow();
  document.body.classList.add("tauri-glass");

  const subscribeEvent = <T>(eventName: string, cb: (payload: T) => void): (() => void) => {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    listen<T>(eventName, (event) => {
      if (active) cb(event.payload);
    })
      .then((unsub) => {
        if (active) {
          unlistenFn = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlistenFn) unlistenFn();
    };
  };

  window.fluxRealm = {
    isElectron: true,
    isTauri: true,

    queryAll: <T>(schemaName: SchemaName) =>
      invoke<T[]>("realm_query_all", { schemaName }),

    upsert: <T>(schemaName: SchemaName, doc: T) =>
      invoke<T>("realm_upsert", { schemaName, doc }),

    remove: (schemaName: SchemaName, id: string) =>
      invoke<boolean>("realm_remove", { schemaName, id }),

    clearSchema: (schemaName: SchemaName) =>
      invoke<boolean>("realm_clear", { schemaName }),

    exportSnapshot: () =>
      invoke<Record<string, unknown[]>>("realm_export"),

    onIncomingWebSocketTask: (cb: (payload: unknown) => void) =>
      subscribeEvent<unknown>("ws:incoming-download", cb),

    onBridgeStatus: (
      cb: (payload: {
        localPort10007Active: boolean;
        bridgePort?: number;
        extensionConnected?: boolean;
        extensionEverConnected?: boolean;
        connectedBrowsers?: string[];
      }) => void
    ) =>
      subscribeEvent<{
        localPort10007Active: boolean;
        bridgePort?: number;
        extensionConnected?: boolean;
        extensionEverConnected?: boolean;
        connectedBrowsers?: string[];
      }>("bridge:status", cb),

    onTrayPauseAll: (cb: () => void) =>
      subscribeEvent<void>("tray:pause-all", () => cb()),

    onWindowPresented: (cb: () => void) =>
      subscribeEvent<void>("app:window-presented", () => cb()),

    getBridgeStatus: () =>
      invoke<{
        localPort10007Active: boolean;
        bridgePort?: number;
        extensionConnected?: boolean;
        extensionEverConnected?: boolean;
        connectedBrowsers?: string[];
      }>("bridge_get_status"),

    consumePendingIncomingTasks: () =>
      invoke<unknown[]>("bridge_consume_pending"),

    syncBridgeState: (state) =>
      invoke<boolean>("bridge_sync_state", { payload: state }),

    getDefaultPaths: () =>
      invoke<{
        downloadDir: string;
        tempDir: string;
        extensionDir: string;
        preferredLanguage?: "ar" | "en" | null;
      }>("app_get_default_paths"),

    getAppVersion: () => invoke<string>("app_get_version"),

    presentWindow: () => invoke<boolean>("app_present_window"),

    wasStartedInBackground: () => invoke<boolean>("app_was_started_in_background"),

    quitApp: () => invoke<boolean>("app_quit"),

    openExtensionFolder: () => invoke<boolean>("app_open_extension_folder"),

    detectBrowsers: () =>
      invoke<{ extensionDir: string; browsers: DetectedBrowserInfo[] }>(
        "app_detect_browsers"
      ),

    launchExtensionSetup: (params: {
      browserId: string;
      openFolder?: boolean;
      showHelper?: boolean;
    }) =>
      invoke<{
        ok: boolean;
        copiedPath?: string;
        browserName?: string;
        extensionsUrl?: string;
        error?: string;
      }>("app_launch_extension_setup", {
        browserId: params.browserId,
        openFolder: params.openFolder ?? false,
        showHelper: params.showHelper ?? true,
      }),

    closeExtensionHelper: () => invoke<boolean>("ext_helper_close"),

    notifyNative: (payload) =>
      invoke<boolean>("app_notify", {
        title: payload?.title,
        body: payload?.body,
      }),

    applyProxy: (cfg: AppSettings) =>
      invoke<boolean>("app_apply_proxy", { cfg }),

    selectDirectory: (defaultPath?: string) =>
      invoke<string | null>("select_directory", {
        defaultPath: defaultPath ?? null,
      }),

    extractVideoFormats: (url: string) =>
      invoke("ytdlp_extract", { url }),

    getNetworkInterfaces: () =>
      invoke<NetworkInterfaceInfo[]>("net_get_interfaces"),

    probeUrl: (params: {
      url: string;
      referer?: string;
      cookiesJson?: string;
      headersJson?: string;
    }) =>
      invoke("net_probe_url", {
        url: params.url,
        referer: params.referer ?? null,
        cookiesJson: params.cookiesJson ?? null,
        headersJson: params.headersJson ?? null,
      }),

    startNativeDownload: (params: {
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
    }) => invoke<{ ok: boolean; engine?: string; error?: string }>("download_start", { params }),

    updateNativeDownloadParams: (params) =>
      invoke<boolean>("download_update_params", { params }),

    pauseNativeDownload: (taskId: string) =>
      invoke<boolean>("download_pause", { taskId }),

    cancelNativeDownload: (taskId: string) =>
      invoke<boolean>("download_cancel", { taskId }),

    onNativeDownloadProgress: (cb) =>
      subscribeEvent("download:progress", cb),

    openDownloadedFile: (filePath: string) =>
      invoke<void>("open_downloaded_file", { filePath }),

    openContainingFolder: (filePath: string) =>
      invoke<boolean>("shell_open_folder", { filePath }),

    deleteTaskFiles: (params) =>
      invoke<boolean>("shell_delete_task_files", {
        savePath: params.savePath,
        tempPath: params.tempPath ?? null,
        isTorrent: params.isTorrent ?? false,
      }),

    checkFileExists: (filePath: string) =>
      invoke("shell_check_file_exists", { filePath }),

    checkSimultaneousConnections: () =>
      invoke("net_check_simultaneous_connections"),

    fixSimultaneousConnections: () =>
      invoke("net_fix_simultaneous_connections"),

    disableSimultaneousConnections: () =>
      invoke("net_disable_simultaneous_connections"),

    checkMagnetHandler: () =>
      invoke("app_check_magnet_handler"),

    registerMagnetHandler: () =>
      invoke("app_register_magnet_handler"),

    unregisterMagnetHandler: () =>
      invoke("app_unregister_magnet_handler"),

    openDefaultAppsSettings: () =>
      invoke<boolean>("app_open_default_apps"),

    runPostDownloadAction: (action: string) =>
      invoke<boolean>("system_post_action", { action }),

    readClipboardText: () =>
      invoke<string>("clipboard_read_text"),

    writeClipboardText: (text: string) =>
      invoke<boolean>("clipboard_write_text", { text }),

    startTorrentDownload: (params) =>
      invoke<{ ok: boolean; engine: "aria2c" | "fallback"; error?: string }>(
        "torrent_start",
        { params }
      ),

    stopTorrentDownload: (taskId: string) =>
      invoke<boolean>("torrent_stop", { taskId }),

    fetchTorrentMetadata: (sourceUri: string) =>
      invoke("torrent_fetch_metadata", { sourceUri }),

    getDiagnosticsLogs: (maxBytes?: number) =>
      invoke<string>("diagnostics_get_logs", { maxBytes: maxBytes ?? 65536 }),

    getDiagnosticsLogPath: () =>
      invoke<string>("diagnostics_get_log_path"),

    clearDiagnosticsLogs: () =>
      invoke<boolean>("diagnostics_clear_logs"),

    checkFreeDiskSpace: (path: string, requiredBytes: number) =>
      invoke<{ ok: boolean; availableBytes?: number | null; error?: string }>(
        "disk_check_free_space",
        { path, requiredBytes }
      ),

    setMiniWindowSnapshot: (snapshot) =>
      invoke<boolean>("mini_window_set_snapshot", { snapshot }),

    getMiniWindowSnapshot: () =>
      invoke<MiniWindowSnapshot | null>("mini_window_get_snapshot"),

    getMiniWindowActiveState: () =>
      invoke<MiniWindowSnapshot | null>("mini_window_get_active_state"),

    readyMiniWindow: () =>
      invoke<boolean>("mini_window_ready"),

    setMiniWindowMinimized: (minimized) =>
      invoke<boolean>("mini_window_set_minimized", { minimized }),

    getMiniWindowSnapSide: () =>
      invoke<"left" | "right">("mini_window_get_snap_side"),

    clampMiniWindowBounds: () =>
      invoke<boolean>("mini_window_clamp_bounds"),

    setMiniWindowHitRect: (x, y, width, height) =>
      invoke<boolean>("set_mini_window_hit_rect", { x, y, width, height }),

    setMiniWindowWidgetState: (isMinimized, snapSide) =>
      invoke<boolean>("set_mini_window_widget_state", {
        isMinimized: Boolean(isMinimized),
        snapSide: snapSide === "left" ? "left" : "right",
      }),

    setMiniWindowDragging: (dragging) =>
      invoke<boolean>("set_mini_window_dragging", { dragging: Boolean(dragging) }),

    miniDragPrepare: () =>
      invoke<boolean>("mini_drag_prepare"),

    miniDragStart: () =>
      invoke<{ ok: boolean; inRange?: boolean; distDp?: number }>("mini_drag_start"),

    miniDragUpdate: () =>
      invoke<{
        active: boolean;
        inRange?: boolean;
        distDp?: number;
        pointerUp?: boolean;
      }>("mini_drag_update"),

    miniDragCancel: () =>
      invoke<boolean>("mini_drag_cancel"),

    miniDragEnd: (cancelled) =>
      invoke<{
        action: "dismiss" | "snap" | "none";
        releaseX?: number;
        releaseY?: number;
        targetX?: number;
        targetY?: number;
        finalWinX?: number;
        snapSide?: "left" | "right";
        distDp?: number;
      }>("mini_drag_end", { cancelled: Boolean(cancelled) }),

    setMiniWindowPhysPos: (x, y, persist, snapSide) =>
      invoke<boolean>("mini_window_set_phys_pos", {
        x,
        y,
        persist: Boolean(persist),
        snapSide: snapSide ?? null,
      }),

    enforceMiniMinimizedEdge: () =>
      invoke<boolean>("mini_window_enforce_minimized_edge"),

    getMiniDismissTargetState: () =>
      invoke<{ visible: boolean; inRange: boolean; distDp?: number }>(
        "mini_dismiss_get_state"
      ),

    onMiniDismissTargetState: (cb) =>
      subscribeEvent<{ visible: boolean; inRange: boolean; distDp?: number }>(
        "mini:dismiss-target",
        cb
      ),

    getAutostart: () => invoke<boolean>("app_get_autostart"),

    setAutostart: (enabled: boolean) =>
      invoke<boolean>("app_set_autostart", { enabled }),

    sendMiniWindowAction: (action) =>
      invoke<boolean>("mini_window_send_action", { action }),

    onMiniWindowSnapshot: (cb) =>
      subscribeEvent<MiniWindowSnapshot>("mini:snapshot", cb),

    onMiniWindowAction: (cb) =>
      subscribeEvent<MiniWindowAction>("mini:action", cb),

    closeCurrentWindow: async () => {
      await appWindow.close();
    },

    downloadAndStageUpdate: (params) =>
      invoke<{ ok: boolean; version?: string; error?: string }>(
        "app_download_and_stage_update",
        {
          url: params.url,
          version: params.version,
          expectedSha256: params.expectedSha256 ?? null,
        }
      ),

    restartAndApplyUpdate: (version: string) =>
      invoke<{ ok: boolean; error?: string }>("app_restart_and_apply_update", {
        version,
      }),

    getStagedUpdate: () =>
      invoke<{ version: string; ready: boolean } | null>("app_get_staged_update"),

    onAppUpdateProgress: (cb) =>
      subscribeEvent<AppUpdateProgressPayload>("app:update-progress", cb),

    onTorrentProgress: (cb) =>
      subscribeEvent("torrent:progress", cb),

    // Native frameless window controls (Tauri v2)
    minimizeWindow: async () => {
      await appWindow.minimize();
    },

    toggleMaximizeWindow: async () => {
      await appWindow.toggleMaximize();
      return appWindow.isMaximized();
    },

    isWindowMaximized: () => appWindow.isMaximized(),

    hideWindow: async () => {
      await appWindow.hide();
    },

    showWindow: async () => {
      await appWindow.show();
    },

    startDragging: async () => {
      await appWindow.startDragging();
    },

    onWindowResized: (cb: () => void) => {
      let active = true;
      let unlistenFn: (() => void) | null = null;
      appWindow
        .onResized(() => {
          if (active) cb();
        })
        .then((unsub) => {
          if (active) unlistenFn = unsub;
          else unsub();
        })
        .catch(() => {});
      return () => {
        active = false;
        if (unlistenFn) unlistenFn();
      };
    },

    telemetryWindowOpen: (
      direction: "rtl" | "ltr",
      widgetWidth: number,
      widgetHeight: number,
      triggerTop: number
    ) =>
      invoke<{ ok: boolean; side?: "left" | "right" | null }>(
        "telemetry_window_open",
        {
          direction,
          widgetWidth,
          widgetHeight,
          triggerTop,
        }
      ),

    telemetryWindowClose: () => invoke<boolean>("telemetry_window_close"),

    telemetryWindowReady: () => invoke<boolean>("telemetry_window_ready"),

    telemetryWindowResize: (height: number) =>
      invoke<boolean>("telemetry_window_resize", { height }),

    setTelemetryWindowSnapshot: (snapshot: TelemetryPopupSnapshot) =>
      invoke<boolean>("telemetry_window_set_snapshot", { snapshot }),

    getTelemetryWindowSnapshot: () =>
      invoke<TelemetryPopupSnapshot | null>("telemetry_window_get_snapshot"),

    onTelemetryWindowSnapshot: (cb) =>
      subscribeEvent<TelemetryPopupSnapshot>("telemetry:snapshot", cb),

    sendTelemetryWindowAction: (action: TelemetryPopupAction) =>
      invoke<boolean>("telemetry_window_send_action", { action }),

    onTelemetryWindowAction: (cb) =>
      subscribeEvent<TelemetryPopupAction>("telemetry:action", cb),

    onTelemetrySideChanged: (cb) =>
      subscribeEvent<{ side: "left" | "right" }>("telemetry:side-changed", cb),

    setWindowTheme: (dark: boolean, language?: Locale) =>
      invoke<boolean>("window_set_theme", { dark, language: language ?? null }),

    getWindowTheme: () =>
      invoke<{ dark: boolean; theme: "dark" | "light" }>("window_get_theme"),

    onWindowThemeChanged: (
      cb: (ev: { dark: boolean; theme: "dark" | "light"; language?: Locale }) => void
    ) =>
      subscribeEvent<{ dark: boolean; theme: "dark" | "light"; language?: Locale }>(
        "app:theme-changed",
        cb
      ),
  };
}
