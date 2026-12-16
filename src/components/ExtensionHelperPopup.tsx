import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, Copy, FolderOpen, Sparkles, X } from "lucide-react";
import { DEFAULT_SETTINGS, realmDb } from "../db/realmDatabase";
import { Locale } from "../types/app";
import { BrandMark } from "./fluent/BrandMark";

const BROWSER_NAMES: Record<string, string> = {
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
  brave: "Brave",
  opera: "Opera",
  vivaldi: "Vivaldi",
  firefox: "Mozilla Firefox",
  manual: "Browser",
};

export const ExtensionHelperPopup: React.FC = () => {
  const initialBrowser = useMemo(() => {
    if (typeof window === "undefined") return "chrome";
    return (new URLSearchParams(window.location.search).get("browser") || "chrome").toLowerCase();
  }, []);

  const [browserId, setBrowserId] = useState(initialBrowser);
  const [locale, setLocale] = useState<Locale>(DEFAULT_SETTINGS.language);
  const [extensionDir, setExtensionDir] = useState("");
  const [connected, setConnected] = useState(false);
  const [copiedJustNow, setCopiedJustNow] = useState(false);

  const browserIdRef = useRef(browserId);
  browserIdRef.current = browserId;
  const baselineReadyRef = useRef(false);
  const baselineInstalledRef = useRef(false);
  const baselineConnectedRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const isAr = locale === "ar";
  const isFirefox = browserId === "firefox";
  const browserName = BROWSER_NAMES[browserId] || "Browser";

  const applyThemeAndLang = useCallback((dark: boolean, language?: Locale) => {
    const root = document.documentElement;
    if (dark) root.classList.add("dark");
    else root.classList.remove("dark");
    if (language) {
      root.lang = language;
      root.dir = language === "ar" ? "rtl" : "ltr";
      setLocale(language);
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.add("popup-transparent");
    document.body.classList.add("popup-transparent");
    return () => {
      document.documentElement.classList.remove("popup-transparent");
      document.body.classList.remove("popup-transparent");
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenBrowser: (() => void) | null = null;

    const clearPendingClose = () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };

    const triggerConnectedSuccess = () => {
      if (!active) return;
      setConnected(true);
      if (closeTimerRef.current === null) {
        closeTimerRef.current = window.setTimeout(() => {
          void window.fluxRealm?.closeExtensionHelper?.().catch(() => {});
        }, 1800);
      }
    };

    // Only mark as connected when THIS specific target browser newly installs or connects
    // during the helper session — never auto-close just because another browser is connected.
    const evaluateTargetBrowserState = async (overrideConnectedBrowsers?: string[]) => {
      if (!active) return;
      const targetId = browserIdRef.current.toLowerCase();
      if (!targetId || targetId === "manual") return;

      const [browserInfo, bridgeSt] = await Promise.all([
        window.fluxRealm?.detectBrowsers?.().catch(() => null),
        overrideConnectedBrowsers
          ? Promise.resolve(null)
          : window.fluxRealm?.getBridgeStatus?.().catch(() => null),
      ]);
      if (!active || browserIdRef.current.toLowerCase() !== targetId) return;

      if (browserInfo?.extensionDir && !extensionDir) {
        setExtensionDir(browserInfo.extensionDir);
      }

      const detectedEntry = browserInfo?.browsers?.find(
        (b) => b.id.toLowerCase() === targetId
      );
      const isInstalledNow = Boolean(detectedEntry?.extensionInstalled);
      const connectedList = (
        overrideConnectedBrowsers ??
        bridgeSt?.connectedBrowsers ??
        []
      ).map((id) => id.toLowerCase());
      const isConnectedNow = connectedList.includes(targetId);

      if (!baselineReadyRef.current) {
        baselineReadyRef.current = true;
        baselineInstalledRef.current = isInstalledNow;
        baselineConnectedRef.current = isConnectedNow;
        return;
      }

      const newlyInstalled = !baselineInstalledRef.current && isInstalledNow;
      const newlyConnected = !baselineConnectedRef.current && isConnectedNow;
      if (newlyInstalled || newlyConnected) {
        triggerConnectedSuccess();
      }
    };

    const unsubTheme = window.fluxRealm?.onWindowThemeChanged?.((ev) => {
      if (!active) return;
      applyThemeAndLang(ev.dark, ev.language);
    });

    const unsubBridge = window.fluxRealm?.onBridgeStatus?.((st) => {
      if (Array.isArray(st?.connectedBrowsers)) {
        void evaluateTargetBrowserState(st.connectedBrowsers);
      }
    });

    const boot = async () => {
      const [themeInfo, settingsList, paths] = await Promise.all([
        window.fluxRealm?.getWindowTheme?.().catch(() => null),
        realmDb.objects<{ language?: Locale }>("AppSettings").catch(() => []),
        window.fluxRealm?.getDefaultPaths?.().catch(() => null),
      ]);
      if (!active) return;

      const lang = settingsList?.[0]?.language || DEFAULT_SETTINGS.language;
      applyThemeAndLang(Boolean(themeInfo?.dark), lang);
      if (paths?.extensionDir) {
        setExtensionDir(paths.extensionDir);
      }

      await evaluateTargetBrowserState();

      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlistenBrowser = await listen<{ browser?: string }>("ext-helper:browser", (ev) => {
          if (!active) return;
          const next = ev.payload?.browser?.toLowerCase();
          if (next) {
            clearPendingClose();
            setConnected(false);
            baselineReadyRef.current = false;
            baselineInstalledRef.current = false;
            baselineConnectedRef.current = false;
            browserIdRef.current = next;
            setBrowserId(next);
            void evaluateTargetBrowserState();
          }
        });
      } catch {
        // ignore if event API unavailable
      }
    };

    void boot();

    const pollId = window.setInterval(() => {
      if (!active) return;
      void evaluateTargetBrowserState();
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(pollId);
      clearPendingClose();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      unsubTheme?.();
      unsubBridge?.();
      unlistenBrowser?.();
    };
  }, [applyThemeAndLang]);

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
      setCopiedJustNow(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedJustNow(false), 1800);
    }
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button")) return;
    void window.fluxRealm?.startDragging?.().catch(() => {});
  };

  return (
    <div className="w-screen h-screen p-1.5 select-none overflow-hidden">
      <div className="fl-mini-surface w-full h-full rounded-2xl border border-[var(--fl-stroke-strong)] shadow-xl overflow-hidden flex flex-col">
        {/* Draggable Top Bar */}
        <div
          onMouseDown={handleHeaderMouseDown}
          className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-[var(--fl-stroke)] bg-[var(--fl-nav)] cursor-grab active:cursor-grabbing"
        >
          <div className="flex items-center gap-2 min-w-0">
            <BrandMark size={20} />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--fl-text)] truncate">
                {isAr ? `تثبيت إضافة ${browserName}` : `Install in ${browserName}`}
              </div>
              <div className="text-[10px] text-[var(--fl-sub)] truncate">
                {isAr ? "مساعد التثبيت السريع — FluxGet" : "FluxGet Quick Setup Helper"}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void window.fluxRealm?.closeExtensionHelper?.()}
            aria-label={isAr ? "إغلاق" : "Close"}
            className="fl-focus p-1 rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 p-3.5 flex flex-col justify-between gap-2.5">
          {connected ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 px-2">
              <span className="w-11 h-11 rounded-full bg-emerald-500/15 text-emerald-500 grid place-items-center">
                <CheckCircle2 className="w-6 h-6" />
              </span>
              <div className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                {isAr
                  ? `تم تثبيت الإضافة في ${browserName} بنجاح!`
                  : `${browserName} Extension Connected!`}
              </div>
              <p className="text-[11px] text-[var(--fl-sub)] leading-relaxed">
                {isAr
                  ? "أصبحت الإضافة متصلة وتعمل مع FluxGet تلقائياً. سيتم إغلاق هذه النافذة الآن..."
                  : "The extension is now active and paired with FluxGet. Closing automatically..."}
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-500/12 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {isAr
                    ? "تم نسخ مسار الإضافة إلى الحافظة تلقائياً"
                    : "Extension folder path copied to clipboard"}
                </span>
              </div>

              {isFirefox ? (
                <div className="space-y-2 text-xs text-[var(--fl-text)]">
                  <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[var(--fl-card)] border border-[var(--fl-stroke)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--fl-accent)] text-white text-[11px] font-bold grid place-items-center shrink-0 mt-0.5">
                      1
                    </span>
                    <div className="leading-snug text-[11.5px]">
                      {isAr ? (
                        <>
                          في صفحة Firefox المفتوحة اضغط{" "}
                          <strong className="font-semibold">Load Temporary Add-on...</strong>
                        </>
                      ) : (
                        <>
                          On the opened Firefox page, click{" "}
                          <strong className="font-semibold">Load Temporary Add-on...</strong>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[var(--fl-card)] border border-[var(--fl-stroke)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--fl-accent)] text-white text-[11px] font-bold grid place-items-center shrink-0 mt-0.5">
                      2
                    </span>
                    <div className="leading-snug text-[11.5px]">
                      {isAr ? (
                        <>
                          اضغط{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Ctrl+V
                          </kbd>{" "}
                          ثم{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Enter
                          </kbd>{" "}
                          واختر ملف <code dir="ltr" className="font-mono text-[11px]">manifest.json</code>
                        </>
                      ) : (
                        <>
                          Press{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Ctrl+V
                          </kbd>{" "}
                          then{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Enter
                          </kbd>{" "}
                          and select <code dir="ltr" className="font-mono text-[11px]">manifest.json</code>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 text-xs text-[var(--fl-text)]">
                  <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[var(--fl-card)] border border-[var(--fl-stroke)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--fl-accent)] text-white text-[11px] font-bold grid place-items-center shrink-0 mt-0.5">
                      1
                    </span>
                    <div className="leading-snug text-[11.5px]">
                      {isAr ? (
                        <>
                          فعّل خيار <strong className="font-semibold">Developer mode (وضع المطور)</strong> من أعلى الصفحة
                        </>
                      ) : (
                        <>
                          Enable <strong className="font-semibold">Developer mode</strong> at the top corner of the page
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[var(--fl-card)] border border-[var(--fl-stroke)]">
                    <span className="w-5 h-5 rounded-full bg-[var(--fl-accent)] text-white text-[11px] font-bold grid place-items-center shrink-0 mt-0.5">
                      2
                    </span>
                    <div className="leading-snug text-[11.5px]">
                      {isAr ? (
                        <>
                          اضغط <strong className="font-semibold">Load unpacked</strong> ثم{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Ctrl+V
                          </kbd>{" "}
                          ثم{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Enter
                          </kbd>
                        </>
                      ) : (
                        <>
                          Click <strong className="font-semibold">Load unpacked</strong>, press{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Ctrl+V
                          </kbd>{" "}
                          then{" "}
                          <kbd dir="ltr" className="px-1.5 py-0.5 rounded bg-[var(--fl-modal)] border border-[var(--fl-stroke-strong)] font-mono text-[10px]">
                            Enter
                          </kbd>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--fl-sub)] truncate">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                  <span className="truncate">
                    {isAr
                      ? `في انتظار تثبيت إضافة ${browserName}...`
                      : `Waiting for ${browserName} setup...`}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyPath()}
                    disabled={!extensionDir}
                    className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {copiedJustNow ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                    )}
                    <span>
                      {copiedJustNow
                        ? isAr
                          ? "تم النسخ"
                          : "Copied"
                        : isAr
                        ? "نسخ المسار"
                        : "Copy Path"}
                    </span>
                  </button>

                  {window.fluxRealm?.openExtensionFolder && (
                    <button
                      type="button"
                      onClick={() => void window.fluxRealm?.openExtensionFolder?.()}
                      className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] transition-colors cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                      <span>{isAr ? "المجلد" : "Folder"}</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
