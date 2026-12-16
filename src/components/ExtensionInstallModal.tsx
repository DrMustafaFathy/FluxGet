import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  CheckCircle2,
  Chrome,
  Compass,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { DetectedBrowserInfo, Locale } from "../types/app";
import { BrandMark } from "./fluent/BrandMark";

interface ExtensionInstallModalProps {
  isOpen: boolean;
  locale: Locale;
  extensionConnected: boolean;
  browsers: DetectedBrowserInfo[];
  extensionDir: string;
  isFirstRun?: boolean;
  onClose: () => void;
  onDontShowAgain?: () => void;
  onRefreshBrowsers?: () => Promise<void> | void;
}

function getBrowserIcon(id: string) {
  switch (id.toLowerCase()) {
    case "firefox":
      return <Compass className="w-4 h-4 text-amber-500 shrink-0" />;
    case "edge":
      return <Globe className="w-4 h-4 text-emerald-500 shrink-0" />;
    case "brave":
      return <Globe className="w-4 h-4 text-orange-500 shrink-0" />;
    case "opera":
      return <Globe className="w-4 h-4 text-rose-500 shrink-0" />;
    case "vivaldi":
      return <Globe className="w-4 h-4 text-red-500 shrink-0" />;
    default:
      return <Chrome className="w-4 h-4 text-[#6366f1] dark:text-[#818CF8] shrink-0" />;
  }
}

export const ExtensionInstallModal: React.FC<ExtensionInstallModalProps> = ({
  isOpen,
  locale,
  extensionConnected,
  browsers,
  extensionDir,
  isFirstRun = false,
  onClose,
  onDontShowAgain,
  onRefreshBrowsers,
}) => {
  const isAr = locale === "ar";
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [launchedId, setLaunchedId] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setLaunchingId(null);
      setLaunchedId(null);
      setCopiedPath(false);
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onFocus = () => {
      void onRefreshBrowsers?.();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focus", onFocus);
    let lastConnectedKey = "";
    const unsubBridge = window.fluxRealm?.onBridgeStatus?.((st) => {
      if (Array.isArray(st?.connectedBrowsers)) {
        const key = st.connectedBrowsers.join(",");
        if (key !== lastConnectedKey) {
          lastConnectedKey = key;
          void onRefreshBrowsers?.();
        }
      }
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focus", onFocus);
      unsubBridge?.();
    };
  }, [isOpen, onClose, onRefreshBrowsers]);

  const handleLaunchBrowser = async (browserId: string) => {
    if (!window.fluxRealm?.launchExtensionSetup) return;
    setLaunchingId(browserId);
    try {
      const res = await window.fluxRealm.launchExtensionSetup({ browserId });
      if (res?.ok) {
        setLaunchedId(browserId);
      }
    } finally {
      setLaunchingId(null);
    }
  };

  const handleCopyPath = async () => {
    if (!extensionDir) return;
    let ok = false;
    if (window.fluxRealm?.writeClipboardText) {
      ok = await window.fluxRealm.writeClipboardText(extensionDir).catch(() => false);
    }
    if (!ok && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(extensionDir).catch(() => {});
      ok = true;
    }
    if (ok) {
      setCopiedPath(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedPath(false), 1800);
    }
  };

  const handleRefresh = async () => {
    if (!onRefreshBrowsers) return;
    setRefreshing(true);
    try {
      await onRefreshBrowsers();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-[540px] max-w-[94vw] rounded-2xl border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] text-[#0f172a] dark:text-[#F4F4F5] shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#1F1F23]">
              <div className="flex items-center gap-2.5 min-w-0">
                <BrandMark size={24} />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold truncate">
                    {isAr ? "تثبيت إضافة المتصفح" : "Install Browser Extension"}
                  </h2>
                  <p className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] truncate">
                    {isAr
                      ? "لالتقاط التنزيلات وزر التحميل الذكي على الفيديوهات"
                      : "Capture browser downloads & smart video download overlays"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="fl-focus p-1.5 rounded-lg text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5] hover:bg-[#e2e8f0]/60 dark:hover:bg-[#27272A] cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4">
              {extensionConnected ? (
                <div className="flex items-center gap-3 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-500" />
                  <div className="min-w-0 text-xs leading-relaxed">
                    <div className="font-semibold">
                      {isAr ? "الإضافة متصلة وتعمل بنجاح!" : "Extension is connected and active!"}
                    </div>
                    <div className="text-[11px] opacity-85 mt-0.5">
                      {isAr
                        ? "أصبح FluxGet متصلاً بمتصفحك وجاهزاً لالتقاط الروابط والفيديوهات."
                        : "FluxGet is paired with your browser and ready to intercept downloads and videos."}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#eef2ff] dark:bg-[#6366F1]/12 border border-[#6366f1]/25 dark:border-[#6366F1]/30 text-xs text-[#3730a3] dark:text-[#C7D2FE]">
                  <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-[#6366f1] dark:text-[#818CF8]" />
                  <div className="space-y-1 leading-relaxed">
                    <div className="font-semibold">
                      {isAr
                        ? "تثبيت موجه بضغطة واحدة — بدون البحث عن المجلدات"
                        : "Guided 1-click setup — no manual folder browsing"}
                    </div>
                    <div className="text-[11px] opacity-90">
                      {isAr
                        ? "اختر متصفحك بالأسفل؛ سيقوم FluxGet بنسخ مسار الإضافة تلقائياً، وفتح صفحة الإضافات في متصفحك مع نافذة مساعدة صغيرة. وتحديثات البرنامج القادمة تحدّث الإضافة تلقائياً دون إعادة إضافتها."
                        : "Pick your browser below; FluxGet copies the extension path automatically, opens your browser extensions page, and floats a tiny guide. Future app updates update Chromium extension files automatically."}
                    </div>
                  </div>
                </div>
              )}

              {/* Detected Browsers List */}
              <div className="rounded-xl border border-[#e2e8f0] dark:border-[#27272A] divide-y divide-[#e2e8f0] dark:divide-[#27272A] overflow-hidden bg-[#f8fafc]/60 dark:bg-[#111113]/60 max-h-[250px] overflow-y-auto">
                {browsers.length > 0 ? (
                  browsers.map((b) => {
                    const busy = launchingId === b.id;
                    const launched = launchedId === b.id;
                    return (
                      <div
                        key={b.id}
                        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="w-8 h-8 rounded-lg bg-[#ffffff] dark:bg-[#18181B] border border-[#e2e8f0] dark:border-[#27272A] grid place-items-center shrink-0">
                            {getBrowserIcon(b.id)}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#0f172a] dark:text-[#F4F4F5] truncate">
                              {b.name}
                            </div>
                            <div className="text-[11px] text-[#64748b] dark:text-[#A1A1AA] flex items-center gap-1.5 mt-0.5">
                              {b.extensionInstalled ? (
                                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                  <Check className="w-3 h-3" />
                                  {isAr ? "مثبّت في المتصفح" : "Installed in browser"}
                                </span>
                              ) : (
                                <span>
                                  {b.id === "firefox"
                                    ? isAr
                                      ? "تثبيت مؤقت عبر about:debugging"
                                      : "Temporary add-on via about:debugging"
                                    : isAr
                                    ? "جاهز للتثبيت المباشر (Load unpacked)"
                                    : "Ready for quick setup (Load unpacked)"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleLaunchBrowser(b.id)}
                          className={`fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                            b.extensionInstalled
                              ? "border border-[#e2e8f0] dark:border-[#27272A] bg-[#ffffff] dark:bg-[#18181B] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5]"
                              : launched
                              ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                              : "bg-[#6366f1] hover:bg-[#4f46e5] text-white shadow-xs"
                          }`}
                        >
                          {launched ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <ExternalLink className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {busy
                              ? isAr
                                ? "جارٍ الفتح..."
                                : "Opening..."
                              : launched
                              ? isAr
                                ? "تم الفتح والنسخ"
                                : "Opened & Copied"
                              : b.extensionInstalled
                              ? isAr
                                ? "إعادة التوجيه"
                                : "Open Extensions"
                              : isAr
                              ? `تثبيت في ${b.name}`
                              : `Install in ${b.name}`}
                          </span>
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <div className="p-4 text-center text-xs text-[#64748b] dark:text-[#A1A1AA]">
                    {isAr
                      ? "لم يتم العثور على متصفح مثبّت تلقائياً؛ يمكنك نسخ المسار أو فتح المجلد وإضافته يدوياً من صفحة إضافات متصفحك."
                      : "No installed browser detected automatically. Copy the path or open the folder to load it in your browser extensions page."}
                  </div>
                )}
              </div>

              {/* Utility Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyPath()}
                    disabled={!extensionDir}
                    className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition-colors disabled:opacity-50"
                  >
                    {copiedPath ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#6366f1]" />
                    )}
                    <span>
                      {copiedPath
                        ? isAr
                          ? "تم نسخ المسار"
                          : "Path Copied"
                        : isAr
                        ? "نسخ مسار الإضافة"
                        : "Copy Path"}
                    </span>
                  </button>

                  {window.fluxRealm?.openExtensionFolder && (
                    <button
                      type="button"
                      onClick={() => void window.fluxRealm?.openExtensionFolder?.()}
                      className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#0f172a] dark:text-[#F4F4F5] cursor-pointer transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[#6366f1]" />
                      <span>{isAr ? "فتح المجلد" : "Open Folder"}</span>
                    </button>
                  )}

                  {onRefreshBrowsers && (
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => void handleRefresh()}
                      className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#111113] hover:bg-[#eef2f6] dark:hover:bg-[#1F1F23] text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5] cursor-pointer transition-colors disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                      <span>{isAr ? "تحديث الحالة" : "Refresh"}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-[#e2e8f0] dark:border-[#27272A] bg-[#f8fafc] dark:bg-[#1F1F23]">
              {isFirstRun && !extensionConnected && onDontShowAgain ? (
                <button
                  type="button"
                  onClick={onDontShowAgain}
                  className="fl-focus px-3 py-1.5 text-xs font-medium rounded-lg text-[#64748b] dark:text-[#A1A1AA] hover:text-[#0f172a] dark:hover:text-[#F4F4F5] hover:bg-[#e2e8f0]/60 dark:hover:bg-[#27272A] cursor-pointer transition-colors"
                >
                  {isAr ? "عدم الإظهار مجدداً" : "Don't show again"}
                </button>
              ) : (
                <span />
              )}

              <button
                type="button"
                onClick={onClose}
                className="fl-focus px-4 py-1.5 text-xs font-semibold rounded-lg bg-[#0f172a] dark:bg-[#F4F4F5] text-white dark:text-[#111113] hover:opacity-90 cursor-pointer transition-opacity"
              >
                {extensionConnected
                  ? isAr
                    ? "تم"
                    : "Done"
                  : isFirstRun
                  ? isAr
                    ? "تخطي الآن"
                    : "Skip for Now"
                  : isAr
                  ? "إغلاق"
                  : "Close"}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
