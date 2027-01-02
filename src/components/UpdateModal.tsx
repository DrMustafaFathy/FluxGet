import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowUpCircle,
  BadgeCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  X,
} from "lucide-react";
import { AppUpdateProgressPayload, Locale } from "../types/app";
import { formatBytes, formatSpeed } from "../utils/formatters";
import {
  APP_VERSION,
  checkForFluxGetUpdate,
  getRunningAppVersion,
  GITHUB_RELEASES_PAGE,
  UpdateCheckResult,
} from "../utils/updater";
import { BrandMark } from "./fluent/BrandMark";

export interface StartAutoUpdateParams {
  url: string;
  version: string;
  fileName?: string;
  expectedSha256?: string;
  isPayloadZip: boolean;
}

interface UpdateModalProps {
  locale: Locale;
  isOpen: boolean;
  onClose: () => void;
  updateState: AppUpdateProgressPayload;
  onStartAutoUpdate: (params: StartAutoUpdateParams) => void;
  onRestartToApply: () => void;
  onStatusResolved?: (hasUpdate: boolean, latestVersion?: string) => void;
}

const COPY = {
  ar: {
    title: "التحقق من التحديثات",
    installedPrefix: "الإصدار المثبت",
    checking: "جارٍ التحقق من توفر تحديثات على GitHub...",
    upToDate: "تطبيق FluxGet محدّث لأحدث إصدار",
    upToDateSub: "لا توجد تحديثات جديدة متاحة في الوقت الحالي.",
    updateAvailable: "يتوفر تحديث جديد",
    updateSub:
      "سيقوم FluxGet بتحميل التحديث وتجهيزه بصمت في الخلفية، ثم يخبرك عند جاهزيته لإعادة التشغيل.",
    updateNow: "تحديث تلقائي",
    updatingInBg: "جارٍ التحديث في الخلفية...",
    readyBanner: "اكتمل تجهيز التحديث! أعد تشغيل البرنامج لتفعيل الإصدار الجديد.",
    restartNow: "إعادة تشغيل البرنامج",
    openReleases: "صفحة الإصدارات",
    checkAgain: "فحص مجدداً",
    close: "إغلاق",
    notesHeading: "ملاحظات الإصدار",
    fullChangelog: "سجل التغييرات الكامل",
    failTitle: "تعذر الاتصال بخادم التحديثات",
  },
  en: {
    title: "Check for Updates",
    installedPrefix: "Installed",
    checking: "Checking GitHub releases for FluxGet updates...",
    upToDate: "FluxGet is up to date",
    upToDateSub: "You are already running the latest available version.",
    updateAvailable: "A new update is available",
    updateSub:
      "FluxGet will download and stage the update silently in the background, then notify you when it is ready to restart.",
    updateNow: "Update Automatically",
    updatingInBg: "Updating in background...",
    readyBanner: "Update staged and ready! Restart FluxGet to finish installing.",
    restartNow: "Restart App",
    openReleases: "Releases Page",
    checkAgain: "Check Again",
    close: "Close",
    notesHeading: "RELEASE NOTES",
    fullChangelog: "Full Changelog",
    failTitle: "Could not reach update server",
  },
} as const;

export const UpdateModal: React.FC<UpdateModalProps> = ({
  locale,
  isOpen,
  onClose,
  updateState,
  onStartAutoUpdate,
  onRestartToApply,
  onStatusResolved,
}) => {
  const t = COPY[locale];
  const [checking, setChecking] = useState(false);
  const [currentVersion, setCurrentVersion] = useState(APP_VERSION);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const checkSeqRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const onStatusResolvedRef = useRef(onStatusResolved);
  onStatusResolvedRef.current = onStatusResolved;
  const wasOpenRef = useRef(false);

  const isUpdateRunning =
    updateState.stage === "downloading" ||
    updateState.stage === "verifying" ||
    updateState.stage === "extracting" ||
    updateState.stage === "restarting";

  const isUpdateReady = updateState.stage === "ready";

  const runCheck = useCallback(async () => {
    const seq = ++checkSeqRef.current;
    setChecking(true);
    try {
      const ver = await getRunningAppVersion();
      if (!isOpenRef.current || checkSeqRef.current !== seq) return;
      setCurrentVersion(ver);
      const res = await checkForFluxGetUpdate(ver);
      if (!isOpenRef.current || checkSeqRef.current !== seq) return;
      setResult(res);
      if (res.ok) {
        onStatusResolvedRef.current?.(res.hasUpdate, res.latestVersion);
      }
    } finally {
      if (checkSeqRef.current === seq) {
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      void runCheck();
    } else if (!isOpen && wasOpenRef.current) {
      checkSeqRef.current += 1;
      setChecking(false);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, runCheck]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const actionUrl = result?.payloadUrl || result?.downloadUrl;
  const changelogUrl = result?.latestVersion
    ? `https://github.com/DrMustafaFathy/FluxGet/commits/v${result.latestVersion}`
    : result?.htmlUrl || GITHUB_RELEASES_PAGE;
  const changelogLabel = result?.latestVersion
    ? `github.com/DrMustafaFathy/FluxGet/commits/v${result.latestVersion}`
    : "github.com/DrMustafaFathy/FluxGet/releases";

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t.title}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[520px] rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--fl-stroke)]">
              <div className="flex items-center gap-2.5">
                <ArrowUpCircle className="w-[18px] h-[18px] text-[var(--cp-primary-container)]" />
                <h2 className="text-[15.5px] font-bold tracking-tight">{t.title}</h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={t.close}
                className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Stacked Cards Body */}
            <div className="p-6 space-y-4">
              {/* Card 1: App & Version Summary */}
              <div className="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="shrink-0">
                    <BrandMark size={40} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[15px] font-bold text-[var(--fl-text)] leading-tight">
                      FluxGet
                    </div>
                    <div className="text-[12.5px] text-[var(--fl-sub)] mt-0.5">
                      {t.installedPrefix}{" "}
                      <span className="font-mono-tabular text-[var(--fl-text)]" dir="ltr">
                        v{currentVersion}
                      </span>
                    </div>
                  </div>
                </div>
                {result?.ok && (
                  <span
                    dir="ltr"
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-mono-tabular font-semibold shrink-0 ${
                      result.hasUpdate
                        ? "bg-[#6EE7B7]/85 text-[#064E3B] dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-500/30"
                        : "bg-[var(--fl-bg)] text-[var(--fl-sub)] border border-[var(--fl-stroke)]"
                    }`}
                  >
                    <BadgeCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>v{result.latestVersion}</span>
                  </span>
                )}
              </div>

              {/* Active Background Update Progress */}
              {isUpdateRunning && (
                <div className="px-4 py-3.5 rounded-2xl border border-[#2563EB]/30 bg-[#2563EB]/10 space-y-2">
                  <div className="flex items-center justify-between text-[13px] font-semibold text-[var(--fl-text)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                      <span>{t.updatingInBg}</span>
                    </span>
                    <span className="font-mono-tabular" dir="ltr">
                      {Math.round(updateState.pct)}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--fl-recessed)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#2563EB] transition-[width] duration-200"
                      style={{ width: `${Math.max(0, Math.min(100, updateState.pct))}%` }}
                    />
                  </div>
                  {typeof updateState.downloadedBytes === "number" &&
                    updateState.downloadedBytes > 0 && (
                      <div
                        className="flex items-center justify-between text-[11.5px] font-mono-tabular text-[var(--fl-sub)]"
                        dir="ltr"
                      >
                        <span>
                          {formatBytes(updateState.downloadedBytes)}
                          {typeof updateState.totalBytes === "number" && updateState.totalBytes > 0
                            ? ` / ${formatBytes(updateState.totalBytes)}`
                            : ""}
                        </span>
                        {typeof updateState.speedBps === "number" && updateState.speedBps > 0 && (
                          <span>{formatSpeed(updateState.speedBps)}</span>
                        )}
                      </div>
                    )}
                </div>
              )}

              {/* Ready to Restart Banner */}
              {isUpdateReady && (
                <div className="px-4 py-3.5 rounded-2xl border border-emerald-500/40 bg-emerald-500/12 flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <p className="text-[13px] font-medium text-emerald-800 dark:text-emerald-200 leading-relaxed">
                    {t.readyBanner}
                  </p>
                </div>
              )}

              {/* Card 2: Status Banner */}
              <div className="min-h-[88px] flex flex-col justify-center">
              {checking && !result ? (
                <div className="min-h-[88px] px-4 py-5 flex flex-col items-center justify-center gap-2 text-[12.5px] text-[var(--fl-sub)] rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/60">
                  <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
                  <span>{t.checking}</span>
                </div>
              ) : checking && result ? (
                <div className="min-h-[88px] px-4 py-3.5 rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-center justify-center gap-2.5 text-[12.5px] text-[var(--fl-sub)] transition-opacity duration-200">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] shrink-0" />
                  <span>{t.checking}</span>
                </div>
              ) : result && !result.ok ? (
                <div className="px-4 py-3.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 space-y-1">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-700 dark:text-amber-300">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{t.failTitle}</span>
                  </div>
                  {result.error && (
                    <p className="text-[11.5px] font-mono-tabular text-[var(--fl-sub)] ps-6" dir="ltr">
                      {result.error}
                    </p>
                  )}
                </div>
              ) : result?.hasUpdate ? (
                <>
                  {!isUpdateRunning && !isUpdateReady && (
                    <div className="px-4 py-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/12 space-y-1.5">
                      <div className="flex items-center gap-2 text-[13.5px] font-bold text-[#047857] dark:text-emerald-300">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {t.updateAvailable} (v{result.latestVersion})
                        </span>
                      </div>
                      <p className="text-[12.5px] text-[var(--fl-sub)] leading-relaxed ps-6">
                        {t.updateSub}
                      </p>
                    </div>
                  )}

                  {/* Card 3: Release Notes */}
                  <div className="rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] px-4 py-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold tracking-wider uppercase text-[var(--fl-sub)]">
                        {t.notesHeading}
                      </span>
                      <span
                        className="text-[11.5px] font-mono-tabular text-[var(--fl-sub)]"
                        dir="ltr"
                      >
                        v{result.latestVersion}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[13.5px] font-bold text-[var(--fl-text)]">
                        {t.fullChangelog}
                      </div>
                      <a
                        href={changelogUrl}
                        target="_blank"
                        rel="noreferrer"
                        dir="ltr"
                        className="inline-flex items-center gap-1.5 text-[12px] font-mono-tabular text-[#2563EB] dark:text-[#60A5FA] hover:underline break-all"
                      >
                        <span>{changelogLabel}</span>
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                    </div>

                    {result.releaseNotes &&
                      result.releaseNotes.trim() &&
                      !result.releaseNotes.toLowerCase().includes("full changelog") && (
                        <pre
                          className="text-[12px] text-[var(--fl-sub)] whitespace-pre-wrap max-h-28 overflow-y-auto font-sans leading-relaxed pt-2 border-t border-[var(--fl-stroke)]/70"
                          dir="auto"
                        >
                          {result.releaseNotes.trim()}
                        </pre>
                      )}
                  </div>
                </>
              ) : (
                <div className="px-4 py-3.5 rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-semibold text-[var(--fl-text)]">{t.upToDate}</div>
                    <p className="text-[12px] text-[var(--fl-sub)]">{t.upToDateSub}</p>
                  </div>
                </div>
              )}
              </div>
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-6 py-3.5 border-t border-[var(--fl-stroke)]">
              <a
                href={result?.htmlUrl || GITHUB_RELEASES_PAGE}
                target="_blank"
                rel="noreferrer"
                className="fl-focus inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--fl-sub)] hover:text-[var(--fl-text)] transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{t.openReleases}</span>
              </a>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={checking || isUpdateRunning}
                  onClick={() => void runCheck()}
                  className="fl-focus inline-flex items-center gap-1.5 h-9 px-3.5 text-[12.5px] font-semibold rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                  <span>{t.checkAgain}</span>
                </button>

                {isUpdateReady ? (
                  <button
                    type="button"
                    onClick={onRestartToApply}
                    className="fl-focus inline-flex items-center gap-1.5 h-9 px-4 text-[12.5px] font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-colors"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    <span>{t.restartNow}</span>
                  </button>
                ) : result?.hasUpdate && actionUrl && !isUpdateRunning ? (
                  <button
                    type="button"
                    onClick={() => {
                      const isPayload = Boolean(result.payloadUrl);
                      onStartAutoUpdate({
                        url: actionUrl,
                        version: result.latestVersion,
                        fileName: isPayload ? result.payloadFileName : result.downloadFileName,
                        expectedSha256: isPayload ? result.payloadSha256 : result.sha256,
                        isPayloadZip: isPayload,
                      });
                      onClose();
                    }}
                    className="fl-focus inline-flex items-center gap-1.5 h-9 px-4 text-[12.5px] font-semibold rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{t.updateNow}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="fl-focus h-9 px-4 text-[12.5px] font-semibold rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer transition-colors"
                  >
                    {t.close}
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
