import React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  Loader2,
  RotateCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { AppUpdateProgressPayload, Locale } from "../types/app";
import { formatBytes, formatSpeed } from "../utils/formatters";

interface UpdateToastProps {
  locale: Locale;
  state: AppUpdateProgressPayload;
  visible: boolean;
  onDismiss: () => void;
  onRestart: () => void;
  onRetry?: () => void;
  onOpenModal?: () => void;
}

const COPY = {
  ar: {
    downloading: "جارٍ تنزيل التحديث",
    verifying: "جارٍ التحقق من سلامة الحزمة",
    extracting: "جارٍ تثبيت وتجهيز التحديث",
    readyTitle: "اكتمل تحديث FluxGet",
    readySub: "كل ما عليك هو إعادة تشغيل البرنامج لتطبيق الإصدار الجديد.",
    restarting: "جارٍ إعادة تشغيل FluxGet...",
    errorTitle: "تعذر إكمال التحديث التلقائي",
    restartNow: "إعادة تشغيل البرنامج",
    later: "لاحقاً",
    retry: "إعادة المحاولة",
    hide: "إخفاء الإشعار",
    details: "التفاصيل",
  },
  en: {
    downloading: "Downloading update",
    verifying: "Verifying package integrity",
    extracting: "Installing & staging update",
    readyTitle: "FluxGet Update Ready",
    readySub: "Restart FluxGet to finish applying the new version.",
    restarting: "Restarting FluxGet...",
    errorTitle: "Automatic update failed",
    restartNow: "Restart App",
    later: "Later",
    retry: "Retry",
    hide: "Hide",
    details: "Details",
  },
} as const;

export const UpdateToast: React.FC<UpdateToastProps> = ({
  locale,
  state,
  visible,
  onDismiss,
  onRestart,
  onRetry,
  onOpenModal,
}) => {
  const t = COPY[locale];
  const shouldShow = visible && state.stage !== "idle";

  // Position in the bottom corner OPPOSITE the FluxNav sidebar:
  // RTL (ar): FluxNav is on the right -> toast sits bottom-left
  // LTR (en): FluxNav is on the left  -> toast sits bottom-right
  const cornerClass = locale === "ar" ? "bottom-4 left-4" : "bottom-4 right-4";

  const isWorking =
    state.stage === "downloading" ||
    state.stage === "verifying" ||
    state.stage === "extracting";

  const statusTitle =
    state.stage === "downloading"
      ? t.downloading
      : state.stage === "verifying"
      ? t.verifying
      : state.stage === "extracting"
      ? t.extracting
      : state.stage === "ready"
      ? t.readyTitle
      : state.stage === "restarting"
      ? t.restarting
      : t.errorTitle;

  const pct = Math.max(0, Math.min(100, Math.round(state.pct || 0)));

  return (
    <AnimatePresence>
      {shouldShow && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className={`fixed ${cornerClass} z-40 w-[336px] max-w-[calc(100vw-2rem)] rounded-2xl fl-glass-modal text-[var(--fl-text)] p-3.5 shadow-xl`}
        >
          <div className="flex items-start gap-2.5">
            <div
              className={`w-8 h-8 rounded-xl shrink-0 flex items-center justify-center border ${
                state.stage === "ready"
                  ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-500"
                  : state.stage === "error"
                  ? "bg-rose-500/15 border-rose-500/35 text-rose-500"
                  : "bg-[var(--fl-accent-soft)] border-[var(--fl-accent)]/30 text-[var(--fl-accent)]"
              }`}
            >
              {state.stage === "ready" ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : state.stage === "error" ? (
                <AlertCircle className="w-4 h-4" />
              ) : state.stage === "verifying" ? (
                <ShieldCheck className="w-4 h-4 animate-pulse" />
              ) : state.stage === "restarting" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ArrowDownToLine className="w-4 h-4 animate-bounce" />
              )}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--fl-text)] truncate">
                  {statusTitle}{" "}
                  {state.version && state.stage !== "restarting" && (
                    <span className="font-mono-tabular text-[11px] text-[var(--fl-sub)]" dir="ltr">
                      v{state.version}
                    </span>
                  )}
                </div>
                {state.stage !== "restarting" && (
                  <button
                    type="button"
                    onClick={onDismiss}
                    aria-label={t.hide}
                    className="fl-focus w-6 h-6 inline-flex items-center justify-center rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {isWorking && (
                <div className="mt-2 space-y-1.5">
                  <div className="w-full h-1.5 rounded-full bg-[var(--fl-recessed)] border border-[var(--fl-stroke)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--fl-accent)] transition-[width] duration-200 ease-out"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[var(--fl-sub)]">
                    <span>
                      {state.stage === "downloading" &&
                      typeof state.downloadedBytes === "number" &&
                      state.downloadedBytes > 0 ? (
                        <span dir="ltr">
                          {formatBytes(state.downloadedBytes)}
                          {typeof state.totalBytes === "number" && state.totalBytes > 0
                            ? ` / ${formatBytes(state.totalBytes)}`
                            : ""}
                        </span>
                      ) : (
                        <span>{statusTitle}</span>
                      )}
                    </span>
                    <div className="flex items-center gap-2" dir="ltr">
                      {state.stage === "downloading" &&
                        typeof state.speedBps === "number" &&
                        state.speedBps > 0 && <span>{formatSpeed(state.speedBps)}</span>}
                      <span className="font-semibold text-[var(--fl-text)]">{pct}%</span>
                    </div>
                  </div>
                </div>
              )}

              {state.stage === "ready" && (
                <div className="mt-1 space-y-2.5">
                  <p className="text-[11.5px] text-[var(--fl-sub)] leading-relaxed">
                    {t.readySub}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onRestart}
                      className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>{t.restartNow}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onDismiss}
                      className="fl-focus px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                    >
                      {t.later}
                    </button>
                  </div>
                </div>
              )}

              {state.stage === "error" && (
                <div className="mt-1.5 space-y-2">
                  {state.error && (
                    <p
                      className="text-[11px] font-mono-tabular text-rose-500/90 dark:text-rose-300/90 line-clamp-2"
                      dir="ltr"
                    >
                      {state.error}
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    {onRetry && (
                      <button
                        type="button"
                        onClick={onRetry}
                        className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all"
                      >
                        <RotateCw className="w-3 h-3" />
                        <span>{t.retry}</span>
                      </button>
                    )}
                    {onOpenModal && (
                      <button
                        type="button"
                        onClick={onOpenModal}
                        className="fl-focus px-2.5 py-1 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-all"
                      >
                        {t.details}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
