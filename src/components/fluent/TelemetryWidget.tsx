import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  HardDriveDownload,
  Network,
  RotateCcw,
  Wifi,
} from "lucide-react";
import {
  DataUsageNetworkType,
  DataUsageSummary,
  DownloadTask,
  Locale,
} from "../../types/app";
import { formatBytes, formatSpeed } from "../../utils/formatters";
import { getInterfaceColor, Spark, SparkSeries } from "./FluentTransfers";

export const TELEMETRY_WIDGET_WIDTH = 264;

const COPY = {
  ar: {
    title: "مراقبة الشبكات والبيانات",
    dl: "سرعة التنزيل",
    active: "نشط",
    noActiveNets: "لا توجد شبكات نشطة حالياً",
    usage: "استهلاك البيانات",
    today: "اليوم",
    month: "هذا الشهر",
    usageByNetwork: "الاستهلاك حسب الشبكة",
    noUsage: "لا توجد بيانات مسجلة بعد",
    resetUsage: "تصفير العداد",
    confirmReset: "تأكيد التصفير؟",
    collapse: "إخفاء لوحة الشبكات",
    networks: "دمج الشبكات",
  },
  en: {
    title: "Network & Data Monitor",
    dl: "Download speed",
    active: "active",
    noActiveNets: "No active transfers right now",
    usage: "Data usage",
    today: "Today",
    month: "This month",
    usageByNetwork: "Usage by Network",
    noUsage: "No usage recorded yet",
    resetUsage: "Reset counters",
    confirmReset: "Confirm reset?",
    collapse: "Collapse network panel",
    networks: "Multi-WAN",
  },
} as const;

function UsageNetIcon({ type }: { type: DataUsageNetworkType }) {
  if (type === "wifi") return <Wifi size={11.5} className="shrink-0 opacity-85" />;
  if (type === "ethernet" || type === "usb") {
    return <Network size={11.5} className="shrink-0 opacity-85" />;
  }
  return <Globe size={11.5} className="shrink-0 opacity-85" />;
}

interface TelemetryWidgetProps {
  locale: Locale;
  tasks: DownloadTask[];
  ifaceSeries?: SparkSeries[];
  dataUsage?: DataUsageSummary;
  onResetDataUsage?: () => void;
  onClose: () => void;
  onOpenNetworks?: () => void;
  mode: "floating" | "popover";
  wingSide?: "left" | "right";
}

export function TelemetryWidget({
  locale,
  tasks,
  ifaceSeries,
  dataUsage,
  onResetDataUsage,
  onClose,
  onOpenNetworks,
  mode,
  wingSide,
}: TelemetryWidgetProps) {
  const t = COPY[locale];
  const isRtl = locale === "ar";
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageTab, setUsageTab] = useState<"today" | "month">("today");
  const [confirmReset, setConfirmReset] = useState(false);
  const confirmResetTimerRef = useRef<number | null>(null);

  const speed = tasks.reduce(
    (sum, item) => sum + (item.status === "downloading" ? item.speedBps : 0),
    0
  );
  const activeCount = tasks.filter((item) => item.status === "downloading").length;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const [hist, setHist] = useState<number[]>(() => Array(30).fill(0));

  useEffect(() => {
    const id = window.setInterval(() => {
      setHist((prev) => {
        if (speedRef.current === 0 && prev.every((v) => v === 0)) return prev;
        return [...prev.slice(1), speedRef.current];
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (confirmResetTimerRef.current !== null) {
        window.clearTimeout(confirmResetTimerRef.current);
      }
    };
  }, []);

  const todayBytes = dataUsage?.todayBytes || 0;
  const monthBytes = dataUsage?.monthBytes || 0;
  const activeList =
    usageTab === "today"
      ? dataUsage?.todayNetworks || []
      : dataUsage?.monthNetworks || [];
  const activeTotal = Math.max(
    1,
    usageTab === "today" ? todayBytes : monthBytes
  );
  const usedColors = new Set<string>();
  const activeIfaces = (ifaceSeries || []).filter(
    (s) => (s.speedBps ?? 0) > 0 || (s.downloadedBytes ?? 0) > 0
  );

  // Collapse arrow always points inward toward the main task panel
  const effectiveSide =
    mode === "floating" && wingSide
      ? wingSide
      : isRtl
        ? "left"
        : "right";
  const CollapseIcon = effectiveSide === "left" ? ChevronRight : ChevronLeft;

  return (
    <aside
      aria-label={t.title}
      className={`fl-telemetry-surface w-full box-border flex flex-col rounded-2xl border border-[var(--fl-stroke-strong)] bg-[#ffffff] dark:bg-[#18181B] overflow-hidden select-none ${
        mode === "popover" ? "max-h-full shadow-lg" : ""
      }`}
    >
      {/* Compact Widget Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--fl-stroke)] bg-[#f8fafc] dark:bg-[#111113]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-5 h-5 rounded-md grid place-items-center bg-[#eef2ff] dark:bg-[#6366F1]/16 text-[#6366F1] shrink-0">
            <Activity size={12.5} />
          </span>
          <span className="text-[11.5px] font-semibold text-[var(--fl-text)] truncate">
            {t.title}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenNetworks && (
            <button
              type="button"
              onClick={onOpenNetworks}
              title={t.networks}
              aria-label={t.networks}
              className="fl-focus w-6 h-6 rounded-md grid place-items-center text-[var(--fl-sub)] hover:text-[var(--fl-accent)] hover:bg-[var(--fl-stroke)] transition-colors cursor-pointer"
            >
              <Network size={12.5} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title={t.collapse}
            aria-label={t.collapse}
            className="fl-focus w-6 h-6 rounded-md grid place-items-center text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-stroke)] transition-colors cursor-pointer"
          >
            <CollapseIcon size={14} />
          </button>
        </div>
      </div>

      {/* Telemetry Body */}
      <div
        className={`p-3 space-y-4 bg-[#ffffff] dark:bg-[#18181B] ${
          mode === "popover" ? "flex-1 min-h-0 overflow-y-auto fl-telemetry-scroll" : ""
        }`}
      >
        {/* Card 1: Multi-Network Download Speed */}
        <div className="rounded-xl p-2.5 border border-[var(--fl-stroke)] bg-[#f8fafc] dark:bg-[#1F1F23] space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-1.5 text-[11px] text-[var(--fl-sub)]">
            <span className="font-medium truncate">{t.dl}</span>
            <span className="font-mono-tabular tabular-nums font-medium shrink-0 inline-flex items-center gap-1">
              {activeCount > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" />
              )}
              <span>
                {activeCount} {t.active}
              </span>
            </span>
          </div>

          <div
            className="text-[15px] font-bold font-mono-tabular tabular-nums text-[var(--fl-text)] leading-tight"
            dir="ltr"
          >
            {formatSpeed(speed)}
          </div>

          <Spark
            data={hist}
            color="var(--fl-accent)"
            series={ifaceSeries}
            compact
          />

          <div className="pt-1.5 border-t border-[var(--fl-stroke)] space-y-1">
            {activeIfaces.length > 0 ? (
              activeIfaces.slice(0, 4).map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-1.5 text-[10.5px] tabular-nums"
                  title={`${s.name}: ${formatSpeed(s.speedBps ?? 0)} · ${formatBytes(
                    s.downloadedBytes ?? 0
                  )}`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="truncate text-[var(--fl-text)]" dir="auto">
                      {s.name}
                    </span>
                  </div>
                  <span
                    className="font-mono-tabular text-[var(--fl-sub)] shrink-0"
                    dir="ltr"
                  >
                    {formatSpeed(s.speedBps ?? 0)}
                  </span>
                </div>
              ))
            ) : (
              <div className="text-[10.5px] text-[var(--fl-sub)]/85 text-center py-0.5">
                {t.noActiveNets}
              </div>
            )}
          </div>
        </div>

        {/* Card 2: Data Usage + Per-Network Breakdown (Preserved FluxGet Design) */}
        <div className="rounded-xl border border-[var(--fl-stroke)] bg-[#f8fafc] dark:bg-[#1F1F23] overflow-hidden shrink-0">
          <button
            type="button"
            onClick={() => {
              setUsageOpen((v) => !v);
              setConfirmReset(false);
            }}
            aria-expanded={usageOpen}
            className="fl-focus w-full p-2.5 text-start hover:bg-[var(--fl-card-hover)] transition-all duration-150 ease-out active:scale-[0.99] cursor-pointer"
          >
            <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--fl-sub)] mb-1.5">
              <span className="inline-flex items-center gap-1.5 truncate font-medium">
                <HardDriveDownload
                  size={12.5}
                  className="text-[var(--fl-accent)] shrink-0"
                />
                <span className="truncate">{t.usage}</span>
              </span>
              <ChevronDown
                size={13}
                className={`shrink-0 transition-transform duration-200 ease-out ${
                  usageOpen ? "rotate-180 text-[var(--fl-accent)]" : "opacity-70"
                }`}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <div className="text-[10px] text-[var(--fl-sub)] truncate">
                  {t.today}
                </div>
                <div
                  className="text-[12.5px] font-semibold font-mono-tabular tabular-nums text-[var(--fl-text)] truncate"
                  dir="ltr"
                >
                  {formatBytes(todayBytes)}
                </div>
              </div>
              <div className="min-w-0 border-s border-[var(--fl-stroke)] ps-2.5">
                <div className="text-[10px] text-[var(--fl-sub)] truncate">
                  {t.month}
                </div>
                <div
                  className="text-[12.5px] font-semibold font-mono-tabular tabular-nums text-[var(--fl-text)] truncate"
                  dir="ltr"
                >
                  {formatBytes(monthBytes)}
                </div>
              </div>
            </div>
          </button>

          <AnimatePresence initial={false}>
            {usageOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="overflow-hidden border-t border-[var(--fl-stroke)]"
              >
                <div className="p-2.5 space-y-2 fl-recessed">
                  <div className="text-[11px] font-semibold text-[var(--fl-sub)] text-start">
                    {t.usageByNetwork}
                  </div>

                  <div className="grid grid-cols-2 gap-1 rounded-lg p-0.5 bg-[#e2e8f0] dark:bg-[#1F1F23] text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setUsageTab("today")}
                      className={`fl-focus py-1 rounded-md font-medium transition-colors duration-150 cursor-pointer ${
                        usageTab === "today"
                          ? "bg-[#ffffff] dark:bg-[#18181B] text-[var(--fl-text)]"
                          : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                      }`}
                    >
                      {t.today}
                    </button>
                    <button
                      type="button"
                      onClick={() => setUsageTab("month")}
                      className={`fl-focus py-1 rounded-md font-medium transition-colors duration-150 cursor-pointer ${
                        usageTab === "month"
                          ? "bg-[#ffffff] dark:bg-[#18181B] text-[var(--fl-text)]"
                          : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                      }`}
                    >
                      {t.month}
                    </button>
                  </div>

                  <div className="pt-1.5 border-t border-[var(--fl-stroke)]">
                    {activeList.length === 0 ? (
                      <div className="py-2 text-center text-[10.5px] text-[var(--fl-sub)]">
                        {t.noUsage}
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-60 overflow-y-auto fl-telemetry-scroll pe-0.5">
                        {activeList.map((net, idx) => {
                          const color = getInterfaceColor(
                            idx,
                            net.type === "default" ? "other" : net.type,
                            usedColors
                          );
                          usedColors.add(color);
                          const pct = Math.max(
                            2,
                            Math.min(100, Math.round((net.bytes / activeTotal) * 100))
                          );
                          return (
                            <div key={net.id} className="space-y-0.5">
                              <div className="flex items-center justify-between gap-1.5 text-[10.5px] tabular-nums">
                                <span className="inline-flex items-center gap-1 min-w-0 text-[var(--fl-text)]">
                                  <UsageNetIcon type={net.type} />
                                  <span
                                    className="truncate"
                                    dir="auto"
                                    title={net.name}
                                  >
                                    {net.name}
                                  </span>
                                </span>
                                <span
                                  className="font-mono-tabular text-[var(--fl-sub)] shrink-0"
                                  dir="ltr"
                                >
                                  {formatBytes(net.bytes)}
                                </span>
                              </div>
                              <div className="h-1 rounded-full bg-[var(--fl-stroke)] overflow-hidden">
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{ width: `${pct}%`, backgroundColor: color }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {onResetDataUsage && (todayBytes > 0 || monthBytes > 0) && (
                    <div className="pt-1 border-t border-[var(--fl-stroke)] flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          if (!confirmReset) {
                            setConfirmReset(true);
                            if (confirmResetTimerRef.current !== null) {
                              window.clearTimeout(confirmResetTimerRef.current);
                            }
                            confirmResetTimerRef.current = window.setTimeout(() => {
                              setConfirmReset(false);
                              confirmResetTimerRef.current = null;
                            }, 3000);
                            return;
                          }
                          if (confirmResetTimerRef.current !== null) {
                            window.clearTimeout(confirmResetTimerRef.current);
                            confirmResetTimerRef.current = null;
                          }
                          setConfirmReset(false);
                          onResetDataUsage?.();
                        }}
                        onBlur={() => {
                          if (confirmResetTimerRef.current !== null) {
                            window.clearTimeout(confirmResetTimerRef.current);
                            confirmResetTimerRef.current = null;
                          }
                          setConfirmReset(false);
                        }}
                        className={`fl-focus inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-1 rounded-md transition-all duration-150 ease-out active:scale-[0.97] cursor-pointer ${
                          confirmReset
                            ? "bg-[#F43F5E]/15 text-[#F43F5E]"
                            : "text-[var(--fl-sub)] hover:text-[#F43F5E]"
                        }`}
                      >
                        <RotateCcw size={10.5} />
                        <span>{confirmReset ? t.confirmReset : t.resetUsage}</span>
                      </button>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </aside>
  );
}
