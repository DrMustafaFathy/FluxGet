import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowUpCircle,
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
    current: "الإصدار المثبت",
    latest: "أحدث إصدار",
    checking: "جارٍ التحقق من توفر تحديثات على GitHub...",
    upToDate: "تطبيق FluxGet محدّث لأحدث إصدار",
    upToDateSub: "لا توجد تحديثات جديدة متاحة في الوقت الحالي.",
    updateAvailable: "يتوفر تحديث جديد للبرنامج!",
    updateSub:
      "بمجرد الموافقة سيتم تحميل التحديث وتجهيزه تلقائياً في الخلفية دون التأثير على عملك، ثم سيُطلب منك إعادة التشغيل فقط.",
    updateNow: "تحديث تلقائي الآن",
    updatingInBg: "جارٍ التحديث في الخلفية...",
    readyBanner: "اكتمل تجهيز التحديث! أعد تشغيل البرنامج لتفعيل الإصدار الجديد.",
    restartNow: "إعادة تشغيل البرنامج",
    openReleases: "صفحة الإصدارات",
    checkAgain: "فحص مرة أخرى",
    close: "إغلاق",
    notes: "ملاحظات الإصدار",
    failTitle: "تعذر الاتصال بخادم التحديثات",
  },
  en: {
    title: "Check for Updates",
    current: "Installed version",
    latest: "Latest version",
    checking: "Checking GitHub releases for FluxGet updates...",
    upToDate: "FluxGet is up to date",
    upToDateSub: "You are already running the latest available version.",
    updateAvailable: "A new update is available!",
    updateSub:
      "Once confirmed, FluxGet will download and stage the update silently in the background, then notify you to restart.",
    updateNow: "Update Automatically",
    updatingInBg: "Updating in background...",
    readyBanner: "Update staged and ready! Restart FluxGet to finish installing.",
    restartNow: "Restart App",
    openReleases: "Releases Page",
    checkAgain: "Check Again",
    close: "Close",
    notes: "Release Notes",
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
        onStatusResolved?.(res.hasUpdate, res.latestVersion);
      }
    } finally {
      if (checkSeqRef.current === seq) {
        setChecking(false);
      }
    }
  }, [onStatusResolved]);

  useEffect(() => {
    if (isOpen) {
      void runCheck();
    } else {
      checkSeqRef.current += 1;
      setChecking(false);
    }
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
            aria-label={t.title}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <div className="flex items-center gap-2">
                <ArrowUpCircle className="w-4 h-4 text-[var(--fl-accent)]" />
                <h2 className="text-sm font-semibold">{t.title}</h2>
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

            <div className="p-5 space-y-4">
              {/* Brand & Installed Version Banner */}
              <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]">
                <div className="flex items-center gap-3">
                  <BrandMark size={34} />
                  <div>
                    <div className="text-sm font-bold text-[var(--fl-text)]">FluxGet</div>
                    <div className="text-[11px] text-[var(--fl-sub)]">
                      {t.current}:{" "}
                      <span className="font-mono-tabular font-semibold text-[var(--fl-text)]" dir="ltr">
                        v{currentVersion}
                      </span>
                    </div>
                  </div>
                </div>
                {result?.ok && (
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-mono-tabular font-semibold border ${
                      result.hasUpdate
                        ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-500"
                        : "border-[var(--fl-stroke)] bg-[var(--fl-bg)] text-[var(--fl-sub)]"
                    }`}
                    dir="ltr"
                  >
                    v{result.latestVersion}
                  </span>
                )}
              </div>

              {/* Active Background Update Progress */}
              {isUpdateRunning && (
                <div className="p-3.5 rounded-xl border border-[var(--fl-accent)]/35 bg-[var(--fl-accent-soft)] space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-[var(--fl-text)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)]" />
                      <span>{t.updatingInBg}</span>
                    </span>
                    <span className="font-mono-tabular" dir="ltr">
                      {Math.round(updateState.pct)}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--fl-recessed)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--fl-accent)] transition-[width] duration-200"
                      style={{ width: `${Math.max(0, Math.min(100, updateState.pct))}%` }}
                    />
                  </div>
                  {typeof updateState.downloadedBytes === "number" &&
                    updateState.downloadedBytes > 0 && (
                      <div
                        className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--fl-sub)]"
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
                <div className="p-3.5 rounded-xl border border-emerald-500/40 bg-emerald-500/12 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                    <p className="text-xs font-medium text-emerald-600 dark:text-emerald-300 leading-relaxed">
                      {t.readyBanner}
                    </p>
                  </div>
                </div>
              )}

              {/* Check Status */}
              {checking ? (
                <div className="py-8 flex flex-col items-center justify-center gap-2.5 text-xs text-[var(--fl-sub)]">
                  <Loader2 className="w-6 h-6 animate-spin text-[var(--fl-accent)]" />
                  <span>{t.checking}</span>
                </div>
              ) : result && !result.ok ? (
                <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-600 dark:text-amber-300">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{t.failTitle}</span>
                  </div>
                  {result.error && (
                    <p className="text-[11px] font-mono-tabular text-[var(--fl-sub)]" dir="ltr">
                      {result.error}
                    </p>
                  )}
                </div>
              ) : result?.hasUpdate ? (
                <div className="space-y-3">
                  {!isUpdateRunning && !isUpdateReady && (
                    <div className="p-3.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-300">
                        <ArrowUpCircle className="w-4 h-4 shrink-0" />
                        <span>
                          {t.updateAvailable} (v{result.latestVersion})
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[var(--fl-sub)] leading-relaxed">
                        {t.updateSub}
                      </p>
                    </div>
                  )}

                  {result.releaseNotes && (
                    <div className="rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/70 p-3 space-y-1">
                      <div className="text-[11px] font-medium text-[var(--fl-sub)]">{t.notes}</div>
                      <pre
                        className="text-[11px] text-[var(--fl-text)] whitespace-pre-wrap max-h-32 overflow-y-auto font-sans leading-relaxed"
                        dir="auto"
                      >
                        {result.releaseNotes}
                      </pre>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-3.5 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/60 flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-[var(--fl-text)]">{t.upToDate}</div>
                    <p className="text-[11px] text-[var(--fl-sub)]">{t.upToDateSub}</p>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                <a
                  href={result?.htmlUrl || GITHUB_RELEASES_PAGE}
                  target="_blank"
                  rel="noreferrer"
                  className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t.openReleases}</span>
                </a>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={checking || isUpdateRunning}
                    onClick={() => void runCheck()}
                    className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
                    <span>{t.checkAgain}</span>
                  </button>

                  {isUpdateReady ? (
                    <button
                      type="button"
                      onClick={onRestartToApply}
                      className="fl-focus inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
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
                      className="fl-focus inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{t.updateNow}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onClose}
                      className="fl-focus px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                    >
                      {t.close}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
