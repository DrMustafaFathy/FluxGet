import type { Locale } from "../types/app";

const ADULT_TLDS = [".xxx", ".porn", ".sex", ".adult"] as const;

export const BLOCKED_ADULT_ERROR_EN = "Downloads from adult websites are blocked";
export const BLOCKED_ADULT_ERROR_AR = "تم حظر التحميل من هذا الموقع (محتوى غير مسموح)";

export function getBlockedAdultErrorMessage(locale: Locale = "en"): string {
  return locale === "ar" ? BLOCKED_ADULT_ERROR_AR : BLOCKED_ADULT_ERROR_EN;
}

const CORE_FALLBACK_DOMAINS = [
  "pornhub.com",
  "phncdn.com",
  "xvideos.com",
  "xvideos-cdn.com",
  "xnxx.com",
  "xnxx-cdn.com",
  "xhamster.com",
  "xhcdn.com",
  "redtube.com",
  "youporn.com",
  "spankbang.com",
  "eporner.com",
  "chaturbate.com",
  "stripchat.com",
  "bongacams.com",
  "cam4.com",
  "onlyfans.com",
  "fansly.com",
  "redgifs.com",
  "rule34.xxx",
  "nhentai.net",
  "hanime.tv",
];

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function parseAdultDomainListText(rawText: string): Set<string> {
  const set = new Set<string>();
  const lines = rawText.split(/\r?\n/);
  for (const raw of lines) {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed && !trimmed.startsWith("#")) {
      set.add(trimmed);
    }
  }
  return set;
}

export function extractNormalizedHost(rawUrl: string): string | null {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;

  let host = "";
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ws:" &&
      parsed.protocol !== "wss:" &&
      parsed.protocol !== "ftp:" &&
      parsed.protocol !== "ftps:"
    ) {
      return null;
    }
    host = parsed.hostname;
  } catch {
    // Support bare domain checks when passed directly without scheme
    if (
      trimmed.includes(":") ||
      trimmed.includes("/") ||
      trimmed.includes(" ") ||
      !trimmed.includes(".")
    ) {
      return null;
    }
    host = trimmed;
  }

  const normalized = host
    .trim()
    .replace(/^\[+/, "")
    .replace(/\]+$/, "")
    .replace(/^\.+|\.+$/g, "")
    .toLowerCase();

  if (!normalized || !normalized.includes(".") || IPV4_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export interface AdultBlocklistMatcher {
  size: number;
  isBlockedAdultHost: (host: string) => boolean;
  isBlockedAdultUrl: (url: string, referer?: string | null) => boolean;
}

export function createAdultBlocklistMatcher(rawText: string): AdultBlocklistMatcher {
  const domainSet = parseAdultDomainListText(rawText);
  for (const core of CORE_FALLBACK_DOMAINS) {
    domainSet.add(core);
  }

  const isBlockedAdultHost = (host: string): boolean => {
    const normalized = (host || "")
      .trim()
      .replace(/^\[+/, "")
      .replace(/\]+$/, "")
      .replace(/^\.+|\.+$/g, "")
      .toLowerCase();

    if (!normalized || !normalized.includes(".") || IPV4_RE.test(normalized)) {
      return false;
    }

    for (const tld of ADULT_TLDS) {
      if (normalized.endsWith(tld)) {
        return true;
      }
    }

    let cursor = normalized;
    while (true) {
      if (domainSet.has(cursor)) {
        return true;
      }
      const dotIdx = cursor.indexOf(".");
      if (dotIdx < 0) break;
      cursor = cursor.slice(dotIdx + 1);
    }
    return false;
  };

  const isBlockedAdultUrl = (url: string, referer?: string | null): boolean => {
    const targetHost = extractNormalizedHost(url);
    if (targetHost && isBlockedAdultHost(targetHost)) {
      return true;
    }
    if (referer) {
      const refHost = extractNormalizedHost(referer);
      if (refHost && isBlockedAdultHost(refHost)) {
        return true;
      }
    }
    return false;
  };

  return {
    size: domainSet.size,
    isBlockedAdultHost,
    isBlockedAdultUrl,
  };
}

function loadRawBlocklistText(): string {
  // 1. Vite bundle (static eager ?raw import compiled into client bundle)
  try {
    if (typeof import.meta !== "undefined" && typeof import.meta.glob === "function") {
      const modules = import.meta.glob("../../src-tauri/resources/adult_domains.txt", {
        query: "?raw",
        import: "default",
        eager: true,
      }) as Record<string, string>;
      const first = Object.values(modules)[0];
      if (typeof first === "string" && first.length > 0) {
        return first;
      }
    }
  } catch {
    // Fallback below for non-Vite Node runtimes
  }

  // 2. Node.js runtime (server.ts / tsx test runner) via getBuiltinModule so Vite browser build ignores Node built-ins
  const proc = (
    globalThis as {
      process?: {
        versions?: { node?: string };
        cwd?: () => string;
        getBuiltinModule?: (name: string) => unknown;
      };
    }
  ).process;

  if (proc?.versions?.node && typeof proc.getBuiltinModule === "function") {
    try {
      const fsMod = proc.getBuiltinModule("node:fs") as {
        existsSync: (p: string) => boolean;
        readFileSync: (p: string, enc: string) => string;
      };
      const pathMod = proc.getBuiltinModule("node:path") as {
        resolve: (...parts: string[]) => string;
      };
      const filePath = pathMod.resolve(
        proc.cwd?.() || ".",
        "src-tauri/resources/adult_domains.txt"
      );
      if (fsMod.existsSync(filePath)) {
        return fsMod.readFileSync(filePath, "utf8");
      }
    } catch {
      // ignore
    }
  }

  return "";
}

let cachedMatcher: AdultBlocklistMatcher | null = null;

export function getAdultBlocklist(): AdultBlocklistMatcher {
  if (!cachedMatcher) {
    cachedMatcher = createAdultBlocklistMatcher(loadRawBlocklistText());
  }
  return cachedMatcher;
}

export function isBlockedAdultHost(host: string): boolean {
  return getAdultBlocklist().isBlockedAdultHost(host);
}

export function isBlockedAdultUrl(url: string, referer?: string | null): boolean {
  return getAdultBlocklist().isBlockedAdultUrl(url, referer);
}
