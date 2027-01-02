import React, { useMemo, useState } from "react";
import { PictureInPicture2, X } from "lucide-react";
import { AppSettings, DownloadTask, Locale, SegmentProgress, TorrentFileEntry } from "../types/app";
import {
  IncomingPromptItem,
  MiniTabFilter,
  MiniWindowAction,
  MiniWindowSnapshot,
  MiniWindowTab,
} from "../utils/miniWindow";
import { MiniWindow } from "./MiniWindow";

type PreviewPreset = "progress" | "torrent" | "start" | "complete" | "widget";

function buildDemoSegments(totalBytes: number, ratio: number): SegmentProgress[] {
  const count = 8;
  const part = Math.floor(totalBytes / count);
  return Array.from({ length: count }, (_, idx) => {
    const startByte = idx * part;
    const endByte = idx === count - 1 ? totalBytes - 1 : (idx + 1) * part - 1;
    const size = endByte - startByte + 1;
    const localRatio = Math.min(1, Math.max(0, ratio * 1.15 - idx * 0.04));
    const downloadedBytes = Math.round(size * localRatio);
    return {
      index: idx,
      startByte,
      endByte,
      downloadedBytes,
      state: localRatio >= 1 ? "done" : "active",
      interfaceIp: idx % 2 === 0 ? "192.168.1.24" : "10.0.0.15",
      interfaceName: idx % 2 === 0 ? "Ethernet" : "Wi-Fi",
    };
  });
}

function createDemoData(): {
  startItem: IncomingPromptItem;
  httpTask: DownloadTask;
  torrentTask: DownloadTask;
  completeTask: DownloadTask;
  pausedTask: DownloadTask;
} {
  const now = Date.now();
  const httpTotal = 842 * 1024 * 1024;
  const httpDone = Math.round(httpTotal * 0.64);
  const torrentTotal = 5_820_000_000;
  const torrentDone = Math.round(torrentTotal * 0.42);
  const completeTotal = 1_420_000_000;
  const pausedTotal = 318 * 1024 * 1024;
  const pausedDone = Math.round(pausedTotal * 0.37);

  const torrentFiles: TorrentFileEntry[] = [
    { index: 0, path: "Ubuntu-24.04/ubuntu-24.04-desktop-amd64.iso", length: 5_750_000_000 },
    { index: 1, path: "Ubuntu-24.04/SHA256SUMS", length: 24_000 },
    { index: 2, path: "Ubuntu-24.04/README.md", length: 12_500 },
    { index: 3, path: "Ubuntu-24.04/release-notes.pdf", length: 69_963_500 },
  ];

  const startItem: IncomingPromptItem = {
    id: "preview-start-1",
    url: "https://cdn.example.com/videos/FluxGet_Architecture_4K.mp4",
    fileName: "FluxGet_Architecture_4K.mp4",
    totalBytes: 842 * 1024 * 1024,
    mimeType: "video/mp4",
    quality: "2160p 4K",
    category: "Videos",
    savePath: "C:\\Users\\User\\Downloads\\Videos\\FluxGet_Architecture_4K.mp4",
  };

  const httpTask: DownloadTask = {
    _id: "preview-http-1",
    fileName: "FluxGet_Release_Bundle_v2.4.zip",
    url: "https://cdn.example.com/releases/FluxGet_Release_Bundle_v2.4.zip",
    category: "Compressed",
    status: "downloading",
    totalBytes: httpTotal,
    downloadedBytes: httpDone,
    speedBps: 14_800_000,
    etaSeconds: 21,
    connections: 16,
    bandwidthLimitKbps: 0,
    lastTryAt: now,
    createdAt: now - 45_000,
    savePath: "C:\\Users\\User\\Downloads\\Compressed\\FluxGet_Release_Bundle_v2.4.zip",
    tempPath: "C:\\Users\\User\\Downloads\\.tmp\\FluxGet_Release_Bundle_v2.4.zip.part",
    segmentsJson: JSON.stringify(buildDemoSegments(httpTotal, 0.64)),
    interfaceStatsJson: JSON.stringify([
      {
        ip: "192.168.1.24",
        name: "Ethernet",
        type: "ethernet",
        speedBps: 9_600_000,
        downloadedBytes: Math.round(httpDone * 0.65),
        sharePct: 65,
      },
      {
        ip: "10.0.0.15",
        name: "Wi-Fi",
        type: "wifi",
        speedBps: 5_200_000,
        downloadedBytes: Math.round(httpDone * 0.35),
        sharePct: 35,
      },
    ]),
    isHls: false,
    convertToMp4: false,
    acceptRanges: true,
    mode: "real",
  };

  const torrentTask: DownloadTask = {
    _id: "preview-torrent-1",
    fileName: "Ubuntu-24.04-LTS-Desktop",
    url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Ubuntu-24.04-LTS",
    category: "Torrent",
    status: "downloading",
    totalBytes: torrentTotal,
    downloadedBytes: torrentDone,
    speedBps: 8_400_000,
    etaSeconds: 402,
    connections: 8,
    bandwidthLimitKbps: 0,
    lastTryAt: now,
    createdAt: now - 180_000,
    savePath: "C:\\Users\\User\\Downloads\\Torrent\\Ubuntu-24.04-LTS-Desktop",
    tempPath: "C:\\Users\\User\\Downloads\\.tmp\\Ubuntu-24.04-LTS-Desktop",
    segmentsJson: JSON.stringify(buildDemoSegments(torrentTotal, 0.42)),
    isHls: false,
    convertToMp4: false,
    isTorrent: true,
    torrentInfoHash: "0123456789abcdef0123456789abcdef01234567",
    torrentFilesJson: JSON.stringify(torrentFiles),
    torrentSelectedFilesJson: JSON.stringify([1, 2, 3, 4]),
    peersCount: 28,
    seedsCount: 114,
    uploadSpeedBps: 620_000,
    uploadedBytes: 185_000_000,
    shareRatio: 0.08,
    torrentSequential: true,
    torrentSeedAfterComplete: false,
    mode: "real",
  };

  const completeTask: DownloadTask = {
    _id: "preview-complete-1",
    fileName: "Project_Assets_Final.zip",
    url: "https://cdn.example.com/assets/Project_Assets_Final.zip",
    category: "Compressed",
    status: "complete",
    totalBytes: completeTotal,
    downloadedBytes: completeTotal,
    speedBps: 0,
    etaSeconds: 0,
    connections: 16,
    bandwidthLimitKbps: 0,
    lastTryAt: now - 12_000,
    createdAt: now - 300_000,
    savePath: "C:\\Users\\User\\Downloads\\Compressed\\Project_Assets_Final.zip",
    tempPath: "",
    segmentsJson: JSON.stringify(buildDemoSegments(completeTotal, 1)),
    isHls: false,
    convertToMp4: false,
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    mode: "real",
  };

  const pausedTask: DownloadTask = {
    _id: "preview-paused-1",
    fileName: "Design_System_Walkthrough.mp4",
    url: "https://cdn.example.com/videos/Design_System_Walkthrough.mp4",
    category: "Videos",
    status: "paused",
    totalBytes: pausedTotal,
    downloadedBytes: pausedDone,
    speedBps: 0,
    etaSeconds: 0,
    connections: 8,
    bandwidthLimitKbps: 0,
    lastTryAt: now - 60_000,
    createdAt: now - 120_000,
    savePath: "C:\\Users\\User\\Downloads\\Videos\\Design_System_Walkthrough.mp4",
    tempPath: "C:\\Users\\User\\Downloads\\.tmp\\Design_System_Walkthrough.mp4.part",
    segmentsJson: JSON.stringify(buildDemoSegments(pausedTotal, 0.37)),
    isHls: false,
    convertToMp4: false,
    acceptRanges: true,
    mode: "real",
  };

  return { startItem, httpTask, torrentTask, completeTask, pausedTask };
}

interface MiniWindowPreviewOverlayProps {
  locale: Locale;
  settings: AppSettings;
  isOpen: boolean;
  standalonePage?: boolean;
  onClose?: () => void;
}

export const MiniWindowPreviewOverlay: React.FC<MiniWindowPreviewOverlayProps> = ({
  locale,
  settings,
  isOpen,
  standalonePage = false,
  onClose,
}) => {
  const isAr = locale === "ar";
  const [preset, setPreset] = useState<PreviewPreset>("progress");
  const [tabFilter, setTabFilter] = useState<MiniTabFilter>("all");
  const [pausedMap, setPausedMap] = useState<Record<string, boolean>>({});
  const [instanceKey, setInstanceKey] = useState(0);

  const demo = useMemo(() => createDemoData(), []);

  const liveHttpTask = useMemo<DownloadTask>(
    () =>
      pausedMap[demo.httpTask._id]
        ? { ...demo.httpTask, status: "paused", speedBps: 0, etaSeconds: 0 }
        : demo.httpTask,
    [demo.httpTask, pausedMap]
  );

  const liveTorrentTask = useMemo<DownloadTask>(
    () =>
      pausedMap[demo.torrentTask._id]
        ? { ...demo.torrentTask, status: "paused", speedBps: 0, etaSeconds: 0 }
        : demo.torrentTask,
    [demo.torrentTask, pausedMap]
  );

  const tabs = useMemo<MiniWindowTab[]>(
    () => [
      { id: demo.httpTask._id, stage: "progress", task: liveHttpTask },
      { id: demo.torrentTask._id, stage: "progress", task: liveTorrentTask },
      {
        id: "start:preview-start-1",
        stage: "start",
        fileName: demo.startItem.fileName || "video.mp4",
        item: demo.startItem,
      },
      { id: demo.pausedTask._id, stage: "progress", task: demo.pausedTask },
      { id: demo.completeTask._id, stage: "complete", task: demo.completeTask },
    ],
    [demo.completeTask, demo.httpTask._id, demo.pausedTask, demo.startItem, demo.torrentTask._id, liveHttpTask, liveTorrentTask]
  );

  const snapshot = useMemo<MiniWindowSnapshot>(() => {
    if (preset === "start") {
      return {
        open: true,
        phase: "start",
        sessionId: "preview-start-1",
        startItem: demo.startItem,
        tabs,
        focusedTabId: "start:preview-start-1",
        tabFilter,
        initialCollapsed: false,
      };
    }
    if (preset === "complete") {
      return {
        open: true,
        phase: "complete",
        completeTask: demo.completeTask,
        tabs,
        focusedTabId: demo.completeTask._id,
        tabFilter,
        initialCollapsed: false,
      };
    }
    if (preset === "torrent") {
      return {
        open: true,
        phase: "progress",
        focusedTaskId: demo.torrentTask._id,
        progressTasks: [liveTorrentTask, liveHttpTask, demo.pausedTask],
        tabs,
        focusedTabId: demo.torrentTask._id,
        tabFilter,
        initialCollapsed: false,
      };
    }
    return {
      open: true,
      phase: "progress",
      focusedTaskId: demo.httpTask._id,
      progressTasks: [liveHttpTask, liveTorrentTask, demo.pausedTask],
      tabs,
      focusedTabId: demo.httpTask._id,
      tabFilter,
      initialCollapsed: preset === "widget",
    };
  }, [demo.completeTask, demo.httpTask._id, demo.pausedTask, demo.startItem, demo.torrentTask._id, liveHttpTask, liveTorrentTask, preset, tabFilter, tabs]);

  const handleAction = (action: MiniWindowAction) => {
    if (action.type === "close") {
      if (!standalonePage && onClose) onClose();
      return;
    }
    if (action.type === "setTabFilter") {
      setTabFilter(action.filter);
      return;
    }
    if (action.type === "pauseTask") {
      setPausedMap((prev) => ({ ...prev, [action.taskId]: true }));
      return;
    }
    if (action.type === "resumeTask") {
      setPausedMap((prev) => ({ ...prev, [action.taskId]: false }));
      return;
    }
    if (action.type === "selectTab" || action.type === "selectTask") {
      const targetId = action.type === "selectTab" ? action.tabId : action.taskId;
      if (targetId.startsWith("start:")) selectPreset("start");
      else if (targetId === demo.torrentTask._id) selectPreset("torrent");
      else if (targetId === demo.completeTask._id) selectPreset("complete");
      else selectPreset("progress");
    }
  };

  const selectPreset = (next: PreviewPreset) => {
    setPreset(next);
    setInstanceKey((k) => k + 1);
  };

  if (!isOpen && !standalonePage) return null;

  const presetItems: Array<{ id: PreviewPreset; label: string }> = [
    { id: "progress", label: isAr ? "تحميل HTTP" : "HTTP Active" },
    { id: "torrent", label: isAr ? "تورنت" : "Torrent" },
    { id: "start", label: isAr ? "بدء تحميل" : "Start Prompt" },
    { id: "complete", label: isAr ? "مكتمل" : "Complete" },
    { id: "widget", label: isAr ? "الويدجت المصغر" : "Floating Widget" },
  ];

  return (
    <div
      className={`${
        standalonePage ? "fixed inset-0 bg-[var(--cp-bg)]" : "fixed inset-0 z-[90] bg-black/55"
      } flex flex-col`}
      onClick={() => {
        if (!standalonePage && onClose) onClose();
      }}
    >
      {/* Top Preview Switcher Bar */}
      <div
        className="shrink-0 mx-auto mt-4 px-2 py-2 rounded-2xl bg-[var(--cp-surface)] border border-[var(--cp-outline-variant)] shadow-2xl shadow-black/30 flex items-center gap-1.5 flex-wrap justify-center max-w-[95vw]"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="inline-flex items-center gap-1.5 px-2.5 text-[12px] font-semibold text-[var(--cp-on-surface)]">
          <PictureInPicture2 size={14} className="text-[var(--cp-primary)]" />
          <span>{isAr ? "معاينة النوافذ المصغرة" : "Mini-Windows Preview"}</span>
        </span>

        <div className="w-px h-5 bg-[var(--cp-outline-variant)] mx-1 hidden sm:block" />

        {presetItems.map((item) => {
          const active = preset === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectPreset(item.id)}
              className={`fl-focus h-8 px-3 rounded-xl text-[12px] font-medium transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--cp-primary-container)] text-white"
                  : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)]"
              }`}
            >
              {item.label}
            </button>
          );
        })}

        {!standalonePage && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? "إغلاق المعاينة" : "Close preview"}
            className="fl-focus ms-1 w-8 h-8 rounded-xl grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] transition-colors cursor-pointer"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {/* Live MiniWindow Stage */}
      <div
        className="flex-1 min-h-0 w-full flex items-end justify-end p-5 pointer-events-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-full h-full max-w-[520px] max-h-[620px] flex flex-col justify-end pointer-events-none">
          <MiniWindow
            key={`${preset}-${instanceKey}`}
            locale={locale}
            settings={settings}
            snapshot={snapshot}
            standalone={false}
            onAction={handleAction}
          />
        </div>
      </div>
    </div>
  );
};
