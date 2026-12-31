import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Chrome,
  Compass,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Gauge,
  Globe,
  Languages,
  Lock,
  Magnet,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldBan,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { UI_COPY } from "../i18n/translations";
import {
  AppSettings,
  AuthMethod,
  DetectedBrowserInfo,
  ExclusionRule,
  Locale,
  PostDownloadAction,
  ProxyType,
} from "../types/app";
import { APP_VERSION } from "../utils/updater";
import { BrandMark } from "./fluent/BrandMark";
import { InfoHint } from "./InfoHint";

type SettingsTab = "general" | "proxy" | "language" | "websocket" | "exclusions";

interface SettingsModalProps {
  locale: Locale;
  isOpen: boolean;
  settings: AppSettings;
  onClose: () => void;
  onApplySettings: (updated: AppSettings) => void;
  onExportBackup: () => void;
  onResetDatabase: () => void;
  onCheckUpdates?: () => void;
  hasUpdateAvailable?: boolean;
  wsConnected?: boolean;
  extensionConnected?: boolean;
  localPort10007Active?: boolean;
  bridgePort?: number;
  interceptionPaused?: boolean;
  onToggleInterceptionPaused?: () => void;
  exclusions?: ExclusionRule[];
  onSaveExclusions?: (nextRules: ExclusionRule[]) => Promise<void> | void;
}

interface SettingsSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}

const SettingsSwitch: React.FC<SettingsSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}) => (
  <button
    type="button"
    role="switch"
    dir="ltr"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`fl-focus relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full p-[3px] transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
      checked
        ? "bg-[#6366f1] dark:bg-[#6366F1]"
        : "bg-[#cbd5e1] dark:bg-[#27272A]"
    }`}
  >
    <motion.span
      initial={false}
      animate={{ x: checked ? 18 : 0 }}
      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
      className="block h-4 w-4 rounded-full bg-white shadow-sm"
    />
  </button>
);

interface SectionCardProps {
  icon: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}

const SectionCard: React.FC<SectionCardProps> = ({
  icon,
  title,
  description,
  action,
  children,
}) => (
  <section className="rounded-xl border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] overflow-hidden min-w-0">
    <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-[#e2e8f0]/80 dark:border-[#27272A] bg-[#f8fafc]/70 dark:bg-[#1F1F23] min-w-0">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span className="w-7 h-7 rounded-lg bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#6366f1] dark:text-[#6366F1] flex items-center justify-center shrink-0">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-[#0f172a] dark:text-[#F4F4F5] truncate">
            {title}
          </h3>
          {description && (
            <p className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] truncate">
              {description}
            </p>
          )}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
    <div className="divide-y divide-[#e2e8f0]/75 dark:divide-[#27272A] min-w-0">
      {children}
    </div>
  </section>
);

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  icon?: React.ReactNode;
}

interface SettingsSelectOption<T extends string> {
  value: T;
  label: string;
}

interface SettingsSelectProps<T extends string> {
  value: T;
  options: ReadonlyArray<SettingsSelectOption<T>>;
  onChange: (next: T) => void;
  ariaLabel: string;
  isAr: boolean;
  className?: string;
  compactMenu?: boolean;
}

function SettingsSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  isAr,
  className = "",
  compactMenu = false,
}: SettingsSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuRect, setMenuRect] = useState<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    minWidth: number;
  } | null>(null);

  const selectedOption = options.find((opt) => opt.value === value) ?? options[0];

  const syncPosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const estimatedH = Math.min(240, options.length * 36 + 10);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < estimatedH && rect.top > estimatedH;
    const minW = Math.max(rect.width, 168);

    if (isAr) {
      const rightOffset = Math.max(8, window.innerWidth - rect.right);
      setMenuRect({
        top: openAbove ? undefined : rect.bottom + 6,
        bottom: openAbove ? window.innerHeight - rect.top + 6 : undefined,
        right: Math.min(rightOffset, Math.max(8, window.innerWidth - minW - 8)),
        minWidth: minW,
      });
    } else {
      const leftOffset = Math.max(8, rect.left);
      setMenuRect({
        top: openAbove ? undefined : rect.bottom + 6,
        bottom: openAbove ? window.innerHeight - rect.top + 6 : undefined,
        left: Math.min(leftOffset, Math.max(8, window.innerWidth - minW - 8)),
        minWidth: minW,
      });
    }
  }, [isAr, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    syncPosition();
  }, [open, syncPosition]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleReposition = () => syncPosition();
    document.addEventListener("mousedown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [open, syncPosition]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const idx = options.findIndex((o) => o.value === value);
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const nextIdx = (idx + delta + options.length) % options.length;
      onChange(options[nextIdx].value);
    }
  };

  return (
    <div className={`relative min-w-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        className={`fl-focus w-full min-w-0 px-3 py-2 text-xs rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#f1f5f9] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] flex items-center justify-between gap-2 text-start cursor-pointer transition-colors outline-none ${
          open ? "[outline:2px_solid_var(--fl-accent)] outline-offset-[2px]" : ""
        }`}
      >
        <span className="truncate">{selectedOption?.label ?? ""}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#64748b] dark:text-[#A1A1AA] shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && menuRect && (
              <motion.div
                ref={menuRef}
                role="listbox"
                aria-label={ariaLabel}
                dir={isAr ? "rtl" : "ltr"}
                initial={{ opacity: 0, y: -4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "fixed",
                  top: menuRect.top,
                  bottom: menuRect.bottom,
                  left: menuRect.left,
                  right: menuRect.right,
                  minWidth: menuRect.minWidth,
                  maxWidth: "calc(100vw - 16px)",
                  zIndex: 80,
                }}
                className={`rounded-xl border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] shadow-xl ${compactMenu ? "py-0" : "py-1"} text-xs overflow-hidden`}
              >
                {options.map((opt) => {
                  const active = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={`w-full px-3 py-2 flex items-center justify-between gap-2.5 text-start cursor-pointer transition-colors ${
                        active
                          ? "bg-[#eef2ff] dark:bg-[#6366F1]/16 text-[#4f46e5] dark:text-[#A5B4FC] font-semibold"
                          : "text-[#0f172a] dark:text-[#F4F4F5] hover:bg-[#f1f5f9] dark:hover:bg-[#27272A]/70"
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}

const ToggleRow: React.FC<ToggleRowProps> = ({
  title,
  description,
  checked,
  onChange,
  icon,
}) => (
  <div className="flex items-center justify-between gap-4 px-4 py-3 min-w-0">
    <div className="flex items-start gap-2.5 min-w-0 flex-1">
      {icon && (
        <span className="mt-0.5 text-[#64748b] dark:text-[#A1A1AA] shrink-0">
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] leading-snug">
          {title}
        </div>
        <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] leading-snug mt-0.5">
          {description}
        </div>
      </div>
    </div>
    <SettingsSwitch checked={checked} onChange={onChange} ariaLabel={title} />
  </div>
);

function normalizeSettingsSnapshot(
  s: AppSettings,
  overrideMaxConn?: number,
  overrideMaxConc?: number
): AppSettings {
  const maxConnections = Math.max(
    1,
    Math.min(32, overrideMaxConn ?? s.maxConnections ?? 16)
  );
  const maxConcurrentDownloads = Math.max(
    1,
    Math.min(10, overrideMaxConc ?? s.maxConcurrentDownloads ?? 2)
  );
  const normalized: AppSettings = {
    _id: "default",
    maxConnections,
    downloadDir: s.downloadDir ?? "",
    tempDir: s.tempDir ?? "",
    globalBandwidthLimitKbps: Math.max(0, Number(s.globalBandwidthLimitKbps) || 0),
    theme: s.theme,
    language: s.language,
    uiVariant: s.uiVariant ?? "precision",
    proxyEnabled: Boolean(s.proxyEnabled),
    proxyType: s.proxyType,
    proxyHost: s.proxyHost ?? "",
    proxyPort: Number(s.proxyPort) || 8080,
    proxyAuthEnabled: Boolean(s.proxyAuthEnabled),
    proxyAuthMethod: s.proxyAuthMethod,
    proxyUsername: s.proxyUsername ?? "",
    proxyPassword: s.proxyPassword ?? "",
    systemProxyPac: Boolean(s.systemProxyPac),
    pacUrl: s.pacUrl ?? "",
    autoConvertMp4: Boolean(s.autoConvertMp4),
    organizeByCategory: s.organizeByCategory ?? true,
    developerMode: false,
    multiWanEnabled: Boolean(s.multiWanEnabled),
    enabledInterfaceIpsJson: s.enabledInterfaceIpsJson ?? "[]",
    interfaceBandwidthLimitsJson: s.interfaceBandwidthLimitsJson ?? "{}",
    maxConcurrentDownloads,
    schedulerEnabled: s.schedulerEnabled ?? true,
    clipboardMonitorEnabled: s.clipboardMonitorEnabled ?? true,
    postDownloadAction: s.postDownloadAction ?? "none",
    showStartPopup: s.showStartPopup ?? true,
    showProgressPopup: s.showProgressPopup ?? true,
    showCompletePopup: s.showCompletePopup ?? true,
    launchAtStartup: s.launchAtStartup ?? true,
    taskViewMode: s.taskViewMode ?? "list",
    autoCaptureTorrentLinks: s.autoCaptureTorrentLinks ?? true,
    torrentSequentialDefault: s.torrentSequentialDefault ?? true,
    videoButtonStyle: s.videoButtonStyle === "tab" ? "tab" : "watermark",
    watermarkCorner: s.watermarkCorner === "right" ? "right" : "left",
    videoTabTheme:
      s.videoTabTheme === "light" || s.videoTabTheme === "dark" ? s.videoTabTheme : "auto",
    videoOverlayShape:
      s.videoOverlayShape === "rounded-square" ? "rounded-square" : "circle",
  };
  if (
    normalized.proxyEnabled &&
    normalized.proxyAuthEnabled &&
    normalized.proxyAuthMethod === "NTLM" &&
    normalized.maxConnections > 16
  ) {
    normalized.maxConnections = 12;
  }
  return normalized;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  locale,
  isOpen,
  settings,
  onClose,
  onApplySettings,
  onExportBackup,
  onResetDatabase,
  onCheckUpdates,
  hasUpdateAvailable = false,
  wsConnected = false,
  extensionConnected = false,
  localPort10007Active = false,
  bridgePort = 45820,
  interceptionPaused = false,
  onToggleInterceptionPaused,
  exclusions = [],
  onSaveExclusions,
}) => {
  const isAr = locale === "ar";
  const t = UI_COPY[locale];
  const [tab, setTab] = useState<SettingsTab>("general");
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [maxConnInput, setMaxConnInput] = useState(String(settings.maxConnections));
  const [maxConcInput, setMaxConcInput] = useState(
    String(settings.maxConcurrentDownloads ?? 2)
  );
  const [draftExclusions, setDraftExclusions] = useState<ExclusionRule[]>(exclusions);
  const [confirmReset, setConfirmReset] = useState(false);
  const [diagLogPath, setDiagLogPath] = useState("");
  const [diagCopied, setDiagCopied] = useState(false);
  const [diagConfirmClear, setDiagConfirmClear] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [storeOptionsOpen, setStoreOptionsOpen] = useState(false);
  const [detectedBrowsers, setDetectedBrowsers] = useState<DetectedBrowserInfo[]>([]);
  const [extensionDir, setExtensionDir] = useState("");
  const [launchingBrowserId, setLaunchingBrowserId] = useState<string | null>(null);
  const [launchedBrowserId, setLaunchedBrowserId] = useState<string | null>(null);
  const [copiedExtPath, setCopiedExtPath] = useState(false);
  const [detectingBrowsers, setDetectingBrowsers] = useState(false);
  const [showVideoOverlayPreview, setShowVideoOverlayPreview] = useState(false);
  const [watermarkPreviewHovered, setWatermarkPreviewHovered] = useState(false);
  const [watermarkPreviewMenuOpen, setWatermarkPreviewMenuOpen] = useState(false);
  const [watermarkPreviewContextOpen, setWatermarkPreviewContextOpen] = useState(false);
  const [watermarkPreviewDismissed, setWatermarkPreviewDismissed] = useState(false);
  const [tabPreviewMenuOpen, setTabPreviewMenuOpen] = useState(false);
  const [tabPreviewContextOpen, setTabPreviewContextOpen] = useState(false);
  const [tabPreviewDismissed, setTabPreviewDismissed] = useState(false);
  const [tabPreviewQuality, setTabPreviewQuality] = useState("1080p");
  const overlayPreviewRef = useRef<HTMLDivElement | null>(null);

  // WebSocket / Browser Integration state
  const [excludeDomain, setExcludeDomain] = useState("");
  const [magnetStatus, setMagnetStatus] = useState<{
    isDefault: boolean;
    currentHandler: string;
    hasUserChoiceLock: boolean;
    needsWindowsDefaultPick?: boolean;
  } | null>(null);
  const [magnetBusy, setMagnetBusy] = useState(false);

  // Exclusion Rules state
  const [ruleType, setRuleType] = useState<"domain" | "extension">("domain");
  const [pattern, setPattern] = useState("");

  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setDraft(settings);
      setMaxConnInput(String(settings.maxConnections));
      setMaxConcInput(String(settings.maxConcurrentDownloads ?? 2));
      setDraftExclusions(exclusions.map((r) => ({ ...r })));
      setExcludeDomain("");
      setPattern("");
      setConfirmReset(false);
      setDiagCopied(false);
      setDiagConfirmClear(false);
      if (window.fluxRealm?.getDiagnosticsLogPath) {
        window.fluxRealm
          .getDiagnosticsLogPath()
          .then((p) => {
            if (p) setDiagLogPath(p);
          })
          .catch(() => {});
      }
      setStoreOptionsOpen(false);
      setShowVideoOverlayPreview(false);
      setWatermarkPreviewMenuOpen(false);
      setWatermarkPreviewContextOpen(false);
      setWatermarkPreviewDismissed(false);
      setTabPreviewMenuOpen(false);
      setTabPreviewContextOpen(false);
      setTabPreviewDismissed(false);
      setLaunchingBrowserId(null);
      setLaunchedBrowserId(null);
      setCopiedExtPath(false);
      if (window.fluxRealm?.getAutostart) {
        window.fluxRealm
          .getAutostart()
          .then((enabled) => {
            setDraft((prev) => ({ ...prev, launchAtStartup: Boolean(enabled) }));
          })
          .catch(() => {});
      }
      if (window.fluxRealm?.checkMagnetHandler) {
        window.fluxRealm
          .checkMagnetHandler()
          .then((res) => {
            if (res) setMagnetStatus(res);
          })
          .catch(() => {});
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, settings, exclusions]);

  const refreshDetectedBrowsers = useCallback(async () => {
    if (!window.fluxRealm?.detectBrowsers) return;
    setDetectingBrowsers(true);
    try {
      const res = await window.fluxRealm.detectBrowsers();
      if (res) {
        setExtensionDir(res.extensionDir || "");
        setDetectedBrowsers(Array.isArray(res.browsers) ? res.browsers : []);
      }
    } catch {
      // ignore
    } finally {
      setDetectingBrowsers(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || tab !== "websocket") return;
    void refreshDetectedBrowsers();
    const onFocus = () => {
      void refreshDetectedBrowsers();
    };
    window.addEventListener("focus", onFocus);
    let lastConnectedKey = "";
    const unsubBridge = window.fluxRealm?.onBridgeStatus?.((st) => {
      if (Array.isArray(st?.connectedBrowsers)) {
        const key = st.connectedBrowsers.join(",");
        if (key !== lastConnectedKey) {
          lastConnectedKey = key;
          void refreshDetectedBrowsers();
        }
      }
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      unsubBridge?.();
    };
  }, [isOpen, tab, refreshDetectedBrowsers]);

  useEffect(() => {
    if (!showVideoOverlayPreview) return;
    const handleOutside = (e: MouseEvent) => {
      if (overlayPreviewRef.current && !overlayPreviewRef.current.contains(e.target as Node)) {
        setWatermarkPreviewMenuOpen(false);
        setWatermarkPreviewContextOpen(false);
        setTabPreviewMenuOpen(false);
        setTabPreviewContextOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setWatermarkPreviewMenuOpen(false);
        setWatermarkPreviewContextOpen(false);
        setTabPreviewMenuOpen(false);
        setTabPreviewContextOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside, true);
    window.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside, true);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [showVideoOverlayPreview]);

  const handleCancel = useCallback(() => {
    setDraft(settings);
    setMaxConnInput(String(settings.maxConnections));
    setMaxConcInput(String(settings.maxConcurrentDownloads ?? 2));
    setDraftExclusions(exclusions.map((r) => ({ ...r })));
    setExcludeDomain("");
    setPattern("");
    setConfirmReset(false);
    onClose();
  }, [settings, exclusions, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, handleCancel]);

  const handleToggleMagnetDefault = async (nextDefault: boolean) => {
    setMagnetBusy(true);
    try {
      const res = nextDefault
        ? await window.fluxRealm?.registerMagnetHandler?.()
        : (await window.fluxRealm?.unregisterMagnetHandler?.()) ??
          (await window.fluxRealm?.checkMagnetHandler?.());
      if (res) setMagnetStatus(res);
    } finally {
      setMagnetBusy(false);
    }
  };

  const addDraftExclusion = (nextType: "domain" | "extension", normalized: string) => {
    setDraftExclusions((prev) => {
      const existingIdx = prev.findIndex(
        (r) =>
          r.ruleType === nextType &&
          r.pattern.toLowerCase() === normalized.toLowerCase()
      );
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        if (existing.enabled) return prev;
        return prev.map((r, i) => (i === existingIdx ? { ...r, enabled: true } : r));
      }
      return [
        ...prev,
        {
          _id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ruleType: nextType,
          pattern: normalized,
          enabled: true,
          createdAt: Date.now(),
        },
      ];
    });
  };

  const handleQuickExcludeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = excludeDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//i, "")
      .split(/[/?#]/)[0]
      .replace(/^www\./, "")
      .trim();
    if (!cleaned) return;
    addDraftExclusion("domain", cleaned);
    setExcludeDomain("");
  };

  const handleAddRuleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pattern.trim()) return;
    let normalized = pattern.trim().toLowerCase();
    if (ruleType === "domain") {
      normalized = normalized
        .replace(/^https?:\/\//i, "")
        .split(/[/?#]/)[0]
        .replace(/^www\./, "")
        .trim();
      if (!normalized) return;
    } else if (ruleType === "extension" && !normalized.startsWith(".")) {
      normalized = `.${normalized}`;
    }
    addDraftExclusion(ruleType, normalized);
    setPattern("");
  };

  const browsers = [
    {
      name: "Google Chrome / Chromium (Brave, Opera, Vivaldi)",
      href: "https://chromewebstore.google.com/",
      icon: <Chrome className="w-4 h-4 text-[#6366f1] dark:text-[#6366F1] shrink-0" />,
    },
    {
      name: "Mozilla Firefox",
      href: "https://addons.mozilla.org/",
      icon: <Compass className="w-4 h-4 text-amber-500 shrink-0" />,
    },
    {
      name: "Microsoft Edge",
      href: "https://microsoftedge.microsoft.com/addons/",
      icon: <Globe className="w-4 h-4 text-emerald-500 shrink-0" />,
    },
  ];

  const tabItems: Array<{ key: SettingsTab; label: string }> = [
    { key: "general", label: t.generalTab },
    { key: "proxy", label: t.proxyTab },
    { key: "language", label: isAr ? "اللغة" : "Language" },
    { key: "websocket", label: isAr ? "الربط" : "WebSocket" },
    { key: "exclusions", label: isAr ? "قواعد الاستبعاد" : "Exclusion Rules" },
  ];

  const isNtlmOverloaded =
    draft.proxyEnabled &&
    draft.proxyAuthEnabled &&
    draft.proxyAuthMethod === "NTLM" &&
    draft.maxConnections > 16;

  const parsedConn = Math.max(
    1,
    Math.min(32, parseInt(maxConnInput, 10) || draft.maxConnections || 1)
  );
  const parsedConc = Math.max(
    1,
    Math.min(10, parseInt(maxConcInput, 10) || draft.maxConcurrentDownloads || 2)
  );

  const normalizedDraftSettings = useMemo(
    () => normalizeSettingsSnapshot(draft, parsedConn, parsedConc),
    [draft, parsedConn, parsedConc]
  );

  const normalizedSavedSettings = useMemo(
    () => normalizeSettingsSnapshot(settings),
    [settings]
  );

  const settingsChanged = useMemo(
    () =>
      JSON.stringify(normalizedDraftSettings) !==
      JSON.stringify(normalizedSavedSettings),
    [normalizedDraftSettings, normalizedSavedSettings]
  );

  const exclusionsChanged = useMemo(() => {
    if (draftExclusions.length !== exclusions.length) return true;
    const savedMap = new Map(exclusions.map((r) => [r._id, r]));
    for (const rule of draftExclusions) {
      const orig = savedMap.get(rule._id);
      if (!orig) return true;
      if (
        orig.ruleType !== rule.ruleType ||
        orig.pattern !== rule.pattern ||
        orig.enabled !== rule.enabled
      ) {
        return true;
      }
    }
    return false;
  }, [draftExclusions, exclusions]);

  const hasUnsavedChanges = settingsChanged || exclusionsChanged;

  const handleSave = (closeAfter: boolean) => {
    if (settingsChanged) {
      setMaxConnInput(String(normalizedDraftSettings.maxConnections));
      setMaxConcInput(String(normalizedDraftSettings.maxConcurrentDownloads ?? 2));
      setDraft(normalizedDraftSettings);
      onApplySettings(normalizedDraftSettings);
    }
    if (exclusionsChanged) {
      void onSaveExclusions?.(draftExclusions);
    }
    if (closeAfter) onClose();
  };

  const inputClass =
    "fl-focus w-full min-w-0 px-3 py-2 text-xs rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] text-[#0f172a] dark:text-[#F4F4F5] outline-none transition-colors";

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={handleCancel}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1.5px] p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-[760px] max-w-[92vw] h-[560px] max-h-[86vh] rounded-2xl border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] text-[#0f172a] dark:text-[#F4F4F5] shadow-2xl overflow-hidden flex flex-col min-w-0"
          >
            {/* Header */}
            <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B]">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#6366f1] dark:text-[#6366F1] flex items-center justify-center shrink-0">
                  <Settings2 className="w-4 h-4" />
                </span>
                <h2 className="text-sm font-semibold truncate">{t.options}</h2>
              </div>
              <button
                type="button"
                onClick={handleCancel}
                aria-label={isAr ? "إغلاق الإعدادات" : "Close settings"}
                className="fl-focus p-1.5 rounded-lg text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5] hover:bg-[#f1f5f9] dark:hover:bg-[#1F1F23] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Segmented Tab Switcher */}
            <div className="shrink-0 px-5 pt-3.5 pb-2 bg-[#f8fafc] dark:bg-[#111113] min-w-0">
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#ffffff] dark:bg-[#18181B] border border-[#e2e8f0] dark:border-[#27272A] min-w-0">
                {tabItems.map(({ key, label }) => {
                  const active = tab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTab(key)}
                      className={`fl-focus relative px-3 py-1.5 text-xs font-medium rounded-lg transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                        active
                          ? "text-[#0f172a] dark:text-[#F4F4F5] font-semibold"
                          : "text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="settings-tab-pill"
                          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                          className="absolute inset-0 rounded-lg bg-[#eef2ff] dark:bg-[#6366F1]/14 border border-[#6366f1]/25 dark:border-[#6366F1]/40"
                        />
                      )}
                      <span className="relative">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 px-5 py-3 overflow-y-auto overflow-x-hidden min-w-0">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={tab}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="space-y-3.5 min-w-0 pb-2"
                >
                  {tab === "general" ? (
                    <>
                      {/* Engine & Speed */}
                      <SectionCard
                        icon={<Gauge className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "الأداء والاتصالات"
                            : "Performance & Connections"
                        }
                        description={
                          isAr
                            ? "ضبط تقسيم المقاطع والحد العام للسرعة والطابور"
                            : "Configure segmentation, global speed cap, and queue limits"
                        }
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 min-w-0">
                          <div className="min-w-0">
                            <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2 leading-snug">
                              {t.maxConnections}
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={32}
                              value={maxConnInput}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setMaxConnInput(raw);
                                const num = parseInt(raw, 10);
                                if (!Number.isNaN(num)) {
                                  setDraft((prev) => ({
                                    ...prev,
                                    maxConnections: Math.max(1, Math.min(32, num)),
                                  }));
                                }
                              }}
                              onBlur={() => {
                                const clamped = Math.max(
                                  1,
                                  Math.min(
                                    32,
                                    parseInt(maxConnInput, 10) ||
                                      draft.maxConnections ||
                                      1
                                  )
                                );
                                setMaxConnInput(String(clamped));
                                setDraft((prev) => ({
                                  ...prev,
                                  maxConnections: clamped,
                                }));
                              }}
                              className={`${inputClass} font-mono-tabular`}
                            />
                          </div>

                          <div className="min-w-0">
                            <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2 leading-snug">
                              {t.limitBandwidth} ({t.unlimitedHint})
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={draft.globalBandwidthLimitKbps}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  globalBandwidthLimitKbps: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className={`${inputClass} font-mono-tabular`}
                            />
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 mb-2 min-w-0">
                              <label className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] leading-snug">
                                {isAr
                                  ? "التنزيلات المتزامنة (الطابور)"
                                  : "Max Concurrent Downloads"}
                              </label>
                              <InfoHint
                                text={
                                  isAr
                                    ? "أقصى عدد ملفات تُحمّل في نفس الوقت؛ الباقي ينتظر في الطابور ويبدأ تلقائياً."
                                    : "Maximum simultaneous downloads; extra tasks wait in queue and start automatically."
                                }
                                align="start"
                              />
                            </div>
                            <input
                              type="number"
                              min={1}
                              max={10}
                              value={maxConcInput}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setMaxConcInput(raw);
                                const num = parseInt(raw, 10);
                                if (!Number.isNaN(num)) {
                                  setDraft((prev) => ({
                                    ...prev,
                                    maxConcurrentDownloads: Math.max(
                                      1,
                                      Math.min(10, num)
                                    ),
                                  }));
                                }
                              }}
                              onBlur={() => {
                                const clamped = Math.max(
                                  1,
                                  Math.min(
                                    10,
                                    parseInt(maxConcInput, 10) ||
                                      draft.maxConcurrentDownloads ||
                                      2
                                  )
                                );
                                setMaxConcInput(String(clamped));
                                setDraft((prev) => ({
                                  ...prev,
                                  maxConcurrentDownloads: clamped,
                                }));
                              }}
                              className={`${inputClass} font-mono-tabular`}
                            />
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 mb-2 min-w-0">
                              <label className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] leading-snug">
                                {isAr
                                  ? "إجراء ما بعد الانتهاء"
                                  : "Post-Download Action"}
                              </label>
                              <InfoHint
                                text={
                                  isAr
                                    ? "إجراء تلقائي يُنفذ عند انتهاء كل التنزيلات في الطابور."
                                    : "Automatic action triggered when all queued downloads finish."
                                }
                                align="start"
                              />
                            </div>
                            <SettingsSelect<PostDownloadAction>
                              isAr={isAr}
                              compactMenu
                              ariaLabel={
                                isAr
                                  ? "إجراء ما بعد الانتهاء"
                                  : "Post-Download Action"
                              }
                              value={draft.postDownloadAction ?? "none"}
                              onChange={(postDownloadAction) =>
                                setDraft({ ...draft, postDownloadAction })
                              }
                              options={[
                                { value: "none", label: isAr ? "لا شيء" : "None" },
                                {
                                  value: "openFolder",
                                  label: isAr ? "فتح مجلد التنزيلات" : "Open Folder",
                                },
                                {
                                  value: "sleep",
                                  label: isAr ? "وضع السكون (Sleep)" : "Sleep Computer",
                                },
                                {
                                  value: "shutdown",
                                  label: isAr
                                    ? "إيقاف التشغيل (Shutdown)"
                                    : "Shutdown Computer",
                                },
                              ]}
                            />
                          </div>
                        </div>
                      </SectionCard>

                      {/* Storage & Folders */}
                      <SectionCard
                        icon={<FolderOpen className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "مجلدات الحفظ والتنظيم"
                            : "Storage & File Organization"
                        }
                        description={
                          isAr
                            ? "مسارات الحفظ الافتراضية وتقسيم التصنيفات"
                            : "Default download paths, temp folder, and media conversion"
                        }
                      >
                        <div className="p-4 space-y-3.5 min-w-0">
                          <div className="min-w-0">
                            <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                              {t.downloadDir}
                            </label>
                            <div className="flex flex-wrap sm:flex-nowrap gap-2 min-w-0">
                              <input
                                type="text"
                                value={draft.downloadDir}
                                onChange={(e) =>
                                  setDraft({ ...draft, downloadDir: e.target.value })
                                }
                                className={`${inputClass} flex-1 font-mono-tabular`}
                                dir="ltr"
                              />
                              {window.fluxRealm?.selectDirectory && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const picked =
                                      await window.fluxRealm?.selectDirectory(
                                        draft.downloadDir
                                      );
                                    if (picked) {
                                      setDraft((d) => ({
                                        ...d,
                                        downloadDir: picked,
                                      }));
                                    }
                                  }}
                                  className="fl-focus inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] cursor-pointer transition shrink-0"
                                >
                                  <FolderOpen className="w-3.5 h-3.5 text-[#6366f1] dark:text-[#6366F1]" />
                                  <span>{isAr ? "تصفح" : "Browse"}</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="min-w-0">
                            <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                              {t.tempDir}
                            </label>
                            <div className="flex flex-wrap sm:flex-nowrap gap-2 min-w-0">
                              <input
                                type="text"
                                value={draft.tempDir}
                                onChange={(e) =>
                                  setDraft({ ...draft, tempDir: e.target.value })
                                }
                                className={`${inputClass} flex-1 font-mono-tabular`}
                                dir="ltr"
                              />
                              {window.fluxRealm?.selectDirectory && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const picked =
                                      await window.fluxRealm?.selectDirectory(
                                        draft.tempDir
                                      );
                                    if (picked) {
                                      setDraft((d) => ({
                                        ...d,
                                        tempDir: picked,
                                      }));
                                    }
                                  }}
                                  className="fl-focus inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] cursor-pointer transition shrink-0"
                                >
                                  <FolderOpen className="w-3.5 h-3.5 text-[#6366f1] dark:text-[#6366F1]" />
                                  <span>{isAr ? "تصفح" : "Browse"}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        <ToggleRow
                          title={
                            isAr
                              ? "تقسيم التنزيلات في مجلدات حسب النوع"
                              : "Organize downloads into folders by type"
                          }
                          description={
                            isAr
                              ? "فرز الملفات تلقائياً داخل مجلدات الفيديو والمضغوطات والبرامج."
                              : "Automatically sort saved files into category subfolders."
                          }
                          checked={draft.organizeByCategory ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, organizeByCategory: checked })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "تحويل مقاطع HLS .ts → .mp4 تلقائياً"
                              : "Auto-convert HLS .ts → .mp4"
                          }
                          description={
                            isAr
                              ? "إعادة تغليف البث المتدفق بعد الدمج في حاوية MP4 متوافقة."
                              : "Remux merged HLS streams into an MP4 container after completion."
                          }
                          checked={draft.autoConvertMp4}
                          onChange={(checked) =>
                            setDraft({ ...draft, autoConvertMp4: checked })
                          }
                        />
                      </SectionCard>

                      {/* Startup & Automation */}
                      <SectionCard
                        icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "بدء التشغيل والأتمتة"
                            : "Startup & Automation"
                        }
                        description={
                          isAr
                            ? "تشغيل البرنامج مع النظام والمراقبة التلقائية"
                            : "Windows startup launch, scheduler, and clipboard monitoring"
                        }
                      >
                        <ToggleRow
                          title={
                            isAr
                              ? "تشغيل FluxGet تلقائياً مع بدء ويندوز"
                              : "Launch at Windows Startup"
                          }
                          description={
                            isAr
                              ? "بدء التطبيق في الخلفية تلقائياً عند تسجيل الدخول إلى ويندوز."
                              : "Automatically launch FluxGet in the background when signing in to Windows."
                          }
                          checked={draft.launchAtStartup ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, launchAtStartup: checked })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "تشغيل المجدول الزمني في الخلفية"
                              : "Auto-run Scheduler"
                          }
                          description={
                            isAr
                              ? "تنفيذ مهام الجدولة التلقائية في الأوقات المحددة."
                              : "Automatically start and pause scheduled download jobs."
                          }
                          checked={draft.schedulerEnabled ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, schedulerEnabled: checked })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "مراقبة الحافظة للروابط"
                              : "Clipboard Link Monitor"
                          }
                          description={
                            isAr
                              ? "إضافة الرابط المنسوخ تلقائياً في خانة الإدخال عند فتح نافذة إضافة تحميل."
                              : "Automatically fill the copied link into the URL input when opening Add Download."
                          }
                          checked={draft.clipboardMonitorEnabled ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, clipboardMonitorEnabled: checked })
                          }
                        />
                      </SectionCard>

                      {/* Mini-Window Popups */}
                      <SectionCard
                        icon={<Bell className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "النوافذ المصغرة والتنبيهات"
                            : "Mini-Window & Popups"
                        }
                        description={
                          isAr
                            ? "التحكم في مراحل ظهور النافذة العائمة عند التنزيل"
                            : "Choose which floating mini-window stages appear automatically"
                        }
                      >
                        <ToggleRow
                          title={
                            isAr
                              ? "نافذة تأكيد بدء التنزيل"
                              : "Start File Info popup"
                          }
                          description={
                            isAr
                              ? "عرض نافذة مراجعة الاسم والمجلد قبل بدء التنزيل."
                              : "Show file confirmation prompt before starting intercepted downloads."
                          }
                          checked={draft.showStartPopup ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, showStartPopup: checked })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "نافذة المتابعة المصغرة"
                              : "Mini Progress window"
                          }
                          description={
                            isAr
                              ? "إظهار نافذة التقدم العائمة أثناء تنزيل الملفات."
                              : "Display the floating progress mini-window while tasks download."
                          }
                          checked={draft.showProgressPopup ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, showProgressPopup: checked })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "تنبيه اكتمال التنزيل"
                              : "Download Complete popup"
                          }
                          description={
                            isAr
                              ? "إظهار بطاقة الاكتمال مع خيار فتح الملف أو مجلده فوراً."
                              : "Show completion card with quick Open and Open Folder actions."
                          }
                          checked={draft.showCompletePopup ?? true}
                          onChange={(checked) =>
                            setDraft({ ...draft, showCompletePopup: checked })
                          }
                        />
                      </SectionCard>

                      {/* Data, Backup & Updates */}
                      <SectionCard
                        icon={<Database className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "البيانات والتحديثات"
                            : "Data, Backup & Updates"
                        }
                        description={
                          isAr
                            ? "تصدير قاعدة المهام والتحقق من الإصدارات الجديدة"
                            : "Export backup snapshots, reset local storage, or check updates"
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 min-w-0">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                              {isAr
                                ? "النسخ الاحتياطي وقاعدة البيانات"
                                : "Backup & Local Database"}
                            </div>
                            <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] mt-0.5">
                              {isAr
                                ? "حفظ نسخة JSON من المهام والإعدادات أو إعادة ضبطها."
                                : "Export tasks and preferences to JSON or reset local records."}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={onExportBackup}
                              className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition"
                            >
                              <Download className="w-3.5 h-3.5 text-[#6366f1] dark:text-[#6366F1]" />
                              <span>
                                {isAr
                                  ? "تصدير نسخة احتياطية"
                                  : "Export Backup"}
                              </span>
                            </button>

                            {!confirmReset ? (
                              <button
                                type="button"
                                onClick={() => setConfirmReset(true)}
                                className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-500/30 bg-rose-500/5 hover:bg-rose-500/15 text-rose-500 cursor-pointer transition"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>
                                  {isAr ? "إعادة ضبط القاعدة" : "Reset DB"}
                                </span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  onResetDatabase();
                                  setConfirmReset(false);
                                }}
                                className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white cursor-pointer transition"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>
                                  {isAr
                                    ? "تأكيد إعادة الضبط"
                                    : "Confirm Reset"}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>

                        {window.fluxRealm?.getDiagnosticsLogs && (
                          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 min-w-0">
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                {isAr ? "سجل التشخيص والأخطاء" : "Diagnostics Log"}
                              </div>
                              <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] mt-0.5 truncate" title={diagLogPath || undefined}>
                                {diagLogPath
                                  ? diagLogPath
                                  : isAr
                                  ? "انسخ آخر سجلات الأخطاء والاتصال للمساعدة في تتبع أي مشكلة."
                                  : "Copy recent download, torrent, and network logs to help diagnose issues."}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={diagBusy}
                                onClick={async () => {
                                  if (!window.fluxRealm?.getDiagnosticsLogs) return;
                                  setDiagBusy(true);
                                  try {
                                    const text = await window.fluxRealm.getDiagnosticsLogs(65536);
                                    const payload =
                                      text.trim() ||
                                      (isAr ? "السجل فارغ حالياً." : "Diagnostics log is empty.");
                                    if (window.fluxRealm.writeClipboardText) {
                                      await window.fluxRealm.writeClipboardText(payload);
                                    } else if (navigator.clipboard?.writeText) {
                                      await navigator.clipboard.writeText(payload);
                                    }
                                    setDiagCopied(true);
                                    window.setTimeout(() => setDiagCopied(false), 1800);
                                  } finally {
                                    setDiagBusy(false);
                                  }
                                }}
                                className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition disabled:opacity-50"
                              >
                                {diagCopied ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5 text-[#6366f1]" />
                                )}
                                <span>
                                  {diagCopied
                                    ? isAr
                                      ? "تم النسخ"
                                      : "Copied"
                                    : isAr
                                    ? "نسخ السجل"
                                    : "Copy Logs"}
                                </span>
                              </button>
                              {!diagConfirmClear ? (
                                <button
                                  type="button"
                                  disabled={diagBusy}
                                  onClick={() => setDiagConfirmClear(true)}
                                  className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-rose-500/10 hover:text-rose-500 text-[#64748b] dark:text-[#A1A1AA] cursor-pointer transition disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{isAr ? "مسح" : "Clear"}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={diagBusy}
                                  onClick={async () => {
                                    if (!window.fluxRealm?.clearDiagnosticsLogs) return;
                                    setDiagBusy(true);
                                    try {
                                      await window.fluxRealm.clearDiagnosticsLogs();
                                    } finally {
                                      setDiagBusy(false);
                                      setDiagConfirmClear(false);
                                    }
                                  }}
                                  className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white cursor-pointer transition disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{isAr ? "تأكيد" : "Confirm"}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {onCheckUpdates && (
                          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3 min-w-0">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                <span className="truncate">
                                  {isAr
                                    ? "إصدار البرنامج والتحديثات"
                                    : "Application Version & Updates"}
                                </span>
                                {hasUpdateAvailable && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-500 shrink-0">
                                    {isAr
                                      ? "تحديث متاح"
                                      : "Update available"}
                                  </span>
                                )}
                              </div>
                              <div
                                className="text-[11px] font-mono-tabular text-[#64748b] dark:text-[#A1A1AA] mt-0.5"
                                dir="ltr"
                              >
                                FluxGet v{APP_VERSION}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                handleCancel();
                                onCheckUpdates();
                              }}
                              className="fl-focus shrink-0 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition"
                            >
                              {isAr
                                ? "التحقق من التحديثات"
                                : "Check for Updates"}
                            </button>
                          </div>
                        )}
                      </SectionCard>
                    </>
                  ) : tab === "proxy" ? (
                    <>
                      <SectionCard
                        icon={<Globe className="w-3.5 h-3.5" />}
                        title={
                          isAr ? "إعدادات الوكيل (Proxy)" : "Proxy Server"
                        }
                        description={
                          isAr
                            ? "توجيه اتصالات التنزيل عبر خادم HTTP أو SOCKS5 أو PAC"
                            : "Route downloads through an HTTP, SOCKS5, or PAC proxy"
                        }
                      >
                        <ToggleRow
                          title={
                            isAr ? "تفعيل الوكيل (Proxy)" : "Enable Proxy"
                          }
                          description={
                            isAr
                              ? "استخدام إعدادات الوكيل المحددة أدناه لجميع التنزيلات."
                              : "Route download traffic through the configured proxy endpoint."
                          }
                          checked={draft.proxyEnabled}
                          onChange={(checked) =>
                            setDraft({
                              ...draft,
                              proxyEnabled: checked,
                              proxyType:
                                checked && draft.proxyType === "None"
                                  ? "HTTP"
                                  : draft.proxyType,
                            })
                          }
                        />

                        <ToggleRow
                          title={
                            isAr
                              ? "قراءة وكيل النظام وملفات PAC"
                              : "Use System Proxy / PAC"
                          }
                          description={
                            isAr
                              ? "اعتماد إعدادات الوكيل التلقائي للنظام أو رابط PAC مخصص."
                              : "Resolve proxy rules automatically from system or PAC script."
                          }
                          checked={draft.systemProxyPac}
                          onChange={(checked) =>
                            setDraft({ ...draft, systemProxyPac: checked })
                          }
                        />

                        <div className="p-4 space-y-3.5 min-w-0">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 min-w-0">
                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "النوع" : "Proxy Type"}
                              </label>
                              <SettingsSelect<ProxyType>
                                isAr={isAr}
                                ariaLabel={isAr ? "النوع" : "Proxy Type"}
                                value={draft.proxyType}
                                onChange={(proxyType) =>
                                  setDraft({ ...draft, proxyType })
                                }
                                options={[
                                  { value: "None", label: isAr ? "بدون" : "None" },
                                  { value: "HTTP", label: "HTTP" },
                                  { value: "SOCKS5", label: "SOCKS5" },
                                  {
                                    value: "PAC",
                                    label: isAr
                                      ? "تكوين تلقائي (PAC)"
                                      : "PAC Auto-Config",
                                  },
                                ]}
                              />
                            </div>

                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "المضيف" : "Host"}
                              </label>
                              <input
                                type="text"
                                dir="ltr"
                                value={draft.proxyHost}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    proxyHost: e.target.value,
                                  })
                                }
                                className={`${inputClass} font-mono-tabular`}
                              />
                            </div>

                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "المنفذ" : "Port"}
                              </label>
                              <input
                                type="number"
                                dir="ltr"
                                value={draft.proxyPort}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    proxyPort: Number(e.target.value) || 8080,
                                  })
                                }
                                className={`${inputClass} font-mono-tabular`}
                              />
                            </div>
                          </div>

                          {(draft.systemProxyPac ||
                            draft.proxyType === "PAC") && (
                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "رابط ملف PAC" : "PAC Script URL"}
                              </label>
                              <input
                                type="url"
                                dir="ltr"
                                value={draft.pacUrl}
                                onChange={(e) =>
                                  setDraft({ ...draft, pacUrl: e.target.value })
                                }
                                placeholder="http://wpad.corp.local/wpad.dat"
                                className={`${inputClass} font-mono-tabular`}
                              />
                            </div>
                          )}
                        </div>
                      </SectionCard>

                      <SectionCard
                        icon={<Lock className="w-3.5 h-3.5" />}
                        title={
                          isAr ? "مصادقة الوكيل" : "Proxy Authentication"
                        }
                        description={
                          isAr
                            ? "بيانات الدخول عند طلب الخادم مصادقة Basic أو Digest أو NTLM"
                            : "Credentials sent when the proxy requires authentication"
                        }
                        action={
                          <SettingsSwitch
                            checked={draft.proxyAuthEnabled}
                            onChange={(checked) =>
                              setDraft({ ...draft, proxyAuthEnabled: checked })
                            }
                            ariaLabel={
                              isAr ? "تفعيل مصادقة الوكيل" : "Enable Proxy Authentication"
                            }
                          />
                        }
                      >
                        <div className="p-4 space-y-3.5 min-w-0">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 min-w-0">
                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "الطريقة" : "Method"}
                              </label>
                              <SettingsSelect<AuthMethod>
                                isAr={isAr}
                                ariaLabel={isAr ? "الطريقة" : "Method"}
                                value={draft.proxyAuthMethod}
                                onChange={(proxyAuthMethod) =>
                                  setDraft({ ...draft, proxyAuthMethod })
                                }
                                options={[
                                  { value: "Basic", label: "Basic" },
                                  { value: "Digest", label: "Digest" },
                                  { value: "NTLM", label: "NTLM (DOMAIN\\user)" },
                                ]}
                              />
                            </div>

                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "اسم المستخدم" : "Username"}
                              </label>
                              <input
                                type="text"
                                dir="ltr"
                                value={draft.proxyUsername}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    proxyUsername: e.target.value,
                                  })
                                }
                                placeholder="DOMAIN\user"
                                className={`${inputClass} font-mono-tabular`}
                              />
                            </div>

                            <div className="min-w-0">
                              <label className="block text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5] mb-2">
                                {isAr ? "كلمة المرور" : "Password"}
                              </label>
                              <input
                                type="password"
                                dir="ltr"
                                value={draft.proxyPassword}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    proxyPassword: e.target.value,
                                  })
                                }
                                placeholder="••••••••"
                                className={`${inputClass} font-mono-tabular`}
                              />
                            </div>
                          </div>

                          {isNtlmOverloaded && (
                            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-600 dark:text-amber-300 flex items-start gap-2 min-w-0">
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                              <span className="min-w-0">{t.ntlmWarning}</span>
                            </div>
                          )}
                        </div>
                      </SectionCard>
                    </>
                  ) : tab === "language" ? (
                    <SectionCard
                      icon={<Languages className="w-3.5 h-3.5" />}
                      title={
                        isAr
                          ? "لغة الواجهة واتجاه العرض"
                          : "Interface Language & Layout Direction"
                      }
                      description={
                        isAr
                          ? "اختر لغة التطبيق المفضلة؛ يتغير اتجاه القوائم والنوافذ تلقائياً."
                          : "Choose your preferred app language; navigation and windows mirror automatically."
                      }
                    >
                      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                        {(
                          [
                            {
                              code: "en" as const,
                              name: "English",
                              nativeDesc: "Left-to-Right (LTR)",
                            },
                            {
                              code: "ar" as const,
                              name: "العربية",
                              nativeDesc: "من اليمين إلى اليسار (RTL)",
                            },
                          ] as const
                        ).map((opt) => {
                          const active = draft.language === opt.code;
                          return (
                            <button
                              key={opt.code}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  language: opt.code,
                                }))
                              }
                              className={`fl-focus flex items-center justify-between gap-3 p-3.5 rounded-xl border text-start transition-colors cursor-pointer min-w-0 ${
                                active
                                  ? "border-[#6366f1] dark:border-[#6366F1] bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#0f172a] dark:text-[#F4F4F5]"
                                  : "border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5]"
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold truncate">
                                  {opt.name}
                                </div>
                                <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] truncate mt-0.5">
                                  {opt.nativeDesc}
                                </div>
                              </div>
                              <span
                                className={`w-6 h-6 rounded-full grid place-items-center shrink-0 transition-colors ${
                                  active
                                    ? "bg-[#6366f1] dark:bg-[#6366F1] text-white"
                                    : "border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] text-transparent"
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </SectionCard>
                  ) : tab === "websocket" ? (
                    <>
                      {/* Live Bridge Status & Interception Toggle */}
                      <SectionCard
                        icon={
                          wsConnected ? (
                            <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <WifiOff className="w-3.5 h-3.5 text-amber-500" />
                          )
                        }
                        title={
                          wsConnected
                            ? t.wsConnected
                            : isAr
                            ? "جسر الإضافة غير متصل"
                            : "Bridge Disconnected"
                        }
                        description={`ws://127.0.0.1:${bridgePort}/download (${
                          localPort10007Active || wsConnected
                            ? isAr
                              ? "جاهز"
                              : "Ready"
                            : isAr
                            ? "في وضع الاستعداد"
                            : "Standby"
                        })`}
                        action={
                          onToggleInterceptionPaused && (
                            <button
                              type="button"
                              onClick={onToggleInterceptionPaused}
                              className={`fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0 ${
                                interceptionPaused
                                  ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                                  : "bg-amber-600 hover:bg-amber-700 text-white"
                              }`}
                            >
                              {interceptionPaused ? (
                                <Play className="w-3.5 h-3.5" />
                              ) : (
                                <Pause className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {interceptionPaused
                                  ? isAr
                                    ? "استئناف الالتقاط"
                                    : "Resume Interception"
                                  : isAr
                                  ? "إيقاف مؤقت"
                                  : "Pause Interception"}
                              </span>
                            </button>
                          )
                        }
                      >
                        {/* One-Click Guided Browser Extension Installer */}
                        {window.fluxRealm?.isElectron && (
                          <div className="p-4 border-b border-[#e2e8f0]/75 dark:border-[#27272A] space-y-3 min-w-0">
                            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                              <div className="flex items-center gap-2 min-w-0">
                                <Sparkles className="w-4 h-4 text-[#6366f1] shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-xs font-semibold text-[#0f172a] dark:text-[#F4F4F5] flex flex-wrap items-center gap-2">
                                    <span>
                                      {isAr
                                        ? "التثبيت السريع لإضافة المتصفح"
                                        : "Quick Browser Extension Installer"}
                                    </span>
                                    {extensionConnected ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                                        <CheckCircle2 className="w-3 h-3" />
                                        {isAr ? "الإضافة متصلة" : "Connected"}
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/12 text-amber-600 dark:text-amber-400 border border-amber-500/25">
                                        {isAr ? "غير متصلة بعد" : "Not paired yet"}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] mt-0.5">
                                    {isAr
                                      ? "ينسخ المسار تلقائياً ويفتح صفحة الإضافات في متصفحك مع نافذة مساعدة صغيرة. وتحديثات FluxGet القادمة تحدّث ملفات الإضافة تلقائياً."
                                      : "Auto-copies extension path, opens your browser extensions page, and floats a tiny guide. App updates keep Chromium extensions updated automatically."}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={!extensionDir}
                                  onClick={async () => {
                                    if (!extensionDir) return;
                                    let ok = false;
                                    if (window.fluxRealm?.writeClipboardText) {
                                      ok = await window.fluxRealm
                                        .writeClipboardText(extensionDir)
                                        .catch(() => false);
                                    }
                                    if (!ok && navigator.clipboard?.writeText) {
                                      await navigator.clipboard.writeText(extensionDir).catch(() => {});
                                      ok = true;
                                    }
                                    if (ok) {
                                      setCopiedExtPath(true);
                                      window.setTimeout(() => setCopiedExtPath(false), 1800);
                                    }
                                  }}
                                  className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  {copiedExtPath ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5 text-[#6366f1]" />
                                  )}
                                  <span>
                                    {copiedExtPath
                                      ? isAr
                                        ? "تم النسخ"
                                        : "Copied"
                                      : isAr
                                      ? "نسخ المسار"
                                      : "Copy Path"}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={detectingBrowsers}
                                  onClick={() => void refreshDetectedBrowsers()}
                                  aria-label={isAr ? "تحديث المتصفحات" : "Refresh browsers"}
                                  className="fl-focus p-1.5 rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#64748b] dark:text-[#A1A1AA] cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`w-3.5 h-3.5 ${
                                      detectingBrowsers ? "animate-spin" : ""
                                    }`}
                                  />
                                </button>
                              </div>
                            </div>

                            {detectedBrowsers.length > 0 ? (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {detectedBrowsers.map((b) => {
                                  const busy = launchingBrowserId === b.id;
                                  const launched = launchedBrowserId === b.id;
                                  return (
                                    <div
                                      key={b.id}
                                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] min-w-0"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        {b.id === "firefox" ? (
                                          <Compass className="w-4 h-4 text-amber-500 shrink-0" />
                                        ) : b.id === "edge" ? (
                                          <Globe className="w-4 h-4 text-emerald-500 shrink-0" />
                                        ) : (
                                          <Chrome className="w-4 h-4 text-[#6366f1] shrink-0" />
                                        )}
                                        <div className="min-w-0">
                                          <div className="text-xs font-semibold text-[#0f172a] dark:text-[#F4F4F5] truncate">
                                            {b.name}
                                          </div>
                                          <div className="text-[10px] text-[#64748b] dark:text-[#A1A1AA] truncate">
                                            {b.extensionInstalled
                                              ? isAr
                                                ? "مثبّت مسبقاً"
                                                : "Installed"
                                              : isAr
                                              ? "جاهز للتثبيت"
                                              : "Ready to install"}
                                          </div>
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={async () => {
                                          if (!window.fluxRealm?.launchExtensionSetup) return;
                                          setLaunchingBrowserId(b.id);
                                          try {
                                            const res =
                                              await window.fluxRealm.launchExtensionSetup({
                                                browserId: b.id,
                                              });
                                            if (res?.ok) setLaunchedBrowserId(b.id);
                                          } finally {
                                            setLaunchingBrowserId(null);
                                          }
                                        }}
                                        className={`fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                                          launched
                                            ? "bg-emerald-600 text-white"
                                            : b.extensionInstalled
                                            ? "border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5]"
                                            : "bg-[#6366f1] hover:bg-[#4f46e5] text-white"
                                        }`}
                                      >
                                        {launched ? (
                                          <Check className="w-3 h-3" />
                                        ) : (
                                          <ExternalLink className="w-3 h-3" />
                                        )}
                                        <span>
                                          {busy
                                            ? isAr
                                              ? "فتح..."
                                              : "Opening..."
                                            : launched
                                            ? isAr
                                              ? "تم الفتح"
                                              : "Opened"
                                            : isAr
                                            ? "تثبيت"
                                            : "Install"}
                                        </span>
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                {isAr
                                  ? "اضغط «فتح مجلد الإضافة» من الأسفل أو انسخ المسار وأضفه في صفحة إضافات متصفحك."
                                  : "Open the extension folder below or copy the path to load it in your browser."}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Collapsible Store Options Accordion (collapsed by default) */}
                        <div className="min-w-0">
                          <button
                            type="button"
                            aria-expanded={storeOptionsOpen}
                            onClick={() => setStoreOptionsOpen((prev) => !prev)}
                            className="fl-focus w-full flex items-center justify-between gap-3 px-4 py-3 text-start hover:bg-[#f8fafc] dark:hover:bg-[#1F1F23] transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                {isAr ? "اختيارات المتجر" : "Extension Store Options"}
                              </div>
                              <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] mt-0.5">
                                {isAr
                                  ? "روابط متاجر المتصفحات وتثبيت الإضافة يدوياً"
                                  : "Browser web store links and unpacked extension folder"}
                              </div>
                            </div>
                            <ChevronDown
                              className={`w-4 h-4 text-[#64748b] dark:text-[#A1A1AA] shrink-0 transition-transform duration-200 ${
                                storeOptionsOpen ? "rotate-180" : ""
                              }`}
                            />
                          </button>

                          <AnimatePresence initial={false}>
                            {storeOptionsOpen && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: "auto", opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                                className="overflow-hidden border-t border-[#e2e8f0]/75 dark:border-[#27272A]"
                              >
                                <div className="divide-y divide-[#e2e8f0]/75 dark:divide-[#27272A]">
                                  {browsers.map((b) => (
                                    <div
                                      key={b.name}
                                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-4 py-2.5 text-xs min-w-0"
                                    >
                                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                        {b.icon}
                                        <span className="font-medium text-[#0f172a] dark:text-[#F4F4F5] truncate">
                                          {b.name}
                                        </span>
                                      </div>
                                      <a
                                        href={b.href}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="fl-focus px-3 py-1.5 rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] font-medium text-[#0f172a] dark:text-[#F4F4F5] whitespace-nowrap transition shrink-0"
                                      >
                                        {isAr ? "المتجر" : "Store"}
                                      </a>
                                    </div>
                                  ))}
                                  {window.fluxRealm?.openExtensionFolder && (
                                    <div className="flex items-center justify-between gap-2 px-4 py-2.5 min-w-0">
                                      <span className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                        {isAr
                                          ? "تثبيت الإضافة يدوياً في وضع المطور"
                                          : "Load unpacked extension folder manually"}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          window.fluxRealm?.openExtensionFolder?.()
                                        }
                                        className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition shrink-0"
                                      >
                                        <FolderOpen className="w-3.5 h-3.5 text-[#6366f1] dark:text-[#6366F1]" />
                                        <span>
                                          {isAr
                                            ? "فتح مجلد الإضافة"
                                            : "Open Extension Folder"}
                                        </span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </SectionCard>

                      {/* Video Overlay Style & Placement */}
                      <SectionCard
                        icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "نمط زر تحميل الفيديو في المتصفح"
                            : "Browser Video Overlay Style"
                        }
                        description={
                          isAr
                            ? "اختر شكل وموضع زر التحميل فوق مشغلات الفيديو"
                            : "Choose how the video download button appears on web players"
                        }
                        action={
                          <button
                            type="button"
                            aria-expanded={showVideoOverlayPreview}
                            onClick={() => setShowVideoOverlayPreview((v) => !v)}
                            className={`fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer shrink-0 ${
                              showVideoOverlayPreview
                                ? "border-[#6366f1] dark:border-[#6366F1] bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#6366f1] dark:text-[#A5B4FC]"
                                : "border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#475569] dark:text-[#A1A1AA]"
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{isAr ? "معاينة" : "Preview"}</span>
                          </button>
                        }
                      >
                        <div className="p-4 space-y-3 min-w-0">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {(
                              [
                                {
                                  key: "watermark",
                                  title: isAr ? "علامة مائية بالزاوية" : "Corner Watermark",
                                  desc: isAr
                                    ? "أيقونة تحميل مائية شفافة في زاوية الفيديو (الافتراضي)"
                                    : "Compact translucent download icon in the video corner (Default)",
                                },
                                {
                                  key: "tab",
                                  title: isAr ? "شريط التحميل" : "Download Bar",
                                  desc: isAr
                                    ? "شريط تحميل عائم داخل زاوية مشغل الفيديو"
                                    : "Floating download bar overlaid inside the video corner",
                                },
                              ] as const
                            ).map((mode) => {
                              const active = (draft.videoButtonStyle ?? "watermark") === mode.key;
                              return (
                                <button
                                  key={mode.key}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => {
                                    setWatermarkPreviewMenuOpen(false);
                                    setWatermarkPreviewContextOpen(false);
                                    setWatermarkPreviewDismissed(false);
                                    setTabPreviewMenuOpen(false);
                                    setTabPreviewContextOpen(false);
                                    setTabPreviewDismissed(false);
                                    setDraft((prev) => ({
                                      ...prev,
                                      videoButtonStyle: mode.key,
                                    }));
                                  }}
                                  className={`fl-focus flex items-start justify-between gap-2.5 p-3 rounded-xl border text-start transition-colors cursor-pointer min-w-0 ${
                                    active
                                      ? "border-[#6366f1] dark:border-[#6366F1] bg-[#eef2ff] dark:bg-[#6366F1]/14 text-[#0f172a] dark:text-[#F4F4F5]"
                                      : "border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5]"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold truncate">
                                      {mode.title}
                                    </div>
                                    <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] leading-snug mt-0.5">
                                      {mode.desc}
                                    </div>
                                  </div>
                                  <span
                                    className={`w-5 h-5 rounded-full grid place-items-center shrink-0 mt-0.5 transition-colors ${
                                      active
                                        ? "bg-[#6366f1] text-white"
                                        : "border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] text-transparent"
                                    }`}
                                  >
                                    <Check className="w-3 h-3" />
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e2e8f0]/75 dark:border-[#27272A]">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                {isAr ? "موضع زر التحميل" : "Corner Placement"}
                              </div>
                              <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                {isAr
                                  ? "ينتقل تلقائياً للجهة المقابلة إذا تعارض مع بطاقات يوتيوب"
                                  : "Automatically mirrors if YouTube Info Cards occupy that corner"}
                              </div>
                            </div>
                            <div
                              role="group"
                              aria-label={isAr ? "موضع زر التحميل" : "Corner placement"}
                              className="inline-flex p-0.5 rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] shrink-0"
                            >
                              {(
                                [
                                  { key: "left", label: isAr ? "يسار" : "Left" },
                                  { key: "right", label: isAr ? "يمين" : "Right" },
                                ] as const
                              ).map((side) => {
                                const activeSide = (draft.watermarkCorner ?? "left") === side.key;
                                return (
                                  <button
                                    key={side.key}
                                    type="button"
                                    aria-pressed={activeSide}
                                    onClick={() =>
                                      setDraft((prev) => ({
                                        ...prev,
                                        watermarkCorner: side.key,
                                      }))
                                    }
                                    className={`fl-focus px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                                      activeSide
                                        ? "bg-[#6366f1] text-white shadow-xs"
                                        : "text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
                                    }`}
                                  >
                                    {side.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {(draft.videoButtonStyle ?? "watermark") === "watermark" && (
                            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e2e8f0]/75 dark:border-[#27272A]">
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                  {isAr ? "شكل أيقونة الفيديو" : "Overlay Icon Shape"}
                                </div>
                                <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                  {isAr
                                    ? "اختر الشكل الهندسي لزر التحميل فوق مشغل الفيديو"
                                    : "Choose the outer shape of the video download overlay icon"}
                                </div>
                              </div>
                              <div
                                role="group"
                                aria-label={isAr ? "شكل أيقونة الفيديو" : "Overlay icon shape"}
                                className="inline-flex p-0.5 rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] shrink-0"
                              >
                                {(
                                  [
                                    { key: "circle", label: isAr ? "دائري" : "Circle" },
                                    {
                                      key: "rounded-square",
                                      label: isAr ? "مربع بحواف دائرية" : "Rounded Square",
                                    },
                                  ] as const
                                ).map((shape) => {
                                  const activeShape =
                                    (draft.videoOverlayShape ?? "circle") === shape.key;
                                  return (
                                    <button
                                      key={shape.key}
                                      type="button"
                                      aria-pressed={activeShape}
                                      onClick={() =>
                                        setDraft((prev) => ({
                                          ...prev,
                                          videoOverlayShape: shape.key,
                                        }))
                                      }
                                      className={`fl-focus px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                                        activeShape
                                          ? "bg-[#6366f1] text-white shadow-xs"
                                          : "text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
                                      }`}
                                    >
                                      {shape.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {(draft.videoButtonStyle ?? "watermark") === "tab" && (
                            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e2e8f0]/75 dark:border-[#27272A]">
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-[#0f172a] dark:text-[#F4F4F5]">
                                  {isAr ? "مظهر شريط التحميل" : "Bar Appearance"}
                                </div>
                                <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                  {isAr
                                    ? "تحديد لون شريط التحميل فوق مشغل الفيديو"
                                    : "Choose the color theme for the video download bar"}
                                </div>
                              </div>
                              <div
                                role="group"
                                aria-label={isAr ? "مظهر شريط التحميل" : "Bar appearance"}
                                className="inline-flex p-0.5 rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] shrink-0"
                              >
                                {(
                                  [
                                    { key: "auto", label: isAr ? "تلقائي" : "Auto" },
                                    { key: "light", label: isAr ? "فاتح" : "Light" },
                                    { key: "dark", label: isAr ? "داكن" : "Dark" },
                                  ] as const
                                ).map((opt) => {
                                  const activeTheme = (draft.videoTabTheme ?? "auto") === opt.key;
                                  return (
                                    <button
                                      key={opt.key}
                                      type="button"
                                      aria-pressed={activeTheme}
                                      onClick={() =>
                                        setDraft((prev) => ({
                                          ...prev,
                                          videoTabTheme: opt.key,
                                        }))
                                      }
                                      className={`fl-focus px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                                        activeTheme
                                          ? "bg-[#6366f1] text-white shadow-xs"
                                          : "text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5]"
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Live Overlay Style Preview Card (collapsed by default) */}
                          <AnimatePresence initial={false}>
                            {showVideoOverlayPreview && (() => {
                              const previewTabTheme = draft.videoTabTheme ?? "auto";
                              const previewTabIsDark =
                                previewTabTheme === "dark"
                                  ? true
                                  : previewTabTheme === "light"
                                  ? false
                                  : draft.theme === "dark";
                              return (
                                <motion.div
                                  initial={{ opacity: 0, height: 0 }}
                                  animate={{ opacity: 1, height: "auto" }}
                                  exit={{ opacity: 0, height: 0 }}
                                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                                  className="overflow-hidden"
                                >
                                  <div className="pt-2">
                                    <div
                                      ref={overlayPreviewRef}
                                      dir="ltr"
                                      className="relative mx-auto w-full max-w-[340px] pt-1"
                                    >
                                      <div className="relative aspect-video w-full">
                                        <div className="relative h-full w-full rounded-xl overflow-hidden border border-[#e2e8f0] dark:border-[#27272A] bg-gradient-to-br from-[#172554] via-[#1e3a8a] to-[#0f172a] shadow-inner select-none">
                                          <svg
                                            viewBox="0 0 340 191"
                                            className="w-full h-full object-cover opacity-85"
                                            preserveAspectRatio="xMidYMid slice"
                                            aria-hidden="true"
                                          >
                                            <circle cx="238" cy="70" r="24" fill="#f59e0b" fillOpacity="0.72" />
                                            <path
                                              d="M0 148 L58 106 L112 134 L176 86 L240 128 L294 98 L340 126 L340 191 L0 191 Z"
                                              fill="#070b14"
                                              fillOpacity="0.55"
                                            />
                                          </svg>
                                          <div className="absolute inset-x-0 bottom-0 h-6 px-3 flex items-center gap-2 bg-gradient-to-t from-black/75 to-transparent">
                                            <div className="h-1 flex-1 rounded-full bg-white/25 overflow-hidden">
                                              <div className="h-full w-[42%] bg-[#ff0033]" />
                                            </div>
                                          </div>
                                        </div>

                                        {(draft.videoButtonStyle ?? "watermark") === "watermark" ? (
                                          !watermarkPreviewDismissed && (
                                            <div
                                              onMouseEnter={() => setWatermarkPreviewHovered(true)}
                                              onMouseLeave={() => {
                                                setWatermarkPreviewHovered(false);
                                              }}
                                              style={{
                                                position: "absolute",
                                                top: "5%",
                                                left: (draft.watermarkCorner ?? "left") === "left" ? "4%" : undefined,
                                                right: (draft.watermarkCorner ?? "left") === "right" ? "4%" : undefined,
                                                zIndex: 20,
                                              }}
                                            >
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setWatermarkPreviewContextOpen(false);
                                                  setWatermarkPreviewMenuOpen((o) => !o);
                                                }}
                                                onMouseDown={(e) => {
                                                  if (e.button === 1) {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                  }
                                                }}
                                                onAuxClick={(e) => {
                                                  if (e.button === 1) {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    setWatermarkPreviewMenuOpen(false);
                                                    setWatermarkPreviewContextOpen(false);
                                                    setWatermarkPreviewDismissed(true);
                                                  }
                                                }}
                                                onContextMenu={(e) => {
                                                  e.preventDefault();
                                                  e.stopPropagation();
                                                  setWatermarkPreviewMenuOpen(false);
                                                  setWatermarkPreviewContextOpen((o) => !o);
                                                }}
                                                aria-label="Download"
                                                style={{
                                                  width: "21px",
                                                  height: "21px",
                                                  borderRadius:
                                                    (draft.videoOverlayShape ?? "circle") === "rounded-square"
                                                      ? "6.5px"
                                                      : "50%",
                                                  background:
                                                    watermarkPreviewHovered || watermarkPreviewMenuOpen
                                                      ? "linear-gradient(0deg, rgba(99, 102, 241, 0.28), rgba(99, 102, 241, 0.28)), rgba(15, 23, 42, 0.56)"
                                                      : "linear-gradient(0deg, rgba(99, 102, 241, 0.18), rgba(99, 102, 241, 0.18)), rgba(15, 23, 42, 0.56)",
                                                  backdropFilter: "blur(8px)",
                                                  WebkitBackdropFilter: "blur(8px)",
                                                  border:
                                                    watermarkPreviewHovered || watermarkPreviewMenuOpen
                                                      ? "1px solid rgba(165, 180, 252, 0.45)"
                                                      : "1px solid rgba(165, 180, 252, 0.28)",
                                                  boxShadow: "0 3px 8px rgba(15, 23, 42, 0.28)",
                                                  transition:
                                                    "background 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                                                }}
                                                className="grid place-items-center p-0 m-0 text-[#f8fafc] cursor-pointer outline-none"
                                              >
                                                <BrandMark
                                                  variant="glyph"
                                                  size={15}
                                                  style={{ filter: "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.38))" }}
                                                />
                                              </button>

                                              {/* Right-click frosted Hide pill */}
                                              {watermarkPreviewContextOpen && (
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setWatermarkPreviewContextOpen(false);
                                                    setWatermarkPreviewDismissed(true);
                                                  }}
                                                  style={{
                                                    position: "absolute",
                                                    top: "50%",
                                                    transform: "translateY(-50%)",
                                                    left: (draft.watermarkCorner ?? "left") === "left" ? "25px" : "auto",
                                                    right: (draft.watermarkCorner ?? "left") === "right" ? "25px" : "auto",
                                                    background:
                                                      "linear-gradient(0deg, rgba(99, 102, 241, 0.22), rgba(99, 102, 241, 0.22)), rgba(15, 23, 42, 0.80)",
                                                    backdropFilter: "blur(10px)",
                                                    WebkitBackdropFilter: "blur(10px)",
                                                    border: "1px solid rgba(165, 180, 252, 0.38)",
                                                    boxShadow: "0 4px 12px rgba(15, 23, 42, 0.35)",
                                                  }}
                                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-semibold text-[#f8fafc] hover:border-[rgba(165,180,252,0.65)] whitespace-nowrap cursor-pointer z-30"
                                                >
                                                  <EyeOff className="w-2.5 h-2.5 shrink-0" />
                                                  <span>{isAr ? "إخفاء" : "Hide"}</span>
                                                </button>
                                              )}

                                              <div
                                                style={{
                                                  position: "absolute",
                                                  top: "25px",
                                                  left:
                                                    (draft.watermarkCorner ?? "left") === "left"
                                                      ? "0px"
                                                      : "auto",
                                                  right:
                                                    (draft.watermarkCorner ?? "left") === "right"
                                                      ? "0px"
                                                      : "auto",
                                                  background:
                                                    "linear-gradient(155deg, rgba(99, 102, 241, 0.16), rgba(79, 70, 229, 0.10)), rgba(15, 23, 42, 0.72)",
                                                  backdropFilter: "blur(20px) saturate(165%)",
                                                  WebkitBackdropFilter: "blur(20px) saturate(165%)",
                                                  border: "1px solid rgba(255, 255, 255, 0.18)",
                                                  boxShadow: "none",
                                                  color: "#F8FAFC",
                                                  opacity: watermarkPreviewMenuOpen ? 1 : 0,
                                                  pointerEvents: watermarkPreviewMenuOpen ? "auto" : "none",
                                                  transition: "opacity 150ms cubic-bezier(0.22, 1, 0.36, 1)",
                                                  WebkitFontSmoothing: "antialiased",
                                                }}
                                                className="min-w-[164px] rounded-[11px] p-1 text-[9.5px]"
                                              >
                                                <div className="flex items-center gap-1.5 px-1.5 pt-1 pb-1.5 mb-0.5 border-b border-[#a5b4fc]/20">
                                                  <BrandMark variant="brand" size={12} className="shrink-0" />
                                                  <span className="truncate text-[9px] font-semibold text-[#F8FAFC]">
                                                    Sample Video
                                                  </span>
                                                </div>
                                                {[
                                                  { badge: "1080p", fmt: "MP4", size: "214 MB", isAudio: false },
                                                  { badge: "720p", fmt: "MP4", size: "118 MB", isAudio: false },
                                                  { badge: "Audio", fmt: "M4A", size: "14 MB", isAudio: true },
                                                ].map((row) => (
                                                  <button
                                                    key={row.badge}
                                                    type="button"
                                                    onClick={() => setWatermarkPreviewMenuOpen(false)}
                                                    className="flex items-center justify-between gap-2 w-full text-left px-1.5 py-1 rounded-[7px] hover:bg-[#6366f1]/[0.22] cursor-pointer"
                                                  >
                                                    <span className="inline-flex items-center gap-1">
                                                      <span
                                                        className={`px-1 py-0.5 rounded-[4px] text-[8.5px] font-bold leading-none tabular-nums ${
                                                          row.isAudio
                                                            ? "bg-[#06b6d4]/[0.22] text-[#67E8F9]"
                                                            : "bg-[#6366f1]/[0.28] text-[#C7D2FE]"
                                                        }`}
                                                      >
                                                        {row.badge}
                                                      </span>
                                                      <span className="text-[8.5px] font-semibold text-[#F8FAFC]">
                                                        {row.fmt}
                                                      </span>
                                                    </span>
                                                    <span className="text-[8.5px] font-medium tabular-nums text-[#E2E8F0]">
                                                      {row.size}
                                                    </span>
                                                  </button>
                                                ))}
                                              </div>
                                            </div>
                                          )
                                        ) : (
                                          !tabPreviewDismissed && (() => {
                                            const barCorner = draft.watermarkCorner ?? "left";
                                            return (
                                              <div
                                                style={{
                                                  position: "absolute",
                                                  top: "5%",
                                                  left: barCorner === "left" ? "4%" : undefined,
                                                  right: barCorner === "right" ? "4%" : undefined,
                                                  zIndex: 20,
                                                  overflow: "visible",
                                                }}
                                                className="inline-flex items-center"
                                              >
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setTabPreviewContextOpen(false);
                                                    setTabPreviewMenuOpen((o) => !o);
                                                  }}
                                                  onMouseDown={(e) => {
                                                    if (e.button === 1) {
                                                      e.preventDefault();
                                                      e.stopPropagation();
                                                    }
                                                  }}
                                                  onAuxClick={(e) => {
                                                    if (e.button === 1) {
                                                      e.preventDefault();
                                                      e.stopPropagation();
                                                      setTabPreviewMenuOpen(false);
                                                      setTabPreviewContextOpen(false);
                                                      setTabPreviewDismissed(true);
                                                    }
                                                  }}
                                                  onContextMenu={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    setTabPreviewMenuOpen(false);
                                                    setTabPreviewContextOpen((o) => !o);
                                                  }}
                                                  style={{
                                                    position: "relative",
                                                    zIndex: 1,
                                                    padding: "3px 7px",
                                                    gap: "4px",
                                                    borderRadius: "8px",
                                                    backdropFilter: "blur(10px)",
                                                    WebkitBackdropFilter: "blur(10px)",
                                                    background: previewTabIsDark
                                                      ? "linear-gradient(0deg, rgba(99, 102, 241, 0.16), rgba(99, 102, 241, 0.16)), rgba(15, 23, 42, 0.78)"
                                                      : "linear-gradient(0deg, rgba(99, 102, 241, 0.10), rgba(99, 102, 241, 0.10)), rgba(255, 255, 255, 0.86)",
                                                    color: previewTabIsDark ? "#ffffff" : "#0f172a",
                                                    border: previewTabIsDark
                                                      ? "1px solid rgba(129, 140, 248, 0.32)"
                                                      : "1px solid rgba(99, 102, 241, 0.28)",
                                                    boxShadow: previewTabIsDark
                                                      ? "0 4px 12px rgba(15, 23, 42, 0.36)"
                                                      : "0 4px 10px rgba(15, 23, 42, 0.14)",
                                                  }}
                                                  className="inline-flex items-center text-[8.5px] font-semibold leading-[1.2] whitespace-nowrap cursor-pointer outline-none"
                                                >
                                                  <span
                                                    className={`inline-flex items-center justify-center w-[11px] h-[11px] rounded-[2.5px] shrink-0 ${
                                                      previewTabIsDark ? "bg-transparent" : "bg-[#6366f1]"
                                                    }`}
                                                  >
                                                    <BrandMark
                                                      variant={previewTabIsDark ? "dark" : "glyph"}
                                                      size={11}
                                                    />
                                                  </span>
                                                  <span>Download</span>
                                                  <span
                                                    style={{
                                                      color: previewTabIsDark ? "#cbd5e1" : "#475569",
                                                    }}
                                                    className="text-[7.5px] font-medium"
                                                  >
                                                    {tabPreviewQuality} ▾
                                                  </span>
                                                </button>

                                                {/* Right-click frosted Hide pill */}
                                                {tabPreviewContextOpen && (
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      setTabPreviewContextOpen(false);
                                                      setTabPreviewDismissed(true);
                                                    }}
                                                    style={{
                                                      position: "absolute",
                                                      top: "50%",
                                                      transform: "translateY(-50%)",
                                                      right: barCorner === "right" ? "calc(100% + 5px)" : "auto",
                                                      left: barCorner === "left" ? "calc(100% + 5px)" : "auto",
                                                      background: previewTabIsDark
                                                        ? "linear-gradient(0deg, rgba(99, 102, 241, 0.16), rgba(99, 102, 241, 0.16)), rgba(15, 23, 42, 0.80)"
                                                        : "linear-gradient(0deg, rgba(99, 102, 241, 0.10), rgba(99, 102, 241, 0.10)), rgba(255, 255, 255, 0.88)",
                                                      color: previewTabIsDark ? "#f8fafc" : "#0f172a",
                                                      backdropFilter: "blur(10px)",
                                                      WebkitBackdropFilter: "blur(10px)",
                                                      border: previewTabIsDark
                                                        ? "1px solid rgba(129, 140, 248, 0.34)"
                                                        : "1px solid rgba(99, 102, 241, 0.28)",
                                                      boxShadow: previewTabIsDark
                                                        ? "0 4px 12px rgba(15, 23, 42, 0.35)"
                                                        : "0 4px 12px rgba(15, 23, 42, 0.14)",
                                                    }}
                                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-semibold hover:border-[rgba(99,102,241,0.55)] whitespace-nowrap cursor-pointer z-30"
                                                  >
                                                    <EyeOff className="w-2.5 h-2.5 shrink-0" />
                                                    <span>{isAr ? "إخفاء" : "Hide"}</span>
                                                  </button>
                                                )}

                                                {/* Interactive Download Bar Quality Dropdown */}
                                                <div
                                                  style={{
                                                    position: "absolute",
                                                    top: "calc(100% + 4px)",
                                                    right: barCorner === "left" ? "auto" : "0px",
                                                    left: barCorner === "left" ? "0px" : "auto",
                                                    background: previewTabIsDark
                                                      ? "linear-gradient(155deg, rgba(99, 102, 241, 0.16), rgba(79, 70, 229, 0.10)), rgba(15, 23, 42, 0.72)"
                                                      : "linear-gradient(155deg, rgba(99, 102, 241, 0.12), rgba(129, 140, 248, 0.06)), rgba(255, 255, 255, 0.78)",
                                                    color: previewTabIsDark ? "#F8FAFC" : "#0F172A",
                                                    border: previewTabIsDark
                                                      ? "1px solid rgba(255, 255, 255, 0.18)"
                                                      : "1px solid rgba(15, 23, 42, 0.18)",
                                                    boxShadow: "none",
                                                    backdropFilter: "blur(20px) saturate(165%)",
                                                    WebkitBackdropFilter: "blur(20px) saturate(165%)",
                                                    opacity: tabPreviewMenuOpen ? 1 : 0,
                                                    pointerEvents: tabPreviewMenuOpen ? "auto" : "none",
                                                    transition: "opacity 150ms cubic-bezier(0.22, 1, 0.36, 1)",
                                                    WebkitFontSmoothing: "antialiased",
                                                  }}
                                                  className="min-w-[168px] rounded-[11px] p-1 text-[9.5px] z-30"
                                                >
                                                  <div
                                                    className={`flex items-center gap-1.5 px-1.5 pt-1 pb-1.5 mb-0.5 border-b ${
                                                      previewTabIsDark ? "border-[#a5b4fc]/20" : "border-[#6366f1]/15"
                                                    }`}
                                                  >
                                                    <BrandMark variant="brand" size={12} className="shrink-0" />
                                                    <span
                                                      className={`truncate text-[9px] font-semibold ${
                                                        previewTabIsDark ? "text-[#F8FAFC]" : "text-[#0F172A]"
                                                      }`}
                                                    >
                                                      Sample Video
                                                    </span>
                                                  </div>
                                                  {[
                                                    { badge: "1080p", fmt: "MP4", size: "214 MB", q: "1080p", isAudio: false },
                                                    { badge: "720p", fmt: "MP4", size: "118 MB", q: "720p", isAudio: false },
                                                    { badge: "Audio", fmt: "M4A", size: "14 MB", q: "Audio", isAudio: true },
                                                  ].map((item) => (
                                                    <button
                                                      key={item.badge}
                                                      type="button"
                                                      onClick={() => {
                                                        setTabPreviewQuality(item.q);
                                                        setTabPreviewMenuOpen(false);
                                                      }}
                                                      className={`flex items-center justify-between gap-2 w-full text-left px-1.5 py-1 rounded-[7px] cursor-pointer ${
                                                        previewTabIsDark
                                                          ? "hover:bg-[#6366f1]/[0.22]"
                                                          : "hover:bg-[#6366f1]/[0.12]"
                                                      }`}
                                                    >
                                                      <span className="inline-flex items-center gap-1">
                                                        <span
                                                          className={`px-1 py-0.5 rounded-[4px] text-[8.5px] font-bold leading-none tabular-nums ${
                                                            item.isAudio
                                                              ? previewTabIsDark
                                                                ? "bg-[#06b6d4]/[0.22] text-[#67E8F9]"
                                                                : "bg-[#06b6d4]/[0.14] text-[#0E7490]"
                                                              : previewTabIsDark
                                                              ? "bg-[#6366f1]/[0.28] text-[#C7D2FE]"
                                                              : "bg-[#6366f1]/[0.14] text-[#4338CA]"
                                                          }`}
                                                        >
                                                          {item.badge}
                                                        </span>
                                                        <span
                                                          className={`text-[8.5px] font-semibold ${
                                                            previewTabIsDark ? "text-[#F8FAFC]" : "text-[#0F172A]"
                                                          }`}
                                                        >
                                                          {item.fmt}
                                                        </span>
                                                      </span>
                                                      <span
                                                        className={`text-[8.5px] font-medium tabular-nums ${
                                                          previewTabIsDark ? "text-[#E2E8F0]" : "text-[#334155]"
                                                        }`}
                                                      >
                                                        {item.size}
                                                      </span>
                                                    </button>
                                                  ))}
                                                </div>
                                              </div>
                                            );
                                          })()
                                        )}
                                      </div>

                                      {(draft.videoButtonStyle ?? "watermark") === "watermark" ? (
                                        <div
                                          dir={isAr ? "rtl" : "ltr"}
                                          className="mt-2 flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#64748b] dark:text-[#A1A1AA] text-center"
                                        >
                                            <span>
                                              {isAr
                                                ? "لإخفاء الأيقونة عن الفيديو: انقر بزر الفأرة الأيمن أو بزر العجلة"
                                                : "To hide the icon on video: right-click or middle-click"}
                                            </span>
                                          {watermarkPreviewDismissed && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setWatermarkPreviewDismissed(false);
                                                setWatermarkPreviewContextOpen(false);
                                              }}
                                              className="font-semibold text-[#6366f1] hover:underline cursor-pointer"
                                            >
                                              {isAr ? "إعادة إظهار" : "Restore"}
                                            </button>
                                          )}
                                        </div>
                                      ) : (
                                        <div
                                          dir={isAr ? "rtl" : "ltr"}
                                          className="mt-2 flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#64748b] dark:text-[#A1A1AA] text-center"
                                        >
                                            <span>
                                              {isAr
                                                ? "لإخفاء الشريط عن الفيديو: انقر بزر الفأرة الأيمن أو بزر العجلة"
                                                : "To hide the bar on video: right-click or middle-click"}
                                            </span>
                                          {tabPreviewDismissed && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setTabPreviewDismissed(false);
                                                setTabPreviewMenuOpen(false);
                                                setTabPreviewContextOpen(false);
                                              }}
                                              className="font-semibold text-[#6366f1] hover:underline cursor-pointer"
                                            >
                                              {isAr ? "إعادة إظهار" : "Restore"}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </motion.div>
                              );
                            })()}
                          </AnimatePresence>
                        </div>
                      </SectionCard>

                      {/* Magnet & .torrent Protocol Association */}
                      <SectionCard
                        icon={<Magnet className="w-3.5 h-3.5" />}
                        title={
                          isAr
                            ? "روابط Magnet وملفات .torrent"
                            : "Magnet Links & .torrent Association"
                        }
                        description={
                          magnetStatus?.isDefault
                            ? isAr
                              ? "FluxGet هو البرنامج الافتراضي لفتح روابط التورنت."
                              : "FluxGet is registered as the default handler."
                            : magnetStatus?.currentHandler
                            ? isAr
                              ? `مرتبط حالياً بـ: ${magnetStatus.currentHandler}`
                              : `Currently set to ${magnetStatus.currentHandler}`
                            : isAr
                            ? "اجعل FluxGet يفتح روابط Magnet وملفات .torrent مباشرة."
                            : "Route magnet: links and .torrent files directly into FluxGet."
                        }
                      >
                        <ToggleRow
                          title={
                            isAr
                              ? "الالتقاط التلقائي لروابط Magnet وملفات .torrent"
                              : "Auto-capture magnet: links & .torrent files"
                          }
                          description={
                            isAr
                              ? "عند التفعيل، يتم اعتراض روابط Magnet وتنزيلات .torrent تلقائياً وفتحها في FluxGet."
                              : "When enabled, browser magnet: clicks and .torrent downloads open automatically in FluxGet."
                          }
                          checked={draft.autoCaptureTorrentLinks ?? true}
                          onChange={(autoCaptureTorrentLinks) =>
                            setDraft((prev) => ({ ...prev, autoCaptureTorrentLinks }))
                          }
                        />
                        <ToggleRow
                          title={
                            isAr
                              ? "التحميل التتابعي للتورنت (افتراضي)"
                              : "Sequential torrent downloads (default)"
                          }
                          description={
                            isAr
                              ? "يحمّل أجزاء التورنت بالترتيب من البداية للنهاية لتتمكن من معاينة الملفات مبكراً. يمكنك إيقافه للعودة إلى التحميل العادي (أندر قطعة أولاً)."
                              : "Downloads torrent pieces in order from start to finish so media can be previewed early. Turn off to use standard rarest-first order."
                          }
                          checked={draft.torrentSequentialDefault ?? true}
                          onChange={(torrentSequentialDefault) =>
                            setDraft((prev) => ({ ...prev, torrentSequentialDefault }))
                          }
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 min-w-0">
                          <span className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] min-w-0 flex-1">
                            {isAr
                              ? "تسجيل FluxGet في ويندوز كمُعالج افتراضي لروابط التورنت وملفات .torrent."
                              : "Register FluxGet as the Windows system handler for magnet links & .torrent files."}
                          </span>
                          {(window.fluxRealm?.registerMagnetHandler ||
                            window.fluxRealm?.checkMagnetHandler) && (
                            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                              {magnetStatus?.needsWindowsDefaultPick &&
                                window.fluxRealm?.openDefaultAppsSettings && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      window.fluxRealm?.openDefaultAppsSettings?.()
                                    }
                                    className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>
                                      {isAr
                                        ? "تطبيقات ويندوز الافتراضية"
                                        : "Windows Default Apps"}
                                    </span>
                                  </button>
                                )}
                              <SettingsSwitch
                                checked={Boolean(magnetStatus?.isDefault)}
                                disabled={magnetBusy}
                                onChange={handleToggleMagnetDefault}
                                  ariaLabel={
                                    isAr
                                      ? "تعيين FluxGet كافتراضي لملفات .torrent وروابط Magnet"
                                      : "Set FluxGet as default Windows handler for .torrent & magnet links"
                                  }
                              />
                            </div>
                          )}
                        </div>
                      </SectionCard>

                      {/* Quick Domain Exclusion */}
                      <SectionCard
                        icon={<ShieldBan className="w-3.5 h-3.5 text-rose-500" />}
                        title={
                          isAr
                            ? "استبعاد موقع من اعتراض المتصفح"
                            : "Quick Exclude Domain from Interception"
                        }
                      >
                        <form
                          onSubmit={handleQuickExcludeSubmit}
                          className="p-4 flex flex-wrap sm:flex-nowrap gap-2 min-w-0"
                        >
                          <input
                            type="text"
                            value={excludeDomain}
                            onChange={(e) => setExcludeDomain(e.target.value)}
                            placeholder="example.com"
                            dir="ltr"
                            className={`${inputClass} flex-1 font-mono-tabular`}
                          />
                          <button
                            type="submit"
                            disabled={!excludeDomain.trim()}
                            className="fl-focus inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] disabled:opacity-50 text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition shrink-0"
                          >
                            <ShieldBan className="w-3.5 h-3.5 text-rose-500" />
                            <span>{isAr ? "استبعاد" : "Exclude"}</span>
                          </button>
                        </form>
                      </SectionCard>
                    </>
                  ) : (
                    <SectionCard
                      icon={<ShieldBan className="w-3.5 h-3.5 text-rose-500" />}
                      title={isAr ? "قواعد الاستبعاد" : "Exclusion Rules"}
                      description={
                        isAr
                          ? "استبعاد مواقع أو امتدادات محددة مثل .dat أو .json من الالتقاط التلقائي"
                          : "Exclude domains or file extensions like .dat or .json from browser capture"
                      }
                    >
                      <form
                        onSubmit={handleAddRuleSubmit}
                        className="flex flex-wrap sm:flex-nowrap gap-2.5 p-4 min-w-0"
                      >
                        <SettingsSelect<"domain" | "extension">
                          isAr={isAr}
                          ariaLabel={isAr ? "نوع القاعدة" : "Rule type"}
                          value={ruleType}
                          onChange={(next) => setRuleType(next)}
                          className="sm:w-44 shrink-0"
                          options={[
                            {
                              value: "domain",
                              label: isAr ? "نطاق موقع (Domain)" : "Domain",
                            },
                            {
                              value: "extension",
                              label: isAr ? "امتداد ملف (Extension)" : "Extension",
                            },
                          ]}
                        />

                        <input
                          type="text"
                          required
                          value={pattern}
                          onChange={(e) => setPattern(e.target.value)}
                          placeholder={
                            ruleType === "domain" ? "reddit.com" : ".dat"
                          }
                          dir="ltr"
                          className={`${inputClass} flex-1 font-mono-tabular`}
                        />

                        <button
                          type="submit"
                          className="fl-focus inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#6366f1] hover:bg-[#5558e6] dark:bg-[#6366F1] dark:hover:bg-[#5B5CE6] text-white cursor-pointer transition shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{isAr ? "إضافة قاعدة" : "Add Rule"}</span>
                        </button>
                      </form>

                      <div className="divide-y divide-[#e2e8f0]/75 dark:divide-[#27272A] max-h-64 overflow-y-auto overflow-x-hidden min-w-0">
                        {draftExclusions.length === 0 ? (
                          <div className="px-4 py-6 text-center text-xs text-[#64748b] dark:text-[#A1A1AA]">
                            {isAr
                              ? "لا توجد قواعد استبعاد مضافة حالياً"
                              : "No exclusion rules added yet"}
                          </div>
                        ) : (
                          draftExclusions.map((rule) => (
                            <div
                              key={rule._id}
                              className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs min-w-0"
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <ShieldBan className="w-4 h-4 text-rose-500 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <span
                                    className="font-mono-tabular font-semibold text-[#0f172a] dark:text-[#F4F4F5] truncate block"
                                    dir="ltr"
                                  >
                                    {rule.pattern}
                                  </span>
                                  <span className="text-[11px] text-[#64748b] dark:text-[#A1A1AA]">
                                    {rule.ruleType === "domain"
                                      ? isAr
                                        ? "نطاق"
                                        : "Domain"
                                      : isAr
                                      ? "امتداد"
                                      : "Extension"}
                                  </span>
                                </div>
                              </div>

                              <div className="flex items-center gap-2.5 shrink-0">
                                <SettingsSwitch
                                  checked={rule.enabled}
                                  ariaLabel={rule.pattern}
                                  onChange={(enabled) =>
                                    setDraftExclusions((prev) =>
                                      prev.map((r) =>
                                        r._id === rule._id
                                          ? { ...r, enabled }
                                          : r
                                      )
                                    )
                                  }
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraftExclusions((prev) =>
                                      prev.filter((r) => r._id !== rule._id)
                                    )
                                  }
                                  aria-label={
                                    isAr
                                      ? `حذف ${rule.pattern}`
                                      : `Delete ${rule.pattern}`
                                  }
                                  className="fl-focus p-1.5 rounded-lg hover:bg-rose-500/10 text-rose-500 cursor-pointer transition"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </SectionCard>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Footer */}
            <div className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 border-t border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B]">
              <button
                type="button"
                onClick={handleCancel}
                className="fl-focus px-4 py-2 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={!hasUnsavedChanges}
                onClick={() => handleSave(false)}
                className="fl-focus px-4 py-2 text-xs font-semibold rounded-lg border border-[#6366f1] dark:border-[#6366F1] text-[#6366f1] dark:text-[#A5B4FC] hover:bg-[#eef2ff] dark:hover:bg-[#6366F1]/14 disabled:opacity-45 disabled:pointer-events-none disabled:cursor-not-allowed cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                {t.apply}
              </button>
              <button
                type="button"
                onClick={() => handleSave(true)}
                className="fl-focus px-4 py-2 text-xs font-semibold rounded-lg bg-[#6366f1] hover:bg-[#5558e6] dark:bg-[#6366F1] dark:hover:bg-[#5B5CE6] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                {t.ok}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
