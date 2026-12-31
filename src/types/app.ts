export type DownloadCategory =
  | "Videos"
  | "Audio"
  | "Compressed"
  | "Documents"
  | "Programs"
  | "Torrent"
  | "Other";

export type DownloadStatus =
  | "downloading"
  | "paused"
  | "complete"
  | "error"
  | "error_410"
  | "queued"
  | "merging";

export type StateFilter = "all" | "complete" | "incomplete" | "failed";

export interface TelemetryPopupSnapshot {
  open: boolean;
  locale: Locale;
  theme: "light" | "dark";
  wingSide?: "left" | "right";
  tasks: DownloadTask[];
  ifaceSeries: Array<{
    id: string;
    name: string;
    color: string;
    data: number[];
    speedBps?: number;
    downloadedBytes?: number;
  }>;
  dataUsage: DataUsageSummary;
}

export type TelemetryPopupAction =
  | { type: "close" }
  | { type: "openNetworks" }
  | { type: "resetDataUsage" }
  | { type: "sideChanged"; side: "left" | "right" }
  | { type: "fallbackDocked" }
  | { type: "resync" };

export type ProxyType = "None" | "HTTP" | "SOCKS5" | "PAC";
export type AuthMethod = "Basic" | "Digest" | "NTLM";
export type Locale = "ar" | "en";
export type PostDownloadAction = "none" | "openFolder" | "sleep" | "shutdown";

export interface TorrentFileEntry {
  index?: number;
  path: string;
  length: number;
  completedBytes?: number;
  selected?: boolean;
  status?: "downloading" | "pending" | "complete" | "skipped";
  pct?: number;
}

export type NetworkInterfaceType = "wifi" | "ethernet" | "usb" | "other";

export interface NetworkInterfaceInfo {
  id: string;
  name: string;
  address: string;
  netmask: string;
  family: "IPv4" | "IPv6";
  mac: string;
  type: NetworkInterfaceType;
  cidr?: string | null;
}

export interface SegmentProgress {
  index: number;
  startByte: number;
  endByte: number;
  downloadedBytes: number;
  state: "idle" | "active" | "done" | "paused" | "error";
  interfaceIp?: string;
  interfaceName?: string;
}

export interface InterfaceTrafficStat {
  ip: string;
  name: string;
  type: NetworkInterfaceType;
  speedBps: number;
  downloadedBytes: number;
  sharePct?: number;
}

export interface DownloadTask {
  _id: string;
  fileName: string;
  url: string;
  category: DownloadCategory;
  status: DownloadStatus;
  totalBytes: number;
  downloadedBytes: number;
  speedBps: number;
  etaSeconds: number;
  connections: number; // 1..32
  bandwidthLimitKbps: number; // 0 = unlimited
  lastTryAt: number;
  createdAt: number;
  savePath: string;
  tempPath: string;
  referer?: string;
  cookiesJson?: string;
  headersJson?: string;
  segmentsJson: string; // JSON.stringify(SegmentProgress[])
  interfaceStatsJson?: string; // JSON.stringify(InterfaceTrafficStat[])
  interfaceBandwidthLimitsJson?: string; // JSON.stringify(Record<string, number>) KB/s per IP
  isHls: boolean;
  convertToMp4: boolean;
  errorMessage?: string;
  scheduledAt?: number;
  mode?: "real";
  sha256?: string;
  expectedSha256?: string;
  isTorrent?: boolean;
  torrentInfoHash?: string;
  torrentTrackersJson?: string;
  torrentFilesJson?: string;
  torrentSelectedFilesJson?: string;
  torrentBase64?: string;
  peersCount?: number;
  seedsCount?: number;
  uploadSpeedBps?: number;
  uploadedBytes?: number;
  shareRatio?: number;
  torrentSequential?: boolean;
  torrentSeedAfterComplete?: boolean;
  torrentUploadLimitKbps?: number;
  acceptRanges?: boolean;
  startedBySchedule?: boolean;
  formatId?: string;
  isAudioOnly?: boolean;
  hlsAudioUrl?: string;
  subtitleUrls?: string[];
  streamType?: string;
  quality?: string;
  userAgent?: string;
  origin?: string;
  allowOverwrite?: boolean;
  mimeType?: string;
}

export type UiVariant = "precision" | "split" | "fluent";
export type VideoTabTheme = "auto" | "light" | "dark";
export type VideoOverlayShape = "circle" | "rounded-square";

export interface AppSettings {
  _id: "default";
  maxConnections: number; // 1..32
  downloadDir: string;
  tempDir: string;
  globalBandwidthLimitKbps: number; // 0 = unlimited
  theme: "light" | "dark";
  language: Locale;
  uiVariant?: UiVariant;
  proxyEnabled: boolean;
  proxyType: ProxyType;
  proxyHost: string;
  proxyPort: number;
  proxyAuthEnabled: boolean;
  proxyAuthMethod: AuthMethod;
  proxyUsername: string;
  proxyPassword: string;
  systemProxyPac: boolean;
  pacUrl: string;
  autoConvertMp4: boolean;
  organizeByCategory?: boolean;
  developerMode?: boolean;
  multiWanEnabled?: boolean;
  enabledInterfaceIpsJson?: string;
  interfaceBandwidthLimitsJson?: string; // JSON.stringify(Record<string, number>) default KB/s per IP
  maxConcurrentDownloads?: number;
  schedulerEnabled?: boolean;
  clipboardMonitorEnabled?: boolean;
  postDownloadAction?: PostDownloadAction;
  showStartPopup?: boolean;
  showProgressPopup?: boolean;
  showCompletePopup?: boolean;
  launchAtStartup?: boolean;
  taskViewMode?: "list" | "columns";
  autoCaptureTorrentLinks?: boolean;
  torrentSequentialDefault?: boolean;
  videoButtonStyle?: "tab" | "watermark";
  watermarkCorner?: "left" | "right";
  videoTabTheme?: VideoTabTheme;
  videoOverlayShape?: VideoOverlayShape;
  videoOverlayDefaultMigrated?: boolean;
  extensionOnboardingDone?: boolean;
  lastKnownAppVersion?: string;
}

export interface DetectedBrowserInfo {
  id: string;
  name: string;
  executablePath: string;
  extensionsUrl: string;
  supportsUnpacked: boolean;
  extensionInstalled: boolean;
}

export interface ExclusionRule {
  _id: string;
  ruleType: "domain" | "extension";
  pattern: string;
  enabled: boolean;
  createdAt: number;
}

export interface ScheduleJob {
  _id: string;
  name: string;
  startTime: string; // HH:mm
  stopTime: string;  // HH:mm
  bandwidthCapKbps: number;
  repeat: "once" | "daily" | "weekdays" | "custom";
  daysJson?: string; // JSON array of weekday numbers 0..6 (Sun..Sat)
  enabled: boolean;
  taskIdsJson: string;
  createdAt: number;
}

export type DataUsageNetworkType = NetworkInterfaceType | "default";

export interface DataUsageNetworkEntry {
  id: string;
  name: string;
  type: DataUsageNetworkType;
  ip?: string;
  bytes: number;
}

export interface DataUsageDay {
  _id: string; // "day-YYYY-MM-DD"
  date: string; // "YYYY-MM-DD"
  monthKey: string; // "YYYY-MM"
  totalBytes: number;
  networksJson: string;
  updatedAt: number;
}

export interface DataUsageSummary {
  todayBytes: number;
  monthBytes: number;
  todayNetworks: DataUsageNetworkEntry[];
  monthNetworks: DataUsageNetworkEntry[];
}

export type WorkspaceView = "downloads" | "scheduler";

export type AppUpdateStage =
  | "idle"
  | "downloading"
  | "verifying"
  | "extracting"
  | "ready"
  | "restarting"
  | "error";

export interface AppUpdateProgressPayload {
  stage: AppUpdateStage;
  version: string;
  pct: number;
  downloadedBytes?: number;
  totalBytes?: number;
  speedBps?: number;
  error?: string;
}
