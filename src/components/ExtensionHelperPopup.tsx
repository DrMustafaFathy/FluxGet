import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  FolderOpen,
  MousePointerClick,
  Sparkles,
  X,
} from "lucide-react";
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

const BROWSER_URLS: Record<string, string> = {
  chrome: "chrome://extensions",
  edge: "edge://extensions",
  brave: "brave://extensions",
  opera: "opera://extensions",
  vivaldi: "vivaldi://extensions",
  firefox: "about:debugging#/runtime/this-firefox",
  manual: "chrome://extensions",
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
  const browserExtUrl = BROWSER_URLS[browserId] || "chrome://extensions";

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

      if (browserInfo?.extensionDir) {
        const nextDir = browserInfo.extensionDir;
        setExtensionDir((prev) => prev || nextDir);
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
                {isAr
                  ? "اتبع الخطوتين بالصور بعد فتح صفحة الإضافات"
                  : "Follow these 2 visual steps in the opened browser page"}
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
        <div className="flex-1 min-h-0 p-3 flex flex-col justify-between gap-2.5">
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
              {/* Clipboard Confirmation Strip */}
              <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-500/12 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {isAr
                      ? "تم نسخ مسار الإضافة تلقائياً — جاهز للصق بـ Ctrl+V"
                      : "Extension path copied — ready to paste with Ctrl+V"}
                  </span>
                </div>
                <code
                  dir="ltr"
                  className="shrink-0 text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/20"
                >
                  {browserExtUrl}
                </code>
              </div>

              {/* Two Visual Step Pictures */}
              {isFirefox ? (
                <div className="flex-1 min-h-0 grid grid-cols-2 gap-2.5">
                  {/* Firefox Picture 1: Click Load Temporary Add-on */}
                  <div className="rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] p-2.5 flex flex-col justify-between gap-2 overflow-hidden">
                    <div
                      dir="ltr"
                      className="flex-1 rounded-lg border border-[var(--fl-stroke)] bg-[#f1f5f9] dark:bg-[#0f1117] p-2 flex flex-col justify-between relative overflow-hidden"
                    >
                      <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                        <span className="text-[9px] font-mono text-slate-600 dark:text-slate-300 truncate">
                          about:debugging#/runtime/this-firefox
                        </span>
                      </div>

                      <div className="my-auto space-y-2 py-2">
                        <div className="text-[9px] font-semibold text-slate-500 dark:text-slate-400 px-1">
                          Temporary Extensions
                        </div>
                        <div className="relative flex items-center justify-center">
                          <div className="px-2.5 py-1.5 rounded-md bg-[#6366f1] text-white text-[10px] font-semibold shadow-md ring-2 ring-[#6366f1]/40">
                            Load Temporary Add-on...
                          </div>
                          <MousePointerClick className="w-4 h-4 text-amber-400 drop-shadow absolute -bottom-2.5 right-3" />
                        </div>
                      </div>

                      <div className="h-1.5 w-2/3 rounded bg-slate-200 dark:bg-white/10" />
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fl-text)] leading-tight">
                      <span className="w-4 h-4 rounded-full bg-[var(--fl-accent)] text-white text-[10px] font-bold grid place-items-center shrink-0">
                        1
                      </span>
                      <span className="truncate">
                        {isAr ? "اضغط Load Temporary Add-on" : "Click Load Temporary Add-on"}
                      </span>
                    </div>
                  </div>

                  {/* Firefox Picture 2: Paste Ctrl+V & pick manifest.json */}
                  <div className="rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] p-2.5 flex flex-col justify-between gap-2 overflow-hidden">
                    <div
                      dir="ltr"
                      className="flex-1 rounded-lg border border-[var(--fl-stroke)] bg-[#f1f5f9] dark:bg-[#0f1117] p-2 flex flex-col justify-between overflow-hidden"
                    >
                      <div className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-white dark:bg-[#1b1f2a] border border-[#6366f1]/60 ring-1 ring-[#6366f1]/30">
                        <span className="text-[9px] font-mono text-slate-600 dark:text-slate-300 truncate">
                          ...\browser-extension
                        </span>
                        <span className="px-1 py-0.2 rounded bg-[#6366f1]/15 text-[#6366f1] dark:text-[#818CF8] text-[8.5px] font-mono font-bold shrink-0">
                          Ctrl+V ↵
                        </span>
                      </div>

                      <div className="my-auto rounded-md bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10 p-1.5 space-y-1">
                        <div className="flex items-center gap-1.5 px-1.5 py-1 rounded bg-[#6366f1]/15 border border-[#6366f1]/40 text-[9.5px] font-mono font-semibold text-[#4f46e5] dark:text-[#A5B4FC]">
                          <FileCode2 className="w-3 h-3 shrink-0" />
                          <span>manifest.json</span>
                        </div>
                        <div className="h-2 w-3/4 rounded bg-slate-200/80 dark:bg-white/10" />
                      </div>

                      <div className="flex justify-end">
                        <span className="px-2 py-0.5 rounded bg-[#6366f1] text-white text-[9px] font-semibold">
                          Open
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fl-text)] leading-tight">
                      <span className="w-4 h-4 rounded-full bg-[var(--fl-accent)] text-white text-[10px] font-bold grid place-items-center shrink-0">
                        2
                      </span>
                      <span className="truncate">
                        {isAr ? "Ctrl+V ثم Enter واختر manifest.json" : "Ctrl+V, Enter & open manifest.json"}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 grid grid-cols-2 gap-2.5">
                  {/* Picture 1: Toggle Developer mode ON */}
                  <div className="rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] p-2.5 flex flex-col justify-between gap-2 overflow-hidden">
                    <div
                      dir="ltr"
                      className="flex-1 rounded-lg border border-[var(--fl-stroke)] bg-[#f1f5f9] dark:bg-[#0f1117] p-2 flex flex-col justify-between relative overflow-hidden"
                    >
                      {/* Fake Browser URL Bar */}
                      <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        <span className="text-[9px] font-mono text-slate-600 dark:text-slate-300 truncate">
                          {browserExtUrl}
                        </span>
                      </div>

                      {/* Mock Extensions Header with Developer mode ON */}
                      <div className="my-auto rounded-lg bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10 p-2.5 space-y-2.5 shadow-xs">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[9.5px] font-semibold text-slate-700 dark:text-slate-200">
                            Developer mode
                          </span>
                          <div className="relative flex items-center">
                            <span className="w-7 h-4 rounded-full bg-[#6366f1] p-0.5 flex items-center justify-end ring-2 ring-[#6366f1]/40 shadow-sm">
                              <span className="w-3 h-3 rounded-full bg-white" />
                            </span>
                            <MousePointerClick className="w-4 h-4 text-amber-400 drop-shadow absolute -bottom-3 -right-1.5" />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 opacity-60">
                          <div className="h-4 rounded bg-slate-200 dark:bg-white/10" />
                          <div className="h-4 rounded bg-slate-200 dark:bg-white/10" />
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[8.5px] text-slate-400 px-0.5">
                        <span>Extensions</span>
                        <span className="text-[#6366f1] dark:text-[#818CF8] font-semibold">ON</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fl-text)] leading-tight">
                      <span className="w-4 h-4 rounded-full bg-[var(--fl-accent)] text-white text-[10px] font-bold grid place-items-center shrink-0">
                        1
                      </span>
                      <span className="truncate">
                        {isAr ? "فعّل وضع المطور (Developer mode)" : "Turn ON Developer mode"}
                      </span>
                    </div>
                  </div>

                  {/* Picture 2: Click Load unpacked -> Paste Ctrl+V -> Press Enter */}
                  <div className="rounded-xl border border-[var(--fl-stroke-strong)] bg-[var(--fl-card)] p-2.5 flex flex-col justify-between gap-2 overflow-hidden">
                    <div
                      dir="ltr"
                      className="flex-1 rounded-lg border border-[var(--fl-stroke)] bg-[#f1f5f9] dark:bg-[#0f1117] p-2 flex flex-col justify-between overflow-hidden"
                    >
                      {/* Top: Load unpacked button */}
                      <div className="flex items-center justify-between gap-1 rounded-md bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10 px-2 py-1.5 relative">
                        <span className="px-2 py-0.5 rounded bg-[#6366f1] text-white text-[9.5px] font-semibold shadow-xs ring-2 ring-[#6366f1]/35">
                          Load unpacked
                        </span>
                        <MousePointerClick className="w-3.5 h-3.5 text-amber-400 drop-shadow shrink-0" />
                      </div>

                      {/* Bottom: Folder Dialog Ctrl+V -> Enter */}
                      <div className="rounded-md bg-white dark:bg-[#1b1f2a] border border-slate-200/80 dark:border-white/10 p-2 space-y-1.5 shadow-xs">
                        <div className="text-[8.5px] font-medium text-slate-400">
                          Select Folder:
                        </div>
                        <div className="flex items-center justify-between gap-1 px-1.5 py-1 rounded bg-slate-100 dark:bg-[#11131a] border border-[#6366f1]/50">
                          <span className="text-[8.5px] font-mono text-slate-600 dark:text-slate-300 truncate">
                            ...\browser-extension
                          </span>
                          <kbd className="px-1 py-0.5 rounded bg-[#6366f1]/15 text-[#6366f1] dark:text-[#818CF8] font-mono text-[8px] font-bold shrink-0">
                            Ctrl+V
                          </kbd>
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <kbd className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-600 dark:text-emerald-300 font-mono text-[8.5px] font-bold">
                            Enter ↵
                          </kbd>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fl-text)] leading-tight">
                      <span className="w-4 h-4 rounded-full bg-[var(--fl-accent)] text-white text-[10px] font-bold grid place-items-center shrink-0">
                        2
                      </span>
                      <span className="truncate">
                        {isAr ? "Load unpacked ثم Ctrl+V ثم Enter" : "Load unpacked → Ctrl+V → Enter"}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Footer Actions */}
              <div className="shrink-0 flex items-center justify-between gap-2 pt-0.5">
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
