import React, { useMemo, useState } from "react";
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Search,
  Square,
  X,
} from "lucide-react";
import { Locale, TorrentFileEntry } from "../types/app";
import { formatBytes } from "../utils/formatters";

interface TreeNode {
  id: string;
  name: string;
  isFolder: boolean;
  fileIndex?: number;
  size: number;
  entry?: TorrentFileEntry;
  children: TreeNode[];
  leafIndexes: number[];
}

function buildFileTree(files: TorrentFileEntry[]): TreeNode[] {
  const rootMap = new Map<string, TreeNode>();

  const getOrCreateFolder = (
    map: Map<string, TreeNode>,
    name: string,
    prefix: string
  ): TreeNode => {
    const id = `${prefix}/${name}`;
    let existing = map.get(id);
    if (!existing) {
      existing = {
        id,
        name,
        isFolder: true,
        size: 0,
        children: [],
        leafIndexes: [],
      };
      map.set(id, existing);
    }
    return existing;
  };

  const folderChildrenMaps = new Map<string, Map<string, TreeNode>>();

  files.forEach((entry, arrIdx) => {
    const index = entry.index ?? arrIdx + 1;
    const parts = entry.path.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) return;

    if (parts.length === 1) {
      rootMap.set(`file:${index}`, {
        id: `file:${index}`,
        name: parts[0],
        isFolder: false,
        fileIndex: index,
        size: entry.length,
        entry,
        children: [],
        leafIndexes: [index],
      });
      return;
    }

    let currentMap = rootMap;
    let prefix = "";
    const ancestors: TreeNode[] = [];

    for (let i = 0; i < parts.length - 1; i++) {
      const folderName = parts[i];
      const folderNode = getOrCreateFolder(currentMap, folderName, prefix);
      ancestors.push(folderNode);
      prefix = `${prefix}/${folderName}`;

      let childMap = folderChildrenMaps.get(folderNode.id);
      if (!childMap) {
        childMap = new Map<string, TreeNode>();
        folderChildrenMaps.set(folderNode.id, childMap);
      }
      currentMap = childMap;
    }

    const leafName = parts[parts.length - 1];
    currentMap.set(`file:${index}`, {
      id: `file:${index}`,
      name: leafName,
      isFolder: false,
      fileIndex: index,
      size: entry.length,
      entry,
      children: [],
      leafIndexes: [index],
    });

    for (const anc of ancestors) {
      anc.size += entry.length;
      anc.leafIndexes.push(index);
    }
  });

  const finalize = (map: Map<string, TreeNode>): TreeNode[] => {
    const list = Array.from(map.values()).map((node) => {
      if (!node.isFolder) return node;
      const childMap = folderChildrenMaps.get(node.id);
      return {
        ...node,
        children: childMap ? finalize(childMap) : [],
      };
    });
    list.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return list;
  };

  return finalize(rootMap);
}

interface TorrentFileTreePickerProps {
  locale: Locale;
  files: TorrentFileEntry[];
  selectedIndexes: number[];
  onChangeSelected: (indexes: number[]) => void;
  maxHeightClass?: string;
  showStatus?: boolean;
}

export const TorrentFileTreePicker: React.FC<TorrentFileTreePickerProps> = ({
  locale,
  files,
  selectedIndexes,
  onChangeSelected,
  maxHeightClass = "max-h-52",
  showStatus,
}) => {
  const hasLiveStatus = useMemo(
    () =>
      showStatus === true ||
      files.some(
        (f) =>
          f.status !== undefined ||
          f.completedBytes !== undefined ||
          f.pct !== undefined
      ),
    [files, showStatus]
  );
  const [search, setSearch] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const allIndexes = useMemo(
    () => files.map((f, idx) => f.index ?? idx + 1),
    [files]
  );

  const selectedSet = useMemo(() => new Set(selectedIndexes), [selectedIndexes]);

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return files;
    return files
      .map((f, idx) => ({ ...f, index: f.index ?? idx + 1 }))
      .filter((f) => f.path.toLowerCase().includes(q));
  }, [files, search]);

  const tree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles]);

  const selectedStats = useMemo(() => {
    let count = 0;
    let bytes = 0;
    let totalBytes = 0;
    files.forEach((f, idx) => {
      const i = f.index ?? idx + 1;
      totalBytes += f.length;
      if (selectedSet.has(i)) {
        count += 1;
        bytes += f.length;
      }
    });
    return { count, bytes, totalBytes };
  }, [files, selectedSet]);

  const toggleIndexes = (targets: number[], checked: boolean) => {
    const next = new Set(selectedSet);
    if (checked) {
      targets.forEach((i) => next.add(i));
    } else {
      targets.forEach((i) => next.delete(i));
    }
    onChangeSelected(allIndexes.filter((i) => next.has(i)));
  };

  const toggleFolderCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const padLeft = 8 + depth * 14;
    if (!node.isFolder) {
      const idx = node.fileIndex ?? 1;
      const isChecked = selectedSet.has(idx);
      const entry = node.entry;
      const completed = entry?.completedBytes ?? 0;
      const pctRaw =
        typeof entry?.pct === "number"
          ? entry.pct
          : node.size > 0
          ? (completed / node.size) * 100
          : 0;
      const pct = Math.max(0, Math.min(100, Math.round(pctRaw)));
      const effectiveStatus: "downloading" | "pending" | "complete" | "skipped" =
        !isChecked || entry?.status === "skipped"
          ? "skipped"
          : entry?.status === "complete" || (node.size > 0 && completed >= node.size)
          ? "complete"
          : entry?.status === "downloading" || completed > 0
          ? "downloading"
          : "pending";
      return (
        <label
          key={node.id}
          style={{ paddingLeft: `${padLeft}px` }}
          className="flex items-center justify-between gap-2 pe-2.5 py-1.5 hover:bg-[var(--fl-card-hover)] text-[11.5px] cursor-pointer transition-colors select-none"
          dir="ltr"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <input
              type="checkbox"
              checked={isChecked}
              onChange={(e) => toggleIndexes([idx], e.target.checked)}
              className="fl-focus rounded accent-[var(--fl-accent)] shrink-0 cursor-pointer"
            />
            <File className="w-3.5 h-3.5 text-[var(--fl-sub)] shrink-0" />
            <span
              className={`truncate ${
                effectiveStatus === "skipped"
                  ? "text-[var(--fl-sub)] line-through opacity-70"
                  : "text-[var(--fl-text)]"
              }`}
              title={node.name}
            >
              {node.name}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hasLiveStatus && effectiveStatus === "downloading" && (
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="w-14 h-1.5 rounded-full bg-[var(--fl-stroke)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--fl-accent)] transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="font-mono-tabular tabular-nums text-[10px] font-semibold text-[var(--fl-accent)] w-8 text-end">
                  {pct}%
                </span>
              </div>
            )}
            {hasLiveStatus && effectiveStatus === "complete" && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 text-[9.5px] font-semibold whitespace-nowrap">
                {locale === "ar" ? "مكتمل" : "Completed"}
              </span>
            )}
            {hasLiveStatus && effectiveStatus === "pending" && (
              <span className="px-1.5 py-0.5 rounded bg-[var(--fl-stroke)]/60 text-[var(--fl-sub)] text-[9.5px] font-medium whitespace-nowrap">
                {locale === "ar" ? "لم يبدأ" : "Not started"}
              </span>
            )}
            {hasLiveStatus && effectiveStatus === "skipped" && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-500/90 text-[9.5px] font-medium whitespace-nowrap">
                {locale === "ar" ? "متخطى" : "Skipped"}
              </span>
            )}
            <span className="font-mono-tabular tabular-nums text-[10.5px] text-[var(--fl-sub)] shrink-0 min-w-[54px] text-end">
              {formatBytes(node.size)}
            </span>
          </div>
        </label>
      );
    }

    const collapsed = collapsedIds.has(node.id) && !search.trim();
    const checkedCount = node.leafIndexes.filter((i) => selectedSet.has(i)).length;
    const allChecked = checkedCount === node.leafIndexes.length && node.leafIndexes.length > 0;
    const someChecked = checkedCount > 0 && checkedCount < node.leafIndexes.length;

    return (
      <div key={node.id}>
        <div
          style={{ paddingLeft: `${padLeft}px` }}
          className="flex items-center justify-between gap-2 pe-2.5 py-1.5 bg-[var(--fl-card)]/40 hover:bg-[var(--fl-card-hover)] text-[11.5px] transition-colors select-none"
          dir="ltr"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => toggleFolderCollapse(node.id)}
              className="fl-focus p-0.5 rounded hover:bg-[var(--fl-stroke)] text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.95] shrink-0"
              aria-label={
                collapsed
                  ? locale === "ar"
                    ? "توسيع المجلد"
                    : "Expand folder"
                  : locale === "ar"
                  ? "طي المجلد"
                  : "Collapse folder"
              }
            >
              {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <input
              type="checkbox"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = someChecked;
              }}
              onChange={(e) => toggleIndexes(node.leafIndexes, e.target.checked)}
              className="fl-focus rounded accent-[var(--fl-accent)] shrink-0 cursor-pointer"
            />
            {collapsed ? (
              <Folder className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
            ) : (
              <FolderOpen className="w-3.5 h-3.5 text-[var(--fl-accent)] shrink-0" />
            )}
            <button
              type="button"
              onClick={() => toggleFolderCollapse(node.id)}
              className="fl-focus rounded px-1 -mx-1 font-medium truncate text-[var(--fl-text)] text-start cursor-pointer transition-colors hover:text-[var(--fl-accent)]"
              title={node.name}
            >
              {node.name}
            </button>
            <span className="text-[10px] text-[var(--fl-sub)] shrink-0 tabular-nums">
              ({checkedCount}/{node.leafIndexes.length})
            </span>
          </div>
          <span className="font-mono-tabular tabular-nums text-[10.5px] text-[var(--fl-sub)] shrink-0">
            {formatBytes(node.size)}
          </span>
        </div>
        {!collapsed && (
          <div className="divide-y divide-[var(--fl-stroke)]/40">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  if (files.length === 0) return null;

  return (
    <div className="rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-bg)] overflow-hidden text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 border-b border-[var(--fl-stroke)] fl-recessed">
        <div className="relative flex-1 min-w-[140px]">
          <Search className="w-3.5 h-3.5 text-[var(--fl-sub)] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={locale === "ar" ? "بحث في ملفات التورنت..." : "Filter torrent files..."}
            className={`fl-focus w-full ps-7 ${
              search ? "pe-7" : "pe-2.5"
            } py-1 text-[11px] rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none transition-colors`}
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label={locale === "ar" ? "مسح البحث" : "Clear filter"}
              className="fl-focus absolute end-1.5 top-1/2 -translate-y-1/2 w-4 h-4 inline-flex items-center justify-center rounded text-[var(--fl-sub)] hover:text-[var(--fl-text)] cursor-pointer transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onChangeSelected(allIndexes)}
            className="fl-focus inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[10.5px] font-medium cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
          >
            <CheckSquare className="w-3 h-3 text-[var(--fl-accent)]" />
            <span>{locale === "ar" ? "تحديد الكل" : "All"}</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeSelected([])}
            className="fl-focus inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[10.5px] font-medium cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
          >
            <Square className="w-3 h-3 text-[var(--fl-sub)]" />
            <span>{locale === "ar" ? "إلغاء الكل" : "None"}</span>
          </button>
        </div>
      </div>

      <div className={`${maxHeightClass} overflow-y-auto divide-y divide-[var(--fl-stroke)]/50`}>
        {tree.length > 0 ? (
          tree.map((node) => renderNode(node, 0))
        ) : (
          <div className="py-6 text-center text-[11px] text-[var(--fl-sub)]">
            {locale === "ar" ? "لا توجد ملفات مطابقة" : "No matching files"}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between px-3 py-1.5 border-t border-[var(--fl-stroke)] fl-recessed text-[10.5px] text-[var(--fl-sub)] tabular-nums">
        <span>
          {locale === "ar"
            ? `المختار: ${selectedStats.count} من ${files.length} ملف`
            : `Selected: ${selectedStats.count} / ${files.length} file(s)`}
        </span>
        <span className="font-mono-tabular tabular-nums font-medium text-[var(--fl-text)]">
          {formatBytes(selectedStats.bytes)} / {formatBytes(selectedStats.totalBytes)}
        </span>
      </div>
    </div>
  );
};
