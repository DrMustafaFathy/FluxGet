import { type MouseEvent } from "react";
import { motion } from "motion/react";
import {
  ArrowUpCircle,
  CalendarClock,
  Copy,
  Download,
  Minus,
  Moon,
  Network,
  Power,
  Settings,
  Square,
  Sun,
  X,
} from "lucide-react";
import { Locale, WorkspaceView } from "../../types/app";
import { FL_TEXT } from "./FluentTransfers";
import { BrandLockup, BrandMark } from "./BrandMark";

const T = {
  ar: {
    tasks: "المهام",
    networks: "دمج الشبكات (Multi-WAN)",
    winMinimize: "تصغير النافذة",
    winMaximize: "تكبير النافذة",
    winRestore: "استعادة الحجم",
    winHide: "إخفاء في شريط المهام",
    winQuit: "إنهاء التطبيق",
    titles: {
      downloads: "المهام",
      scheduler: "المجدول الزمني",
    },
  },
  en: {
    tasks: "Tasks",
    networks: "Multi-Network Bonding",
    winMinimize: "Minimize",
    winMaximize: "Maximize",
    winRestore: "Restore",
    winHide: "Hide to tray",
    winQuit: "Quit FluxGet",
    titles: {
      downloads: "Downloads",
      scheduler: "Scheduler",
    },
  },
} as const;

type Ico = typeof Download;

function RailTooltip({ label }: { label: string }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute rtl:right-full rtl:mr-2.5 ltr:left-full ltr:ml-2.5 top-1/2 -translate-y-1/2 z-50 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium whitespace-nowrap backdrop-blur-md bg-white/95 text-slate-800 border border-slate-200/90 shadow-lg shadow-slate-900/10 dark:bg-[#18181B]/95 dark:text-[#F4F4F5] dark:border-[#27272A] dark:shadow-black/50 opacity-0 peer-hover:opacity-100 peer-focus-visible:opacity-100 transition-opacity duration-150"
    >
      {label}
    </span>
  );
}

function RailBtn({
  icon: Icon,
  label,
  active,
  onClick,
  dot,
}: {
  icon: Ico;
  label: string;
  active?: boolean;
  onClick: () => void;
  dot?: string;
}) {
  return (
    <div className="relative flex items-center justify-center">
      <motion.button
        type="button"
        aria-label={label}
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.92 }}
        transition={{ type: "spring", stiffness: 500, damping: 32 }}
        onClick={onClick}
        className={`group peer fl-focus relative w-9 h-9 rounded-xl grid place-items-center transition-colors cursor-pointer ${
          active
            ? "bg-[#6366F1]/12 text-[#4F46E5] dark:bg-white/12 dark:text-[#F4F4F5]"
            : "text-slate-600 hover:text-slate-900 hover:bg-slate-900/[0.06] dark:text-[#A1A1AA] dark:hover:text-[#F4F4F5] dark:hover:bg-[#1F1F23]"
        }`}
      >
        {active && (
          <motion.span
            layoutId="rail-pill"
            transition={{ type: "spring", stiffness: 500, damping: 36 }}
            className="absolute start-0.5 w-[3px] h-4 rounded-full bg-[#6366F1]"
          />
        )}
        <Icon size={17} />
        {dot && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1 start-1 w-1.5 h-1.5 aspect-square shrink-0 rounded-full transition-transform duration-200 ease-out group-hover:scale-125 ${dot}`}
          />
        )}
      </motion.button>
      <RailTooltip label={label} />
    </div>
  );
}

interface NavProps {
  locale: Locale;
  theme: "light" | "dark";
  activeView: WorkspaceView;
  multiWanEnabled?: boolean;
  multiWanCount?: number;
  hasUpdateAvailable?: boolean;
  onChangeView: (v: WorkspaceView) => void;
  onOpenNetworks: () => void;
  onToggleTheme: () => void;
  onToggleLanguage: () => void;
  onOpenSettings: () => void;
}

export function FluxNav(p: NavProps) {
  const t = T[p.locale];
  const ft = FL_TEXT[p.locale];
  const themeLabel =
    p.theme === "dark"
      ? p.locale === "ar"
        ? "الوضع الفاتح"
        : "Light mode"
      : p.locale === "ar"
      ? "الوضع الداكن"
      : "Dark mode";
  const langLabel = p.locale === "ar" ? "Switch to English" : "التبديل إلى العربية";
  const settingsLabel = p.hasUpdateAvailable
    ? `${ft.settings} · ${p.locale === "ar" ? "يتوفر تحديث" : "Update available"}`
    : ft.settings;

  const views: [WorkspaceView, Ico, string][] = [
    ["downloads", Download, t.tasks],
    ["scheduler", CalendarClock, t.titles.scheduler],
  ];

  return (
    <aside
      data-tauri-drag-region
      className="w-[54px] shrink-0 h-full z-30 flex flex-col items-center gap-1 py-3 bg-[var(--mx-rail)] border-e border-[var(--fl-stroke-strong)] select-none"
    >
      <div className="relative flex items-center justify-center mb-1.5">
        <motion.button
          type="button"
          aria-label="FluxGet"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          onClick={() => p.onChangeView("downloads")}
          className="peer rounded-xl cursor-pointer fl-focus"
        >
          <BrandMark size={32} />
        </motion.button>
        <RailTooltip label="FluxGet" />
      </div>

      <div className="w-5 h-px bg-slate-900/10 dark:bg-white/15 my-1" />

      {views.map(([v, I, label]) => (
        <RailBtn
          key={v}
          icon={I}
          label={label}
          active={p.activeView === v}
          onClick={() => p.onChangeView(v)}
        />
      ))}

      <RailBtn
        icon={Network}
        label={t.networks}
        onClick={p.onOpenNetworks}
        dot={
          (p.multiWanCount || 0) >= 2
            ? "bg-emerald-400"
            : (p.multiWanCount || 0) === 1 || p.multiWanEnabled
            ? "bg-indigo-400"
            : undefined
        }
      />

      <div className="flex-1 w-full" data-tauri-drag-region />

      <div className="w-5 h-px bg-slate-900/10 dark:bg-white/15 my-1" />

      <div className="mt-auto flex flex-col items-center gap-1">
        <div className="relative flex items-center justify-center">
          <motion.button
            type="button"
            aria-label={langLabel}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.92 }}
            transition={{ type: "spring", stiffness: 500, damping: 32 }}
            onClick={p.onToggleLanguage}
            className="peer fl-focus relative w-9 h-9 rounded-xl grid place-items-center text-[11px] font-semibold font-mono-tabular text-slate-600 hover:text-slate-900 hover:bg-slate-900/[0.06] dark:text-white/65 dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            {p.locale === "ar" ? "EN" : "AR"}
          </motion.button>
          <RailTooltip label={langLabel} />
        </div>

        <RailBtn
          icon={p.theme === "dark" ? Sun : Moon}
          label={themeLabel}
          onClick={p.onToggleTheme}
        />

        <RailBtn
          icon={Settings}
          label={settingsLabel}
          onClick={p.onOpenSettings}
          dot={p.hasUpdateAvailable ? "bg-[#10B981]" : undefined}
        />
      </div>
    </aside>
  );
}

interface BarProps {
  locale: Locale;
  activeView: WorkspaceView;
  multiWanCount?: number;
  hasUpdateAvailable?: boolean;
  onOpenUpdates?: () => void;
  onOpenNetworks?: () => void;
  isMaximized: boolean;
  onMinimizeWindow: () => void;
  onToggleMaximizeWindow: () => void;
  onHideWindow: () => void;
  onQuitApp: () => void;
}

export function FluxBar(p: BarProps) {
  const t = T[p.locale];

  const multiWanCount = p.multiWanCount || 0;

  const handleHeaderMouseDown = (e: MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, a, select, label")) return;
    window.fluxRealm?.startDragging?.().catch(() => {});
  };

  const handleHeaderDoubleClick = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, a, select, label")) return;
    p.onToggleMaximizeWindow();
  };

  const sectionTitle = t.titles[p.activeView as keyof typeof t.titles] ?? t.tasks;

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
      className="sticky top-0 z-20 flex items-center gap-2 px-3.5 h-12 bg-[var(--fl-bg)] border-b border-[var(--fl-stroke)] select-none shrink-0"
    >
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 min-w-0 me-auto pointer-events-none"
      >
        <BrandLockup compact showIcon={false} />
        <span className="text-[var(--fl-sub)]/60 text-xs" aria-hidden="true">
          •
        </span>
        <h1
          data-tauri-drag-region
          className="text-[13.5px] font-semibold text-[var(--fl-text)] truncate cursor-default"
        >
          {sectionTitle}
        </h1>
      </div>

      {p.hasUpdateAvailable && p.onOpenUpdates && (
        <button
          type="button"
          onClick={p.onOpenUpdates}
          title={p.locale === "ar" ? "يتوفر تحديث جديد" : "Update available"}
          className="fl-focus inline-flex items-center gap-1 px-2 h-7 rounded-lg border border-emerald-500/35 bg-emerald-500/12 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 transition-colors cursor-pointer shrink-0"
        >
          <ArrowUpCircle size={12.5} />
          <span className="hidden sm:inline">
            {p.locale === "ar" ? "تحديث متاح" : "Update"}
          </span>
        </button>
      )}

      {multiWanCount >= 2 && p.onOpenNetworks && (
        <button
          type="button"
          onClick={p.onOpenNetworks}
          title={t.networks}
          className="fl-focus hidden sm:inline-flex items-center gap-1 px-2 h-7 rounded-lg fl-recessed border border-[var(--fl-stroke)] text-[11px] font-medium text-[#10B981] hover:border-[#10B981]/40 transition-colors cursor-pointer shrink-0"
        >
          <Network size={12} />
          <span className="font-mono-tabular">{multiWanCount} WAN</span>
        </button>
      )}

      {/* Integrated Frameless Window Controls + Quit (32px hit targets) */}
      <div className="flex items-center gap-0.5 ps-2 ms-0.5 border-s border-[var(--fl-stroke)] shrink-0">
        <button
          type="button"
          onClick={p.onQuitApp}
          title={t.winQuit}
          aria-label={t.winQuit}
          className="fl-focus h-8 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium text-[var(--fl-sub)] hover:text-[#F43F5E] hover:bg-[#F43F5E]/12 transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer"
        >
          <Power size={13.5} />
          <span className="hidden xl:inline">{p.locale === "ar" ? "خروج" : "Quit"}</span>
        </button>

        <button
          type="button"
          onClick={p.onMinimizeWindow}
          title={t.winMinimize}
          aria-label={t.winMinimize}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer"
        >
          <Minus size={14} />
        </button>

        <button
          type="button"
          onClick={p.onToggleMaximizeWindow}
          title={p.isMaximized ? t.winRestore : t.winMaximize}
          aria-label={p.isMaximized ? t.winRestore : t.winMaximize}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer"
        >
          {p.isMaximized ? <Copy size={12.5} /> : <Square size={12.5} />}
        </button>

        <button
          type="button"
          onClick={p.onHideWindow}
          title={t.winHide}
          aria-label={t.winHide}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--fl-sub)] hover:text-[#F43F5E] hover:bg-[#F43F5E]/15 transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>
    </header>
  );
}
