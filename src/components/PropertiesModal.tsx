import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, X } from "lucide-react";
import { UI_COPY } from "../i18n/translations";
import { DownloadTask, Locale } from "../types/app";
import { getBlockedAdultErrorMessage, isBlockedAdultUrl } from "../utils/adultBlocklist";
import { formatBytes } from "../utils/formatters";

interface PropertiesModalProps {
  locale: Locale;
  task: DownloadTask | null;
  onClose: () => void;
  onSaveProperties: (
    taskId: string,
    updates: {
      url: string;
      fileName: string;
      connections: number;
      bandwidthLimitKbps: number;
      referer?: string;
    },
    autoResume: boolean
  ) => void;
}

export const PropertiesModal: React.FC<PropertiesModalProps> = ({
  locale,
  task,
  onClose,
  onSaveProperties,
}) => {
  const t = UI_COPY[locale];
  const [url, setUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [connections, setConnections] = useState(16);
  const [bandwidth, setBandwidth] = useState(0);
  const [referer, setReferer] = useState("");
  const [blockedError, setBlockedError] = useState<string | null>(null);

  const lastTaskIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    const nextId = task?._id ?? null;
    if (task && lastTaskIdRef.current !== nextId) {
      setUrl(task.url);
      setFileName(task.fileName);
      setConnections(task.connections);
      setBandwidth(task.bandwidthLimitKbps);
      setReferer(task.referer || "");
      setBlockedError(null);
    }
    lastTaskIdRef.current = nextId;
  }, [task]);

  useEffect(() => {
    if (!task) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [task, onClose]);

  const handleSubmit = (autoResume: boolean) => {
    if (!task || !url.trim()) return;
    if (isBlockedAdultUrl(url.trim(), referer.trim() || undefined)) {
      setBlockedError(getBlockedAdultErrorMessage(locale));
      return;
    }
    onSaveProperties(
      task._id,
      {
        url: url.trim(),
        fileName: fileName.trim() || task.fileName,
        connections: Math.max(1, Math.min(32, connections)),
        bandwidthLimitKbps: Math.max(0, bandwidth),
        referer: referer.trim() || undefined,
      },
      autoResume
    );
    onClose();
  };

  return (
    <AnimatePresence>
      {task && (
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
            aria-label={t.properties}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <h2 className="text-sm font-semibold">{t.properties}</h2>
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
              {task.status === "error_410" && (
                <div className="p-3 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 text-xs text-[#EF4444] flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">HTTP 410 Gone</p>
                    <p>{t.expiredLinkHint}</p>
                  </div>
                </div>
              )}

              <div className="text-xs text-[var(--fl-sub)] font-mono-tabular">
                {locale === "ar" ? "المحفوظ حالياً:" : "Saved segments:"}{" "}
                <span className="font-semibold text-[var(--fl-text)]">
                  {formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                  {t.replaceUrl}
                </label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (blockedError) setBlockedError(null);
                  }}
                  className="fl-focus w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                />
                {blockedError && <p className="mt-1.5 text-[11px] text-[#EF4444]">{blockedError}</p>}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                    {locale === "ar" ? "اسم الملف" : "File Name"}
                  </label>
                  <input
                    type="text"
                    value={fileName}
                    onChange={(e) => setFileName(e.target.value)}
                    className="fl-focus w-full px-3 py-2 text-xs rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                    {locale === "ar" ? "المرجع (Referer)" : "Referer"}
                  </label>
                  <input
                    type="text"
                    value={referer}
                    onChange={(e) => setReferer(e.target.value)}
                    className="fl-focus w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3.5">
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
                    className="fl-focus w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                    {t.limitBandwidth}
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={bandwidth}
                    onChange={(e) => setBandwidth(Number(e.target.value))}
                    className="fl-focus w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="fl-focus px-4 py-2 text-xs font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => handleSubmit(false)}
                  className="fl-focus px-4 py-2 text-xs font-semibold rounded-lg border border-[var(--fl-accent)] text-[var(--fl-accent)] hover:bg-[var(--fl-accent-soft)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.ok}
                </button>
                <button
                  type="button"
                  onClick={() => handleSubmit(true)}
                  className="fl-focus px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {locale === "ar" ? "موافق واستئناف" : `${t.ok} & ${t.resume}`}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
