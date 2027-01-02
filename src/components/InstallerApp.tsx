import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  HardDriveDownload,
  Languages,
  Minus,
  Moon,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { BrandMark } from "./fluent/BrandMark";
import { CustomTooltip } from "./CustomTooltip";
import { APP_VERSION } from "../utils/updater";

type InstallerMode = "install" | "update" | "uninstall";
type InstallerStage = "ready" | "running" | "complete" | "error";

interface InstallerInspectInfo {
  mode: InstallerMode;
  newVersion: string;
  existingVersion?: string | null;
  installDir: string;
  runningPidCount: number;
  hasPayload: boolean;
  isEvergreen?: boolean;
}

interface LatestReleaseInfo {
  version: string;
  tagName: string;
}

interface InstallerProgressEvent {
  pct: number;
  step: string;
  detail?: string;
}

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function compareVersions(aRaw?: string | null, bRaw?: string | null): number {
  const clean = (s?: string | null) =>
    (s || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n.replace(/[^\d]/g, ""), 10) || 0);
  const a = clean(aRaw);
  const b = clean(bRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const aPre = (aRaw || "").includes("-");
  const bPre = (bRaw || "").includes("-");
  if (aPre !== bPre) return aPre ? -1 : 1;
  return 0;
}

const COPY = {
  ar: {
    brandTitle: "مُثبّت FluxGet الذكي",
    installBadge: "تثبيت جديد",
    updateBadge: "تحديث متاح",
    upToDateBadge: "محدّث",
    downgradeBadge: "رجوع لإصدار أقدم",
    uninstallBadge: "إزالة البرنامج",
    installTitle: "تثبيت FluxGet على جهازك",
    updateTitle: "تحديث FluxGet مع الحفاظ على بياناتك",
    downgradeTitle: "تحذير: تثبيت إصدار أقدم (Downgrade)",
    uninstallTitle: "إلغاء تثبيت FluxGet",
    installSubtitle:
      "مدير التنزيلات فائق السرعة مع دمج الواجهات، محرك yt-dlp و FFmpeg و aria2c.",
    updateSubtitle:
      "تم اكتشاف نسخة مثبتة مسبقاً. سيتم تحديث ملفات البرنامج مع الاحتفاظ بسجل التحميلات والإعدادات.",
    downgradeSubtitle:
      "الحزمة الحالية أقدم من النسخة المثبتة على جهازك. سيتم استبدال الملفات بإصدار أقدم.",
    uninstallSubtitle:
      "سيتم حذف ملفات البرنامج والاختصارات من جهازك. ملفاتك المحمّلة ستبقى محفوظة بأمان.",
    versionLabel: "الإصدار",
    installedLabel: "المثبت حالياً",
    targetLabel: "الأحدث",
    downgradeTargetLabel: "الإصدار الأقدم",
    checkingLatestShort: "جلب أحدث إصدار...",
    upToDateShort: "أحدث إصدار",
    installDirLabel: "مجلد التثبيت",
    browse: "استعراض",
    desktopShortcut: "اختصار سطح المكتب",
    startMenuShortcut: "اختصار قائمة ابدأ",
    appLanguageLabel: "لغة البرنامج عند أول تشغيل",
    preserveNote: "سيتم الحفاظ على تنزيلاتك وإعداداتك تلقائياً.",
    downgradeNote:
      "تحذير: الرجوع لإصدار أقدم قد يفقدك ميزات جديدة أو يسبب عدم توافق لبعض الإعدادات.",
    runningNotice: "سيتم إغلاق FluxGet المفتوح تلقائياً قبل التحديث.",
    webInstallerBadge: "مثبّت ويب",
    evergreenBadge: "تلقائي لأحدث إصدار",
    removeUserData: "حذف الإعدادات وسجل التنزيلات أيضاً (ملفاتك المحمّلة لن تُحذف)",
    startInstall: "بدء التثبيت",
    startUpdate: "تحديث الآن",
    startReinstall: "إعادة التثبيت",
    startDowngrade: "متابعة التخفيض على أي حال",
    startUninstall: "تأكيد الإزالة",
    cancel: "إلغاء",
    installingTitle: "جارٍ تثبيت FluxGet...",
    updatingTitle: "جارٍ تحديث FluxGet...",
    uninstallingTitle: "جارٍ إزالة FluxGet...",
    completeInstallTitle: "تم التثبيت بنجاح!",
    completeUpdateTitle: "تم التحديث بنجاح!",
    completeUninstallTitle: "تمت إزالة البرنامج بنجاح",
    completeInstallSub:
      "أصبح FluxGet جاهزاً للاستخدام. يمكنك تفعيل إضافة المتصفح من الإعدادات للربط المباشر.",
    completeUpdateSub:
      "تم التحديث إلى أحدث إصدار بنجاح مع الحفاظ على جميع تنزيلاتك وإعداداتك.",
    completeUninstallSub: "تمت إزالة FluxGet واختصاراته من النظام بنجاح.",
    launchBtn: "تشغيل FluxGet",
    closeBtn: "إغلاق",
    retryBtn: "إعادة المحاولة",
    errorTitle: "تعذر إكمال العملية",
    previewTag: "معاينة الواجهة",
    steps: {
      downloading: "تنزيل حزمة FluxGet (اتصالات متعددة)...",
      verifying: "التحقق من سلامة الحزمة (SHA-256)...",
      stopping: "إيقاف النسخة قيد التشغيل...",
      extracting: "استخراج ملفات البرنامج والمحركات...",
      uninstaller: "إعداد أداة التحديث والإزالة...",
      shortcuts: "إنشاء اختصارات سطح المكتب وقائمة ابدأ...",
      registry: "تسجيل البرنامج في النظام...",
      cleaning: "تنظيف الملفات والاختصارات...",
      done: "اكتمل!",
    } as Record<string, string>,
  },
  en: {
    brandTitle: "FluxGet Smart Installer",
    installBadge: "Fresh Install",
    updateBadge: "Update Ready",
    upToDateBadge: "Up to Date",
    downgradeBadge: "Downgrade",
    uninstallBadge: "Uninstall",
    installTitle: "Install FluxGet on your PC",
    updateTitle: "Update FluxGet & Keep Your Data",
    downgradeTitle: "Downgrade Warning: Older Version",
    uninstallTitle: "Uninstall FluxGet",
    installSubtitle:
      "High-speed multi-segment download manager with Multi-WAN, yt-dlp, FFmpeg & aria2c.",
    updateSubtitle:
      "An existing installation was found. Program binaries will update while preserving your history and settings.",
    downgradeSubtitle:
      "This installer is older than your installed version. Continuing will replace FluxGet with an older build.",
    uninstallSubtitle:
      "FluxGet binaries and shortcuts will be removed. Your downloaded files remain untouched.",
    versionLabel: "Latest",
    installedLabel: "Installed",
    targetLabel: "Latest",
    downgradeTargetLabel: "Downgrade to",
    checkingLatestShort: "Checking latest...",
    upToDateShort: "Latest installed",
    installDirLabel: "Install Location",
    browse: "Browse",
    desktopShortcut: "Desktop shortcut",
    startMenuShortcut: "Start Menu shortcut",
    appLanguageLabel: "First-launch app language",
    preserveNote: "Your downloads, history, and settings are preserved safely.",
    downgradeNote:
      "Warning: Downgrading removes newer features and may affect settings compatibility.",
    runningNotice: "Running FluxGet will close automatically before updating.",
    webInstallerBadge: "Web Installer",
    evergreenBadge: "Auto Latest",
    removeUserData:
      "Also remove app settings and history database (your downloads stay safe)",
    startInstall: "Install FluxGet",
    startUpdate: "Update Now",
    startReinstall: "Reinstall Latest",
    startDowngrade: "Downgrade Anyway",
    startUninstall: "Uninstall FluxGet",
    cancel: "Cancel",
    installingTitle: "Installing FluxGet...",
    updatingTitle: "Updating FluxGet...",
    uninstallingTitle: "Uninstalling FluxGet...",
    completeInstallTitle: "Installation Complete!",
    completeUpdateTitle: "Updated Successfully!",
    completeUninstallTitle: "FluxGet Removed",
    completeInstallSub:
      "FluxGet is ready. Open Browsers inside the app anytime to connect the extension.",
    completeUpdateSub:
      "FluxGet is now up to date with all your previous tasks and preferences intact.",
    completeUninstallSub:
      "FluxGet and its system shortcuts have been cleanly removed.",
    launchBtn: "Launch FluxGet",
    closeBtn: "Close",
    retryBtn: "Try Again",
    errorTitle: "Operation Failed",
    previewTag: "UI Preview",
    steps: {
      downloading: "Downloading FluxGet package (8x multi-connection)...",
      verifying: "Verifying package integrity (SHA-256)...",
      stopping: "Closing running FluxGet instance...",
      extracting: "Extracting FluxGet & media engines...",
      uninstaller: "Preparing updater & uninstaller...",
      shortcuts: "Creating Desktop & Start Menu shortcuts...",
      registry: "Registering with Windows Apps & Features...",
      cleaning: "Removing program files & shortcuts...",
      done: "Done!",
    } as Record<string, string>,
  },
};

export const InstallerApp: React.FC = () => {
  const queryParams =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search)
      : new URLSearchParams();
  const initialLang: "ar" | "en" =
    queryParams.get("lang") === "en" ||
    (typeof navigator !== "undefined" && !navigator.language?.startsWith("ar"))
      ? "en"
      : "ar";

  const [lang, setLang] = useState<"ar" | "en">(initialLang);
  const [appLang, setAppLang] = useState<"ar" | "en">(initialLang);
  const [appLangCustomized, setAppLangCustomized] = useState(false);
  const [dark, setDark] = useState<boolean>(true);
  const [inspect, setInspect] = useState<InstallerInspectInfo>({
    mode:
      queryParams.get("mode") === "update"
        ? "update"
        : queryParams.get("mode") === "uninstall"
        ? "uninstall"
        : "install",
    newVersion: APP_VERSION,
    existingVersion: queryParams.get("mode") === "update" ? "0.9.4" : null,
    installDir: "C:\\Users\\User\\AppData\\Local\\FluxGet",
    runningPidCount: 0,
    hasPayload: queryParams.get("web") !== "1",
    isEvergreen: queryParams.get("web") === "1",
  });

  const [checkingLatest, setCheckingLatest] = useState(false);
  const [latestResolved, setLatestResolved] = useState(false);
  const [stage, setStage] = useState<InstallerStage>("ready");
  const [desktopShortcut, setDesktopShortcut] = useState(true);
  const [startMenuShortcut, setStartMenuShortcut] = useState(true);
  const [removeUserData, setRemoveUserData] = useState(false);

  const [pct, setPct] = useState(0);
  const [stepKey, setStepKey] = useState("stopping");
  const [detailText, setDetailText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const t = COPY[lang];
  const tauri = isTauriEnv();

  // Sync glassmorphic theme + RTL/LTR
  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    root.lang = lang;
    root.dir = lang === "ar" ? "rtl" : "ltr";

    if (tauri) {
      document.body.classList.add("tauri-glass");
      import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("installer_set_theme", { dark }))
        .catch(() => {});
    }
  }, [dark, lang, tauri]);

  // Inspect existing installation on boot & fetch latest release in Evergreen mode
  useEffect(() => {
    if (!tauri) return;
    let active = true;
    import("@tauri-apps/api/core")
      .then(async ({ invoke }) => {
        const info = await invoke<InstallerInspectInfo>("installer_inspect");
        if (!active || !info) return;
        setInspect(info);

        if (info.isEvergreen && info.mode !== "uninstall") {
          setCheckingLatest(true);
          try {
            const latest = await invoke<LatestReleaseInfo>("installer_check_latest");
            if (active && latest?.version) {
              setInspect((prev) => ({ ...prev, newVersion: latest.version }));
              setLatestResolved(true);
            }
          } catch {
            // Keep bundled fallback display cleanly if offline; installer_run reports network errors on retry
          } finally {
            if (active) setCheckingLatest(false);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tauri]);

  const handleMinimize = async () => {
    if (!tauri) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {
      // ignore
    }
  };

  const handleClose = async () => {
    if (!tauri) {
      setStage("ready");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("installer_quit");
    } catch {
      // ignore
    }
  };

  const handleBrowse = async () => {
    if (!tauri || stage !== "ready") return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const chosen = await invoke<string | null>("installer_select_dir");
      if (chosen && chosen.trim()) {
        const trimmed = chosen.replace(/[\\/]+$/, "");
        const normalized = /fluxget$/i.test(trimmed)
          ? trimmed
          : `${trimmed}\\FluxGet`;
        setInspect((prev) => ({ ...prev, installDir: normalized }));
      }
    } catch {
      // ignore
    }
  };

  const runSimulatedProgress = async (mode: InstallerMode) => {
    const sequence: Array<[number, string, string]> =
      mode === "uninstall"
        ? [
            [18, "stopping", "FluxGet.exe"],
            [56, "cleaning", inspect.installDir],
            [88, "registry", "HKCU\\...\\Uninstall\\FluxGet"],
            [100, "done", ""],
          ]
        : !inspect.hasPayload
        ? [
            [14, "downloading", "21.4 MB / 108.6 MB · 18.2 MB/s (8x)"],
            [44, "downloading", "74.0 MB / 108.6 MB · 21.5 MB/s (8x)"],
            [65, "verifying", "SHA-256 & ZIP"],
            [67, "stopping", "FluxGet.exe"],
            [78, "extracting", "FluxGet.exe"],
            [88, "extracting", "resources/bin/yt-dlp.exe & ffmpeg.exe"],
            [92, "uninstaller", "FluxGet-Uninstaller.exe"],
            [96, "shortcuts", "FluxGet.lnk"],
            [98, "registry", "FluxGet v" + inspect.newVersion],
            [100, "done", ""],
          ]
        : [
            [12, "stopping", "FluxGet.exe"],
            [36, "extracting", "FluxGet.exe"],
            [64, "extracting", "resources/bin/yt-dlp.exe & ffmpeg.exe"],
            [82, "uninstaller", "FluxGet-Uninstaller.exe"],
            [92, "shortcuts", "FluxGet.lnk"],
            [98, "registry", "FluxGet v" + inspect.newVersion],
            [100, "done", ""],
          ];

    for (const [p, s, d] of sequence) {
      setPct(p);
      setStepKey(s);
      setDetailText(d);
      await new Promise((r) => setTimeout(r, 320));
    }
    setStage("complete");
  };

  const handleStartAction = async () => {
    setErrorMsg("");
    setPct(4);
    setStepKey(
      inspect.mode === "uninstall"
        ? "cleaning"
        : !inspect.hasPayload
        ? "downloading"
        : "stopping"
    );
    setDetailText("");
    setStage("running");

    if (!tauri) {
      await runSimulatedProgress(inspect.mode);
      return;
    }

    let unlisten: (() => void) | undefined;
    try {
      const [{ invoke }, { listen }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
      ]);

      unlisten = await listen<InstallerProgressEvent>("installer:progress", (ev) => {
        if (!ev.payload) return;
        setPct(Math.max(0, Math.min(100, ev.payload.pct)));
        setStepKey(ev.payload.step);
        setDetailText(ev.payload.detail || "");
      });

      if (inspect.mode === "uninstall") {
        await invoke("installer_uninstall", {
          installDir: inspect.installDir,
          removeUserData,
        });
      } else {
        const installedVer = await invoke<string>("installer_run", {
          installDir: inspect.installDir,
          createDesktopShortcut: desktopShortcut,
          createStartMenuShortcut: startMenuShortcut,
          appLanguage: inspect.mode === "install" ? appLang : null,
        });
        if (typeof installedVer === "string" && installedVer.trim()) {
          setInspect((prev) => ({ ...prev, newVersion: installedVer.trim() }));
        }
      }

      setPct(100);
      setStepKey("done");
      setStage("complete");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStage("error");
    } finally {
      unlisten?.();
    }
  };

  const handleLaunchAndClose = async () => {
    if (!tauri) {
      setStage("ready");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("installer_launch_app", { installDir: inspect.installDir });
      await invoke("installer_quit");
    } catch {
      // ignore
    }
  };

  const isUpdate = inspect.mode === "update";
  const isUninstall = inspect.mode === "uninstall";
  const isWebInstaller = !inspect.hasPayload && !isUninstall;
  const verResolved = !inspect.isEvergreen || latestResolved || !checkingLatest;
  const verCmp =
    isUpdate && inspect.existingVersion && verResolved
      ? compareVersions(inspect.newVersion, inspect.existingVersion)
      : 0;
  const isAlreadyLatest =
    isUpdate && !!inspect.existingVersion && verResolved && verCmp === 0;
  const isDowngrade =
    isUpdate && !!inspect.existingVersion && verResolved && verCmp < 0;

  const badgeText = isUninstall
    ? t.uninstallBadge
    : isDowngrade
    ? t.downgradeBadge
    : isAlreadyLatest
    ? t.upToDateBadge
    : isUpdate
    ? t.updateBadge
    : t.installBadge;

  const badgeTone = isUninstall
    ? "bg-[#F43F5E]/15 text-[#F43F5E] border-[#F43F5E]/25"
    : isDowngrade
    ? "bg-amber-500/15 text-amber-500 border-amber-500/30"
    : isUpdate
    ? "bg-[#10B981]/15 text-[#10B981] border-[#10B981]/25"
    : "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] border-[var(--fl-accent)]/25";

  const stepLabel = t.steps[stepKey] || stepKey;

  return (
    <div className="fl-root mx-root h-screen w-screen flex flex-col select-none overflow-hidden rounded-[14px] border border-[var(--fl-stroke)] fl-acrylic fl-glass-shell mx-main-surface">
      {/* Frameless Glass Header */}
      <header
        data-tauri-drag-region
        className="h-11 px-4 flex items-center justify-between border-b border-[var(--fl-stroke)] shrink-0"
      >
        <div data-tauri-drag-region className="flex items-center gap-2.5">
          <BrandMark size={22} />
          <span className="text-[12.5px] font-bold tracking-tight text-[var(--fl-text)]">
            {t.brandTitle}
          </span>
          <span
            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${badgeTone}`}
          >
            {badgeText}
          </span>
          {!tauri && (
            <button
              type="button"
              onClick={() =>
                setInspect((prev) => ({
                  ...prev,
                  mode:
                    prev.mode === "install"
                      ? "update"
                      : prev.mode === "update"
                      ? "uninstall"
                      : "install",
                  existingVersion: prev.mode === "install" ? "0.9.4" : null,
                }))
              }
              title={lang === "ar" ? "تبديل وضع المعاينة" : "Switch preview mode"}
              className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-[var(--fl-card)] border border-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer"
            >
              {t.previewTag}: {inspect.mode}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              const next = lang === "ar" ? "en" : "ar";
              setLang(next);
              if (!appLangCustomized) setAppLang(next);
            }}
            title={lang === "ar" ? "English" : "العربية"}
            className="fl-focus h-8 px-2.5 rounded-lg text-[11px] font-semibold text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Languages className="w-3.5 h-3.5" />
            <span>{lang === "ar" ? "EN" : "AR"}</span>
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title={lang === "ar" ? "المظهر" : "Theme"}
            className="fl-focus w-8 h-8 rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] flex items-center justify-center cursor-pointer transition-colors"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleMinimize}
            title={lang === "ar" ? "تصغير" : "Minimize"}
            className="fl-focus w-8 h-8 rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] flex items-center justify-center cursor-pointer transition-colors"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleClose}
            title={lang === "ar" ? "إغلاق" : "Close"}
            className="fl-focus w-8 h-8 rounded-lg text-[var(--fl-sub)] hover:text-white hover:bg-[#F43F5E] flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Content Body */}
      <main className="flex-1 min-h-0 px-5 py-3.5 flex flex-col justify-between overflow-y-auto">
        {stage === "ready" && (
          <>
            <div className="space-y-3">
              {/* Hero Banner */}
              <div className="flex items-start gap-3.5 p-3.5 rounded-xl fl-glass-card">
                <div
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                    isDowngrade
                      ? "bg-amber-500/15"
                      : "bg-[var(--fl-accent-soft)]"
                  }`}
                >
                  {isUninstall ? (
                    <Trash2 className="w-5 h-5 text-[#F43F5E]" />
                  ) : isDowngrade ? (
                    <AlertTriangle className="w-5 h-5 text-amber-500" />
                  ) : isUpdate ? (
                    <RefreshCw className="w-5 h-5 text-[#10B981]" />
                  ) : (
                    <BrandMark size={34} />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="text-[15px] font-bold text-[var(--fl-text)] leading-snug">
                    {isUninstall
                      ? t.uninstallTitle
                      : isDowngrade
                      ? t.downgradeTitle
                      : isUpdate
                      ? t.updateTitle
                      : t.installTitle}
                  </h1>
                  <p className="text-[11.5px] text-[var(--fl-sub)] mt-0.5 leading-snug">
                    {isUninstall
                      ? t.uninstallSubtitle
                      : isDowngrade
                      ? t.downgradeSubtitle
                      : isUpdate
                      ? t.updateSubtitle
                      : t.installSubtitle}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[10.5px] font-mono-tabular">
                    {isUpdate && inspect.existingVersion ? (
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-semibold ${
                          isDowngrade
                            ? "bg-amber-500/12 text-amber-500"
                            : "bg-emerald-500/12 text-emerald-500"
                        }`}
                      >
                        <span>
                          {t.installedLabel}: v{inspect.existingVersion}
                        </span>
                        {checkingLatest ? (
                          <>
                            <span>·</span>
                            <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                            <span>{t.checkingLatestShort}</span>
                          </>
                        ) : isAlreadyLatest ? (
                          <>
                            <span>·</span>
                            <span>{t.upToDateShort}</span>
                          </>
                        ) : isDowngrade ? (
                          <>
                            <span>→</span>
                            <span>
                              {t.downgradeTargetLabel}: v{inspect.newVersion}
                            </span>
                          </>
                        ) : (
                          <>
                            <span>→</span>
                            <span>
                              {t.targetLabel}: v{inspect.newVersion}
                            </span>
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] font-semibold">
                        {checkingLatest ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            <span>{t.checkingLatestShort}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3 h-3" />
                            <span>
                              {t.versionLabel} v{inspect.newVersion}
                            </span>
                          </>
                        )}
                      </span>
                    )}
                    {isWebInstaller && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#2563EB]/12 text-[#2563EB] dark:text-[#60A5FA] font-semibold">
                        <HardDriveDownload className="w-3 h-3" />
                        <span>
                          {inspect.isEvergreen ? t.evergreenBadge : t.webInstallerBadge} · 8x
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Options */}
              {!isUninstall ? (
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--fl-sub)] mb-1">
                      {t.installDirLabel}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={inspect.installDir}
                        onChange={(e) =>
                          setInspect((prev) => ({ ...prev, installDir: e.target.value }))
                        }
                        dir="ltr"
                        className="flex-1 h-9 px-3 rounded-lg bg-[var(--fl-input)] border border-[var(--fl-stroke)] text-[12px] font-mono-tabular text-[var(--fl-text)] focus:outline-none focus:border-[var(--fl-accent)]"
                      />
                      <button
                        type="button"
                        onClick={handleBrowse}
                        className="h-9 px-3 rounded-lg bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] border border-[var(--fl-stroke)] text-[12px] font-semibold text-[var(--fl-text)] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                        <span>{t.browse}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <label className="flex items-center gap-2 text-[12px] text-[var(--fl-text)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={desktopShortcut}
                        onChange={(e) => setDesktopShortcut(e.target.checked)}
                        className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
                      />
                      <span className="truncate">{t.desktopShortcut}</span>
                    </label>
                    <label className="flex items-center gap-2 text-[12px] text-[var(--fl-text)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={startMenuShortcut}
                        onChange={(e) => setStartMenuShortcut(e.target.checked)}
                        className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
                      />
                      <span className="truncate">{t.startMenuShortcut}</span>
                    </label>
                  </div>

                  {!isUpdate && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl fl-glass-card">
                      <div className="flex items-center gap-2 text-[11.5px] font-medium text-[var(--fl-text)] min-w-0">
                        <Languages className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                        <span className="truncate">{t.appLanguageLabel}</span>
                      </div>
                      <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--fl-input)] border border-[var(--fl-stroke)] shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setAppLang("ar");
                            setAppLangCustomized(true);
                          }}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                            appLang === "ar"
                              ? "bg-[#2563EB] text-white shadow-xs"
                              : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                          }`}
                        >
                          العربية
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAppLang("en");
                            setAppLangCustomized(true);
                          }}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                            appLang === "en"
                              ? "bg-[#2563EB] text-white shadow-xs"
                              : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                          }`}
                        >
                          English
                        </button>
                      </div>
                    </div>
                  )}

                  {isDowngrade ? (
                    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-500/12 border border-amber-500/30 text-[11px] text-amber-500 leading-snug">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{t.downgradeNote}</span>
                    </div>
                  ) : (isUpdate || inspect.runningPidCount > 0) ? (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#10B981]/10 border border-[#10B981]/20 text-[11px] text-[#10B981]">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {inspect.runningPidCount > 0 ? t.runningNotice : t.preserveNote}
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl fl-recessed border border-[var(--fl-stroke)] text-[12px] font-mono-tabular text-[var(--fl-sub)]" dir="ltr">
                    {inspect.installDir}
                  </div>
                  <label className="flex items-center gap-2.5 text-[12px] text-[var(--fl-text)] cursor-pointer p-3 rounded-xl fl-glass-card">
                    <input
                      type="checkbox"
                      checked={removeUserData}
                      onChange={(e) => setRemoveUserData(e.target.checked)}
                      className="w-4 h-4 accent-[#F43F5E] rounded cursor-pointer"
                    />
                    <span>{t.removeUserData}</span>
                  </label>
                </div>
              )}
            </div>

            {/* Footer Action Buttons */}
            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--fl-stroke)]">
              <button
                type="button"
                onClick={handleClose}
                className="fl-focus h-9 px-4 rounded-xl bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] border border-[var(--fl-stroke)] text-[12.5px] font-semibold text-[var(--fl-text)] cursor-pointer transition-colors"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={handleStartAction}
                className={`fl-focus h-9 px-5 rounded-xl text-[12.5px] font-semibold text-white inline-flex items-center gap-2 cursor-pointer transition-colors ${
                  isUninstall
                    ? "bg-[#F43F5E] hover:bg-[#E11D48] shadow-sm"
                    : isDowngrade
                    ? "bg-amber-600 hover:bg-amber-500 shadow-sm"
                    : "fl-brand-primary"
                }`}
              >
                {isUninstall ? (
                  <Trash2 className="w-4 h-4" />
                ) : isDowngrade ? (
                  <AlertTriangle className="w-4 h-4" />
                ) : isUpdate ? (
                  <RefreshCw className="w-4 h-4" />
                ) : (
                  <HardDriveDownload className="w-4 h-4" />
                )}
                <span>
                  {isUninstall
                    ? t.startUninstall
                    : isDowngrade
                    ? t.startDowngrade
                    : isAlreadyLatest
                    ? t.startReinstall
                    : isUpdate
                    ? t.startUpdate
                    : t.startInstall}
                </span>
              </button>
            </div>
          </>
        )}

        {stage === "running" && (
          <div className="flex-1 flex flex-col justify-center space-y-6 py-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-[var(--fl-accent-soft)] flex items-center justify-center shrink-0">
                <BrandMark size={36} />
              </div>
              <div>
                <h2 className="text-[16px] font-bold text-[var(--fl-text)]">
                  {isUninstall
                    ? t.uninstallingTitle
                    : isUpdate
                    ? t.updatingTitle
                    : t.installingTitle}
                </h2>
                <p className="text-[12px] text-[var(--fl-sub)] mt-0.5">
                  {stepLabel}
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[12px] font-mono-tabular">
                <span className="text-[var(--fl-sub)] truncate max-w-[380px]" dir="ltr">
                  {detailText || inspect.installDir}
                </span>
                <span className="font-bold text-[var(--fl-accent)]">
                  {Math.round(pct)}%
                </span>
              </div>

              <div className="h-3 w-full rounded-full fl-recessed border border-[var(--fl-stroke)] overflow-hidden relative">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isUninstall ? "bg-[#F43F5E]" : "bg-[#2563EB]"
                  }`}
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {stage === "complete" && (
          <>
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-3 py-4">
              <div className="w-14 h-14 rounded-2xl bg-[#10B981]/15 border border-[#10B981]/25 flex items-center justify-center text-[#10B981]">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h2 className="text-[17px] font-bold text-[var(--fl-text)]">
                {isUninstall
                  ? t.completeUninstallTitle
                  : isUpdate
                  ? t.completeUpdateTitle
                  : t.completeInstallTitle}
                {!isUninstall && (
                  <span className="ms-1.5 text-[13px] font-mono-tabular text-[#10B981]">
                    v{inspect.newVersion}
                  </span>
                )}
              </h2>
              <p className="text-[12.5px] text-[var(--fl-sub)] max-w-[420px] leading-relaxed">
                {isUninstall
                  ? t.completeUninstallSub
                  : isUpdate
                  ? t.completeUpdateSub
                  : t.completeInstallSub}
              </p>

              {!isUninstall && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleLaunchAndClose}
                    className="fl-focus h-9 px-5 rounded-xl fl-brand-primary text-[12.5px] font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <Rocket className="w-4 h-4" />
                    <span>{t.launchBtn}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--fl-stroke)]">
              <button
                type="button"
                onClick={handleClose}
                className="fl-focus h-9 px-4 rounded-xl bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] border border-[var(--fl-stroke)] text-[12.5px] font-semibold text-[var(--fl-text)] cursor-pointer transition-colors"
              >
                {t.closeBtn}
              </button>
            </div>
          </>
        )}

        {stage === "error" && (
          <>
            <div className="flex-1 flex flex-col justify-center space-y-3 py-4">
              <div className="p-4 rounded-xl bg-[#F43F5E]/12 border border-[#F43F5E]/25 space-y-1.5">
                <h2 className="text-[15px] font-bold text-[#F43F5E]">
                  {t.errorTitle}
                </h2>
                <p
                  className="text-[12px] font-mono-tabular text-[var(--fl-text)] break-words"
                  dir="ltr"
                >
                  {errorMsg || "Unknown error"}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-[var(--fl-stroke)]">
              <button
                type="button"
                onClick={handleClose}
                className="fl-focus h-9 px-4 rounded-xl bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] border border-[var(--fl-stroke)] text-[12.5px] font-semibold text-[var(--fl-text)] cursor-pointer"
              >
                {t.closeBtn}
              </button>
              <button
                type="button"
                onClick={() => setStage("ready")}
                className="fl-focus h-9 px-5 rounded-xl fl-brand-primary text-[12.5px] font-semibold cursor-pointer"
              >
                {t.retryBtn}
              </button>
            </div>
          </>
        )}
      </main>
      <CustomTooltip />
    </div>
  );
};
