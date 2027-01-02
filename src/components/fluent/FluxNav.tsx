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
  PictureInPicture2,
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
    tasks: "التحميلات",
    networks: "دمج الشبكات المتعددة",
    winMinimize: "تصغير النافذة",
    winMaximize: "تكبير النافذة",
    winRestore: "استعادة الحجم",
    winHide: "إخفاء في شريط المهام",
    winQuit: "إنهاء التطبيق بالكامل",
    titles: {
      downloads: "التحميلات",
      scheduler: "المجدول",
      networks: "دمج الشبكات المتعددة",
    },
  },
  en: {
    tasks: "Downloads",
    networks: "Multi-Network Bonding",
    winMinimize: "Minimize",
    winMaximize: "Maximize",
    winRestore: "Restore",
    winHide: "Hide to tray",
    winQuit: "Quit FluxGet",
    titles: {
      downloads: "Downloads",
      scheduler: "Scheduler",
      networks: "Multi-Network Bonding",
    },
  },
} as const;

type Ico = typeof Download;

function RailTooltip({ label }: { label: string }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute rtl:right-full rtl:mr-3 ltr:left-full ltr:ml-3 top-1/2 -translate-y-1/2 z-50 px-2.5 py-1.5 rounded-lg text-[12px] font-medium whitespace-nowrap bg-[var(--cp-surface)] text-[var(--cp-on-surface)] border border-[var(--cp-outline-variant)] shadow-lg shadow-black/15 opacity-0 peer-hover:opacity-100 peer-focus-visible:opacity-100 transition-opacity duration-150"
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
        whileTap={{ scale: 0.94 }}
        transition={{ type: "spring", stiffness: 500, damping: 34 }}
        onClick={onClick}
        className={`group peer fl-focus relative w-10 h-10 rounded-xl grid place-items-center transition-colors cursor-pointer ${
          active
            ? "bg-[var(--cp-surface-high)] text-[var(--cp-on-surface)] border border-[var(--cp-primary-container)]"
            : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] border border-transparent"
        }`}
      >
        <Icon size={18} strokeWidth={active ? 2.1 : 1.75} />
        {dot && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1.5 end-1.5 w-2 h-2 rounded-full ring-2 ring-[var(--mx-rail)] ${dot}`}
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

  const views: [WorkspaceView, Ico, string, string | undefined][] = [
    ["downloads", Download, t.tasks, undefined],
    ["scheduler", CalendarClock, t.titles.scheduler, undefined],
    [
      "networks",
      Network,
      t.networks,
      (p.multiWanCount || 0) >= 2
        ? "bg-[#10B981]"
        : (p.multiWanCount || 0) === 1 || p.multiWanEnabled
        ? "bg-[#2563EB]"
        : undefined,
    ],
  ];

  return (
    <aside
      data-tauri-drag-region
      className="w-[64px] shrink-0 h-full z-30 flex flex-col items-center gap-2 py-3 bg-[var(--mx-rail)] border-e border-[var(--cp-outline-variant)] select-none"
    >
      <div className="relative flex items-center justify-center mb-1">
        <motion.button
          type="button"
          aria-label="FluxGet"
          whileTap={{ scale: 0.94 }}
          onClick={() => p.onChangeView("downloads")}
          className="peer rounded-xl cursor-pointer fl-focus"
        >
          <BrandMark size={36} />
        </motion.button>
        <RailTooltip label="FluxGet" />
      </div>

      <div className="w-6 h-px bg-[var(--cp-outline-variant)]/70 my-0.5" />

      {views.map(([v, I, label, dot]) => (
        <RailBtn
          key={v}
          icon={I}
          label={label}
          active={p.activeView === v}
          dot={dot}
          onClick={() => {
            if (v === "networks") p.onOpenNetworks();
            else p.onChangeView(v);
          }}
        />
      ))}

      <div className="flex-1 w-full" data-tauri-drag-region />

      <div className="w-6 h-px bg-[var(--cp-outline-variant)]/70 my-0.5" />

      <div className="mt-auto flex flex-col items-center gap-1.5">
        <div className="relative flex items-center justify-center">
          <motion.button
            type="button"
            aria-label={langLabel}
            whileTap={{ scale: 0.94 }}
            transition={{ type: "spring", stiffness: 500, damping: 34 }}
            onClick={p.onToggleLanguage}
            className="peer fl-focus relative w-10 h-10 rounded-xl grid place-items-center text-[11px] font-semibold font-mono-tabular text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] transition-colors cursor-pointer"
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
  detailTitle?: string | null;
  multiWanCount?: number;
  hasUpdateAvailable?: boolean;
  onOpenUpdates?: () => void;
  onOpenNetworks?: () => void;
  onOpenMiniPreview?: () => void;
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

  const sectionTitle =
    p.detailTitle && p.activeView === "downloads"
      ? p.detailTitle
      : t.titles[p.activeView] ?? t.tasks;

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
      className="sticky top-0 z-20 flex items-center gap-2.5 px-4 h-[56px] bg-[var(--cp-bg)] border-b border-[var(--cp-outline-variant)] select-none shrink-0"
    >
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 min-w-0 me-auto pointer-events-none"
      >
        <BrandLockup compact showIcon={false} />
        <span className="text-[var(--cp-outline)] text-xs" aria-hidden="true">
          •
        </span>
        <h1
          data-tauri-drag-region
          className="text-[14px] font-medium text-[var(--cp-on-surface-variant)] truncate cursor-default"
        >
          {sectionTitle}
        </h1>
      </div>

      {p.hasUpdateAvailable && p.onOpenUpdates && (
        <button
          type="button"
          onClick={p.onOpenUpdates}
          title={p.locale === "ar" ? "يتوفر تحديث جديد" : "Update available"}
          className="fl-focus inline-flex items-center gap-1.5 px-3 h-7 rounded-full bg-[var(--cp-secondary-container)] text-[11.5px] font-semibold text-[var(--cp-on-secondary-container)] hover:opacity-90 transition-opacity cursor-pointer shrink-0"
        >
          <ArrowUpCircle size={13} />
          <span className="hidden sm:inline">
            {p.locale === "ar" ? "تحديث" : "Update"}
          </span>
        </button>
      )}

      {multiWanCount >= 2 && p.onOpenNetworks && (
        <button
          type="button"
          onClick={p.onOpenNetworks}
          title={t.networks}
          className="fl-focus hidden sm:inline-flex items-center gap-1.5 px-3 h-7 rounded-full bg-[var(--cp-surface-high)] text-[11.5px] font-medium text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-highest)] transition-colors cursor-pointer shrink-0"
        >
          <span className="w-2 h-2 rounded-full bg-[#10B981]" aria-hidden="true" />
          <span className="font-mono-tabular">{multiWanCount} WAN</span>
        </button>
      )}

      {p.onOpenMiniPreview && (
        <button
          type="button"
          onClick={p.onOpenMiniPreview}
          title={p.locale === "ar" ? "معاينة النوافذ المصغرة" : "Preview Mini-Windows"}
          className="fl-focus inline-flex items-center gap-1.5 px-2.5 h-7 rounded-full bg-[var(--cp-surface-high)] text-[11.5px] font-medium text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-highest)] transition-colors cursor-pointer shrink-0"
        >
          <PictureInPicture2 size={13} />
          <span className="hidden md:inline">
            {p.locale === "ar" ? "المصغرة" : "Mini"}
          </span>
        </button>
      )}

      {/* Window Controls: Quit (Power) + Minimize + Maximize + Hide to Tray (X) */}
      <div className="flex items-center gap-0.5 ps-2.5 ms-1 border-s border-[var(--cp-outline-variant)] shrink-0">
        <button
          type="button"
          onClick={p.onQuitApp}
          title={t.winQuit}
          aria-label={t.winQuit}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-error)] hover:bg-[var(--cp-error-container)] transition-colors cursor-pointer"
        >
          <Power size={14} />
        </button>

        <button
          type="button"
          onClick={p.onMinimizeWindow}
          title={t.winMinimize}
          aria-label={t.winMinimize}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] transition-colors cursor-pointer"
        >
          <Minus size={14} />
        </button>

        <button
          type="button"
          onClick={p.onToggleMaximizeWindow}
          title={p.isMaximized ? t.winRestore : t.winMaximize}
          aria-label={p.isMaximized ? t.winRestore : t.winMaximize}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] transition-colors cursor-pointer"
        >
          {p.isMaximized ? <Copy size={12.5} /> : <Square size={12.5} />}
        </button>

        <button
          type="button"
          onClick={p.onHideWindow}
          title={t.winHide}
          aria-label={t.winHide}
          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-error)] hover:bg-[var(--cp-error-container)] transition-colors cursor-pointer"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
}
