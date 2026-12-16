import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, Pause, Play, Trash2, X } from "lucide-react";
import { DownloadTask, Locale } from "../types/app";
import { formatBytes } from "../utils/formatters";

interface BulkActionsBarProps {
  locale: Locale;
  selectedTasks: DownloadTask[];
  onPause: () => void;
  onResume: () => void;
  onDelete: () => void;
  onClear: () => void;
}

/** Floating bottom-center toolbar, visible while two or more downloads are selected. */
export const BulkActionsBar: React.FC<BulkActionsBarProps> = ({
  locale,
  selectedTasks,
  onPause,
  onResume,
  onDelete,
  onClear,
}) => {
  const isAr = locale === "ar";
  const visible = selectedTasks.length >= 2;
  const pausable = selectedTasks.filter((t) => t.status === "downloading" || t.status === "queued").length;
  const resumable = selectedTasks.filter((t) => t.status === "paused" || t.status === "error").length;

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClear();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClear]);

  const btn =
    "fl-focus h-8 inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[12px] font-medium text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed";

  return (
    <div className="fixed bottom-6 inset-x-0 z-40 flex justify-center pointer-events-none">
      <AnimatePresence>
        {visible && (
          <motion.div
            role="toolbar"
            aria-label={isAr ? "إجراءات التحديد المتعدد" : "Bulk download actions"}
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="pointer-events-auto flex items-center gap-2 px-3 py-2 rounded-2xl fl-glass-modal text-[var(--fl-text)]"
          >
            <span className="px-2 text-[12px] font-semibold font-mono-tabular tabular-nums text-[var(--fl-accent)]">
              {isAr ? `${selectedTasks.length} محدد` : `${selectedTasks.length} selected`}
            </span>
            <span className="h-4 w-px bg-[var(--fl-stroke)]" aria-hidden="true" />
            <button type="button" className={btn} disabled={pausable === 0} onClick={onPause}>
              <Pause className="w-3.5 h-3.5" />
              <span className="tabular-nums">{isAr ? `إيقاف مؤقت (${pausable})` : `Pause (${pausable})`}</span>
            </button>
            <button type="button" className={btn} disabled={resumable === 0} onClick={onResume}>
              <Play className="w-3.5 h-3.5" />
              <span className="tabular-nums">{isAr ? `استئناف (${resumable})` : `Resume (${resumable})`}</span>
            </button>
            <button
              type="button"
              onClick={onDelete}
              className="fl-focus h-8 inline-flex items-center gap-1.5 px-3 rounded-lg border border-[#F43F5E]/35 bg-[#F43F5E]/10 hover:bg-[#F43F5E]/18 text-[12px] font-medium text-[#F43F5E] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isAr ? "حذف" : "Delete"}</span>
            </button>
            <button
              type="button"
              onClick={onClear}
              title={isAr ? "إلغاء التحديد" : "Clear selection"}
              aria-label={isAr ? "إلغاء التحديد" : "Clear selection"}
              className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
            >
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

interface BulkDeleteModalProps {
  locale: Locale;
  open: boolean;
  tasks: DownloadTask[];
  onClose: () => void;
  onConfirm: (deleteFromDisk: boolean) => void;
}

export const BulkDeleteModal: React.FC<BulkDeleteModalProps> = ({ locale, open, tasks, onClose, onConfirm }) => {
  const isAr = locale === "ar";
  const [deleteFromDisk, setDeleteFromDisk] = useState(false);

  useEffect(() => {
    if (open) setDeleteFromDisk(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const totalBytes = tasks.reduce((sum, t) => sum + (t.totalBytes > 0 ? t.totalBytes : 0), 0);

  return (
    <AnimatePresence>
      {open && tasks.length > 0 && (
        <motion.div
          key="bulk-delete-modal"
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
            aria-label={isAr ? `حذف ${tasks.length} تنزيلات` : `Delete ${tasks.length} downloads`}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-[#F43F5E]/12 border border-[#F43F5E]/25 flex items-center justify-center">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F43F5E]" />
                </div>
                <h2 className="text-sm font-semibold tabular-nums">
                  {isAr ? `حذف ${tasks.length} تنزيلات` : `Delete ${tasks.length} downloads`}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="leading-relaxed text-[var(--fl-text)]">
                {isAr
                  ? "هل أنت متأكد من حذف التنزيلات المحددة من القائمة؟"
                  : "Are you sure you want to remove the selected downloads from the list?"}
              </p>

              <div className="rounded-xl fl-recessed border border-[var(--fl-stroke)] px-3.5 py-2.5 space-y-1 max-h-36 overflow-y-auto">
                {tasks.slice(0, 8).map((t) => (
                  <div key={t._id} className="font-medium truncate" dir="auto">
                    {t.fileName}
                  </div>
                ))}
                {tasks.length > 8 && (
                  <div className="text-[11px] tabular-nums text-[var(--fl-sub)]">
                    {isAr ? `و ${tasks.length - 8} أخرى...` : `and ${tasks.length - 8} more...`}
                  </div>
                )}
                {totalBytes > 0 && (
                  <div className="pt-1 text-[11px] text-[var(--fl-sub)] font-mono-tabular tabular-nums">
                    {formatBytes(totalBytes)}
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-[#F43F5E]/25 bg-[#F43F5E]/6 hover:bg-[#F43F5E]/10 transition-colors cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteFromDisk}
                  onChange={(e) => setDeleteFromDisk(e.target.checked)}
                  className="fl-focus rounded accent-[#F43F5E] cursor-pointer"
                />
                <span className="text-[11.5px] font-medium">
                  {isAr ? "حذف الملفات المحمّلة من الجهاز أيضاً" : "Also delete downloaded files from disk"}
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="fl-focus h-8 px-3.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] font-medium cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {isAr ? "إلغاء" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() => onConfirm(deleteFromDisk)}
                  className="fl-focus h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[#F43F5E] hover:bg-[#E11D48] text-white font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isAr ? "حذف" : "Delete"}</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
