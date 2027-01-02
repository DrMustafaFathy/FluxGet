import { Locale } from "../types/app";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "—";
  const kbps = bps / 1024;
  if (kbps >= 1024) {
    return `${(kbps / 1024).toFixed(2)} MB/s`;
  }
  return `${Math.round(kbps)} KB/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatLastTry(timestamp: number, locale: Locale): string {
  if (!timestamp) return "—";
  const now = new Date();
  const date = new Date(timestamp);
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return locale === "ar"
      ? `اليوم ${date.toLocaleTimeString("ar-EG-u-nu-latn", { hour: "2-digit", minute: "2-digit" })}`
      : `Today ${date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }

  return date.toLocaleDateString(locale === "ar" ? "ar-EG-u-nu-latn" : "en-US", {
    month: "short",
    day: "numeric",
  });
}

export function parseSegmentsSafely(segmentsJson: string) {
  try {
    const parsed = JSON.parse(segmentsJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isHashOrGenericFilename(name?: string | null): boolean {
  const clean = (name || "").trim();
  if (!clean) return true;
  const low = clean.toLowerCase();
  if (["download", "download.bin", "file.bin", "blob", "index.html"].includes(low)) {
    return true;
  }
  const hasRealExt = /\.[a-z0-9]{1,8}$/i.test(clean);
  if (!hasRealExt) {
    if (/^[a-f0-9-]{20,}$/i.test(clean) || /^[a-z0-9_-]{24,}$/i.test(clean)) {
      return true;
    }
  }
  return false;
}

function parseDispName(disp: string): string {
  if (!disp) return "";
  const starMatch = disp.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?["']?([^"';\r\n]+)["']?/i);
  if (starMatch?.[1]) {
    try {
      return decodeURIComponent(starMatch[1].trim()).split(/[\\/]/).pop() || "";
    } catch {
      return starMatch[1].trim().split(/[\\/]/).pop() || "";
    }
  }
  const plainMatch = disp.match(/filename\s*=\s*["']?([^"';\r\n]+)["']?/i);
  if (plainMatch?.[1]) {
    const raw = plainMatch[1].trim();
    try {
      return (raw.includes("%") ? decodeURIComponent(raw) : raw).split(/[\\/]/).pop() || "";
    } catch {
      return raw.split(/[\\/]/).pop() || "";
    }
  }
  return "";
}

export function extractReadableUrlFilename(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of ["rscd", "response-content-disposition", "content-disposition"]) {
      const v = u.searchParams.get(key);
      if (v) {
        const parsed = parseDispName(v);
        if (parsed && !isHashOrGenericFilename(parsed)) return parsed;
      }
    }
    for (const key of ["filename", "file", "name", "download"]) {
      const v = u.searchParams.get(key);
      if (v && !isHashOrGenericFilename(v) && !/^https?:/i.test(v)) {
        return v.split(/[\\/]/).pop() || "";
      }
    }
    const seg = u.pathname.split("/").filter(Boolean).pop() || "";
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      decoded = seg;
    }
    return decoded;
  } catch {
    return rawUrl.split("/").pop()?.split("?")[0] || "";
  }
}
