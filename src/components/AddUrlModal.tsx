import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronDown,
  Download,
  FileText,
  Film,
  Folder,
  Link2,
  ListChecks,
  Loader2,
  Magnet,
  Music,
  Network,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { buildTaskSavePath, classifyFileCategory } from "../db/realmDatabase";
import { parseEnabledInterfaceIps, probeRemoteUrl } from "../engine/downloadEngine";
import { CATEGORY_LABELS, UI_COPY } from "../i18n/translations";
import { AppSettings, Locale } from "../types/app";
import { extractReadableUrlFilename, formatBytes } from "../utils/formatters";
import {
  base64ToArrayBuffer,
  isTorrentOrMagnetInput,
  ParsedTorrentMetadata,
  parseMagnetUri,
  parseTorrentBuffer,
  sanitizeTorrentFolderName,
} from "../utils/torrentParser";
import { getBlockedAdultErrorMessage, isBlockedAdultUrl } from "../utils/adultBlocklist";
import { InfoHint } from "./InfoHint";
import { TorrentFileTreePicker } from "./TorrentFileTree";

interface ExtractedQuality {
  id: string;
  label: string;
  format: string;
  sizeBytes: number;
  url: string;
  pageUrl?: string;
  formatId?: string;
  isAudioOnly?: boolean;
  mimeType: string;
  isHls: boolean;
  hlsAudioUrl?: string;
}

interface PlaylistEntry {
  id: string;
  title: string;
  url: string;
  selected: boolean;
}

export interface CreateTaskParams {
  url: string;
  fileName: string;
  connections: number;
  bandwidthLimitKbps: number;
  totalBytes: number;
  referer?: string;
  mimeType?: string;
  isHls: boolean;
  hlsAudioUrl?: string;
  convertToMp4: boolean;
  mode: "real";
  acceptRanges?: boolean;
  isTorrent?: boolean;
  torrentInfoHash?: string;
  torrentTrackersJson?: string;
  torrentFilesJson?: string;
  torrentSelectedFilesJson?: string;
  torrentBase64?: string;
  formatId?: string;
  isAudioOnly?: boolean;
}

interface AddUrlModalProps {
  locale: Locale;
  isOpen: boolean;
  settings: AppSettings;
  onClose: () => void;
  onCreateTask: (params: CreateTaskParams) => void;
  onCreateBatch?: (items: CreateTaskParams[]) => void;
}

type ModalMode = "single" | "batch" | "torrent";

function sanitizeFileBase(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 96) || "media_download";
}

export const AddUrlModal: React.FC<AddUrlModalProps> = ({
  locale,
  isOpen,
  settings,
  onClose,
  onCreateTask,
  onCreateBatch,
}) => {
  const t = UI_COPY[locale];
  const [tabMode, setTabMode] = useState<ModalMode>("single");

  // Single URL state
  const [url, setUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const fileNameEditedRef = useRef(false);
  const lastProbedUrlRef = useRef("");
  const [referer, setReferer] = useState("");
  const [connections, setConnections] = useState(settings.maxConnections);
  const [bandwidth, setBandwidth] = useState(settings.globalBandwidthLimitKbps);
  const [probedSize, setProbedSize] = useState<number>(0);
  const [acceptRanges, setAcceptRanges] = useState(false);
  const [detectedMime, setDetectedMime] = useState<string | undefined>(undefined);
  const [probing, setProbing] = useState(false);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [isHls, setIsHls] = useState(false);
  const [convertToMp4, setConvertToMp4] = useState(settings.autoConvertMp4);

  // Media / Playlist Extraction state
  const [extractedTitle, setExtractedTitle] = useState<string | null>(null);
  const [extractedAuthor, setExtractedAuthor] = useState<string | null>(null);
  const [extractedStreams, setExtractedStreams] = useState<ExtractedQuality[]>([]);
  const [selectedStreamId, setSelectedStreamId] = useState<string | null>(null);
  const [streamFilter, setStreamFilter] = useState<"all" | "video" | "audio">("all");
  const [playlistEntries, setPlaylistEntries] = useState<PlaylistEntry[]>([]);
  const [requiresDesktopExtractor, setRequiresDesktopExtractor] = useState(false);

  // Progressive disclosure
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Batch state
  const [batchText, setBatchText] = useState("");
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);

  // Torrent state
  const [magnetInput, setMagnetInput] = useState("");
  const [torrentName, setTorrentName] = useState("");
  const torrentNameEditedRef = useRef(false);
  const [parsedTorrent, setParsedTorrent] = useState<ParsedTorrentMetadata | null>(null);
  const [selectedTorrentFiles, setSelectedTorrentFiles] = useState<number[]>([]);
  const [fetchingTorrentMeta, setFetchingTorrentMeta] = useState(false);
  const [torrentError, setTorrentError] = useState<string | null>(null);
  const torrentFileInputRef = useRef<HTMLInputElement | null>(null);
  const isOpenRef = useRef(isOpen);
  const probeSeqRef = useRef(0);
  const torrentMetaSeqRef = useRef(0);
  const lastAutoFilledClipboardRef = useRef("");
  const lastSubmittedClipboardRef = useRef("");

  isOpenRef.current = isOpen;

  useEffect(() => {
    if (isOpen) {
      setConnections(settings.maxConnections);
      setBandwidth(settings.globalBandwidthLimitKbps);
      setConvertToMp4(settings.autoConvertMp4);

      if (settings.clipboardMonitorEnabled ?? true) {
        let cancelled = false;
        const readClipboard = async () => {
          try {
            const raw = window.fluxRealm?.readClipboardText
              ? await window.fluxRealm.readClipboardText()
              : navigator.clipboard?.readText
              ? await navigator.clipboard.readText()
              : "";
            if (cancelled || !isOpenRef.current) return;
            const trimmed = (raw || "").trim();
            if (
              !trimmed ||
              trimmed.length > 2048 ||
              /[\r\n\s]/.test(trimmed) ||
              trimmed === lastSubmittedClipboardRef.current ||
              isBlockedAdultUrl(trimmed)
            ) {
              return;
            }
            const isTorrentLink = isTorrentOrMagnetInput(trimmed);
            const isHttpLink = /^https?:\/\/[^\s"'<>]+$/i.test(trimmed);
            if (!isHttpLink && !isTorrentLink) return;

            if (isTorrentLink && /^magnet:\?/i.test(trimmed)) {
              setMagnetInput((prev) => {
                if (prev.trim() && prev.trim() !== lastAutoFilledClipboardRef.current) {
                  return prev;
                }
                lastAutoFilledClipboardRef.current = trimmed;
                setTabMode("torrent");
                try {
                  const meta = parseMagnetUri(trimmed);
                  setParsedTorrent(meta);
                  setSelectedTorrentFiles(meta.files.map((f, idx) => f.index ?? idx + 1));
                  if (!torrentNameEditedRef.current || !torrentName.trim()) {
                    setTorrentName(sanitizeTorrentFolderName(meta.name));
                  }
                  setTorrentError(null);
                } catch {
                  // leave parsedTorrent as-is if invalid magnet
                }
                return trimmed;
              });
              return;
            }

            setUrl((prev) => {
              if (prev.trim() && prev.trim() !== lastAutoFilledClipboardRef.current) {
                return prev;
              }
              lastAutoFilledClipboardRef.current = trimmed;
              setTabMode("single");
              return trimmed;
            });
          } catch {
            // Clipboard permission may be denied; ignore silently
          }
        };
        void readClipboard();
        return () => {
          cancelled = true;
        };
      }
      return;
    }
    probeSeqRef.current += 1;
    torrentMetaSeqRef.current += 1;
    setProbing(false);
    setFetchingTorrentMeta(false);
  }, [
    isOpen,
    settings.maxConnections,
    settings.globalBandwidthLimitKbps,
    settings.autoConvertMp4,
    settings.clipboardMonitorEnabled,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const resetForm = () => {
    setTabMode("single");
    setUrl("");
    setFileName("");
    fileNameEditedRef.current = false;
    lastProbedUrlRef.current = "";
    setReferer("");
    setProbedSize(0);
    setAcceptRanges(false);
    setDetectedMime(undefined);
    setProbeMessage(null);
    setIsHls(false);
    setExtractedTitle(null);
    setExtractedAuthor(null);
    setExtractedStreams([]);
    setSelectedStreamId(null);
    setStreamFilter("all");
    setPlaylistEntries([]);
    setRequiresDesktopExtractor(false);
    setAdvancedOpen(false);
    setBatchText("");
    setMagnetInput("");
    setTorrentName("");
    torrentNameEditedRef.current = false;
    setParsedTorrent(null);
    setSelectedTorrentFiles([]);
    setFetchingTorrentMeta(false);
    setTorrentError(null);
  };

  const handleUrlInputChange = (nextUrl: string) => {
    setUrl(nextUrl);
    const trimmedNext = nextUrl.trim();
    if (trimmedNext !== lastProbedUrlRef.current) {
      probeSeqRef.current += 1;
      setProbing(false);
      setProbedSize(0);
      setAcceptRanges(false);
      setDetectedMime(undefined);
      setProbeMessage(null);
      setIsHls(false);
      setExtractedTitle(null);
      setExtractedAuthor(null);
      setExtractedStreams([]);
      setSelectedStreamId(null);
      setStreamFilter("all");
      setPlaylistEntries([]);
      setRequiresDesktopExtractor(false);
      if (!fileNameEditedRef.current) {
        setFileName("");
      }
    }
  };

  const isProtectedPlatform = (target: string): boolean =>
    /(?:youtube\.com|youtu\.be|googlevideo\.com|tiktok\.com|tiktokcdn|tiktokv|facebook\.com|fb\.watch|fbcdn\.net)/i.test(
      target
    );

  const applyExtractedQuality = (opt: ExtractedQuality, titleBase?: string | null) => {
    setSelectedStreamId(opt.id);
    const useDirectHlsUrl =
      !isProtectedPlatform(opt.pageUrl || opt.url) &&
      opt.isHls &&
      /\.m3u8(?:[?#]|$)/i.test(opt.url);
    setUrl(useDirectHlsUrl ? opt.url : opt.pageUrl || opt.url);
    if (useDirectHlsUrl && opt.pageUrl && /^https?:\/\//i.test(opt.pageUrl) && !referer.trim()) {
      setReferer(opt.pageUrl);
    }
    const ext =
      opt.isAudioOnly || opt.mimeType.startsWith("audio/") || opt.format === "m4a"
        ? "m4a"
        : opt.isHls
        ? convertToMp4
          ? "mp4"
          : "ts"
        : opt.format || "mp4";
    const base = sanitizeFileBase(titleBase || (!fileNameEditedRef.current ? "video" : fileName) || "video");
    const cleanBase = base.replace(/\.(mp4|webm|ts|m4a|mp3|m3u8)$/i, "");
    if (!fileNameEditedRef.current || titleBase) {
      setFileName(`${cleanBase}.${ext}`);
      fileNameEditedRef.current = false;
    }
    setIsHls(opt.isHls);
    setDetectedMime(opt.mimeType);
    setProbedSize(opt.sizeBytes > 0 ? opt.sizeBytes : 0);
    setAcceptRanges(opt.sizeBytes > 0);
  };

  const runMediaExtraction = async (targetUrl: string, reqSeq: number): Promise<boolean> => {
    const isStale = () => !isOpenRef.current || reqSeq !== probeSeqRef.current;

    if (window.fluxRealm?.extractVideoFormats) {
      try {
        const info = await window.fluxRealm.extractVideoFormats(targetUrl);
        if (isStale()) return false;
        if (info.isPlaylist && Array.isArray(info.entries) && info.entries.length > 0) {
          setExtractedTitle(info.title || "Playlist");
          setPlaylistEntries(
            info.entries.map((e, i) => ({
              id: e.id || `pl-${i}`,
              title: e.title || `Item ${i + 1}`,
              url: e.url || "",
              selected: true,
            }))
          );
          setExtractedStreams([]);
          setRequiresDesktopExtractor(false);
          return true;
        }

        const formats: ExtractedQuality[] = (info.formats || [])
          .filter((f) => Boolean(f.url || f.format_id))
          .slice(0, 12)
          .map((f, idx) => {
            const ext = (f.ext || "mp4").toLowerCase();
            const isAudio = Boolean(f.isAudioOnly || ext === "m4a" || ext === "mp3" || ext === "opus");
            const isHlsStream = Boolean(f.isHls || ext === "ts" || ext === "m3u8");
            return {
              id: f.format_id || `yt-${idx}`,
              label: `${isAudio ? "Audio " : f.height ? `${f.height}p ` : ""}${ext.toUpperCase()}${
                f.filesize ? ` · ${formatBytes(f.filesize)}` : ""
              }`,
              format: ext,
              sizeBytes: f.filesize || 0,
              url: f.url || targetUrl,
              pageUrl: targetUrl,
              formatId: f.format_id || undefined,
              isAudioOnly: isAudio,
              mimeType: isAudio ? "audio/mp4" : isHlsStream ? "application/x-mpegURL" : "video/mp4",
              isHls: isHlsStream,
              hlsAudioUrl: f.hlsAudioUrl || undefined,
            };
          });

        if (formats.length > 0) {
          setExtractedTitle(info.title || targetUrl);
          setExtractedAuthor(null);
          setExtractedStreams(formats);
          setRequiresDesktopExtractor(false);
          applyExtractedQuality(formats[0], info.title || null);
          return true;
        }
      } catch {
        if (isStale()) return false;
        // Fallback to web endpoint
      }
    }

    try {
      const res = await fetch("/api/media-extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl }),
      });
      const data = await res.json();
      if (isStale()) return false;
      if (!res.ok || !data.ok) return false;

      const streams: ExtractedQuality[] = (data.streams || []).map(
        (
          s: {
            url: string;
            format: string;
            quality: string;
            mimeType: string;
            isAudioOnly?: boolean;
            hlsAudioUrl?: string;
          },
          idx: number
        ) => {
          const isHlsStream = s.format === "ts" || s.mimeType?.includes("mpegurl") || s.url.includes(".m3u8");
          return {
            id: `ext-${idx}`,
            label: `${s.quality} · ${s.format.toUpperCase()}`,
            format: s.format || "mp4",
            sizeBytes: 0,
            url: s.url,
            pageUrl: targetUrl,
            mimeType: s.mimeType || "video/mp4",
            isAudioOnly: Boolean(s.isAudioOnly),
            isHls: isHlsStream,
            hlsAudioUrl: s.hlsAudioUrl || undefined,
          };
        }
      );

      setExtractedTitle(data.title || targetUrl);
      setExtractedAuthor(data.author || null);
      setExtractedStreams(streams);
      setRequiresDesktopExtractor(Boolean(data.requiresDesktopExtractor));

      if (streams.length > 0) {
        applyExtractedQuality(streams[0], data.title || null);
      } else if (data.title) {
        setFileName(`${sanitizeFileBase(data.title)}.mp4`);
      }
      return true;
    } catch {
      return false;
    }
  };

  const handleProbeOrExtract = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (isBlockedAdultUrl(trimmed, referer.trim() || undefined)) {
      setProbeMessage(getBlockedAdultErrorMessage(locale));
      return;
    }

    if (isTorrentOrMagnetInput(trimmed)) {
      setTabMode("torrent");
      if (/^magnet:\?/i.test(trimmed)) {
        try {
          const meta = parseMagnetUri(trimmed);
          setParsedTorrent(meta);
          setSelectedTorrentFiles(meta.files.map((f, i) => f.index ?? i + 1));
          if (!torrentNameEditedRef.current) {
            setTorrentName(sanitizeTorrentFolderName(meta.name));
          }
          setMagnetInput(trimmed);
          setTorrentError(null);
          if (meta.files.length === 0 && window.fluxRealm?.fetchTorrentMetadata) {
            void fetchTorrentMetaForUri(trimmed, meta.name);
          }
        } catch (err) {
          setTorrentError(err instanceof Error ? err.message : "Invalid magnet URI");
        }
      } else {
        setMagnetInput(trimmed);
        if (window.fluxRealm?.fetchTorrentMetadata) {
          void fetchTorrentMetaForUri(trimmed);
        }
      }
      return;
    }

    const reqSeq = ++probeSeqRef.current;
    const isStale = () => !isOpenRef.current || reqSeq !== probeSeqRef.current;

    const isNewUrl = trimmed !== lastProbedUrlRef.current;
    if (isNewUrl) {
      fileNameEditedRef.current = false;
    }
    lastProbedUrlRef.current = trimmed;

    setProbing(true);
    setProbeMessage(null);
    setProbedSize(0);
    setAcceptRanges(false);
    setDetectedMime(undefined);
    setIsHls(false);
    setExtractedTitle(null);
    setExtractedAuthor(null);
    setExtractedStreams([]);
    setPlaylistEntries([]);
    setSelectedStreamId(null);
    setRequiresDesktopExtractor(false);

    const isKnownVideoSite =
      /(?:youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|dai\.ly|twitch\.tv|tiktok\.com|facebook\.com\/.*(?:video|reel|watch)|fb\.watch|instagram\.com\/(?:reel|reels|p|tv)\/|(?:x|twitter)\.com\/.*\/status|reddit\.com\/r\/.*\/comments|streamable\.com|rumble\.com|bilibili\.com\/video)/i.test(trimmed);

    if (isKnownVideoSite) {
      const extracted = await runMediaExtraction(trimmed, reqSeq);
      if (isStale()) return;
      setProbing(false);
      if (extracted) {
        setProbeMessage(
          locale === "ar"
            ? "تم تحليل الرابط — اختر العناصر أو الجودة بالأسفل"
            : "Analyzed — select items or quality below"
        );
      } else {
        setProbeMessage(
          locale === "ar"
            ? "تعذر استخراج الجودات من هذا الرابط"
            : "Could not extract video qualities from this URL"
        );
      }
      return;
    }

    const result = await probeRemoteUrl(trimmed, referer.trim() || undefined);
    if (isStale()) return;
    const contentType = (result.contentType || "").toLowerCase();

    if (result.ok && contentType.includes("text/html")) {
      const extracted = await runMediaExtraction(trimmed, reqSeq);
      if (isStale()) return;
      setProbing(false);
      if (extracted) {
        setProbeMessage(
          locale === "ar"
            ? "صفحة ويب: تم فحص الروابط المتاحة بداخلها"
            : "Webpage scanned for downloadable streams"
        );
        return;
      }
    }

    if (result.ok) {
      setProbing(false);
      const fallbackFromUrl = extractReadableUrlFilename(trimmed);
      const detectedName =
        result.fileName || fallbackFromUrl || (!isNewUrl ? fileName : "") || "download.bin";
      const hlsDetected =
        /\.m3u8(?:[?#]|$)/i.test(trimmed) ||
        /\.m3u8$/i.test(detectedName) ||
        contentType.includes("mpegurl");

      if (isNewUrl || !fileNameEditedRef.current || !fileName.trim()) {
        setFileName(detectedName);
      }
      setDetectedMime(result.contentType);
      setIsHls(hlsDetected);
      setProbedSize(result.totalBytes || 0);
      setAcceptRanges(result.acceptRanges);
      setProbeMessage(
        locale === "ar"
          ? `فحص OK (${result.status}) · ${result.totalBytes > 0 ? formatBytes(result.totalBytes) : "حجم تلقائي"} · ${result.acceptRanges ? "يدعم الاستئناف" : "تدفق قياسي"}`
          : `Probe OK (${result.status}) · ${result.totalBytes > 0 ? formatBytes(result.totalBytes) : "Auto size"} · ${result.acceptRanges ? "Resumable" : "Standard"}`
      );
    } else {
      const extracted = await runMediaExtraction(trimmed, reqSeq);
      if (isStale()) return;
      setProbing(false);
      if (extracted) return;

      const derived = extractReadableUrlFilename(trimmed) || "download.bin";
      if (isNewUrl || !fileNameEditedRef.current || !fileName.trim()) {
        setFileName(derived);
      }
      setProbeMessage(
        locale === "ar"
          ? "تعذر الفحص المباشر — يمكنك بدء التنزيل مباشرة"
          : "Direct probe unavailable — ready to start download"
      );
    }
  };

  const applyParsedTorrentMeta = (meta: ParsedTorrentMetadata) => {
    setParsedTorrent(meta);
    setSelectedTorrentFiles(meta.files.map((f, idx) => f.index ?? idx + 1));
    if (!torrentNameEditedRef.current || !torrentName.trim()) {
      setTorrentName(sanitizeTorrentFolderName(meta.name));
    }
  };

  const fetchTorrentMetaForUri = async (uri: string, fallbackName = "torrent_download") => {
    const clean = uri.trim();
    if (!clean || !window.fluxRealm?.fetchTorrentMetadata) return;
    if (isBlockedAdultUrl(clean, referer.trim() || undefined)) {
      setTorrentError(getBlockedAdultErrorMessage(locale));
      return;
    }
    const reqSeq = ++torrentMetaSeqRef.current;
    const isStale = () => !isOpenRef.current || reqSeq !== torrentMetaSeqRef.current;
    setFetchingTorrentMeta(true);
    setTorrentError(null);
    try {
      const res = await window.fluxRealm.fetchTorrentMetadata(clean);
      if (isStale()) return;
      if (!res?.ok || !res.torrentBase64) {
        setTorrentError(
          res?.error ||
            (locale === "ar"
              ? "تعذر جلب قائمة الملفات من الشبكة حالياً"
              : "Could not retrieve torrent file list from peers")
        );
        return;
      }
      const buf = base64ToArrayBuffer(res.torrentBase64);
      const meta = await parseTorrentBuffer(buf, fallbackName);
      if (isStale()) return;
      applyParsedTorrentMeta(meta);
    } catch (err) {
      if (isStale()) return;
      setTorrentError(err instanceof Error ? err.message : "Failed to parse torrent metadata");
    } finally {
      if (reqSeq === torrentMetaSeqRef.current) {
        setFetchingTorrentMeta(false);
      }
    }
  };

  const handleMagnetParse = (val: string) => {
    torrentMetaSeqRef.current += 1;
    setFetchingTorrentMeta(false);
    setMagnetInput(val);
    setTorrentError(null);
    const trimmed = val.trim();
    if (!trimmed) {
      setParsedTorrent(null);
      setSelectedTorrentFiles([]);
      return;
    }
    if (/^magnet:\?/i.test(trimmed)) {
      try {
        const meta = parseMagnetUri(trimmed);
        applyParsedTorrentMeta(meta);
        if (meta.files.length === 0 && window.fluxRealm?.fetchTorrentMetadata) {
          void fetchTorrentMetaForUri(trimmed, meta.name);
        }
      } catch (err) {
        setParsedTorrent(null);
        setSelectedTorrentFiles([]);
        setTorrentError(err instanceof Error ? err.message : "Invalid magnet link");
      }
    } else if (/^https?:\/\/.+\.torrent(\?|$)/i.test(trimmed) && window.fluxRealm?.fetchTorrentMetadata) {
      void fetchTorrentMetaForUri(trimmed);
    }
  };

  const handleFetchTorrentTree = async () => {
    const uri = magnetInput.trim();
    if (!uri) return;
    if (isBlockedAdultUrl(uri, referer.trim() || undefined)) {
      setTorrentError(getBlockedAdultErrorMessage(locale));
      return;
    }
    if (!window.fluxRealm?.fetchTorrentMetadata) {
      setTorrentError(
        locale === "ar"
          ? "جلب شجرة ملفات Magnet متاح في تطبيق سطح المكتب (Windows)"
          : "Fetching magnet file trees requires the desktop app"
      );
      return;
    }
    await fetchTorrentMetaForUri(uri, parsedTorrent?.name || "torrent_download");
  };

  const handleTorrentFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reqSeq = ++torrentMetaSeqRef.current;
    setFetchingTorrentMeta(false);
    setTorrentError(null);
    try {
      const buf = await file.arrayBuffer();
      const meta = await parseTorrentBuffer(buf, file.name);
      if (!isOpenRef.current || reqSeq !== torrentMetaSeqRef.current) return;
      applyParsedTorrentMeta(meta);
      setMagnetInput(meta.sourceUri);
    } catch (err) {
      if (!isOpenRef.current || reqSeq !== torrentMetaSeqRef.current) return;
      setParsedTorrent(null);
      setSelectedTorrentFiles([]);
      setTorrentError(err instanceof Error ? err.message : "Failed to parse .torrent file");
    }
    e.target.value = "";
  };

  const handleBatchTxtImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setBatchText((prev) => (prev.trim() ? `${prev.trim()}\n${text}` : text));
    e.target.value = "";
  };

  const batchUrls = batchText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:https?:\/\/|magnet:\?xt=urn:btih:)/i.test(line));

  const submitSingleOrPlaylist = (overrideStream?: ExtractedQuality) => {
    if (playlistEntries.length > 0 && !overrideStream) {
      const chosen = playlistEntries.filter((e) => e.selected && e.url);
      if (chosen.length === 0) return;
      const blockedItem = chosen.find((entry) =>
        isBlockedAdultUrl(entry.url, referer.trim() || url.trim() || undefined)
      );
      if (blockedItem) {
        setProbeMessage(getBlockedAdultErrorMessage(locale));
        return;
      }
      const items: CreateTaskParams[] = chosen.map((entry) => ({
        url: entry.url,
        fileName: `${sanitizeFileBase(entry.title)}.mp4`,
        connections: Math.max(1, Math.min(32, connections)),
        bandwidthLimitKbps: Math.max(0, bandwidth),
        totalBytes: 0,
        referer: referer.trim() || undefined,
        mimeType: "video/mp4",
        isHls: false,
        convertToMp4: true,
        mode: "real",
      }));
      if (onCreateBatch) onCreateBatch(items);
      else items.forEach(onCreateTask);
      resetForm();
      onClose();
      return;
    }

    const activeChosenStream =
      overrideStream || extractedStreams.find((s) => s.id === selectedStreamId);
    const useDirectHls =
      !isProtectedPlatform(activeChosenStream?.pageUrl || activeChosenStream?.url || url) &&
      Boolean(activeChosenStream?.isHls && /\.m3u8(?:[?#]|$)/i.test(activeChosenStream?.url || ""));
    const activeUrl = (
      (useDirectHls
        ? activeChosenStream?.url
        : activeChosenStream?.pageUrl || overrideStream?.url || url) || ""
    ).trim();
    if (!activeUrl) return;
    const effectiveRef =
      referer.trim() ||
      (useDirectHls ? activeChosenStream?.pageUrl : undefined) ||
      undefined;
    if (isBlockedAdultUrl(activeUrl, effectiveRef)) {
      setProbeMessage(getBlockedAdultErrorMessage(locale));
      return;
    }

    let derivedName =
      fileName.trim() || activeUrl.split("/").pop()?.split("?")[0] || "download_file.bin";
    if (overrideStream) {
      const ext =
        overrideStream.isAudioOnly ||
        overrideStream.mimeType.startsWith("audio/") ||
        overrideStream.format === "m4a"
          ? "m4a"
          : overrideStream.isHls
          ? convertToMp4
            ? "mp4"
            : "ts"
          : overrideStream.format || "mp4";
      const base = sanitizeFileBase(extractedTitle || derivedName);
      derivedName = `${base.replace(/\.(mp4|webm|ts|m4a|mp3|m3u8)$/i, "")}.${ext}`;
    }

    const hlsDetected =
      overrideStream?.isHls ||
      isHls ||
      /\.m3u8(?:[?#]|$)/i.test(activeUrl) ||
      /\.m3u8$/i.test(derivedName);

    const size =
      overrideStream?.sizeBytes && overrideStream.sizeBytes > 0
        ? overrideStream.sizeBytes
        : probedSize > 0
        ? probedSize
        : 0;

    onCreateTask({
      url: activeUrl,
      fileName: derivedName,
      connections: Math.max(1, Math.min(32, connections)),
      bandwidthLimitKbps: Math.max(0, bandwidth),
      totalBytes: size,
      referer:
        referer.trim() ||
        (useDirectHls ? activeChosenStream?.pageUrl : undefined) ||
        undefined,
      mimeType: overrideStream?.mimeType || detectedMime,
      isHls: hlsDetected,
      hlsAudioUrl: activeChosenStream?.hlsAudioUrl,
      convertToMp4: hlsDetected && convertToMp4,
      mode: "real",
      acceptRanges,
      formatId: useDirectHls ? undefined : activeChosenStream?.formatId,
      isAudioOnly: activeChosenStream?.isAudioOnly,
    });
    lastSubmittedClipboardRef.current = activeUrl;
    lastAutoFilledClipboardRef.current = "";
    resetForm();
    onClose();
  };

  const submitBatch = () => {
    if (batchUrls.length === 0) return;
    const allowedBatchUrls = batchUrls.filter((lineUrl) => !isBlockedAdultUrl(lineUrl));
    if (allowedBatchUrls.length === 0) {
      setProbeMessage(getBlockedAdultErrorMessage(locale));
      return;
    }
    const items: CreateTaskParams[] = allowedBatchUrls.map((lineUrl) => {
      if (/^magnet:\?/i.test(lineUrl)) {
        try {
          const meta = parseMagnetUri(lineUrl);
          return {
            url: meta.sourceUri,
            fileName: meta.name,
            connections: Math.max(1, Math.min(32, connections)),
            bandwidthLimitKbps: Math.max(0, bandwidth),
            totalBytes: meta.totalSize || 0,
            isHls: false,
            convertToMp4: false,
            mode: "real",
            isTorrent: true,
            torrentInfoHash: meta.infoHash,
            torrentTrackersJson: JSON.stringify(meta.trackers),
            torrentFilesJson: JSON.stringify(meta.files),
          };
        } catch {
          // fallback below
        }
      }
      const derived = lineUrl.split("/").pop()?.split("?")[0] || `batch_${Date.now()}.bin`;
      return {
        url: lineUrl,
        fileName: derived,
        connections: Math.max(1, Math.min(32, connections)),
        bandwidthLimitKbps: Math.max(0, bandwidth),
        totalBytes: 0,
        isHls: /\.m3u8(?:[?#]|$)/i.test(lineUrl),
        convertToMp4: false,
        mode: "real",
      };
    });
    if (onCreateBatch) onCreateBatch(items);
    else items.forEach(onCreateTask);
    resetForm();
    onClose();
  };

  const submitTorrent = () => {
    if (!parsedTorrent) return;
    if (parsedTorrent.files.length > 0 && selectedTorrentFiles.length === 0) return;
    if (isBlockedAdultUrl(parsedTorrent.sourceUri, referer.trim() || undefined)) {
      setTorrentError(getBlockedAdultErrorMessage(locale));
      return;
    }
    const finalTorrentName = sanitizeTorrentFolderName(torrentName || parsedTorrent.name);
    const allCount = parsedTorrent.files.length;
    const isPartialSelection =
      allCount > 0 && selectedTorrentFiles.length > 0 && selectedTorrentFiles.length < allCount;
    const selectedSize =
      allCount > 0
        ? parsedTorrent.files
            .filter((f, idx) => selectedTorrentFiles.includes(f.index ?? idx + 1))
            .reduce((acc, f) => acc + f.length, 0)
        : parsedTorrent.totalSize;

    onCreateTask({
      url: parsedTorrent.sourceUri,
      fileName: finalTorrentName,
      connections: Math.max(1, Math.min(32, connections)),
      bandwidthLimitKbps: Math.max(0, bandwidth),
      totalBytes: selectedSize > 0 ? selectedSize : parsedTorrent.totalSize > 0 ? parsedTorrent.totalSize : 0,
      isHls: false,
      convertToMp4: false,
      mode: "real",
      isTorrent: true,
      torrentInfoHash: parsedTorrent.infoHash,
      torrentTrackersJson: JSON.stringify(parsedTorrent.trackers),
      torrentFilesJson: JSON.stringify(parsedTorrent.files),
      torrentSelectedFilesJson: isPartialSelection
        ? JSON.stringify(selectedTorrentFiles)
        : undefined,
      torrentBase64: parsedTorrent.torrentBase64,
    });
    lastSubmittedClipboardRef.current = parsedTorrent.sourceUri;
    lastAutoFilledClipboardRef.current = "";
    resetForm();
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (tabMode === "batch") submitBatch();
    else if (tabMode === "torrent") submitTorrent();
    else submitSingleOrPlaylist();
  };

  const filteredExtractedStreams = useMemo(() => {
    const seen = new Set<string>();
    const deduped = extractedStreams.filter((st) => {
      const key = `${st.formatId || ""}|${st.label}|${st.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (streamFilter === "all") return deduped;
    return deduped.filter((st) => {
      const isAudio = Boolean(st.isAudioOnly || st.mimeType.startsWith("audio/") || st.format === "m4a");
      return streamFilter === "audio" ? isAudio : !isAudio;
    });
  }, [extractedStreams, streamFilter]);

  const selectedTorrentBytes = useMemo(() => {
    if (!parsedTorrent) return 0;
    if (parsedTorrent.files.length === 0) return parsedTorrent.totalSize;
    return parsedTorrent.files
      .filter((f, idx) => selectedTorrentFiles.includes(f.index ?? idx + 1))
      .reduce((sum, f) => sum + f.length, 0);
  }, [parsedTorrent, selectedTorrentFiles]);

  const allPlaylistSelected =
    playlistEntries.length > 0 && playlistEntries.every((entry) => entry.selected);

  const previewName = fileName.trim() || url.trim().split("/").pop()?.split("?")[0] || "file.bin";
  const previewCategory = isTorrentOrMagnetInput(url.trim())
    ? "Torrent"
    : classifyFileCategory(previewName, detectedMime);
  const previewSavePath = buildTaskSavePath(
    settings.downloadDir,
    previewCategory,
    previewCategory === "Torrent" ? sanitizeTorrentFolderName(previewName) : previewName,
    settings.organizeByCategory ?? true
  );

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1.5px] p-4"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t.addUrl}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden max-h-[92vh] flex flex-col"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-[var(--fl-accent-soft)] border border-[var(--fl-accent)]/25 flex items-center justify-center">
                  <Download className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                </div>
                <h2 className="text-sm font-semibold">{t.addUrl}</h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={t.close}
                className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Mode Switcher: Single / Batch / Torrent */}
            <div className="px-5 pt-4">
              <div className="inline-flex p-1 rounded-xl fl-recessed border border-[var(--fl-stroke)]">
                {(
                  [
                    ["single", Link2, locale === "ar" ? "رابط فردي" : "Single URL"],
                    ["batch", ListChecks, locale === "ar" ? "دفعة (.txt)" : "Batch (.txt)"],
                    ["torrent", Magnet, locale === "ar" ? "تورنت / Magnet" : "Torrent"],
                  ] as const
                ).map(([key, Icon, label]) => {
                  const active = tabMode === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTabMode(key)}
                      className={`fl-focus relative inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                        active ? "text-[var(--fl-text)] font-semibold" : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="addurl-tab-pill"
                          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                          className="absolute inset-0 rounded-lg bg-[var(--fl-bg)] border border-[var(--fl-stroke)] shadow-xs"
                        />
                      )}
                      <Icon className={`relative w-3.5 h-3.5 ${active ? "text-[var(--fl-accent)]" : ""}`} />
                      <span className="relative">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              {tabMode === "single" && (
                <>
                  <div>
                    <div className="flex items-center gap-1.5 mb-2">
                      <label className="text-xs font-medium text-[var(--fl-text)]">
                        {locale === "ar" ? "الرابط" : "URL"}
                      </label>
                      <InfoHint
                        text={
                          locale === "ar"
                            ? "أدخل رابط ملف مباشر أو صفحة فيديو أو قائمة تشغيل يوتيوب."
                            : "Enter a direct file URL, video page, or YouTube playlist URL."
                        }
                        side="bottom"
                        align="start"
                      />
                    </div>
                    <div className="flex gap-2">
                      <input
                        autoFocus
                        type="text"
                        required={playlistEntries.length === 0}
                        value={url}
                        onChange={(e) => handleUrlInputChange(e.target.value)}
                        placeholder="https://example.com/file.zip or https://youtube.com/..."
                        className="fl-focus flex-1 h-9 px-3 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none transition-colors"
                      />
                      <button
                        type="button"
                        onClick={handleProbeOrExtract}
                        disabled={probing || !url.trim()}
                        className="fl-focus inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition whitespace-nowrap"
                      >
                        {probing ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)]" /> : <Search className="w-3.5 h-3.5 text-[var(--fl-accent)]" />}
                        <span>{locale === "ar" ? "فحص / استخراج" : "Probe / Extract"}</span>
                      </button>
                    </div>
                    {probeMessage && (
                      <p className="mt-1.5 text-[11px] font-medium text-[var(--fl-accent)]">{probeMessage}</p>
                    )}
                  </div>

                  {/* Non-blocking Loading Skeleton while probing */}
                  {probing && (
                    <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed p-3.5 space-y-2.5 animate-pulse">
                      <div className="flex items-center justify-between gap-3">
                        <div className="h-3 w-40 rounded bg-[var(--fl-stroke-strong)]" />
                        <div className="h-3 w-16 rounded bg-[var(--fl-stroke)]" />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="h-8 rounded-lg bg-[var(--fl-stroke)]" />
                        <div className="h-8 rounded-lg bg-[var(--fl-stroke)]" />
                      </div>
                    </div>
                  )}

                  {/* Playlist Items Selection */}
                  {playlistEntries.length > 0 && (
                    <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold truncate" dir="auto">{extractedTitle}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-mono-tabular text-[var(--fl-sub)]">
                            {playlistEntries.filter((p) => p.selected).length}/{playlistEntries.length}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPlaylistEntries((prev) =>
                                prev.map((item) => ({ ...item, selected: !allPlaylistSelected }))
                              )
                            }
                            className="fl-focus h-7 px-2.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium text-[var(--fl-text)] cursor-pointer transition"
                          >
                            {allPlaylistSelected
                              ? locale === "ar"
                                ? "إلغاء الكل"
                                : "Clear"
                              : locale === "ar"
                              ? "تحديد الكل"
                              : "Select All"}
                          </button>
                        </div>
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {playlistEntries.map((entry, idx) => (
                          <label
                            key={entry.id + idx}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--fl-card-hover)] text-xs cursor-pointer transition-colors"
                          >
                            <input
                              type="checkbox"
                              checked={entry.selected}
                              onChange={() =>
                                setPlaylistEntries((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item))
                                )
                              }
                              className="rounded accent-[#6366F1] shrink-0"
                            />
                            <span className="truncate flex-1" dir="auto">{entry.title}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Extracted Video Qualities */}
                  {(extractedTitle || extractedStreams.length > 0 || requiresDesktopExtractor) &&
                    playlistEntries.length === 0 && (
                      <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <Sparkles className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                            <span className="font-semibold text-[var(--fl-text)] truncate" dir="auto">
                              {extractedTitle}
                            </span>
                          </div>
                          {extractedAuthor && (
                            <span className="text-[11px] text-[var(--fl-sub)] shrink-0 truncate max-w-[140px]">
                              {extractedAuthor}
                            </span>
                          )}
                        </div>

                        {extractedStreams.length > 0 && (
                          <>
                            <div className="flex items-center gap-1">
                              {(
                                [
                                  ["all", locale === "ar" ? "الكل" : "All"],
                                  ["video", locale === "ar" ? "فيديو" : "Video"],
                                  ["audio", locale === "ar" ? "صوت" : "Audio"],
                                ] as const
                              ).map(([tier, label]) => {
                                const active = streamFilter === tier;
                                return (
                                  <button
                                    key={tier}
                                    type="button"
                                    onClick={() => setStreamFilter(tier)}
                                    className={`fl-focus h-7 px-2.5 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                                      active
                                        ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] border border-[var(--fl-accent)]/30"
                                        : "text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] border border-transparent"
                                    }`}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto">
                              {filteredExtractedStreams.map((st) => {
                                const selected = selectedStreamId === st.id;
                                const isAudio = Boolean(
                                  st.isAudioOnly || st.mimeType.startsWith("audio/") || st.format === "m4a"
                                );
                                return (
                                  <div
                                    key={st.id}
                                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-xs transition ${
                                      selected
                                        ? "border-[var(--fl-accent)] bg-[var(--fl-accent-soft)] text-[var(--fl-text)]"
                                        : "border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)]"
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => applyExtractedQuality(st, extractedTitle)}
                                      className="flex items-center gap-2 min-w-0 flex-1 text-start cursor-pointer"
                                    >
                                      {isAudio ? (
                                        <Music className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                                      ) : (
                                        <Film className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                                      )}
                                      <span className="truncate font-medium font-mono-tabular">{st.label}</span>
                                      {selected && <Check className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />}
                                    </button>
                                    <button
                                      type="button"
                                      title={locale === "ar" ? "تنزيل هذه الجودة فوراً" : "Download this quality"}
                                      onClick={() => submitSingleOrPlaylist(st)}
                                      className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg fl-brand-primary shrink-0 cursor-pointer transition"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </>
                        )}

                        {requiresDesktopExtractor && extractedStreams.length === 0 && (
                          <div className="p-2.5 rounded-lg border border-[#F59E0B]/25 bg-[#F59E0B]/10 text-[11px] text-[#F59E0B] leading-relaxed">
                            {locale === "ar"
                              ? "في تطبيق سطح المكتب Tauri (مع yt-dlp + FFmpeg) يتم استخراج كل الجودات وقوائم التشغيل تلقائياً."
                              : "In the Tauri desktop app (yt-dlp + FFmpeg), all video qualities and playlists extract directly."}
                          </div>
                        )}
                      </div>
                    )}

                  <div>
                    <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                      {locale === "ar" ? "اسم الملف" : "File Name"}
                    </label>
                    <input
                      type="text"
                      value={fileName}
                      onChange={(e) => {
                        const val = e.target.value;
                        fileNameEditedRef.current = Boolean(val.trim());
                        setFileName(val);
                      }}
                      placeholder="auto-detected.zip"
                      className="fl-focus w-full h-9 px-3 text-xs rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none transition-colors"
                    />
                  </div>
                </>
              )}

              {tabMode === "batch" && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <label className="text-xs font-medium text-[var(--fl-text)]">
                        {locale === "ar" ? "قائمة الروابط" : "Links List"}
                      </label>
                      <InfoHint
                        text={
                          locale === "ar"
                            ? "ضع كل رابط في سطر مستقل أو استورد ملف .txt وسيتم وضعها في الطابور تلقائياً."
                            : "Paste one URL per line or import a .txt file to queue them automatically."
                        }
                        side="bottom"
                        align="start"
                      />
                    </div>

                    <div>
                      <input
                        ref={batchFileInputRef}
                        type="file"
                        accept=".txt,text/plain"
                        onChange={handleBatchTxtImport}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => batchFileInputRef.current?.click()}
                        className="fl-focus inline-flex items-center gap-1.5 h-8 px-3 text-[11px] font-medium rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition"
                      >
                        <FileText className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                        <span>{locale === "ar" ? "استيراد .txt" : "Import .txt"}</span>
                      </button>
                    </div>
                  </div>

                  <textarea
                    rows={5}
                    value={batchText}
                    onChange={(e) => setBatchText(e.target.value)}
                    placeholder={"https://example.com/file1.zip\nhttps://example.com/file2.iso"}
                    dir="ltr"
                    className="fl-focus w-full px-3 py-2 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] outline-none resize-y"
                  />

                  <div className="text-[11px] font-mono-tabular text-[var(--fl-sub)]">
                    {locale === "ar"
                      ? `عدد الروابط الصالحة: ${batchUrls.length}`
                      : `Valid URLs detected: ${batchUrls.length}`}
                  </div>
                </div>
              )}

              {tabMode === "torrent" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <label className="text-xs font-medium text-[var(--fl-text)]">
                        {locale === "ar" ? "رابط Magnet أو ملف .torrent" : "Magnet Link or .torrent File"}
                      </label>
                      <InfoHint
                        text={
                          locale === "ar"
                            ? "يدعم قراءة ملفات .torrent وروابط magnet مع استخراج الملفات وInfoHash تلقائياً."
                            : "Parses .torrent files and magnet links with infoHash and file tree preview."
                        }
                        side="bottom"
                        align="start"
                      />
                    </div>
                    <div>
                      <input
                        ref={torrentFileInputRef}
                        type="file"
                        accept=".torrent,application/x-bittorrent"
                        onChange={handleTorrentFilePick}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => torrentFileInputRef.current?.click()}
                        className="fl-focus inline-flex items-center gap-1.5 h-8 px-3 text-[11px] font-medium rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition"
                      >
                        <Upload className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                        <span>{locale === "ar" ? "اختيار .torrent" : "Browse .torrent"}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={magnetInput}
                      onChange={(e) => handleMagnetParse(e.target.value)}
                      placeholder="magnet:?xt=urn:btih:... or https://.../file.torrent"
                      dir="ltr"
                      className="fl-focus flex-1 h-9 px-3 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleFetchTorrentTree}
                      disabled={fetchingTorrentMeta || !magnetInput.trim()}
                      className="fl-focus inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] disabled:opacity-50 cursor-pointer whitespace-nowrap transition"
                    >
                      {fetchingTorrentMeta ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)]" />
                      ) : (
                        <Folder className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                      )}
                      <span>
                        {fetchingTorrentMeta
                          ? locale === "ar"
                            ? "جارٍ الجلب..."
                            : "Loading..."
                          : locale === "ar"
                          ? "تصفح الملفات"
                          : "Browse Files"}
                      </span>
                    </button>
                  </div>

                  {torrentError && <p className="text-[11px] text-[#F43F5E] font-medium">{torrentError}</p>}

                  {parsedTorrent && (
                    <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed p-3.5 space-y-2.5 text-xs">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <label className="text-[11px] font-medium text-[var(--fl-sub)]">
                            {locale === "ar"
                              ? "اسم التورنت (مجلد الحفظ)"
                              : "Torrent Name (Save Folder)"}
                          </label>
                          <span className="text-[11px] font-mono-tabular text-[var(--fl-sub)] shrink-0">
                            {parsedTorrent.files.length > 0 && selectedTorrentBytes > 0
                              ? `${formatBytes(selectedTorrentBytes)} / ${formatBytes(parsedTorrent.totalSize)}`
                              : parsedTorrent.totalSize > 0
                              ? formatBytes(parsedTorrent.totalSize)
                              : "Magnet"}
                          </span>
                        </div>
                        <input
                          type="text"
                          value={torrentName}
                          onChange={(e) => {
                            torrentNameEditedRef.current = true;
                            setTorrentName(e.target.value);
                          }}
                          placeholder={parsedTorrent.name}
                          dir="auto"
                          className="fl-focus w-full h-8 px-2.5 text-xs font-semibold rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                        />
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[var(--fl-sub)]">
                        <Folder className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                        <span className="font-mono-tabular truncate text-[var(--fl-text)]" dir="ltr">
                          {buildTaskSavePath(
                            settings.downloadDir,
                            "Torrent",
                            sanitizeTorrentFolderName(torrentName || parsedTorrent.name),
                            settings.organizeByCategory ?? true
                          )}
                        </span>
                      </div>
                      <div className="text-[10.5px] font-mono-tabular text-[var(--fl-sub)] truncate" dir="ltr">
                        InfoHash: {parsedTorrent.infoHash} · {parsedTorrent.trackers.length} tracker(s)
                      </div>
                      {parsedTorrent.files.length > 0 ? (
                        <TorrentFileTreePicker
                          locale={locale}
                          files={parsedTorrent.files}
                          selectedIndexes={selectedTorrentFiles}
                          onChangeSelected={setSelectedTorrentFiles}
                        />
                      ) : (
                        <div className="px-3 py-2 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] text-[11px] text-[var(--fl-sub)]">
                          {locale === "ar"
                            ? "اضغط «تصفح الملفات» لجلب قائمة الملفات والمجلدات واختيار المطلوب قبل التنزيل."
                            : "Click “Browse Files” to fetch the folder tree and pick specific files before downloading."}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {settings.multiWanEnabled && parseEnabledInterfaceIps(settings).length > 0 && tabMode !== "torrent" && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--fl-accent-soft)] border border-[var(--fl-accent)]/25 text-[11px] text-[var(--fl-text)]">
                  <Network className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                  <span>
                    {locale === "ar"
                      ? `دمج ${parseEnabledInterfaceIps(settings).length} شبكات نشط`
                      : `${parseEnabledInterfaceIps(settings).length} network(s) bonded`}
                  </span>
                </div>
              )}

              {tabMode === "single" && url.trim() && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl fl-recessed border border-[var(--fl-stroke)] text-[11px] text-[var(--fl-sub)]">
                  <Folder className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                  <span className="shrink-0">{CATEGORY_LABELS[previewCategory][locale]}:</span>
                  <span className="font-mono-tabular truncate text-[var(--fl-text)]" dir="ltr">
                    {previewSavePath}
                  </span>
                </div>
              )}

              {/* Progressive Disclosure: Advanced Transfer Options */}
              <div className="rounded-xl border border-[var(--fl-stroke)] fl-recessed overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="fl-focus w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                    <span>{locale === "ar" ? "خيارات النقل المتقدمة" : "Advanced Transfer Options"}</span>
                  </span>
                  <span className="inline-flex items-center gap-2 text-[11px] font-mono-tabular text-[var(--fl-sub)]">
                    <span>
                      {connections} {locale === "ar" ? "اتصال" : "conn"} ·{" "}
                      {bandwidth > 0 ? `${bandwidth} KB/s` : locale === "ar" ? "غير محدود" : "Unlimited"}
                      {tabMode === "single" && isHls ? " · HLS" : ""}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`}
                    />
                  </span>
                </button>

                {advancedOpen && (
                  <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--fl-stroke)] space-y-3.5">
                    {tabMode === "single" && (
                      <div>
                        <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                          {locale === "ar" ? "المرجع (Referer — اختياري)" : "Referer (Optional)"}
                        </label>
                        <input
                          type="text"
                          value={referer}
                          onChange={(e) => setReferer(e.target.value)}
                          placeholder="https://origin-site.com"
                          className="fl-focus w-full h-9 px-3 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                          {t.maxConnections}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={connections}
                          onChange={(e) => setConnections(Number(e.target.value))}
                          className="fl-focus w-full h-9 px-3 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                          {t.limitBandwidth} ({t.unlimitedHint})
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={bandwidth}
                          onChange={(e) => setBandwidth(Number(e.target.value))}
                          className="fl-focus w-full h-9 px-3 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                        />
                      </div>
                    </div>

                    {tabMode === "single" && (
                      <div className="flex flex-wrap items-center gap-5 pt-0.5 text-xs text-[var(--fl-sub)]">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isHls}
                            onChange={(e) => setIsHls(e.target.checked)}
                            className="rounded accent-[#6366F1]"
                          />
                          <span>{locale === "ar" ? "وضع دمج مقاطع HLS (.ts)" : "HLS .ts Segment Merge"}</span>
                        </label>

                        {isHls && (
                          <label className="inline-flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={convertToMp4}
                              onChange={(e) => setConvertToMp4(e.target.checked)}
                              className="rounded accent-[#6366F1]"
                            />
                            <span>{locale === "ar" ? "تحويل تلقائي إلى .mp4 عبر FFmpeg" : "Convert .ts → .mp4"}</span>
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="fl-focus h-9 px-4 text-xs font-medium rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={
                    (tabMode === "batch" && batchUrls.length === 0) ||
                    (tabMode === "torrent" &&
                      (!parsedTorrent ||
                        (parsedTorrent.files.length > 0 && selectedTorrentFiles.length === 0)))
                  }
                  className="fl-focus h-9 px-4 text-xs font-semibold rounded-xl fl-brand-primary disabled:opacity-50 cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {tabMode === "batch"
                    ? locale === "ar"
                      ? `إضافة (${batchUrls.length}) للطابور`
                      : `Queue (${batchUrls.length})`
                    : tabMode === "torrent"
                    ? locale === "ar"
                      ? "بدء التورنت"
                      : "Start Torrent"
                    : playlistEntries.length > 0
                    ? locale === "ar"
                      ? `إضافة المحدد (${playlistEntries.filter((p) => p.selected).length})`
                      : `Queue Selected (${playlistEntries.filter((p) => p.selected).length})`
                    : locale === "ar"
                    ? "بدء التنزيل"
                    : "Start Download"}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
