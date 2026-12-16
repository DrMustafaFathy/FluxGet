import React, { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, CopyPlus, FileWarning, FolderSearch, RefreshCw, X } from "lucide-react";
import { Locale } from "../types/app";
import { formatBytes } from "../utils/formatters";

export interface DuplicateFilePromptData {
  fileName: string;
  savePath: string;
  existingSizeBytes: number;
  suggestedFileName: string;
  suggestedSavePath: string;
  isTorrent?: boolean;
}

interface DuplicateFileModalProps {
  locale: Locale;
  prompt: DuplicateFilePromptData | null;
  onCancel: () => void;
  onAutoRename: () => void;
  onOverwrite: () => void;
}

export const DuplicateFileModal: React.FC<DuplicateFileModalProps> = ({
  locale,
  prompt,
  onCancel,
  onAutoRename,
  onOverwrite,
}) => {
  useEffect(() => {
    if (!prompt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prompt, onCancel]);

  const isAr = locale === "ar";

  return (
    <AnimatePresence>
      {prompt && (
        <motion.div
          key="duplicate-file-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={onCancel}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1.5px] p-4"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={isAr ? "تنبيه: الملف موجود مسبقاً" : "File Already Exists"}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-[#F59E0B]/12 border border-[#F59E0B]/25 flex items-center justify-center">
                  <FileWarning className="w-3.5 h-3.5 text-[#F59E0B]" />
                </div>
                <h2 className="text-sm font-semibold">
                  {isAr ? "تنبيه: الملف موجود مسبقاً" : "File Already Exists"}
                </h2>
              </div>
              <button
                type="button"
                onClick={onCancel}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-[var(--fl-text)] leading-relaxed">
                {isAr
                  ? "يوجد ملف أو مجلد بنفس الاسم في مسار الحفظ بالفعل. كيف تريد المتابعة؟"
                  : "A file or folder with the same name already exists in the destination. How would you like to proceed?"}
              </p>

              <div className="rounded-xl fl-recessed border border-[var(--fl-stroke)] px-3.5 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--fl-text)] truncate" dir="auto">
                    {prompt.fileName}
                  </span>
                  {prompt.existingSizeBytes > 0 && (
                    <span className="text-[11px] font-mono-tabular tabular-nums text-[var(--fl-sub)] shrink-0">
                      {formatBytes(prompt.existingSizeBytes)}
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] font-mono-tabular text-[var(--fl-sub)] truncate" dir="ltr">
                  {prompt.savePath}
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-[var(--fl-accent)]/25 bg-[var(--fl-accent-soft)] px-3.5 py-2.5 text-[11px] text-[var(--fl-text)]">
                <AlertTriangle className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0 mt-0.5" />
                <span className="min-w-0 leading-relaxed">
                  {isAr ? "عند اختيار حفظ بنسخة جديدة سيُحفظ باسم: " : "Auto-rename will save as: "}
                  <strong className="font-mono-tabular" dir="auto">
                    {prompt.suggestedFileName}
                  </strong>
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                {window.fluxRealm?.openContainingFolder ? (
                  <button
                    type="button"
                    onClick={() => {
                      window.fluxRealm?.openContainingFolder?.(prompt.savePath).catch(() => {});
                    }}
                    className="fl-focus h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[11px] font-medium cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <FolderSearch className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                    <span>{isAr ? "عرض الموجود" : "Show Existing"}</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={onCancel}
                    className="fl-focus h-8 px-3 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] font-medium cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    {isAr ? "إلغاء" : "Cancel"}
                  </button>
                  <button
                    type="button"
                    onClick={onOverwrite}
                    className="fl-focus h-8 inline-flex items-center gap-1.5 px-3 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/20 text-[#D97706] dark:text-[#FBBF24] font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{isAr ? "استبدال القديم" : "Overwrite"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onAutoRename}
                    className="fl-focus h-8 inline-flex items-center gap-1.5 px-3.5 rounded-lg fl-brand-primary font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <CopyPlus className="w-3.5 h-3.5" />
                    <span>{isAr ? "حفظ بنسخة جديدة" : "Save Copy"}</span>
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
