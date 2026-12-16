import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import { DownloadTask, Locale } from "../types/app";
import { formatBytes } from "../utils/formatters";

interface DeleteTaskModalProps {
  locale: Locale;
  task: DownloadTask | null;
  onClose: () => void;
  onConfirmDelete: (task: DownloadTask, deleteFromDisk: boolean) => void;
}

export const DeleteTaskModal: React.FC<DeleteTaskModalProps> = ({
  locale,
  task,
  onClose,
  onConfirmDelete,
}) => {
  const [deleteFromDisk, setDeleteFromDisk] = useState(false);

  useEffect(() => {
    setDeleteFromDisk(false);
  }, [task?._id]);

  useEffect(() => {
    if (!task) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [task, onClose]);

  const isAr = locale === "ar";

  return (
    <AnimatePresence>
      {task && (
        <motion.div
          key={task._id}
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
            aria-label={isAr ? "تأكيد حذف المهمة" : "Confirm Delete Task"}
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
                <h2 className="text-sm font-semibold">
                  {isAr ? "تأكيد حذف المهمة" : "Confirm Delete Task"}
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
              <p className="text-[var(--fl-text)] leading-relaxed">
                {isAr
                  ? "هل أنت متأكد من حذف هذا التنزيل من القائمة؟"
                  : "Are you sure you want to remove this download from the list?"}
              </p>

              <div className="rounded-xl fl-recessed border border-[var(--fl-stroke)] px-3.5 py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--fl-text)] truncate" dir="auto">
                    {task.fileName}
                  </span>
                  {task.totalBytes > 0 && (
                    <span className="text-[11px] font-mono-tabular tabular-nums text-[var(--fl-sub)] shrink-0">
                      {formatBytes(task.totalBytes)}
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] font-mono-tabular text-[var(--fl-sub)] truncate" dir="ltr">
                  {task.savePath}
                </div>
              </div>

              <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-[#F43F5E]/25 bg-[#F43F5E]/6 hover:bg-[#F43F5E]/10 transition-colors cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteFromDisk}
                  onChange={(e) => setDeleteFromDisk(e.target.checked)}
                  className="fl-focus rounded accent-[#F43F5E] cursor-pointer"
                />
                <span className="text-[11.5px] font-medium text-[var(--fl-text)]">
                  {isAr
                    ? "حذف الملف المحمّل من الجهاز أيضاً"
                    : "Also delete downloaded file from disk"}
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
                  onClick={() => onConfirmDelete(task, deleteFromDisk)}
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
