import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  ArrowDownUp,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderCheck,
  FolderOpen,
  Inbox,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  SquareCheck,
  Trash2,
  X,
} from "lucide-react";
import { CATEGORY_LABELS } from "../../i18n/translations";
import { DownloadCategory, DownloadTask } from "../../types/app";
import { formatBytes, formatEta, formatSpeed } from "../../utils/formatters";
import { DownloadDetailsPage } from "./DownloadDetailsPage";
import { isTaskFailed, type Props } from "./FluentTransfers";

export const TASK_TITLE_MAX_CHARS = 44;

type MainTab = "queue" | "library";
type LibrarySort = "newest" | "name" | "size";

const ALL_CATEGORIES: DownloadCategory[] = [
  "Videos",
  "Programs",
  "Compressed",
  "Documents",
  "Audio",
  "Torrent",
  "Other",
];

function getFileExt(name: string, isTorrent?: boolean): string {
  if (isTorrent) return "TOR";
  const m = /\.([a-z0-9]{1,5})$/i.exec((name || "").trim());
  return m ? m[1].toUpperCase() : "FILE";
}

function getExtTone(task: DownloadTask): string {
  if (isTaskFailed(task)) {
    return "bg-[var(--cp-error-container)] text-[var(--cp-error)]";
  }
  if (task.status === "paused" || task.status === "queued") {
    return "bg-[var(--cp-warning-container)] text-[var(--cp-warning)]";
  }
  return "bg-[var(--cp-surface-high)] text-[var(--cp-primary)]";
}

function getProgressFill(task: DownloadTask): string {
  if (isTaskFailed(task)) return "bg-[#EF4444]";
  if (task.status === "paused" || task.status === "queued") return "bg-[#F59E0B]";
  if (task.status === "complete") return "bg-[#10B981]";
  return "bg-[var(--cp-primary-container)]";
}

function formatDateGroupLabel(timestamp: number, locale: "ar" | "en"): string {
  const now = new Date();
  const d = new Date(timestamp);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const startD = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (startD === startToday) return locale === "ar" ? "اليوم" : "Today";
  if (startD === startYesterday) return locale === "ar" ? "أمس" : "Yesterday";
  return d.toLocaleDateString(locale === "ar" ? "ar-EG-u-nu-latn" : "en-US", {
    month: "short",
    day: "numeric",
    year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  });
}

function formatClock(timestamp: number, locale: "ar" | "en"): string {
  const d = new Date(timestamp);
  return d.toLocaleTimeString(locale === "ar" ? "ar-EG-u-nu-latn" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function FluxTasks(p: Props) {
  const isAr = p.locale === "ar";
  const [tab, setTab] = useState<MainTab>(() =>
    p.stateFilter === "complete" ? "library" : "queue"
  );
  const [tabDirection, setTabDirection] = useState<number>(1);
  const [selectMode, setSelectMode] = useState(false);
  const [librarySort, setLibrarySort] = useState<LibrarySort>("newest");
  const [isDragOver, setIsDragOver] = useState(false);

  const switchMainTab = (next: MainTab) => {
    if (next === tab) return;
    const baseDir = next === "library" ? 1 : -1;
    setTabDirection(isAr ? -baseDir : baseDir);
    setTab(next);
  };

  const Chevron = isAr ? ChevronLeft : ChevronRight;

  // Determine active detail view task from expandedId
  const detailTask = useMemo(
    () => (p.expandedId ? p.allTasks.find((t) => t._id === p.expandedId) ?? null : null),
    [p.allTasks, p.expandedId]
  );

  // Split tasks into Queue vs Library
  const allQueueTasks = useMemo(
    () => p.allTasks.filter((t) => t.status !== "complete"),
    [p.allTasks]
  );
  const allLibraryTasks = useMemo(
    () => p.allTasks.filter((t) => t.status === "complete"),
    [p.allTasks]
  );

  // Search filter
  const q = (p.searchQuery || "").trim().toLowerCase();
  const visibleQueueTasks = useMemo(() => {
    if (!q) return allQueueTasks;
    return allQueueTasks.filter(
      (t) =>
        t.fileName.toLowerCase().includes(q) ||
        t.url.toLowerCase().includes(q) ||
        (t.errorMessage || "").toLowerCase().includes(q)
    );
  }, [allQueueTasks, q]);

  // 4 Queue Groups: Downloading, Upcoming, Failed, Paused
  const queueGroups = useMemo(() => {
    const downloading: DownloadTask[] = [];
    const upcoming: DownloadTask[] = [];
    const failed: DownloadTask[] = [];
    const paused: DownloadTask[] = [];

    for (const t of visibleQueueTasks) {
      if (t.status === "downloading" || t.status === "merging") {
        downloading.push(t);
      } else if (t.status === "queued") {
        upcoming.push(t);
      } else if (isTaskFailed(t)) {
        failed.push(t);
      } else {
        paused.push(t);
      }
    }

    return [
      {
        id: "downloading" as const,
        label: isAr ? "جاري التحميل" : "Downloading",
        accent: "text-[var(--cp-primary)]",
        items: downloading,
      },
      {
        id: "upcoming" as const,
        label: isAr ? "في الانتظار" : "Upcoming",
        accent: "text-[var(--cp-info)]",
        items: upcoming,
      },
      {
        id: "failed" as const,
        label: isAr ? "فشل التحميل" : "Failed",
        accent: "text-[var(--cp-error)]",
        items: failed,
      },
      {
        id: "paused" as const,
        label: isAr ? "متوقف مؤقتاً" : "Paused",
        accent: "text-[var(--cp-warning)]",
        items: paused,
      },
    ];
  }, [visibleQueueTasks, isAr]);

  const queueSummary = useMemo(() => {
    const dCount = allQueueTasks.filter(
      (t) => t.status === "downloading" || t.status === "merging"
    ).length;
    const uCount = allQueueTasks.filter((t) => t.status === "queued").length;
    const pCount = allQueueTasks.filter((t) => t.status === "paused" && !isTaskFailed(t)).length;
    const fCount = allQueueTasks.filter((t) => isTaskFailed(t)).length;
    const parts: string[] = [];
    if (isAr) {
      if (dCount > 0) parts.push(`${dCount} نشط`);
      if (uCount > 0) parts.push(`${uCount} في الانتظار`);
      if (pCount > 0) parts.push(`${pCount} متوقف`);
      if (fCount > 0) parts.push(`${fCount} فاشل`);
    } else {
      if (dCount > 0) parts.push(`${dCount} active`);
      if (uCount > 0) parts.push(`${uCount} upcoming`);
      if (pCount > 0) parts.push(`${pCount} paused`);
      if (fCount > 0) parts.push(`${fCount} failed`);
    }
    return parts.join(" • ");
  }, [allQueueTasks, isAr]);

  // Library dynamic categories + counts
  const categoryCounts = useMemo(() => {
    const map: Partial<Record<DownloadCategory, number>> = {};
    for (const t of allLibraryTasks) {
      map[t.category] = (map[t.category] || 0) + 1;
    }
    return map;
  }, [allLibraryTasks]);

  const activeCategories = useMemo(
    () => ALL_CATEGORIES.filter((c) => (categoryCounts[c] || 0) > 0),
    [categoryCounts]
  );

  // Filtered & sorted Library tasks grouped by date
  const libraryDateGroups = useMemo(() => {
    let list = allLibraryTasks;
    if (p.categoryFilter) {
      list = list.filter((t) => t.category === p.categoryFilter);
    }
    if (q) {
      list = list.filter(
        (t) =>
          t.fileName.toLowerCase().includes(q) ||
          t.url.toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q)
      );
    }

    const sorted = [...list].sort((a, b) => {
      if (librarySort === "name") return a.fileName.localeCompare(b.fileName);
      if (librarySort === "size") return (b.totalBytes || b.downloadedBytes) - (a.totalBytes || a.downloadedBytes);
      return (b.lastTryAt || b.createdAt) - (a.lastTryAt || a.createdAt);
    });

    if (librarySort !== "newest") {
      return [
        {
          label: isAr
            ? librarySort === "name"
              ? "مرتبة حسب الاسم"
              : "مرتبة حسب الحجم"
            : librarySort === "name"
            ? "Sorted by name"
            : "Sorted by size",
          items: sorted,
          totalBytes: sorted.reduce((s, t) => s + (t.totalBytes || t.downloadedBytes || 0), 0),
        },
      ];
    }

    const groups: Array<{ label: string; items: DownloadTask[]; totalBytes: number }> = [];
    const byLabel = new Map<string, DownloadTask[]>();
    for (const t of sorted) {
      const label = formatDateGroupLabel(t.lastTryAt || t.createdAt, p.locale);
      const arr = byLabel.get(label) || [];
      arr.push(t);
      byLabel.set(label, arr);
    }
    for (const [label, items] of byLabel.entries()) {
      groups.push({
        label,
        items,
        totalBytes: items.reduce((s, t) => s + (t.totalBytes || t.downloadedBytes || 0), 0),
      });
    }
    return groups;
  }, [allLibraryTasks, p.categoryFilter, q, librarySort, p.locale, isAr]);

  const cycleSort = () => {
    setLibrarySort((prev) =>
      prev === "newest" ? "size" : prev === "size" ? "name" : "newest"
    );
  };

  const sortLabel =
    librarySort === "newest"
      ? isAr
        ? "الأحدث"
        : "Newest"
      : librarySort === "size"
      ? isAr
        ? "الحجم"
        : "Size"
      : isAr
      ? "الاسم"
      : "Name";

  // Independent Download Details view
  if (detailTask) {
    const backLabel =
      detailTask.status === "complete"
        ? isAr
          ? "العودة إلى المكتبة"
          : "Back to Library"
        : isAr
        ? "العودة إلى القائمة"
        : "Back to Queue";
    return (
      <DownloadDetailsPage
        locale={p.locale}
        task={detailTask}
        backLabel={backLabel}
        speedHistory={p.speedHistoryMap[detailTask._id] || []}
        ifaceSeries={p.ifaceSpeedHistoryMap?.[detailTask._id] || []}
        onBack={() => p.onExpand(null)}
        onPause={p.onPauseTask}
        onResume={p.onResumeTask}
        onOpenFile={p.onSaveFile}
        onOpenFolder={(t) => p.onOpenFolder?.(t)}
        onOpenProperties={p.onOpenProperties}
        onDelete={(t) => {
          p.onDeleteTask(t);
        }}
        onCopyUrl={p.onCopyUrl}
        onUpdateLiveParams={(id, bw, conns) => {
          void p.onUpdateLiveParams(id, bw, conns);
        }}
        onUpdateTorrentFiles={p.onUpdateTorrentFiles}
        onOpenMiniMonitor={p.onOpenMiniMonitor}
      />
    );
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const text =
      e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "";
    const urls = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\/|^magnet:\?/i.test(s));
    if (urls.length > 0 && p.onDropUrls) {
      p.onDropUrls(urls);
    }
  };

  return (
    <div
      className={`flex-1 flex flex-col min-h-0 overflow-hidden relative ${
        isDragOver ? "ring-2 ring-inset ring-[var(--cp-primary-container)]" : ""
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Top Toolbar */}
      <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 flex-wrap shrink-0">
        {/* Queue | Library Segmented Switcher */}
        <div className="inline-flex items-center p-1 rounded-full bg-[var(--cp-surface-low)] border border-[var(--cp-outline-variant)]">
          <button
            type="button"
            onClick={() => {
              switchMainTab("queue");
              p.onChangeStateFilter("all");
              p.onSelectCategory?.(null);
            }}
            className={`fl-focus inline-flex items-center gap-2 h-8 px-4 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
              tab === "queue"
                ? "bg-[var(--cp-primary-container)] text-[var(--cp-on-primary-container)]"
                : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)]"
            }`}
          >
            <span>{isAr ? "قائمة التحميل" : "Queue"}</span>
            <span className="font-mono-tabular text-[11.5px] opacity-90">
              {allQueueTasks.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              switchMainTab("library");
              p.onChangeStateFilter("complete");
            }}
            className={`fl-focus inline-flex items-center gap-2 h-8 px-4 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
              tab === "library"
                ? "bg-[var(--cp-primary-container)] text-[var(--cp-on-primary-container)]"
                : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)]"
            }`}
          >
            <span>{isAr ? "المكتبة" : "Library"}</span>
            <span className="font-mono-tabular text-[11.5px] opacity-90">
              {allLibraryTasks.length}
            </span>
          </button>
        </div>

        {/* Search + Add URL */}
        <div className="flex items-center gap-2.5 flex-1 justify-end min-w-[240px]">
          <div className="relative flex-1 max-w-[300px]">
            <Search
              size={15}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-[var(--cp-outline)]"
            />
            <input
              type="text"
              value={p.searchQuery || ""}
              disabled={
                !p.searchQuery &&
                (tab === "queue" ? allQueueTasks.length === 0 : allLibraryTasks.length === 0)
              }
              onChange={(e) => p.onSearchChange?.(e.target.value)}
              placeholder={
                tab === "queue"
                  ? isAr
                    ? "ابحث في القائمة..."
                    : "Search queue..."
                  : isAr
                  ? "ابحث في المكتبة..."
                  : "Search library..."
              }
              className="cp-input w-full h-9 ps-9 pe-8 rounded-full text-[13px] placeholder:text-[var(--cp-outline)] disabled:opacity-45 disabled:cursor-not-allowed"
            />
            {p.searchQuery && (
              <button
                type="button"
                aria-label={isAr ? "مسح البحث" : "Clear search"}
                onClick={() => p.onSearchChange?.("")}
                className="absolute end-2.5 top-1/2 -translate-y-1/2 text-[var(--cp-outline)] hover:text-[var(--cp-on-surface)] cursor-pointer"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={p.onOpenAddUrl}
            className="fl-focus fl-brand-primary inline-flex items-center gap-1.5 h-9 px-4 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer shrink-0"
          >
            <Plus size={16} />
            <span>{isAr ? "إضافة رابط" : "Add URL"}</span>
          </button>
        </div>
      </div>

      {/* Sub-toolbar */}
      {tab === "queue" ? (
        <div className="px-5 pb-3 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-3 text-[12.5px] text-[var(--cp-on-surface-variant)] tabular-nums">
            <span>{queueSummary || (isAr ? "لا توجد مهام نشطة" : "No queued tasks")}</span>
            {(p.aggregateSpeedBps || 0) > 0 && (
              <>
                <span className="text-[var(--cp-outline-variant)]">|</span>
                <button
                  ref={p.speedPillRef}
                  type="button"
                  onClick={p.onToggleTelemetry}
                  className="fl-focus inline-flex items-center gap-1.5 font-mono-tabular font-semibold text-[var(--cp-secondary)] hover:opacity-80 cursor-pointer"
                >
                  <Activity size={13} />
                  <span>{formatSpeed(p.aggregateSpeedBps || 0)}</span>
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {allQueueTasks.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectMode((v) => !v)}
                className={`fl-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                  selectMode
                    ? "bg-[var(--cp-primary-container)] text-[var(--cp-on-primary-container)]"
                    : "cp-tonal-btn"
                }`}
              >
                <SquareCheck size={13.5} />
                <span>{isAr ? "تحديد" : "Select"}</span>
              </button>
            )}
            <button
              type="button"
              disabled={allQueueTasks.length === 0}
              onClick={p.onResumeAll}
              className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none"
            >
              <Play size={13} />
              <span>{isAr ? "استئناف الكل" : "Resume all"}</span>
            </button>
            <button
              type="button"
              disabled={allQueueTasks.length === 0}
              onClick={p.onPauseAll}
              className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none"
            >
              <Pause size={13} />
              <span>{isAr ? "إيقاف الكل" : "Pause all"}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="px-5 pb-3 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              disabled={allLibraryTasks.length === 0}
              onClick={() => p.onSelectCategory?.(null)}
              className={`fl-focus inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                !p.categoryFilter
                  ? "bg-[var(--cp-surface-high)] text-[var(--cp-on-surface)]"
                  : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)]"
              }`}
            >
              <span>{isAr ? "الكل" : "All"}</span>
              <span className="font-mono-tabular text-[11px] opacity-80">
                {allLibraryTasks.length}
              </span>
            </button>
            {activeCategories.map((cat) => {
              const active = p.categoryFilter === cat;
              const label = CATEGORY_LABELS[cat]?.[p.locale] ?? cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => p.onSelectCategory?.(cat)}
                  className={`fl-focus inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer shrink-0 ${
                    active
                      ? "bg-[var(--cp-surface-high)] text-[var(--cp-on-surface)]"
                      : "text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)]"
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono-tabular text-[11px] opacity-80">
                    {categoryCounts[cat] || 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {allLibraryTasks.length > 0 && p.onClearCompleted && (
              <button
                type="button"
                onClick={p.onClearCompleted}
                className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer"
              >
                <Trash2 size={13} />
                <span>{isAr ? "مسح المكتمل" : "Clear"}</span>
              </button>
            )}
            <button
              type="button"
              disabled={allLibraryTasks.length === 0}
              onClick={cycleSort}
              className="fl-focus cp-tonal-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none"
            >
              <ArrowDownUp size={13} />
              <span>{sortLabel}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Scroll Area */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-5 pb-6 flex flex-col">
        <AnimatePresence mode="wait" initial={false} custom={tabDirection}>
          <motion.div
            key={tab}
            custom={tabDirection}
            initial={{ opacity: 0, x: tabDirection * 28 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: tabDirection * -28 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className={
              (tab === "queue" && visibleQueueTasks.length === 0) ||
              (tab === "library" && libraryDateGroups.length === 0)
                ? "flex-1 flex flex-col"
                : "space-y-5"
            }
          >
        {tab === "queue" ? (
          visibleQueueTasks.length === 0 ? (
            q ? (
              <div className="flex-1 cp-group rounded-2xl py-12 px-6 flex flex-col items-center justify-center text-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-[var(--cp-surface-high)] grid place-items-center text-[var(--cp-on-surface-variant)]">
                  <Inbox size={22} />
                </div>
                <div className="space-y-1">
                  <h3 className="font-display text-[15px] font-semibold text-[var(--cp-on-surface)]">
                    {isAr ? "لا توجد تحميلات مطابقة" : "No matching downloads"}
                  </h3>
                  <p className="text-[12.5px] text-[var(--cp-on-surface-variant)]">
                    {isAr
                      ? "جرّب كلمة بحث مختلفة أو امسح البحث."
                      : "Try a different keyword or clear the search filter."}
                  </p>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={p.onOpenAddUrl}
                className={`fl-focus group flex-1 w-full rounded-2xl py-12 px-6 flex flex-col items-center justify-center text-center border border-dashed transition-colors duration-200 cursor-pointer ${
                  isDragOver
                    ? "bg-[var(--cp-surface-high)]/45 border-[var(--cp-primary-container)]"
                    : "bg-[var(--cp-surface-low)] border-[var(--cp-outline)]/60 hover:bg-[var(--cp-surface-high)]/30 hover:border-[var(--cp-primary-container)]"
                }`}
              >
                <div className="flex flex-col items-center justify-center gap-3 transition-transform duration-200 ease-out group-hover:scale-[1.04]">
                  <div
                    className={`w-12 h-12 rounded-2xl grid place-items-center transition-colors duration-200 ${
                      isDragOver
                        ? "bg-[var(--cp-primary-container)]/15 text-[var(--cp-primary)]"
                        : "bg-[var(--cp-surface-high)] text-[var(--cp-on-surface-variant)] group-hover:bg-[var(--cp-primary-container)]/15 group-hover:text-[var(--cp-primary)]"
                    }`}
                  >
                    <Inbox size={22} />
                  </div>
                  <div className="space-y-1">
                    <h3
                      className={`font-display text-[15px] font-semibold transition-colors duration-200 ${
                        isDragOver
                          ? "text-[var(--cp-primary)]"
                          : "text-[var(--cp-on-surface)] group-hover:text-[var(--cp-primary)]"
                      }`}
                    >
                      {isAr ? "قائمة التحميل فارغة" : "Your download queue is empty"}
                    </h3>
                    <p
                      className={`text-[12.5px] transition-colors duration-200 ${
                        isDragOver
                          ? "text-[var(--cp-primary)]/90"
                          : "text-[var(--cp-on-surface-variant)] group-hover:text-[var(--cp-primary)]/90"
                      }`}
                    >
                      {isAr
                        ? "اضغط هنا أو اسحب رابطاً أو ملف تورنت للبدء."
                        : "Click here or drag and drop links to start downloading."}
                    </p>
                  </div>
                </div>
              </button>
            )
          ) : (
            queueGroups
              .filter((g) => g.items.length > 0)
              .map((group) => (
                <section key={group.id} className="space-y-2">
                  <div className="flex items-center justify-start gap-2 px-1">
                    <h3 className={`text-[12px] font-semibold tracking-wide ${group.accent}`}>
                      {group.label}
                    </h3>
                    <span className="font-mono-tabular text-[11.5px] font-medium text-[var(--cp-on-surface-variant)]">
                      {group.items.length}
                    </span>
                  </div>

                  <div className="cp-group rounded-2xl divide-y divide-[var(--cp-outline-variant)]/60 overflow-hidden">
                    {group.items.map((task) => {
                      const pct =
                        task.totalBytes > 0
                          ? Math.min(100, (task.downloadedBytes / task.totalBytes) * 100)
                          : 0;
                      const failed = isTaskFailed(task);
                      const downloading =
                        task.status === "downloading" || task.status === "merging";
                      const isSelected = (p.selectedIds || []).includes(task._id);
                      const ext = getFileExt(task.fileName, task.isTorrent);

                      return (
                        <div
                          key={task._id}
                          onClick={() => {
                            if (selectMode) p.onToggleSelect?.(task._id);
                            else p.onExpand(task._id);
                          }}
                          className={`px-4 py-3.5 transition-colors cursor-pointer ${
                            isSelected
                              ? "bg-[var(--cp-surface-high)]"
                              : "hover:bg-[var(--cp-surface-high)]/45"
                          }`}
                        >
                          <div className="flex items-center gap-3.5">
                            {selectMode && (
                              <button
                                type="button"
                                aria-label={isAr ? "تحديد" : "Select"}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  p.onToggleSelect?.(task._id);
                                }}
                                className={`w-5 h-5 rounded-md grid place-items-center shrink-0 border transition-colors ${
                                  isSelected
                                    ? "bg-[var(--cp-primary-container)] border-[var(--cp-primary-container)] text-white"
                                    : "border-[var(--cp-outline)] bg-transparent"
                                }`}
                              >
                                {isSelected && <Check size={13} strokeWidth={3} />}
                              </button>
                            )}

                            <div
                              className={`w-10 h-10 rounded-xl grid place-items-center shrink-0 ${getExtTone(
                                task
                              )}`}
                            >
                              <span className="font-mono-tabular text-[11px] font-semibold">
                                {ext}
                              </span>
                            </div>

                            <div className="min-w-0 flex-1">
                              <div
                                dir="ltr"
                                className="text-[13.5px] font-semibold text-[var(--cp-on-surface)] truncate text-start"
                                title={task.fileName}
                              >
                                {task.fileName}
                              </div>
                              <div
                                className={`text-[12px] mt-0.5 truncate tabular-nums ${
                                  failed
                                    ? "text-[var(--cp-error)]"
                                    : task.status === "paused"
                                    ? "text-[var(--cp-warning)]"
                                    : "text-[var(--cp-on-surface-variant)]"
                                }`}
                              >
                                {failed ? (
                                  task.errorMessage ||
                                  (isAr ? "تعذر إكمال التحميل" : "Download failed")
                                ) : task.status === "paused" ? (
                                  <span dir="ltr">
                                    {formatBytes(task.downloadedBytes)} /{" "}
                                    {formatBytes(task.totalBytes)} •{" "}
                                    {isAr ? "متوقف مؤقتاً" : "Paused"}
                                  </span>
                                ) : task.status === "queued" ? (
                                  <span dir="ltr">
                                    {task.totalBytes > 0
                                      ? formatBytes(task.totalBytes)
                                      : isAr
                                      ? "في الانتظار"
                                      : "Queued"}
                                  </span>
                                ) : (
                                  <span dir="ltr">
                                    {formatBytes(task.downloadedBytes)} /{" "}
                                    {formatBytes(task.totalBytes)} •{" "}
                                    {formatSpeed(task.speedBps)} •{" "}
                                    {task.etaSeconds > 0
                                      ? `${formatEta(task.etaSeconds)} ${
                                          isAr ? "متبقي" : "left"
                                        }`
                                      : isAr
                                      ? "جاري الحساب"
                                      : "Calculating"}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Row Controls */}
                            <div
                              className="flex items-center gap-2.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {!failed && (
                                <span className="font-mono-tabular text-[12px] font-medium text-[var(--cp-on-surface-variant)] min-w-[34px] text-end">
                                  {Math.round(pct)}%
                                </span>
                              )}

                              {downloading ? (
                                <button
                                  type="button"
                                  aria-label={isAr ? "إيقاف مؤقت" : "Pause"}
                                  onClick={() => p.onPauseTask(task)}
                                  className="fl-focus cp-tonal-btn w-8 h-8 rounded-lg grid place-items-center transition-colors cursor-pointer"
                                >
                                  <Pause size={14} />
                                </button>
                              ) : failed ? (
                                <button
                                  type="button"
                                  onClick={() => p.onResumeTask(task)}
                                  className="fl-focus fl-brand-primary h-8 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-semibold transition-colors cursor-pointer"
                                >
                                  <RotateCcw size={13} />
                                  <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={isAr ? "استئناف" : "Resume"}
                                  onClick={() => p.onResumeTask(task)}
                                  className="fl-focus fl-brand-primary w-8 h-8 rounded-lg grid place-items-center transition-colors cursor-pointer"
                                >
                                  <Play size={14} />
                                </button>
                              )}

                              <button
                                type="button"
                                aria-label={isAr ? "التفاصيل" : "Details"}
                                onClick={() => p.onExpand(task._id)}
                                className="fl-focus w-7 h-7 rounded-lg grid place-items-center text-[var(--cp-outline)] hover:text-[var(--cp-on-surface)] transition-colors cursor-pointer"
                              >
                                <Chevron size={16} />
                              </button>
                            </div>
                          </div>

                          {/* Thin progress rail for active / paused / upcoming */}
                          {!failed && (
                            <div className="mt-2.5 h-1 rounded-full bg-[var(--cp-surface-high)] overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-[width] duration-200 ${getProgressFill(
                                  task
                                )}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))
          )
        ) : libraryDateGroups.length === 0 ? (
          <div className="flex-1 cp-group rounded-2xl py-12 px-6 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[var(--cp-surface-high)] grid place-items-center text-[var(--cp-secondary)]">
              <FolderCheck size={22} />
            </div>
            <div className="space-y-1">
              <h3 className="font-display text-[15px] font-semibold text-[var(--cp-on-surface)]">
                {q
                  ? isAr
                    ? "لا توجد ملفات مطابقة"
                    : "No matching files"
                  : isAr
                  ? "المكتبة فارغة"
                  : "No completed files yet"}
              </h3>
              <p className="text-[12.5px] text-[var(--cp-on-surface-variant)]">
                {q
                  ? isAr
                    ? "جرّب كلمة بحث مختلفة أو امسح البحث."
                    : "Try a different keyword or clear the search filter."
                  : isAr
                  ? "ستظهر هنا كل الملفات بعد اكتمال تحميلها."
                  : "Completed downloads will appear here organized by date."}
              </p>
            </div>
          </div>
        ) : (
          libraryDateGroups.map((group) => (
            <section key={group.label} className="space-y-2">
              <div className="flex items-center justify-start gap-2 px-1">
                <h3 className="text-[12.5px] font-medium text-[var(--cp-on-surface-variant)]">
                  {group.label}
                </h3>
                <span className="font-mono-tabular text-[11.5px] text-[var(--cp-on-surface-variant)]">
                  {group.items.length} {isAr ? "ملف" : group.items.length === 1 ? "file" : "files"} •{" "}
                  {formatBytes(group.totalBytes)}
                </span>
              </div>

              <div className="cp-group rounded-2xl divide-y divide-[var(--cp-outline-variant)]/60 overflow-hidden">
                {group.items.map((task) => {
                  const ext = getFileExt(task.fileName, task.isTorrent);
                  const catLabel = CATEGORY_LABELS[task.category]?.[p.locale] ?? task.category;
                  return (
                    <div
                      key={task._id}
                      onClick={() => p.onExpand(task._id)}
                      className="px-4 py-3 flex items-center gap-3.5 hover:bg-[var(--cp-surface-high)]/45 transition-colors cursor-pointer"
                    >
                      <div className="w-10 h-10 rounded-xl bg-[var(--cp-surface-high)] grid place-items-center shrink-0">
                        <span className="font-mono-tabular text-[11px] font-semibold text-[var(--cp-primary)]">
                          {ext}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div
                          dir="ltr"
                          className="text-[13.5px] font-semibold text-[var(--cp-on-surface)] truncate text-start"
                          title={task.fileName}
                        >
                          {task.fileName}
                        </div>
                        <div className="text-[12px] text-[var(--cp-on-surface-variant)] mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>{catLabel}</span>
                          <span aria-hidden="true">•</span>
                          <span className="font-mono-tabular">
                            {formatBytes(task.totalBytes || task.downloadedBytes)}
                          </span>
                          <span aria-hidden="true">•</span>
                          <span className="font-mono-tabular">
                            {task.isTorrent
                              ? "BitTorrent"
                              : formatClock(task.lastTryAt || task.createdAt, p.locale)}
                          </span>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => p.onSaveFile(task)}
                          className="fl-focus cp-tonal-btn h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer"
                        >
                          {isAr ? "فتح" : "Open"}
                        </button>
                        <button
                          type="button"
                          aria-label={isAr ? "فتح المجلد" : "Open folder"}
                          onClick={() => p.onOpenFolder?.(task)}
                          className="fl-focus w-8 h-8 rounded-lg grid place-items-center text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] hover:bg-[var(--cp-surface-high)] transition-colors cursor-pointer"
                        >
                          <FolderOpen size={15} />
                        </button>
                        <button
                          type="button"
                          aria-label={isAr ? "التفاصيل" : "Details"}
                          onClick={() => p.onExpand(task._id)}
                          className="fl-focus w-7 h-7 rounded-lg grid place-items-center text-[var(--cp-outline)] hover:text-[var(--cp-on-surface)] transition-colors cursor-pointer"
                        >
                          <Chevron size={16} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
