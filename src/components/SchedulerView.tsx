import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  FolderOpen,
  Gauge,
  Moon,
  Pause,
  Play,
  Plus,
  Power,
  Repeat,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Locale, PostDownloadAction, ScheduleJob } from "../types/app";
import { InfoHint } from "./InfoHint";

export type TimeFormatMode = "12h" | "24h";

const TIME_FORMAT_STORAGE_KEY = "fluxget_scheduler_time_format";

function loadTimeFormat(): TimeFormatMode {
  try {
    const saved = localStorage.getItem(TIME_FORMAT_STORAGE_KEY);
    if (saved === "12h" || saved === "24h") return saved;
  } catch {
    // ignore
  }
  return "12h";
}

function parseHhMm(hhmm: string): { hour24: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return { hour24: 0, minute: 0 };
  const h = Math.max(0, Math.min(23, Number(m[1]) || 0));
  const min = Math.max(0, Math.min(59, Number(m[2]) || 0));
  return { hour24: h, minute: min };
}

function toHhMm(hour24: number, minute: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  const m = ((minute % 60) + 60) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function to12hParts(hour24: number): { hour12: number; period: "AM" | "PM" } {
  const period: "AM" | "PM" = hour24 >= 12 ? "PM" : "AM";
  const mod = hour24 % 12;
  return { hour12: mod === 0 ? 12 : mod, period };
}

function to24hFrom12h(hour12: number, period: "AM" | "PM"): number {
  const h = Math.max(1, Math.min(12, hour12));
  if (period === "AM") return h === 12 ? 0 : h;
  return h === 12 ? 12 : h + 12;
}

function formatTimeDisplay(
  hhmm: string,
  format: TimeFormatMode,
  locale: Locale
): string {
  const { hour24, minute } = parseHhMm(hhmm);
  const mm = String(minute).padStart(2, "0");
  if (format === "24h") {
    return `${String(hour24).padStart(2, "0")}:${mm}`;
  }
  const { hour12, period } = to12hParts(hour24);
  const suffix =
    locale === "ar" ? (period === "AM" ? "ص" : "م") : period;
  return `${String(hour12).padStart(2, "0")}:${mm} ${suffix}`;
}

function computeWindowDurationLabel(
  startHhMm: string,
  stopHhMm: string,
  locale: Locale
): { label: string; overnight: boolean } {
  const s = parseHhMm(startHhMm);
  const e = parseHhMm(stopHhMm);
  const sMin = s.hour24 * 60 + s.minute;
  const eMin = e.hour24 * 60 + e.minute;
  const overnight = eMin <= sMin;
  let diff = eMin - sMin;
  if (diff <= 0) diff += 24 * 60;
  const hrs = Math.floor(diff / 60);
  const mins = diff % 60;
  if (locale === "ar") {
    if (hrs > 0 && mins > 0) return { label: `${hrs} س ${mins} د`, overnight };
    if (hrs > 0) return { label: `${hrs} ساعة`, overnight };
    return { label: `${mins} دقيقة`, overnight };
  }
  if (hrs > 0 && mins > 0) return { label: `${hrs}h ${mins}m`, overnight };
  if (hrs > 0) return { label: `${hrs}h`, overnight };
  return { label: `${mins}m`, overnight };
}

function parseJobCustomDays(daysJson?: string): number[] {
  if (!daysJson) return [];
  try {
    const parsed = JSON.parse(daysJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((d): d is number => typeof d === "number" && d >= 0 && d <= 6);
  } catch {
    return [];
  }
}

function isJobActiveNow(job: ScheduleJob, now: Date): boolean {
  if (!job.enabled) return false;
  const s = parseHhMm(job.startTime);
  const e = parseHhMm(job.stopTime);
  const sMin = s.hour24 * 60 + s.minute;
  const eMin = e.hour24 * 60 + e.minute;
  const day = now.getDay();

  if (job.repeat === "weekdays" && (day === 0 || day === 6)) return false;
  if (job.repeat === "custom") {
    const days = parseJobCustomDays(job.daysJson);
    if (!days.includes(day)) return false;
  }
  if (job.repeat === "once" && now.getTime() - job.createdAt > 24 * 3600 * 1000) {
    return false;
  }

  const curMin = now.getHours() * 60 + now.getMinutes();
  if (sMin <= eMin) return curMin >= sMin && curMin < eMin;
  return curMin >= sMin || curMin < eMin;
}

function getNextWindowCountdown(
  job: ScheduleJob,
  now: Date,
  locale: Locale,
  timeFormat: TimeFormatMode
): { active: boolean; text: string } {
  const active = isJobActiveNow(job, now);
  if (active) {
    const endFormatted = formatTimeDisplay(job.stopTime, timeFormat, locale);
    return {
      active: true,
      text:
        locale === "ar"
          ? `نشط الآن · ينتهي ${endFormatted}`
          : `Active now · ends ${endFormatted}`,
    };
  }
  if (!job.enabled) {
    return {
      active: false,
      text: locale === "ar" ? "متوقف مؤقتاً" : "Paused",
    };
  }

  const s = parseHhMm(job.startTime);
  const startFormatted = formatTimeDisplay(job.startTime, timeFormat, locale);
  const allowedDays: number[] =
    job.repeat === "weekdays"
      ? [1, 2, 3, 4, 5]
      : job.repeat === "custom"
      ? parseJobCustomDays(job.daysJson)
      : [0, 1, 2, 3, 4, 5, 6];

  if (allowedDays.length === 0) {
    return {
      active: false,
      text: locale === "ar" ? `يبدأ ${startFormatted}` : `Starts ${startFormatted}`,
    };
  }

  for (let offset = 0; offset <= 7; offset++) {
    const cand = new Date(now.getTime() + offset * 24 * 3600 * 1000);
    cand.setHours(s.hour24, s.minute, 0, 0);
    if (cand.getTime() <= now.getTime()) continue;
    if (!allowedDays.includes(cand.getDay())) continue;
    const diffMin = Math.max(1, Math.round((cand.getTime() - now.getTime()) / 60000));
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    if (locale === "ar") {
      const span = hrs > 0 ? `${hrs} س ${mins} د` : `${mins} د`;
      return { active: false, text: `يبدأ خلال ${span}` };
    }
    const span = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
    return { active: false, text: `Starts in ${span}` };
  }

  return {
    active: false,
    text: locale === "ar" ? `يبدأ ${startFormatted}` : `Starts ${startFormatted}`,
  };
}

interface CustomTimePickerProps {
  label: string;
  value: string; // HH:mm
  onChange: (nextHhMm: string) => void;
  timeFormat: TimeFormatMode;
  locale: Locale;
  accentTone: "start" | "stop";
}

const MINUTE_PRESETS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

const CustomTimePicker: React.FC<CustomTimePickerProps> = ({
  label,
  value,
  onChange,
  timeFormat,
  locale,
  accentTone,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    width: number;
    placement: "top" | "bottom";
    ready: boolean;
  }>({ left: -9999, top: -9999, width: 280, placement: "bottom", ready: false });

  const { hour24, minute } = parseHhMm(value);
  const { hour12, period } = to12hParts(hour24);

  const togglePopover = useCallback(() => {
    setPopoverOpen((prev) => {
      if (!prev) {
        setCoords((c) => ({ ...c, ready: false, placement: "bottom" }));
      }
      return !prev;
    });
  }, []);

  useEffect(() => {
    if (!popoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setPopoverOpen(false);
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (popoverRef.current && target && popoverRef.current.contains(target)) return;
      setPopoverOpen(false);
    };
    const onDismiss = () => setPopoverOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  useLayoutEffect(() => {
    if (!popoverOpen || !rootRef.current || !popoverRef.current) return;
    const anchorRect = rootRef.current.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const gap = 8;
    const desiredWidth = Math.min(300, Math.max(250, Math.round(anchorRect.width)));
    const actualWidth = popRect.width > 0 ? popRect.width : desiredWidth;
    const isRtl = locale === "ar" || document.documentElement.dir === "rtl";

    let left = isRtl ? anchorRect.right - actualWidth : anchorRect.left;
    const maxLeft = Math.max(margin, vw - actualWidth - margin);
    left = Math.min(Math.max(margin, left), maxLeft);

    let placement: "top" | "bottom" = "bottom";
    let top = anchorRect.bottom + gap;
    if (top + popRect.height > vh - margin) {
      const aboveTop = anchorRect.top - popRect.height - gap;
      if (aboveTop >= margin || anchorRect.top > vh / 2) {
        top = aboveTop;
        placement = "top";
      }
    }
    const maxTop = Math.max(margin, vh - popRect.height - margin);
    top = Math.min(Math.max(margin, top), maxTop);

    setCoords({
      left: Math.round(left),
      top: Math.round(top),
      width: desiredWidth,
      placement,
      ready: true,
    });
  }, [popoverOpen, timeFormat, locale]);

  const stepHour = (delta: number) => {
    onChange(toHhMm(hour24 + delta, minute));
  };

  const stepMinute = (delta: number) => {
    onChange(toHhMm(hour24, minute + delta));
  };

  const setPeriod = (nextPeriod: "AM" | "PM") => {
    if (nextPeriod === period) return;
    onChange(toHhMm(to24hFrom12h(hour12, nextPeriod), minute));
  };

  const displayHour =
    timeFormat === "12h"
      ? String(hour12).padStart(2, "0")
      : String(hour24).padStart(2, "0");
  const displayMinute = String(minute).padStart(2, "0");

  const hoursGrid =
    timeFormat === "12h"
      ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      : Array.from({ length: 24 }, (_, i) => i);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <div className="rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-bg)]/75 p-3 shadow-xs transition-colors hover:border-[var(--fl-accent)]/40 min-w-0">
        <div className="flex items-center justify-between gap-2 mb-2.5 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-6 h-6 rounded-lg grid place-items-center shrink-0 ${
                accentTone === "start"
                  ? "bg-emerald-500/12 text-emerald-500"
                  : "bg-amber-500/12 text-amber-500"
              }`}
            >
              {accentTone === "start" ? (
                <Play className="w-3 h-3" />
              ) : (
                <Pause className="w-3 h-3" />
              )}
            </span>
            <span className="text-xs font-semibold text-[var(--fl-text)] truncate">
              {label}
            </span>
          </div>

          <button
            type="button"
            onClick={togglePopover}
            className="fl-focus inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[10.5px] font-medium text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] shrink-0"
          >
            <Clock className="w-3 h-3 text-[var(--fl-accent)]" />
            <span>{locale === "ar" ? "تحديد" : "Pick"}</span>
          </button>
        </div>

        {/* Tactile Steppers + Digital Readout */}
        <div
          dir="ltr"
          className="flex items-center justify-between gap-2 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] px-3 py-2"
        >
          <div className="flex items-center gap-1.5">
            {/* Hour Stepper */}
            <div className="flex flex-col items-center">
              <button
                type="button"
                aria-label={locale === "ar" ? "زيادة الساعة" : "Increment hour"}
                onClick={() => stepHour(1)}
                className="fl-focus p-0.5 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.92]"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={togglePopover}
                className="fl-focus px-1.5 py-0.5 rounded-lg text-lg font-bold font-mono-tabular tabular-nums text-[var(--fl-text)] hover:bg-[var(--fl-accent-soft)] cursor-pointer transition-colors leading-none"
              >
                {displayHour}
              </button>
              <button
                type="button"
                aria-label={locale === "ar" ? "إنقاص الساعة" : "Decrement hour"}
                onClick={() => stepHour(-1)}
                className="fl-focus p-0.5 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.92]"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>

            <span className="text-base font-bold font-mono-tabular text-[var(--fl-sub)] pb-0.5 select-none">
              :
            </span>

            {/* Minute Stepper */}
            <div className="flex flex-col items-center">
              <button
                type="button"
                aria-label={locale === "ar" ? "زيادة الدقيقة" : "Increment minute"}
                onClick={() => stepMinute(1)}
                className="fl-focus p-0.5 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.92]"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={togglePopover}
                className="fl-focus px-1.5 py-0.5 rounded-lg text-lg font-bold font-mono-tabular tabular-nums text-[var(--fl-text)] hover:bg-[var(--fl-accent-soft)] cursor-pointer transition-colors leading-none"
              >
                {displayMinute}
              </button>
              <button
                type="button"
                aria-label={locale === "ar" ? "إنقاص الدقيقة" : "Decrement minute"}
                onClick={() => stepMinute(-1)}
                className="fl-focus p-0.5 rounded-md text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.92]"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {timeFormat === "12h" ? (
            <div className="flex flex-col gap-1 p-0.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)]">
              {(["AM", "PM"] as const).map((p) => {
                const active = period === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPeriod(p)}
                    className={`fl-focus px-2 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.95] ${
                      active
                        ? "bg-[var(--fl-accent)] text-white shadow-xs"
                        : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                    }`}
                  >
                    {locale === "ar" ? (p === "AM" ? "ص" : "م") : p}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[10.5px] font-mono-tabular font-semibold text-[var(--fl-sub)]">
              24H
            </span>
          )}
        </div>
      </div>

      {/* Interactive Hour & Minute Popover (Portaled & Viewport-Clamped) */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {popoverOpen && (
              <motion.div
                ref={popoverRef}
                dir={locale === "ar" ? "rtl" : "ltr"}
                initial={{ opacity: 0, scale: 0.97, y: coords.placement === "bottom" ? -4 : 4 }}
                animate={
                  coords.ready
                    ? { opacity: 1, scale: 1, y: 0 }
                    : { opacity: 0, scale: 0.97, y: coords.placement === "bottom" ? -4 : 4 }
                }
                exit={{ opacity: 0, scale: 0.97, y: coords.placement === "bottom" ? -4 : 4 }}
                transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  left: `${coords.left}px`,
                  top: `${coords.top}px`,
                  width: `${coords.width}px`,
                  transformOrigin:
                    coords.placement === "bottom"
                      ? locale === "ar"
                        ? "top right"
                        : "top left"
                      : locale === "ar"
                      ? "bottom right"
                      : "bottom left",
                }}
                className="fixed z-[9999] rounded-xl fl-glass-modal p-3 shadow-2xl space-y-3"
              >
                <div>
                  <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--fl-sub)] mb-1.5">
                    <span>{locale === "ar" ? "الساعة" : "Hour"}</span>
                    {timeFormat === "12h" && (
                      <div className="inline-flex rounded-md border border-[var(--fl-stroke)] bg-[var(--fl-card)] p-0.5">
                        {(["AM", "PM"] as const).map((p) => (
                          <button
                            key={p}
                            type="button"
                            onClick={() => setPeriod(p)}
                            className={`fl-focus px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.95] ${
                              period === p
                                ? "bg-[var(--fl-accent)] text-white"
                                : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                            }`}
                          >
                            {locale === "ar" ? (p === "AM" ? "ص" : "م") : p}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div dir="ltr" className="grid grid-cols-6 gap-1">
                    {hoursGrid.map((h) => {
                      const targetHour24 =
                        timeFormat === "12h" ? to24hFrom12h(h, period) : h;
                      const active =
                        timeFormat === "12h" ? hour12 === h : hour24 === h;
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() => onChange(toHhMm(targetHour24, minute))}
                          className={`fl-focus py-1.5 rounded-lg text-[11px] font-mono-tabular tabular-nums font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.95] ${
                            active
                              ? "bg-[var(--fl-accent)] text-white shadow-xs"
                              : "border border-[var(--fl-stroke)]/70 bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
                          }`}
                        >
                          {String(h).padStart(2, "0")}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2 border-t border-[var(--fl-stroke)]">
                  <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--fl-sub)] mb-1.5">
                    <span>{locale === "ar" ? "الدقيقة" : "Minute"}</span>
                    <span className="font-mono-tabular tabular-nums text-[var(--fl-text)]" dir="ltr">
                      :{displayMinute}
                    </span>
                  </div>
                  <div dir="ltr" className="grid grid-cols-6 gap-1">
                    {MINUTE_PRESETS.map((m) => {
                      const active = minute === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            onChange(toHhMm(hour24, m));
                            setPopoverOpen(false);
                          }}
                          className={`fl-focus py-1.5 rounded-lg text-[11px] font-mono-tabular tabular-nums font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.95] ${
                            active
                              ? "bg-[var(--fl-accent)] text-white shadow-xs"
                              : "border border-[var(--fl-stroke)]/70 bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
                          }`}
                        >
                          {String(m).padStart(2, "0")}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};

interface SchedulerViewProps {
  locale: Locale;
  jobs: ScheduleJob[];
  schedulerEnabled?: boolean;
  onToggleSchedulerEnabled?: (enabled: boolean) => void;
  postDownloadAction?: PostDownloadAction;
  onChangePostDownloadAction?: (action: PostDownloadAction) => void;
  onCreateJob: (job: Omit<ScheduleJob, "_id" | "createdAt">) => void;
  onToggleJob: (job: ScheduleJob) => void;
  onDeleteJob: (id: string) => void;
}

const WEEKDAY_ITEMS: Array<{ day: number; ar: string; en: string }> = [
  { day: 0, ar: "أحد", en: "Sun" },
  { day: 1, ar: "إثنين", en: "Mon" },
  { day: 2, ar: "ثلاثاء", en: "Tue" },
  { day: 3, ar: "أربعاء", en: "Wed" },
  { day: 4, ar: "خميس", en: "Thu" },
  { day: 5, ar: "جمعة", en: "Fri" },
  { day: 6, ar: "سبت", en: "Sat" },
];

export const SchedulerView: React.FC<SchedulerViewProps> = ({
  locale,
  jobs,
  schedulerEnabled = true,
  onToggleSchedulerEnabled,
  postDownloadAction = "none",
  onChangePostDownloadAction,
  onCreateJob,
  onToggleJob,
  onDeleteJob,
}) => {
  const [timeFormat, setTimeFormat] = useState<TimeFormatMode>(loadTimeFormat);
  const [name, setName] = useState("");
  const [startTime, setStartTime] = useState("02:00");
  const [stopTime, setStopTime] = useState("06:00");
  const [capKbps, setCapKbps] = useState("0");
  const [repeat, setRepeat] = useState<"once" | "daily" | "weekdays" | "custom">("daily");
  const [customDays, setCustomDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [jobPostAction, setJobPostAction] = useState<PostDownloadAction>(postDownloadAction);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  const handleTimeFormatChange = (next: TimeFormatMode) => {
    setTimeFormat(next);
    try {
      localStorage.setItem(TIME_FORMAT_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleRepeatPreset = (preset: "once" | "daily" | "weekdays" | "custom") => {
    setRepeat(preset);
    if (preset === "daily") {
      setCustomDays([0, 1, 2, 3, 4, 5, 6]);
    } else if (preset === "weekdays") {
      setCustomDays([1, 2, 3, 4, 5]);
    } else if (preset === "custom" && customDays.length === 0) {
      setCustomDays([1, 2, 3, 4, 5]);
    }
  };

  const handleToggleDay = (day: number) => {
    setRepeat("custom");
    setCustomDays((prev) => {
      if (prev.includes(day)) {
        if (prev.length <= 1) return prev;
        return prev.filter((d) => d !== day);
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedName =
      name.trim() ||
      (locale === "ar"
        ? `جدول ${formatTimeDisplay(startTime, timeFormat, locale)}`
        : `Schedule ${formatTimeDisplay(startTime, timeFormat, locale)}`);
    onCreateJob({
      name: resolvedName,
      startTime,
      stopTime,
      bandwidthCapKbps: Math.max(0, parseInt(capKbps, 10) || 0),
      repeat,
      daysJson: repeat === "custom" ? JSON.stringify(customDays) : undefined,
      postDownloadAction: jobPostAction,
      enabled: true,
      taskIdsJson: "[]",
    });
    setName("");
  };

  const windowInfo = useMemo(
    () => computeWindowDurationLabel(startTime, stopTime, locale),
    [startTime, stopTime, locale]
  );

  const formatRepeatSummary = (job: ScheduleJob): string => {
    if (job.repeat === "once") return locale === "ar" ? "مرة واحدة" : "Once";
    if (job.repeat === "daily") return locale === "ar" ? "يومياً" : "Daily";
    if (job.repeat === "weekdays") return locale === "ar" ? "أيام العمل" : "Weekdays";
    const days = parseJobCustomDays(job.daysJson);
    if (days.length === 0) return locale === "ar" ? "مخصص" : "Custom";
    return days
      .map((d) => WEEKDAY_ITEMS.find((w) => w.day === d))
      .filter((w): w is (typeof WEEKDAY_ITEMS)[number] => Boolean(w))
      .map((w) => (locale === "ar" ? w.ar : w.en))
      .join("، ");
  };

  const postActions: Array<{
    key: PostDownloadAction;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      key: "none",
      label: locale === "ar" ? "لا شيء" : "None",
      icon: <Sparkles className="w-3.5 h-3.5" />,
    },
    {
      key: "openFolder",
      label: locale === "ar" ? "فتح المجلد" : "Open Folder",
      icon: <FolderOpen className="w-3.5 h-3.5" />,
    },
    {
      key: "sleep",
      label: locale === "ar" ? "وضع السكون" : "Sleep PC",
      icon: <Moon className="w-3.5 h-3.5" />,
    },
    {
      key: "shutdown",
      label: locale === "ar" ? "إيقاف التشغيل" : "Shutdown PC",
      icon: <Power className="w-3.5 h-3.5" />,
    },
  ];

  const activeJobsCount = useMemo(
    () => jobs.filter((j) => isJobActiveNow(j, now)).length,
    [jobs, now]
  );

  return (
    <div className="flex-1 overflow-y-auto overflow-x-hidden p-5 sm:p-6 text-[var(--fl-text)] min-w-0">
      <div className="max-w-4xl mx-auto space-y-5 min-w-0">
        {/* Header + Background Toggle + 12h/24h Format Switcher */}
        <div className="pb-3.5 border-b border-[var(--fl-stroke)] flex flex-wrap items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[var(--fl-accent-soft)] text-[var(--fl-accent)] grid place-items-center shrink-0">
              <CalendarClock className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-base font-bold text-[var(--fl-text)] truncate">
                  {locale === "ar" ? "مجدول التنزيلات الزمني" : "Download Scheduler"}
                </h2>
                <InfoHint
                  text={
                    locale === "ar"
                      ? "جدولة بدء وإيقاف التنزيلات تلقائياً وتحديد حد السرعة وإجراء ما بعد الانتهاء."
                      : "Schedule automatic download windows, bandwidth caps, and post-completion actions."
                  }
                  side="bottom"
                  align="start"
                />
              </div>
              <p className="text-[11px] text-[var(--fl-sub)] tabular-nums truncate">
                {activeJobsCount > 0
                  ? locale === "ar"
                    ? `${activeJobsCount} نافذة جدولة نشطة الآن`
                    : `${activeJobsCount} schedule window active now`
                  : locale === "ar"
                  ? "أنشئ نافذة زمنية لتشغيل وإيقاف التنزيلات تلقائياً"
                  : "Create time windows to automatically start and pause your queue"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onToggleSchedulerEnabled && (
              <button
                type="button"
                onClick={() => onToggleSchedulerEnabled(!schedulerEnabled)}
                className={`fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] ${
                  schedulerEnabled
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    : "border-[var(--fl-stroke)] bg-[var(--fl-card)] text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    schedulerEnabled ? "bg-emerald-500" : "bg-[var(--fl-sub)]/50"
                  }`}
                />
                <span>
                  {schedulerEnabled
                    ? locale === "ar"
                      ? "المجدول نشط"
                      : "Scheduler On"
                    : locale === "ar"
                    ? "المجدول متوقف"
                    : "Scheduler Off"}
                </span>
              </button>
            )}

            {/* 12h / 24h Segmented Switcher */}
            <div
              role="group"
              aria-label={locale === "ar" ? "تنسيق الوقت" : "Time format"}
              className="inline-flex items-center p-0.5 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]"
            >
              {(["12h", "24h"] as const).map((fmt) => {
                const active = timeFormat === fmt;
                return (
                  <button
                    key={fmt}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleTimeFormatChange(fmt)}
                    className={`fl-focus relative px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] ${
                      active
                        ? "text-[var(--fl-text)]"
                        : "text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="scheduler-time-fmt-pill"
                        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 rounded-lg bg-[var(--fl-bg)] shadow-xs border border-[var(--fl-stroke)]/70"
                      />
                    )}
                    <span className="relative font-mono-tabular" dir="auto">
                      {fmt === "12h"
                        ? locale === "ar"
                          ? "12 ساعة"
                          : "12h"
                        : locale === "ar"
                        ? "24 ساعة"
                        : "24h"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Create Schedule Glass Card */}
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] fl-acrylic p-4 sm:p-5 space-y-4 shadow-sm min-w-0"
        >
          {/* Name + Bandwidth Row */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 min-w-0">
            <div className="sm:col-span-2 min-w-0">
              <label className="block text-xs font-medium text-[var(--fl-text)] mb-2">
                {locale === "ar" ? "اسم الجدول الزمني" : "Schedule Name"}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={locale === "ar" ? "تنزيل ليلي تلقائي..." : "Nightly Batch Download..."}
                className="fl-focus w-full min-w-0 px-3 py-2 text-xs rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none transition-colors"
              />
            </div>

            <div className="min-w-0">
              <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--fl-text)] mb-2">
                <Gauge className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
                <span className="truncate">
                  {locale === "ar" ? "حد السرعة (KB/s)" : "Speed Cap (KB/s)"}
                </span>
              </label>
              <div className="flex items-center gap-2 min-w-0">
                <input
                  type="number"
                  min={0}
                  step={64}
                  value={capKbps}
                  onChange={(e) => setCapKbps(e.target.value)}
                  placeholder="0"
                  dir="ltr"
                  className="fl-focus w-full min-w-0 px-3 py-2 text-xs font-mono-tabular rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none transition-colors"
                />
              </div>
            </div>
          </div>

          {/* Start & Stop Custom Time Picker Cards */}
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fl-sub)]">
              <span className="font-medium">
                {locale === "ar" ? "نافذة التشغيل التلقائي" : "Active Schedule Window"}
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)]/70 font-medium tabular-nums text-[var(--fl-text)]">
                <Clock className="w-3 h-3 text-[var(--fl-accent)]" />
                <span>
                  {locale === "ar" ? "المدة:" : "Duration:"} {windowInfo.label}
                </span>
                {windowInfo.overnight && (
                  <span className="text-[10px] text-[var(--fl-accent)]">
                    · {locale === "ar" ? "يمتد لليوم التالي" : "Overnight"}
                  </span>
                )}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
              <CustomTimePicker
                label={locale === "ar" ? "وقت البدء" : "Start Time"}
                value={startTime}
                onChange={setStartTime}
                timeFormat={timeFormat}
                locale={locale}
                accentTone="start"
              />
              <CustomTimePicker
                label={locale === "ar" ? "وقت الإيقاف" : "Stop Time"}
                value={stopTime}
                onChange={setStopTime}
                timeFormat={timeFormat}
                locale={locale}
                accentTone="stop"
              />
            </div>
          </div>

          {/* Repeat Preset + Weekday Pill Toggles */}
          <div className="pt-2 border-t border-[var(--fl-stroke)]/80 space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--fl-text)]">
                <Repeat className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                <span>{locale === "ar" ? "التكرار والأيام" : "Repeat & Days"}</span>
              </span>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "once", ar: "مرة واحدة", en: "Once" },
                    { key: "daily", ar: "يومياً", en: "Daily" },
                    { key: "weekdays", ar: "أيام العمل", en: "Weekdays" },
                    { key: "custom", ar: "مخصص", en: "Custom" },
                  ] as const
                ).map((preset) => {
                  const active = repeat === preset.key;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() => handleRepeatPreset(preset.key)}
                      className={`fl-focus px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-all duration-150 ease-out active:scale-[0.96] ${
                        active
                          ? "border-[var(--fl-accent)] bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                          : "border-[var(--fl-stroke)] bg-[var(--fl-bg)]/60 text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)]"
                      }`}
                    >
                      {locale === "ar" ? preset.ar : preset.en}
                    </button>
                  );
                })}
              </div>
            </div>

            {repeat !== "once" && (
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {WEEKDAY_ITEMS.map((w) => {
                  const selected =
                    repeat === "daily"
                      ? true
                      : repeat === "weekdays"
                      ? w.day >= 1 && w.day <= 5
                      : customDays.includes(w.day);
                  return (
                    <button
                      key={w.day}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleToggleDay(w.day)}
                      className={`fl-focus px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-all duration-150 ease-out active:scale-[0.96] ${
                        selected
                          ? "border-[var(--fl-accent)] bg-[var(--fl-accent)] text-white shadow-xs"
                          : "border-[var(--fl-stroke)] bg-[var(--fl-bg)]/60 text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)]"
                      }`}
                    >
                      {locale === "ar" ? w.ar : w.en}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Per-Schedule Post-Completion Action + Submit */}
          <div className="pt-2 border-t border-[var(--cp-outline-variant)]/60 flex flex-wrap items-center justify-between gap-3 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-medium text-[var(--cp-on-surface-variant)] me-1">
                {locale === "ar" ? "عند الانتهاء:" : "On finish:"}
              </span>
              {postActions.map((act) => {
                const active = jobPostAction === act.key;
                return (
                  <button
                    key={act.key}
                    type="button"
                    onClick={() => {
                      setJobPostAction(act.key);
                      if (onChangePostDownloadAction) void onChangePostDownloadAction;
                    }}
                    className={`fl-focus inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      active
                        ? "border border-[var(--cp-primary-container)] bg-[var(--cp-surface-high)] text-[var(--cp-on-surface)] font-semibold"
                        : "bg-[var(--cp-surface-high)]/60 text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)]"
                    }`}
                  >
                    {act.icon}
                    <span>{act.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="submit"
              className="fl-focus fl-brand-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === "ar" ? "إضافة جدول" : "Add Schedule"}</span>
            </button>
          </div>
        </form>

        {/* Scheduled Jobs List */}
        <div className="space-y-2.5 min-w-0">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-semibold text-[var(--fl-sub)] tabular-nums">
              {locale === "ar"
                ? `المهام المجدولة (${jobs.length})`
                : `Configured Schedules (${jobs.length})`}
            </h3>
          </div>

          {jobs.length === 0 ? (
            <div className="rounded-2xl fl-glass-card p-8 flex flex-col items-center justify-center gap-2.5 text-center">
              <div className="w-10 h-10 rounded-xl bg-[var(--fl-accent-soft)] border border-[var(--fl-accent)]/20 flex items-center justify-center text-[var(--fl-accent)]">
                <CalendarClock className="w-5 h-5" />
              </div>
              <p className="text-xs text-[var(--fl-sub)] max-w-sm">
                {locale === "ar"
                  ? "لا توجد مهام مجدولة حالياً. أضف أول جدول زمني من الأعلى."
                  : "No scheduled jobs configured yet. Create your first schedule above."}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 min-w-0">
              <AnimatePresence initial={false}>
                {jobs.map((job) => {
                  const statusInfo = getNextWindowCountdown(job, now, locale, timeFormat);
                  const startFmt = formatTimeDisplay(job.startTime, timeFormat, locale);
                  const stopFmt = formatTimeDisplay(job.stopTime, timeFormat, locale);
                  return (
                    <motion.div
                      key={job._id}
                      layout="position"
                      initial={{ opacity: 0, scale: 0.97, y: 6 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.97, y: -4 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)]/80 transition-colors min-w-0"
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className={`w-9 h-9 rounded-xl grid place-items-center shrink-0 mt-0.5 ${
                            statusInfo.active
                              ? "bg-emerald-500/15 text-emerald-500"
                              : job.enabled
                              ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                              : "bg-[var(--fl-bg)] text-[var(--fl-sub)]"
                          }`}
                        >
                          <Clock className="w-4 h-4" />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="text-xs font-semibold text-[var(--fl-text)] truncate">
                              {job.name}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-semibold tabular-nums ${
                                statusInfo.active
                                  ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                  : job.enabled
                                  ? "bg-[var(--fl-accent-soft)] text-[var(--fl-accent)]"
                                  : "bg-[var(--fl-bg)] text-[var(--fl-sub)] border border-[var(--fl-stroke)]"
                              }`}
                            >
                              {statusInfo.text}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--fl-sub)]">
                            <span
                              dir="ltr"
                              className="font-mono-tabular tabular-nums font-semibold text-[var(--fl-text)]"
                            >
                              {startFmt} → {stopFmt}
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">
                              {job.bandwidthCapKbps === 0
                                ? locale === "ar"
                                  ? "سرعة غير محدودة"
                                  : "Unlimited"
                                : `${job.bandwidthCapKbps} KB/s`}
                            </span>
                            <span>·</span>
                            <span className="truncate">{formatRepeatSummary(job)}</span>
                            {job.postDownloadAction && job.postDownloadAction !== "none" && (
                              <>
                                <span>·</span>
                                <span className="text-[var(--cp-primary)] font-medium">
                                  {postActions.find((a) => a.key === job.postDownloadAction)?.label ??
                                    job.postDownloadAction}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleJob(job)}
                          className={`fl-focus px-3 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] ${
                            job.enabled
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15"
                              : "border-[var(--fl-stroke)] bg-[var(--fl-bg)] text-[var(--fl-sub)] hover:text-[var(--fl-text)]"
                          }`}
                        >
                          {job.enabled
                            ? locale === "ar"
                              ? "مفعّل"
                              : "Enabled"
                            : locale === "ar"
                            ? "معطّل"
                            : "Disabled"}
                        </button>

                        <button
                          type="button"
                          aria-label={locale === "ar" ? "حذف الجدول" : "Delete schedule"}
                          onClick={() => onDeleteJob(job._id)}
                          className="fl-focus p-2 rounded-xl border border-transparent hover:border-rose-500/25 hover:bg-rose-500/10 text-rose-500 cursor-pointer transition-all duration-150 ease-out active:scale-[0.95]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
