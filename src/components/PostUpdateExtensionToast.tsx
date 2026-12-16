import React from "react";
import { AnimatePresence, motion } from "motion/react";
import { ExternalLink, Puzzle, RotateCw, X } from "lucide-react";
import { DetectedBrowserInfo, Locale } from "../types/app";

export interface PostUpdateExtensionNotice {
  version: string;
  browsers: DetectedBrowserInfo[];
}

interface PostUpdateExtensionToastProps {
  locale: Locale;
  notice: PostUpdateExtensionNotice | null;
  offsetAboveUpdateToast?: boolean;
  onDismiss: () => void;
  onOpenExtensionsPage: (browserId: string) => void;
  onOpenBrowserSettings: () => void;
}

const COPY = {
  ar: {
    title: "تم تحديث FluxGet",
    body: "لضمان تحديث إضافة المتصفح معك، أعد تحميل الإضافة من صفحة الإضافات في المتصفح أو أعد تشغيل المتصفح.",
    openExtensions: "فتح الإضافات",
    openExtensionsSingle: "إعادة تحميل في",
    manageBrowsers: "صفحة المتصفحات",
    dismiss: "تم",
    close: "إغلاق",
  },
  en: {
    title: "FluxGet Updated",
    body: "To update the browser extension too, reload it from your browser's extensions page or restart your browser.",
    openExtensions: "Extensions",
    openExtensionsSingle: "Reload in",
    manageBrowsers: "Browsers",
    dismiss: "Got it",
    close: "Close",
  },
} as const;

export const PostUpdateExtensionToast: React.FC<PostUpdateExtensionToastProps> = ({
  locale,
  notice,
  offsetAboveUpdateToast = false,
  onDismiss,
  onOpenExtensionsPage,
  onOpenBrowserSettings,
}) => {
  const t = COPY[locale];
  const cornerClass = locale === "ar" ? "left-4" : "right-4";
  const bottomClass = offsetAboveUpdateToast ? "bottom-36" : "bottom-4";

  const installedBrowsers = notice?.browsers ?? [];

  return (
    <AnimatePresence>
      {notice && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className={`fixed ${bottomClass} ${cornerClass} z-40 w-[356px] max-w-[calc(100vw-2rem)] rounded-2xl fl-glass-modal text-[var(--fl-text)] p-3.5 shadow-xl`}
        >
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-xl shrink-0 flex items-center justify-center border bg-amber-500/15 border-amber-500/35 text-amber-500">
              <Puzzle className="w-4 h-4" />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--fl-text)] truncate">
                  {t.title}{" "}
                  <span className="font-mono-tabular text-[11px] text-emerald-500" dir="ltr">
                    v{notice.version}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label={t.close}
                  className="fl-focus w-6 h-6 inline-flex items-center justify-center rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <p className="mt-1 text-[11.5px] text-[var(--fl-sub)] leading-relaxed">
                {t.body}
              </p>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {installedBrowsers.length === 1 ? (
                  <button
                    type="button"
                    onClick={() => onOpenExtensionsPage(installedBrowsers[0].id)}
                    className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    <span>
                      {t.openExtensionsSingle} {installedBrowsers[0].name}
                    </span>
                  </button>
                ) : installedBrowsers.length > 1 ? (
                  installedBrowsers.slice(0, 2).map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onOpenExtensionsPage(b.id)}
                      className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>
                        {t.openExtensions} · {b.name.replace(/^Google |^Microsoft |^Mozilla /, "")}
                      </span>
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    onClick={onOpenBrowserSettings}
                    className="fl-focus inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{t.manageBrowsers}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onDismiss}
                  className="fl-focus px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.dismiss}
                </button>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
