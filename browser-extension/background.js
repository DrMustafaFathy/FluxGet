importScripts("adultBlocklist.js");
void self.FluxGetAdultBlocklist?.ensureLoaded?.();

const BRIDGE_PORT_START = 45820;
const BRIDGE_PORT_END = 45829;
const BRIDGE_HELLO_TIMEOUT_MS = 1200;
const BRIDGE_CACHE_KEY = "fluxgetBridgeSession";

let bypassActive = false;
let startupGraceUntil = 0;
const processedDownloadIds = new Set();
const pendingLocalFileDownloads = new Map();
const inFlightLocalFileIds = new Set();
const downloadResponseMetaByUrl = new Map();

function isBlockedAdultSync(url, referer) {
  return Boolean(self.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(url || "", referer || ""));
}

async function isBlockedAdultTarget(url, referer) {
  try {
    await self.FluxGetAdultBlocklist?.ensureLoaded?.();
  } catch {}
  return Boolean(self.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(url || "", referer || ""));
}

class FluxGetBridgeError extends Error {
  constructor(message, notRunning = false) {
    super(message);
    this.name = "FluxGetBridgeError";
    this.notRunning = notRunning;
  }
}

const FluxGetBridge = (() => {
  let memorySession = null;
  let discoveryPromise = null;

  function isValidPort(port) {
    return Number.isInteger(port) && port >= BRIDGE_PORT_START && port <= BRIDGE_PORT_END;
  }

  function isValidSession(session) {
    return Boolean(
      session &&
        isValidPort(session.port) &&
        typeof session.token === "string" &&
        session.token.trim().length > 0
    );
  }

  async function getCachedSession() {
    if (isValidSession(memorySession)) {
      return memorySession;
    }
    for (const area of [chrome.storage?.session, chrome.storage?.local]) {
      if (!area) continue;
      try {
        const res = await area.get({ [BRIDGE_CACHE_KEY]: null });
        const candidate = res?.[BRIDGE_CACHE_KEY];
        if (isValidSession(candidate)) {
          memorySession = { port: candidate.port, token: candidate.token.trim() };
          return memorySession;
        }
      } catch {
        // ignore storage read failure
      }
    }
    return null;
  }

  async function setCachedSession(port, token) {
    const cleanToken = typeof token === "string" ? token.trim() : "";
    if (!isValidPort(port) || !cleanToken) {
      await clearCachedSession();
      return null;
    }
    const next = { port, token: cleanToken };
    memorySession = next;
    for (const area of [chrome.storage?.session, chrome.storage?.local]) {
      if (!area) continue;
      try {
        await area.set({ [BRIDGE_CACHE_KEY]: next });
      } catch {
        // ignore storage write failure
      }
    }
    return next;
  }

  async function clearCachedSession() {
    memorySession = null;
    for (const area of [chrome.storage?.session, chrome.storage?.local]) {
      if (!area) continue;
      try {
        await area.remove(BRIDGE_CACHE_KEY);
      } catch {
        // ignore storage remove failure
      }
    }
  }

  async function probeHello(port, timeoutMs = BRIDGE_HELLO_TIMEOUT_MS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: "GET",
        mode: "cors",
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!res || !res.ok) return null;
      const data = await res.json().catch(() => null);
      if (
        !data ||
        data.ok !== true ||
        data.app !== "FluxGet" ||
        typeof data.token !== "string" ||
        !data.token.trim()
      ) {
        return null;
      }
      const activePort = isValidPort(data.port) ? data.port : port;
      return { port: activePort, token: data.token.trim() };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function discover({ force = false } = {}) {
    if (!force) {
      const cached = await getCachedSession();
      if (cached) return cached;
    } else {
      await clearCachedSession();
    }

    if (discoveryPromise) return discoveryPromise;

    discoveryPromise = (async () => {
      try {
        const ports = [];
        for (let p = BRIDGE_PORT_START; p <= BRIDGE_PORT_END; p++) {
          ports.push(p);
        }
        const results = await Promise.all(
          ports.map((p) => probeHello(p, BRIDGE_HELLO_TIMEOUT_MS))
        );
        const found = results.find(Boolean) || null;
        if (found) {
          return await setCachedSession(found.port, found.token);
        }
        await clearCachedSession();
        return null;
      } finally {
        discoveryPromise = null;
      }
    })();

    return discoveryPromise;
  }

  function detectBrowserId() {
    try {
      const brands = navigator.userAgentData?.brands || [];
      const brandNames = brands.map((b) => String(b.brand || "").toLowerCase());
      if (brandNames.some((b) => b.includes("brave"))) return "brave";
      if (brandNames.some((b) => b.includes("edge"))) return "edge";
      if (brandNames.some((b) => b.includes("opera"))) return "opera";
      if (brandNames.some((b) => b.includes("vivaldi"))) return "vivaldi";
      const ua = (navigator.userAgent || "").toLowerCase();
      if (ua.includes("firefox/")) return "firefox";
      if (ua.includes("edg/")) return "edge";
      if (ua.includes("opr/") || ua.includes("opera")) return "opera";
      if (ua.includes("vivaldi")) return "vivaldi";
      if (brandNames.some((b) => b.includes("google chrome"))) return "chrome";
      if (ua.includes("chrome/")) return "chrome";
    } catch {
      // ignore UA detection errors
    }
    return "";
  }

  async function fetchOnce(port, token, path, options = {}) {
    const { timeoutMs, signal: callerSignal, headers: callerHeaders, ...rest } = options;
    const ctrl = new AbortController();
    let timer = null;
    const onCallerAbort = () => ctrl.abort(callerSignal?.reason);

    if (callerSignal) {
      if (callerSignal.aborted) {
        ctrl.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    if (typeof timeoutMs === "number" && timeoutMs > 0) {
      timer = setTimeout(() => ctrl.abort(new DOMException("Timed out", "TimeoutError")), timeoutMs);
    }

    const browserId = detectBrowserId();

    try {
      return await fetch(`http://127.0.0.1:${port}${path}`, {
        ...rest,
        mode: "cors",
        headers: {
          ...(callerHeaders || {}),
          "X-FluxGet-Token": token,
          ...(browserId ? { "X-FluxGet-Browser": browserId } : {}),
        },
        signal: ctrl.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }

  async function request(path, options = {}) {
    let session = await discover({ force: false });
    if (!session) {
      session = await discover({ force: true });
    }
    if (!session) {
      throw new FluxGetBridgeError("FluxGet not running", true);
    }

    const performAttempt = async (activeSession) => {
      try {
        return {
          ok: true,
          res: await fetchOnce(activeSession.port, activeSession.token, path, options),
        };
      } catch (err) {
        if (options.signal?.aborted) {
          throw err;
        }
        return { ok: false, err };
      }
    };

    let attempt = await performAttempt(session);

    // Network failure / refused connection / stale cached port -> clear cache & re-discover 45820..45829 once
    if (!attempt.ok) {
      await clearCachedSession();
      const rediscovered = await discover({ force: true });
      if (!rediscovered) {
        throw new FluxGetBridgeError("FluxGet not running", true);
      }
      session = rediscovered;
      attempt = await performAttempt(session);
      if (!attempt.ok) {
        await clearCachedSession();
        throw new FluxGetBridgeError("FluxGet not running", true);
      }
    }

    let res = attempt.res;

    // 401 invalid_token (e.g. desktop app restarted with a new session_token) -> refresh /hello & retry once
    if (res.status === 401) {
      let refreshed = await probeHello(session.port, BRIDGE_HELLO_TIMEOUT_MS);
      if (refreshed) {
        refreshed = await setCachedSession(refreshed.port, refreshed.token);
      } else {
        refreshed = await discover({ force: true });
      }
      if (!refreshed) {
        await clearCachedSession();
        throw new FluxGetBridgeError("FluxGet not running", true);
      }
      session = refreshed;
      const retryAttempt = await performAttempt(session);
      if (!retryAttempt.ok) {
        await clearCachedSession();
        throw new FluxGetBridgeError("FluxGet not running", true);
      }
      res = retryAttempt.res;
    }

    return { res, session };
  }

  async function checkStatus() {
    try {
      const { res, session } = await request("/status", {
        method: "GET",
        cache: "no-store",
        timeoutMs: 1200,
      });
      if (!res || !res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data || data.ok !== true || data.connected === false) return null;
      const appTag = String(data.app || "").toLowerCase();
      if (appTag !== "fluxget") return null;
      return { port: session.port, status: data };
    } catch {
      return null;
    }
  }

  async function dispatchDownload(payload) {
    try {
      const { res } = await request("/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 5000,
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.ok === true) {
        return {
          ok: true,
          id: data.id || null,
          queued: Boolean(data.queued),
          notRunning: false,
          blocked: false,
          error: "",
        };
      }
      const errMsg =
        (data && typeof data.error === "string" && data.error.trim()) ||
        `FluxGet returned HTTP ${res.status}`;
      return {
        ok: false,
        id: null,
        queued: false,
        notRunning: false,
        blocked: res.status === 403,
        error: errMsg,
      };
    } catch (err) {
      if (err instanceof FluxGetBridgeError && err.notRunning) {
        return {
          ok: false,
          id: null,
          queued: false,
          notRunning: true,
          blocked: false,
          error: "FluxGet not running",
        };
      }
      return {
        ok: false,
        id: null,
        queued: false,
        notRunning: false,
        blocked: false,
        error: err instanceof Error ? err.message : "Failed to send download to FluxGet",
      };
    }
  }

  async function dispatchLocalImport(payload) {
    try {
      const { res } = await request("/local-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 12000,
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.ok === true) {
        return {
          ok: true,
          id: data.id || null,
          savePath: data.savePath || "",
          filename: data.filename || "",
          category: data.category || "Other",
          notRunning: false,
          blocked: false,
          error: "",
        };
      }
      const errMsg =
        (data && typeof data.error === "string" && data.error.trim()) ||
        `FluxGet returned HTTP ${res.status}`;
      return {
        ok: false,
        id: null,
        savePath: "",
        filename: "",
        category: "Other",
        notRunning: false,
        blocked: res.status === 403,
        error: errMsg,
      };
    } catch (err) {
      if (err instanceof FluxGetBridgeError && err.notRunning) {
        return {
          ok: false,
          id: null,
          savePath: "",
          filename: "",
          category: "Other",
          notRunning: true,
          blocked: false,
          error: "FluxGet not running",
        };
      }
      return {
        ok: false,
        id: null,
        savePath: "",
        filename: "",
        category: "Other",
        notRunning: false,
        blocked: false,
        error: err instanceof Error ? err.message : "Failed to import local download into FluxGet",
      };
    }
  }

  return {
    discover,
    request,
    checkStatus,
    dispatchDownload,
    dispatchLocalImport,
    clearCachedSession,
  };
})();

let lastAppliedDownloadUiEnabled = null;
async function syncBrowserDownloadUi(desktopConnected, interceptionPaused) {
  if (typeof chrome?.downloads?.setUiOptions !== "function") return;
  const shouldEnableBrowserUi = !(Boolean(desktopConnected) && !Boolean(interceptionPaused));
  if (lastAppliedDownloadUiEnabled === shouldEnableBrowserUi) return;
  lastAppliedDownloadUiEnabled = shouldEnableBrowserUi;
  try {
    await chrome.downloads.setUiOptions({ enabled: shouldEnableBrowserUi });
  } catch {
    try {
      chrome.downloads.setUiOptions({ enabled: shouldEnableBrowserUi }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // ignore unsupported browser
    }
  }
}

chrome.runtime.onStartup.addListener(() => {
  startupGraceUntil = Date.now() + 4500;
  void FluxGetBridge.discover({ force: true }).then(() => getConfig()).catch(() => {});
});

chrome.runtime.onInstalled?.addListener(() => {
  void getConfig().catch(() => {});
});

void getConfig().catch(() => {});

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === "local" && changes.paused) {
    void getConfig().catch(() => {});
  }
});

// Per-tab sniffed media formats map: tabId -> Map<key, MediaFormatItem>
const tabMediaMap = new Map();
const tabUrlMap = new Map();
const tabTopMetaMap = new Map();
const tabDailymotionMetaMap = new Map();
const tabProbeCache = new Map();
const tabManifestUrls = new Map();
// Request headers cache (requestId -> headersObj, tabId|url -> headersObj)
const requestHeadersById = new Map();
const requestHeadersByUrl = new Map();

const MEDIA_EXT_REGEX =
  /\.(mp4|webm|mkv|m4v|mov|flv|m3u8|mpd|mp3|m4a|aac|ogg)(?:[?#]|$)/i;
const SEGMENT_CHUNK_REGEX =
  /\.(ts|m4s|m4f|f4f|f4s|cmfv|cmfa|vtt|srt)(?:[?#]|$|\/)|(?:^|[/_-])(?:seg|segment|chunk|frag|fragment)[_-]?[a-z0-9]*(?:[._/?-]|$)|(?:^|[/_-])part[_-]?\d+(?:[._/?-]|$)|[/_-]init(?:[_-]?\d+)?\.(?:mp4|m4s|m4v|m4a|cmfv|cmfa)(?:[?#]|$)|(?:^|[/_-])(?:(?:seg|segment|chunk|frag|fragment|part|hls|init|media|audio|video)[_-]?\d+|(?:seg|chunk|frag)[_-]?[a-z0-9]+|\d{1,6})\.aac(?:[?#]|$)/i;
const MEDIA_MIME_REGEX =
  /^(video|audio)\/|application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)/i;
const MIN_REAL_MEDIA_BYTES = 100 * 1024;
const RANGE_QUERY_PARAMS = new Set(["range", "bytestart", "byteend", "sq", "rn", "rbuf"]);
const VOLATILE_DEDUPE_PARAMS = new Set([
  "range",
  "bytestart",
  "byteend",
  "sq",
  "rn",
  "rbuf",
  "oh",
  "oe",
]);

function parseContentRangeTotal(contentRangeVal) {
  if (!contentRangeVal || typeof contentRangeVal !== "string") return 0;
  const m = /\/(\d+)(?:\s|$)/.exec(contentRangeVal);
  if (!m) return 0;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function stripByteRangeQueryParams(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return { url: rawUrl, stripped: false };
  try {
    const u = new URL(rawUrl);
    let stripped = false;
    for (const key of Array.from(u.searchParams.keys())) {
      if (RANGE_QUERY_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
        stripped = true;
      }
    }
    return { url: stripped ? u.toString() : rawUrl, stripped };
  } catch {
    return { url: rawUrl, stripped: false };
  }
}

function canonicalMediaDedupeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const u = new URL(rawUrl);
    for (const key of Array.from(u.searchParams.keys())) {
      const low = key.toLowerCase();
      if (VOLATILE_DEDUPE_PARAMS.has(low) || low.startsWith("_nc_")) {
        u.searchParams.delete(key);
      }
    }
    u.searchParams.sort();
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function stripRangeHeaders(headersObj) {
  if (!headersObj || typeof headersObj !== "object") return headersObj;
  const cleaned = {};
  for (const [k, v] of Object.entries(headersObj)) {
    const low = k.toLowerCase();
    if (low === "range" || low === "if-range") continue;
    cleaned[k] = v;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}
const VIDEO_SITE_REGEX =
  /(?:youtube\.com\/(?:watch|shorts|live)|youtu\.be\/|vimeo\.com\/(?:.*\/)?\d+|(?:geo\.)?dailymotion\.com\/(?:embed\/)?(?:video|player)|dai\.ly\/|twitch\.tv\/|tiktok\.com\/(?:@[^/]+\/video\/\d+|video\/\d+|t\/\w+)|(?:vm|vt)\.tiktok\.com\/\w+|facebook\.com\/.*(?:video|reel|watch)|fb\.watch\/|instagram\.com\/(?:reel|reels|p|tv)\/|x\.com\/.*\/status|twitter\.com\/.*\/status|reddit\.com\/r\/.*\/comments|streamable\.com\/|rumble\.com\/|bilibili\.com\/video|ok\.ru\/(?:video|videoembed|live)|(?:vk\.com|vkvideo\.ru|vk\.ru)\/(?:video|clip|video_ext\.php|playlist\/.*video|.*[?&]z=(?:video|clip))|rutube\.ru\/(?:video|play\/embed)|my\.mail\.ru\/)/i;

// ---- Video-page helpers (YouTube etc.) -------------------------------------
// Clean page URL (no playlist/time params) so the app caches ONE extraction per video.
function canonicalVideoUrl(raw) {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^(?:www|m|web|mobile|music)\./, "");
    if (host === "youtube.com") {
      if (u.pathname === "/watch" && u.searchParams.get("v")) {
        return `https://www.youtube.com/watch?v=${u.searchParams.get("v")}`;
      }
      const ytPathMatch = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/i.exec(u.pathname);
      if (ytPathMatch) {
        return `https://www.youtube.com/watch?v=${ytPathMatch[1]}`;
      }
    }
    if (host === "youtu.be" && u.pathname.length > 1) {
      return `https://www.youtube.com/watch?v=${u.pathname.slice(1).split("/")[0]}`;
    }
    if (host === "facebook.com") {
      // keep ?v=ID only for /watch pages; drop tracking params (fbclid, __cft__, mibextid...)
      if (u.pathname.startsWith("/watch") && u.searchParams.get("v")) {
        return `https://www.facebook.com/watch/?v=${u.searchParams.get("v")}`;
      }
      return `https://www.facebook.com${u.pathname}`;
    }
    if (host === "vk.com" || host === "vkvideo.ru" || host === "vk.ru") {
      const z = u.searchParams.get("z") || "";
      const zm = /^(video|clip)(-?\d+_\d+)/i.exec(z);
      if (zm) return `https://vkvideo.ru/${zm[1].toLowerCase()}${zm[2]}`;
      if (u.pathname.includes("video_ext.php")) return raw;
      const pm = /\/((?:video|clip)-?\d+_\d+)/i.exec(u.pathname);
      if (pm) return `https://${host}/${pm[1]}`;
      return `${u.origin}${u.pathname}`;
    }
    if (host === "ok.ru" && u.pathname.startsWith("/videoembed")) {
      return raw;
    }
    const dmHostLow = u.hostname.toLowerCase();
    if (
      (dmHostLow === "dai.ly" || dmHostLow.endsWith(".dai.ly") || dmHostLow === "dailymotion.com" || dmHostLow.endsWith(".dailymotion.com")) &&
      !u.pathname.includes("/player/metadata/")
    ) {
      const dmId = dailymotionVideoId(raw);
      if (dmId) {
        return `https://www.dailymotion.com/video/${dmId}`;
      }
      if (u.pathname.includes("/player")) {
        return raw;
      }
    }
    if (
      /^(?:instagram\.com|tiktok\.com|x\.com|twitter\.com|dailymotion\.com|vimeo\.com|twitch\.tv|reddit\.com|streamable\.com|rumble\.com|fb\.watch|dai\.ly|ok\.ru|rutube\.ru)$/.test(
        host
      )
    ) {
      return `${u.origin}${u.pathname}`;
    }
    return raw;
  } catch {
    return raw;
  }
}

// ---- Facebook (active video only, real title, real size, WITH audio) ----------
function isFacebookUrl(raw) {
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return h === "fb.watch" || h === "facebook.com" || h.endsWith(".facebook.com");
  } catch {
    return false;
  }
}

function facebookVideoId(raw) {
  const m =
    /\/(?:reel|reels|videos?)\/(?:[^/?#]+\/)?(\d{6,})/i.exec(raw || "") ||
    /[?&]v=(\d{6,})/i.exec(raw || "");
  return m ? m[1] : "";
}

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function unescapeJsonString(s) {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return String(s).replace(/\\\//g, "/").replace(/\\u0025/g, "%").replace(/\\u0026/g, "&");
  }
}

function sanitizeTitleForFilename(raw) {
  return String(raw || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 100)
    .trim();
}

function isNumericOrGenericFbTitle(raw) {
  const clean = String(raw || "").replace(/^\(\d+\)\s*/, "").trim();
  if (!clean) return true;
  if (/^\d{5,}$/.test(clean)) return true;
  if (/^facebook(?:\s+video(?:\s+\d+)?)?$/i.test(clean)) return true;
  if (/^(?:reels?|watch|videos?|log in or sign up to view|see posts, photos and more on facebook)$/i.test(clean)) {
    return true;
  }
  if (/^[\d.,KMB\s]+(?:views?|reactions?|likes?|plays?|comments?|shares?)\b/i.test(clean)) {
    return true;
  }
  return false;
}

// og:title looks like "1.2M views · 45K reactions | Caption | Page" -> keep the caption only
function cleanFacebookTitle(raw) {
  let t = decodeHtmlEntities(raw).replace(/^\(\d+\)\s*/, "").replace(/\s+/g, " ").trim();
  const parts = t
    .split(/\s[|•]\s|\s-\s(?=Facebook$)/)
    .map((x) => x.trim())
    .filter((x) => !isNumericOrGenericFbTitle(x));
  t = (parts[0] || "").replace(/\s*(?:\||-)\s*Facebook$/i, "").trim();
  if (isNumericOrGenericFbTitle(t)) return "";
  return sanitizeTitleForFilename(t);
}

async function fetchTextWithTimeout(url, ms, maxBytes = 4 * 1024 * 1024) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { credentials: "include", signal: controller.signal });
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      return "";
    }
    const len = parseInt(res.headers.get("content-length") || "0", 10);
    if (Number.isFinite(len) && len > maxBytes) {
      res.body?.cancel?.().catch(() => {});
      return "";
    }
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

// Real file size: HEAD first, then a 1-byte ranged GET (Content-Range total)
async function probeRemoteSize(url) {
  const tryFetch = async (init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const head = await tryFetch({ method: "HEAD" });
  const headRangeTotal = head ? parseContentRangeTotal(head.headers.get("content-range")) : 0;
  if (headRangeTotal > 0) return headRangeTotal;
  const headIsPartial = head && (head.status === 206 || Boolean(head.headers.get("content-range")));
  const len = head && head.ok && !headIsPartial ? parseInt(head.headers.get("content-length") || "0", 10) : 0;
  if (len > 0) return len;
  const ranged = await tryFetch({ method: "GET", headers: { Range: "bytes=0-0" } });
  return ranged ? parseContentRangeTotal(ranged.headers.get("content-range")) : 0;
}

// fbcdn URLs carry an "efg" param (base64 JSON) describing the stream: type/quality/asset id
function parseFbEfg(rawUrl) {
  try {
    const efg = new URL(rawUrl).searchParams.get("efg") || "";
    if (!efg) return null;
    const json = JSON.parse(atob(efg.replace(/-/g, "+").replace(/_/g, "/")));
    const tag = String(json.vencode_tag || json.tag || "");
    const assetId = String(json.xpv_asset_id || json.video_id || json.asset_id || "");
    const hm = /(\d{3,4})p/.exec(tag);
    return { tag, assetId, height: hm ? parseInt(hm[1], 10) : 0 };
  } catch {
    return null;
  }
}

const FB_HD_KEYS = ["hd_src_no_ratelimit", "hd_src", "playable_url_quality_hd", "browser_native_hd_url"];
const FB_SD_KEYS = ["sd_src_no_ratelimit", "sd_src", "playable_url", "browser_native_sd_url"];

function pickFacebookUrl(html, keys, id) {
  let fallback = "";
  for (const key of keys) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "g");
    let m;
    while ((m = re.exec(html))) {
      const url = unescapeJsonString(m[1]);
      if (!/^https?:\/\//i.test(url)) continue;
      const near = html.slice(Math.max(0, m.index - 6000), m.index + 400).includes(id);
      if (near) return url; // belongs to the ACTIVE video
      if (!fallback) fallback = url;
    }
  }
  return fallback;
}

function extractMetaTagContent(html, keyName) {
  const esc = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${esc}["']`, "i");
  return (re1.exec(html) || re2.exec(html))?.[1] || "";
}

function extractFacebookMedia(html, id) {
  const hd = pickFacebookUrl(html, FB_HD_KEYS, id);
  let sd = pickFacebookUrl(html, FB_SD_KEYS, id);
  if (sd && sd === hd) sd = "";
  let title = "";

  for (const metaKey of ["og:title", "twitter:title", "og:description", "description"]) {
    const rawMeta = extractMetaTagContent(html, metaKey);
    const cleaned = cleanFacebookTitle(rawMeta);
    if (cleaned) {
      title = cleaned;
      break;
    }
  }

  if (!title) {
    const jsonPatterns = [
      /"message"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
      /"caption"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
      /"title"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
      /"description"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
      /"accessibility_caption"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
    ];
    let fallbackTitle = "";
    for (const re of jsonPatterns) {
      let m;
      while ((m = re.exec(html))) {
        const cand = cleanFacebookTitle(unescapeJsonString(m[1]));
        if (!cand) continue;
        const near = id && html.slice(Math.max(0, m.index - 8000), m.index + 2000).includes(id);
        if (near) {
          title = cand;
          break;
        }
        if (!fallbackTitle) fallbackTitle = cand;
      }
      if (title) break;
    }
    if (!title && fallbackTitle) title = fallbackTitle;
  }

  if (!title) {
    const tt = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
    if (tt) title = cleanFacebookTitle(tt[1]);
  }
  return { hd, sd, title };
}

// Progressive (video+audio in ONE file) HD/SD links of the active video, like the reference
// downloader did via /video/embed, plus the real title and real size. Runs inside the browser
// session, so it also works for videos that need your Facebook login.
async function resolveFacebookStreams(pageUrl, pageTitleHint, captionHint, activeVideoIdHint, pageStreams) {
  const id = activeVideoIdHint || facebookVideoId(pageUrl);
  if (!id && (!Array.isArray(pageStreams) || pageStreams.length === 0)) {
    return { items: [], title: "" };
  }
  const sources = [];
  if (/^https?:\/\//i.test(pageUrl) && id) {
    sources.push(pageUrl);
  }
  if (id) {
    sources.push(
      `https://www.facebook.com/video/embed?video_id=${id}`,
      `https://www.facebook.com/watch/?v=${id}`,
      `https://www.facebook.com/reel/${id}/`,
      `https://m.facebook.com/watch/?v=${id}`
    );
  }
  let media = { hd: "", sd: "", title: "" };
  for (const s of pageStreams || []) {
    if (!s?.url) continue;
    if ((s.height || 0) >= 720 && !media.hd) media.hd = s.url;
    else if (!media.sd && s.url !== media.hd) media.sd = s.url;
  }
  for (const src of Array.from(new Set(sources))) {
    const html = await fetchTextWithTimeout(src, 8000);
    if (!html) continue;
    const found = extractFacebookMedia(html, id || "");
    media = { hd: media.hd || found.hd, sd: media.sd || found.sd, title: media.title || found.title };
    if (media.hd && media.title) break;
  }
  const cleanCaption = cleanFacebookTitle(captionHint || "");
  const cleanPageHint = cleanFacebookTitle(pageTitleHint || "");
  const title = media.title || cleanCaption || cleanPageHint || "Facebook Video";
  const entries = [
    { url: media.hd, tag: "HD", fallbackHeight: 720 },
    { url: media.sd, tag: "SD", fallbackHeight: 360 },
  ].filter((e) => e.url);
  const items = await Promise.all(
    entries.map(async (e) => {
      const size = await probeRemoteSize(e.url);
      const efg = parseFbEfg(e.url);
      const height = (efg && efg.height) || 0;
      const quality = height ? `${height}p` : e.tag;
      const sizeText = formatMb(size);
      return {
        url: e.url,
        isAudioOnly: false,
        hasAudio: true,
        format: "MP4",
        mimeType: "video/mp4",
        fileSize: size,
        bitrateBps: 0,
        height: height || e.fallbackHeight,
        isHls: false,
        referer: pageUrl,
        label: sizeText ? `${quality} · ${sizeText}` : quality,
        title,
      };
    })
  );
  return { items, title };
}

// Fallback (sniffed network streams): keep ONLY the active video; prefer progressive streams,
// falling back to DASH video/audio streams of the same video ID instead of returning nothing.
function filterFacebookSniffed(items, pageUrl, activeVideoId) {
  const id = activeVideoId || facebookVideoId(pageUrl);
  const info = items.map((it) => ({ it, efg: parseFbEfg(it.url) }));
  const progressive = info.filter(({ it, efg }) => {
    if (it.isAudioOnly) return false;
    const tag = efg ? efg.tag.toLowerCase() : "";
    if (tag && /dash/.test(tag) && !/progressive/.test(tag)) return false;
    if (efg && efg.assetId && id && efg.assetId !== id) return false;
    return true;
  });
  const ownedProg = progressive.filter(({ efg }) => efg && efg.assetId).map(({ it }) => it);
  const unknownProg = progressive.filter(({ efg }) => !(efg && efg.assetId)).map(({ it }) => it);
  if (ownedProg.length > 0) return ownedProg;
  if (unknownProg.length === 1) return unknownProg;

  // No progressive found -> include DASH streams matching this video (skip tiny junk)
  const dashOwned = info
    .filter(({ it, efg }) => {
      if (it.fileSize > 0 && it.fileSize < 120 * 1024 && !it.isAudioOnly) return false;
      if (efg && efg.assetId && id && efg.assetId !== id) return false;
      return Boolean(efg && efg.assetId) || unknownProg.length <= 2;
    })
    .map(({ it }) => it);
  return dashOwned;
}

// ---- Dailymotion resolver (player metadata API -> real HLS qualities, never tiny bumper MP4) ----
function dailymotionVideoId(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const isDmHost =
      host === "dai.ly" ||
      host.endsWith(".dai.ly") ||
      host === "dailymotion.com" ||
      host.endsWith(".dailymotion.com");
    if (!isDmHost) return "";

    const mPath = /\/(?:embed\/|player\/metadata\/)?video\/([a-zA-Z0-9]+)/i.exec(u.pathname);
    if (mPath) return mPath[1];

    if ((host === "dai.ly" || host.endsWith(".dai.ly")) && u.pathname.length > 1) {
      const shortMatch = /^\/([a-zA-Z0-9]+)/.exec(u.pathname);
      if (shortMatch) return shortMatch[1];
    }

    const qVid = (u.searchParams.get("video") || "").trim();
    if (/^[a-zA-Z0-9]+$/.test(qVid)) return qVid;

    if (u.hash) {
      const hashBody = u.hash.replace(/^#\/?/, "");
      const hashPathMatch = /(?:^|\/)video\/([a-zA-Z0-9]+)/i.exec(hashBody);
      if (hashPathMatch) return hashPathMatch[1];
      try {
        const hParams = new URLSearchParams(hashBody.startsWith("?") ? hashBody.slice(1) : hashBody);
        const hVid = (hParams.get("video") || "").trim();
        if (/^[a-zA-Z0-9]+$/.test(hVid)) return hVid;
      } catch {
        // ignore hash parse error
      }
    }
  } catch {
    // ignore
  }
  return "";
}

function isBareDailymotionPlayerShellUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (
      (host === "dailymotion.com" || host.endsWith(".dailymotion.com")) &&
      u.pathname.includes("/player") &&
      !u.pathname.includes("/player/metadata/")
    ) {
      return !dailymotionVideoId(raw);
    }
  } catch {
    // ignore
  }
  return false;
}

const GENERIC_PLAYER_TITLE_REGEX =
  /^(?:dailymotion\s+video\s+player|video\s*player|media\s*player|player|embed|iframe|dailymotion|vimeo|video|untitled|loading\.*)$/i;

function isGenericPlayerTitle(raw) {
  const clean = sanitizeTitleForFilename(String(raw || "").replace(/\s+/g, " ").trim());
  return !clean || GENERIC_PLAYER_TITLE_REGEX.test(clean);
}

function stripPlatformTitleSuffix(raw) {
  return sanitizeTitleForFilename(
    String(raw || "")
      .replace(/\s*[|\-\u2013\u2014]\s*(?:Dailymotion|Vimeo|Twitch|YouTube|OK\.RU|VK(?:\s*Video)?)\s*$/i, "")
      .trim()
  );
}

function resolveBestPageTitle(msg, sender, tabId) {
  const topMeta = tabId !== undefined ? tabTopMetaMap.get(tabId) : null;
  const candidates = [
    msg?.captionTitle,
    msg?.pageTitle,
    topMeta?.ogTitle,
    topMeta?.h1,
    topMeta?.title,
    sender?.tab?.title,
  ];
  for (const raw of candidates) {
    const cleaned = stripPlatformTitleSuffix(raw);
    if (cleaned && !isGenericPlayerTitle(cleaned)) {
      return cleaned;
    }
  }
  return "";
}

async function resolveDailymotionStreams(pageUrl, pageTitleHint) {
  const dmId = dailymotionVideoId(pageUrl);
  if (!dmId) return { items: [], title: "", durationSec: 0 };
  const canonicalDmUrl = `https://www.dailymotion.com/video/${dmId}`;
  try {
    let data = null;
    for (const metaHost of ["https://www.dailymotion.com", "https://player.dailymotion.com"]) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const metaUrl = `${metaHost}/player/metadata/video/${dmId}?embedder=${encodeURIComponent(canonicalDmUrl)}`;
      try {
        const res = await fetch(metaUrl, { credentials: "include", signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
          data = await res.json();
          if (data && !data.error) break;
        }
      } catch {
        clearTimeout(timer);
      }
    }
    if (!data || data.error) return { items: [], title: "", durationSec: 0 };
    const apiTitle = stripPlatformTitleSuffix(data?.title || "");
    const safeHint = !isGenericPlayerTitle(pageTitleHint) ? stripPlatformTitleSuffix(pageTitleHint) : "";
    const title = (!isGenericPlayerTitle(apiTitle) ? apiTitle : "") || safeHint || "";
    const durationSec = typeof data?.duration === "number" && data.duration > 0 ? Math.round(data.duration) : 0;
    const qualities = data?.qualities || {};
    const m3u8Urls = [];
    const seenM3u8 = new Set();
    const mp4Candidates = [];

    // Process "auto" master playlists first so audio-group pairings (#EXT-X-MEDIA:TYPE=AUDIO) are captured cleanly
    const orderedEntries = Object.entries(qualities).sort(([a], [b]) => {
      if (a === "auto") return -1;
      if (b === "auto") return 1;
      return (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0);
    });

    for (const [qKey, arr] of orderedEntries) {
      if (!Array.isArray(arr)) continue;
      for (const entry of arr) {
        const u = entry?.url || "";
        const type = (entry?.type || "").toLowerCase();
        if (!/^https?:\/\//i.test(u)) continue;
        if (type.includes("mpegurl") || /\.m3u8(?:[?#]|$)/i.test(u)) {
          if (!seenM3u8.has(u)) {
            seenM3u8.add(u);
            m3u8Urls.push(u);
          }
        } else if (type.includes("mp4") || /\.mp4(\?|$)/i.test(u)) {
          const h = parseInt(qKey, 10) || 0;
          mp4Candidates.push({ url: u, height: h });
        }
      }
    }

    const items = [];
    const seen = new Map();
    for (const mUrl of m3u8Urls.slice(0, 4)) {
      const variants = await expandManifestUrl(mUrl, "m3u8", null, pageUrl);
      for (const v of variants) {
        const existing = seen.get(v.url);
        if (existing) {
          if (!existing.hlsAudioUrl && v.hlsAudioUrl) existing.hlsAudioUrl = v.hlsAudioUrl;
          if (!existing.height && v.height) existing.height = v.height;
          if (!existing.bitrateBps && v.bitrateBps) existing.bitrateBps = v.bitrateBps;
          if (!existing.durationSec && (v.durationSec || durationSec)) {
            existing.durationSec = v.durationSec || durationSec;
          }
          continue;
        }
        const resolvedDur = v.durationSec || durationSec;
        const estSize =
          v.fileSize > 0
            ? v.fileSize
            : v.bitrateBps > 0 && resolvedDur > 0
            ? Math.round((v.bitrateBps / 8) * resolvedDur)
            : 0;
        const entryItem = {
          ...v,
          fileSize: estSize,
          sizeApprox: v.sizeApprox || (v.fileSize <= 0 && estSize > 0),
          durationSec: resolvedDur,
          referer: canonicalDmUrl,
          title,
          isHls: true,
        };
        seen.set(v.url, entryItem);
        items.push(entryItem);
      }
      if (variants.length === 0 && !seen.has(mUrl)) {
        const fallbackItem = {
          url: mUrl,
          mimeType: "application/x-mpegURL",
          format: "MP4",
          fileSize: 0,
          bitrateBps: 0,
          height: 0,
          durationSec,
          isAudioOnly: false,
          isHls: true,
          referer: pageUrl,
          label: "HLS · MP4",
          title,
        };
        seen.set(mUrl, fallbackItem);
        items.push(fallbackItem);
      }
    }

    for (const mp4 of mp4Candidates) {
      if (seen.has(mp4.url)) continue;
      if (/(?:^|\/)dailymotion\.mp4(?:[?#]|$)/i.test(mp4.url)) continue;
      const probe = await probeDirectStream(mp4.url, true);
      if (!probe.ok) continue;
      if (
        probe.mimeType &&
        !probe.mimeType.startsWith("video/") &&
        probe.mimeType !== "application/octet-stream" &&
        probe.mimeType !== "binary/octet-stream"
      ) {
        continue;
      }
      const mp4Item = {
        url: mp4.url,
        mimeType: probe.mimeType || "video/mp4",
        format: "MP4",
        fileSize: probe.size,
        bitrateBps: 0,
        height: mp4.height,
        durationSec,
        isAudioOnly: false,
        isHls: false,
        referer: canonicalDmUrl,
        title,
      };
      seen.set(mp4.url, mp4Item);
      items.push(mp4Item);
    }

    return { items, title, durationSec };
  } catch {
    return { items: [], title: "", durationSec: 0 };
  }
}

// Ask yt-dlp (through the desktop app) for the REAL formats of a video page.
async function fetchYtdlpItems(pageUrl, pageTitle, cookiesTxt) {
  if (!pageUrl || isBareDailymotionPlayerShellUrl(pageUrl)) {
    return { items: [], error: "", title: "", durationSec: 0 };
  }
  const items = [];
  let error = "";
  let resolvedTitle = "";
  let resolvedDuration = 0;
  const isYt = /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(
    (() => {
      try {
        return new URL(pageUrl).hostname;
      } catch {
        return "";
      }
    })()
  );
  try {
    const { res } =
      !isYt && cookiesTxt
        ? await FluxGetBridge.request("/extract", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              url: pageUrl,
              cookies: cookiesTxt,
              referer: pageUrl,
            }),
            timeoutMs: 60000,
          })
        : await FluxGetBridge.request(`/extract?url=${encodeURIComponent(pageUrl)}`, {
            method: "GET",
            timeoutMs: 60000,
          });
    if (!res.ok) {
      error = `FluxGet app returned HTTP ${res.status}`;
    } else {
      const data = await res.json();
      if (data.ok && Array.isArray(data.formats) && data.formats.length > 0) {
        const seen = new Set();
        const topDur = typeof data.duration === "number" && data.duration > 0 ? data.duration : 0;
        resolvedDuration = Math.round(topDur);
        const rawTitle = sanitizeTitleForFilename(data.title || "");
        resolvedTitle = !isGenericPlayerTitle(rawTitle) ? rawTitle : pageTitle;
        for (const f of data.formats) {
          const targetUrl = f.format_id ? pageUrl : f.url || pageUrl;
          const key = f.format_id ? `ytdlp:${f.format_id}` : targetUrl;
          if (seen.has(key)) continue;
          seen.add(key);
          const dur = typeof f.duration === "number" && f.duration > 0 ? f.duration : topDur;
          const estFileSize =
            f.filesize && f.filesize > 0
              ? f.filesize
              : f.tbr && dur > 0
              ? Math.round(((f.tbr * 1000) / 8) * dur)
              : 0;
          const rawExt = (f.ext || "mp4").toLowerCase();
          const fmtDisplay =
            rawExt === "webm"
              ? "WebM"
              : rawExt === "m4a"
              ? "M4A"
              : rawExt === "opus"
              ? "Opus"
              : rawExt.toUpperCase();
          items.push({
            url: targetUrl,
            formatId: f.format_id || undefined,
            isAudioOnly: Boolean(f.isAudioOnly),
            format: fmtDisplay,
            mimeType: f.isAudioOnly ? "audio/mp4" : "video/mp4",
            fileSize: estFileSize,
            sizeApprox: f.filesizeExact === false || (!(f.filesize > 0) && estFileSize > 0),
            durationSec: Math.round(dur || 0),
            bitrateBps: f.tbr ? Math.round(f.tbr * 1000) : 0,
            height: f.height || 0,
            isHls: Boolean(f.isHls),
            hlsAudioUrl: f.hlsAudioUrl || undefined,
            referer: pageUrl,
            title: resolvedTitle,
          });
        }
      } else {
        error = String(data.error || "yt-dlp found no downloadable formats").slice(0, 220);
      }
    }
  } catch (err) {
    if (err instanceof FluxGetBridgeError && err.notRunning) {
      error = "FluxGet not running";
    } else if (err && (err.name === "AbortError" || err.name === "TimeoutError")) {
      error = "yt-dlp timed out";
    } else {
      error = err instanceof Error ? err.message : "FluxGet app is not reachable";
    }
  }
  return { items, error, title: resolvedTitle, durationSec: resolvedDuration };
}

function sortStreams(list) {
  list.sort((a, b) => {
    if (Boolean(a.isAudioOnly) !== Boolean(b.isAudioOnly)) return a.isAudioOnly ? 1 : -1;
    return (
      (b.height || 0) - (a.height || 0) ||
      (b.bitrateBps || 0) - (a.bitrateBps || 0) ||
      (b.fileSize || 0) - (a.fileSize || 0)
    );
  });
  return list;
}

function dedupeStreamsByQuality(list) {
  const deduped = new Map();
  for (const item of list) {
    if (!item) continue;
    const fmtNorm = String(item.format || (item.isAudioOnly ? "M4A" : "MP4")).trim().toUpperCase();
    let qualNorm = "";
    if (item.isAudioOnly) {
      qualNorm = "audio";
    } else if (item.height && item.height > 0) {
      qualNorm = `${item.height}p`;
    } else if (item.quality && !/^(?:mp4|webm|m4a|mp3|hls|dash)$/i.test(item.quality)) {
      qualNorm = String(item.quality).trim().toLowerCase();
    } else if (item.isHls) {
      qualNorm = item.streamType === "dash" ? "dash" : "hls";
    } else {
      qualNorm = "video";
    }
    const sig = `${item.isAudioOnly ? "a" : "v"}|${qualNorm}|${fmtNorm}`;
    const existing = deduped.get(sig);
    if (!existing) {
      deduped.set(sig, item);
      continue;
    }
    const newSz = item.fileSize || 0;
    const oldSz = existing.fileSize || 0;
    const newBitrate = item.bitrateBps || 0;
    const oldBitrate = existing.bitrateBps || 0;
    const newHasAudio = item.hasAudio !== false && (!item.isHls || Boolean(item.hlsAudioUrl)) ? 1 : 0;
    const oldHasAudio = existing.hasAudio !== false && (!existing.isHls || Boolean(existing.hlsAudioUrl)) ? 1 : 0;
    const newDirect = item.isHls ? 0 : 1;
    const oldDirect = existing.isHls ? 0 : 1;

    const preferNew =
      newSz !== oldSz
        ? newSz > oldSz
        : newBitrate !== oldBitrate
        ? newBitrate > oldBitrate
        : newHasAudio !== oldHasAudio
        ? newHasAudio > oldHasAudio
        : newDirect > oldDirect;

    const winner = preferNew ? item : existing;
    const loser = preferNew ? existing : item;
    deduped.set(sig, {
      ...winner,
      durationSec: winner.durationSec || loser.durationSec || 0,
      hlsAudioUrl: winner.hlsAudioUrl || loser.hlsAudioUrl,
      subtitleUrls: winner.subtitleUrls || loser.subtitleUrls,
      headers: winner.headers || loser.headers,
      referer: winner.referer || loser.referer,
      title: winner.title || loser.title,
    });
  }
  return Array.from(deduped.values());
}

// Ads / trackers are never the video the user wants.
const JUNK_MEDIA_URL_REGEX =
  /doubleclick|googlesyndication|imasdk|adservice|adsystem|moatads|\/vast\b|[?&/_-]ads?[?&/_.-]|preroll|thumbnail|storyboard|sprite|preview/i;
// ---- Capture rules (generic sites) -----------
// Only successful responses of media-like requests; never images/fonts/scripts.
const NON_MEDIA_REQUEST_TYPES = new Set(["image", "font", "stylesheet", "script", "ping", "csp_report", "websocket"]);
// Names that are never a downloadable video/audio (manifests, favicons, wasm, json, dictionaries...)
const IGNORED_MEDIA_NAME_REGEX = /^manif|^favicon\.ico$|^pem\.msg$|\.wasm$|\.json$|\.dict$/i;

function mediaFileNameFromUrl(rawUrl) {
  try {
    return decodeURIComponent(new URL(rawUrl).pathname.split("/").pop() || "").trim();
  } catch {
    return "";
  }
}

// filename from Content-Disposition (RFC 5987 filename*= first, then filename=)
function fileNameFromContentDisposition(value) {
  if (!value) return "";
  const star = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(value);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(value);
  const raw = star ? star[1] : plain ? plain[1] : "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function isJunkSniffed(item, _tabPageUrl) {
  const url = item.url || "";
  if (drmManifestUrls.has(url) || (item.masterUrl && drmManifestUrls.has(item.masterUrl))) return true;
  if (JUNK_MEDIA_URL_REGEX.test(url)) return true;
  if (SEGMENT_CHUNK_REGEX.test(url) && !/\.m3u8(?:[?#]|$)|\.mpd(?:[?#]|$)/i.test(url)) return true;
  const mime = (item.mimeType || "").toLowerCase();
  if (
    mime === "video/mp2t" ||
    mime === "video/vnd.dlna.mpeg-tts" ||
    mime === "video/f4f" ||
    mime === "application/mp2t" ||
    mime === "video/iso.segment" ||
    mime === "audio/iso.segment" ||
    mime === "text/vtt"
  ) {
    return true;
  }
  if (
    !item.isHls &&
    (mime.includes("mpegurl") ||
      mime.includes("dash+xml") ||
      mime.startsWith("text/") ||
      mime.startsWith("image/") ||
      mime.startsWith("application/json"))
  ) {
    return true;
  }
  if (/dailymotion|dmcdn/i.test(url) && !item.isHls && /(?:^|\/)dailymotion\.mp4(?:[?#]|$)/i.test(url)) {
    return true;
  }
  return false;
}

// Ask the app to start yt-dlp in the background as soon as a video page opens,
// so the quality list is ready (instantly) when the user clicks the download bar.
const prefetchedAt = new Map();
function prefetchVideoInfo(rawUrl) {
  const url = canonicalVideoUrl(rawUrl);
  if (!VIDEO_SITE_REGEX.test(url)) return;
  if (isBareDailymotionPlayerShellUrl(url)) return;
  if (isBlockedAdultSync(rawUrl, url)) return;
  const last = prefetchedAt.get(url) || 0;
  if (Date.now() - last < 4 * 60 * 1000) return;
  prefetchedAt.set(url, Date.now());
  while (prefetchedAt.size > 250) {
    const oldest = prefetchedAt.keys().next().value;
    prefetchedAt.delete(oldest);
  }
  isBlockedAdultTarget(rawUrl, url)
    .then((blocked) => {
      if (blocked) return;
      return FluxGetBridge.request(`/prefetch?url=${encodeURIComponent(url)}`, {
        method: "GET",
        timeoutMs: 3000,
      });
    })
    .catch(() => {});
}

const ITAG_LABELS = {
  "18": { label: "360p MP4", format: "MP4", isAudioOnly: false, hasAudio: true, height: 360 },
  "22": { label: "720p MP4", format: "MP4", isAudioOnly: false, hasAudio: true, height: 720 },
  "137": { label: "1080p MP4 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 1080 },
  "136": { label: "720p MP4 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 720 },
  "135": { label: "480p MP4 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 480 },
  "134": { label: "360p MP4 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 360 },
  "160": { label: "144p MP4 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 144 },
  "140": { label: "Audio M4A", format: "M4A", isAudioOnly: true, hasAudio: true, height: 0 },
  "139": { label: "Audio M4A (Low)", format: "M4A", isAudioOnly: true, hasAudio: true, height: 0 },
  "248": { label: "1080p WebM (Video Only)", format: "WebM", isAudioOnly: false, hasAudio: false, height: 1080 },
  "247": { label: "720p WebM (Video Only)", format: "WebM", isAudioOnly: false, hasAudio: false, height: 720 },
  "244": { label: "480p WebM (Video Only)", format: "WebM", isAudioOnly: false, hasAudio: false, height: 480 },
  "251": { label: "Audio Opus", format: "Opus", isAudioOnly: true, hasAudio: true, height: 0 },
  "399": { label: "1080p AV1 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 1080 },
  "401": { label: "2160p 4K AV1 (Video Only)", format: "MP4", isAudioOnly: false, hasAudio: false, height: 2160 },
  "313": { label: "2160p 4K WebM (Video Only)", format: "WebM", isAudioOnly: false, hasAudio: false, height: 2160 },
  "271": { label: "1440p WebM (Video Only)", format: "WebM", isAudioOnly: false, hasAudio: false, height: 1440 },
};

function formatMb(bytes) {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDurationHuman(totalSec) {
  const s = Math.round(Number(totalSec) || 0);
  if (s <= 0) return "";
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs} hr ${mins} min`;
  if (mins > 0) return `${mins} min ${secs} sec`;
  return `${secs} sec`;
}

function formatDurationClock(totalSec) {
  const s = Math.round(Number(totalSec) || 0);
  if (s <= 0) return "";
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

function formatUnifiedStreamLabel(item, fallbackDurationSec = 0) {
  const dur = Math.round(Number(item.durationSec || fallbackDurationSec || 0));
  if ((!item.fileSize || item.fileSize <= 0) && item.bitrateBps > 0 && dur > 0) {
    item.fileSize = Math.round((item.bitrateBps / 8) * dur);
    item.sizeApprox = true;
  }
  const fmtRaw = String(item.format || (item.isAudioOnly ? "M4A" : "MP4")).trim();
  const fmtNorm =
    fmtRaw.toLowerCase() === "webm"
      ? "WebM"
      : fmtRaw.toLowerCase() === "opus"
      ? "Opus"
      : fmtRaw.toUpperCase();

  let qualPart = "";
  if (item.isAudioOnly) {
    qualPart = "Audio";
  } else if (item.height && item.height > 0) {
    qualPart = `${item.height}p`;
  } else if (item.quality && !/^(?:mp4|webm|m4a|mp3|hls|dash)$/i.test(item.quality)) {
    qualPart = item.quality;
  } else if (item.isHls) {
    qualPart = item.streamType === "dash" ? "DASH" : "HLS";
  } else {
    qualPart = "Video";
  }

  const parts = [qualPart, fmtNorm];
  const sizeText = formatMb(item.fileSize);
  if (sizeText) {
    parts.push(`${item.sizeApprox ? "~" : ""}${sizeText}`);
  }
  const durText = formatDurationClock(dur);
  if (durText) {
    parts.push(durText);
  } else if (!sizeText && item.segCount > 0) {
    parts.push(`${item.segCount} segments`);
  }
  return parts.join(" · ");
}

function applyUnifiedMetadata(items, fallbackDurationSec = 0) {
  for (const item of items) {
    if ((!item.durationSec || item.durationSec <= 0) && fallbackDurationSec > 0) {
      item.durationSec = Math.round(fallbackDurationSec);
    }
    item.label = formatUnifiedStreamLabel(item, fallbackDurationSec);
  }
  return items;
}

function sameOriginAndPath(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch {
    return a === b;
  }
}

function isHashOrGenericFilename(name) {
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

function parseDispositionFilename(disp) {
  if (!disp) return "";
  const starMatch = disp.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?["']?([^"';\r\n]+)["']?/i);
  if (starMatch && starMatch[1]) {
    try {
      return decodeURIComponent(starMatch[1].trim()).split(/[\\/]/).pop() || "";
    } catch {
      return starMatch[1].trim().split(/[\\/]/).pop() || "";
    }
  }
  const plainMatch = disp.match(/filename\s*=\s*["']?([^"';\r\n]+)["']?/i);
  if (plainMatch && plainMatch[1]) {
    const raw = plainMatch[1].trim();
    try {
      return (raw.includes("%") ? decodeURIComponent(raw) : raw).split(/[\\/]/).pop() || "";
    } catch {
      return raw.split(/[\\/]/).pop() || "";
    }
  }
  return "";
}

// Chrome often creates the download item BEFORE it has decided the file name
// (Content-Disposition / redirects): wait a moment for the real name the browser chose.
async function waitForBrowserFilename(downloadId, current, maxMs = 1800) {
  if (current) return current;
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 120));
    try {
      const [it] = await chrome.downloads.search({ id: downloadId });
      if (it && it.filename) return it.filename;
    } catch {
      return "";
    }
  }
  return "";
}

const MIME_TO_EXT = {
  "application/x-msdownload": "exe",
  "application/vnd.microsoft.portable-executable": "exe",
  "application/x-dosexec": "exe",
  "application/exe": "exe",
  "application/x-msi": "msi",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/x-rar-compressed": "rar",
  "application/vnd.rar": "rar",
  "application/x-7z-compressed": "7z",
  "application/pdf": "pdf",
  "application/vnd.android.package-archive": "apk",
  "application/x-chrome-extension": "crx",
  "application/x-xpinstall": "xpi",
  "application/x-iso9660-image": "iso",
  "application/x-bittorrent": "torrent",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
};

// a name without any extension is never what the browser would have saved
function ensureExtensionForName(name, mime) {
  if (!name || /\.[a-z0-9]{1,8}$/i.test(name)) return name;
  const ext = MIME_TO_EXT[String(mime || "").split(";")[0].trim().toLowerCase()];
  return ext ? `${name}.${ext}` : name;
}

function extractBestFilename(rawUrl, itemFilename) {
  if (itemFilename) {
    const base = itemFilename.split(/[\\/]/).pop() || "";
    if (base && !isHashOrGenericFilename(base)) {
      return base;
    }
  }
  try {
    const u = new URL(rawUrl);
    for (const key of ["rscd", "response-content-disposition", "content-disposition"]) {
      const val = u.searchParams.get(key);
      if (val) {
        const parsed = parseDispositionFilename(val);
        if (parsed && !isHashOrGenericFilename(parsed)) return parsed;
      }
    }
    for (const key of ["filename", "file", "name", "download"]) {
      const val = u.searchParams.get(key);
      if (val && !isHashOrGenericFilename(val) && !/^https?:/i.test(val)) {
        return val.split(/[\\/]/).pop() || "";
      }
    }
    const seg = u.pathname.split("/").filter(Boolean).pop() || "";
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      decoded = seg;
    }
    if (decoded && !isHashOrGenericFilename(decoded)) {
      return decoded;
    }
  } catch {
    // ignore URL parse failure
  }
  return "";
}

const SECOND_LEVEL_CCTLD_LABELS = new Set([
  "co",
  "com",
  "net",
  "org",
  "edu",
  "gov",
  "ac",
  "mil",
  "ne",
  "or",
  "go",
  "gv",
]);

const SHARED_PUBLIC_SUFFIXES = new Set([
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "cloudfront.net",
  "amazonaws.com",
  "s3.amazonaws.com",
  "appspot.com",
  "blogspot.com",
  "wordpress.com",
  "tumblr.com",
  "azurewebsites.net",
  "firebaseapp.com",
  "web.app",
]);

function getRegistrableDomain(rawHost) {
  const host = String(rawHost || "")
    .trim()
    .replace(/^\[+|\]+$/g, "")
    .replace(/\.+$/g, "")
    .toLowerCase();
  if (!host) return "";
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":") || !host.includes(".")) {
    return host;
  }
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const lastTwo = parts.slice(-2).join(".");
  const lastThree = parts.slice(-3).join(".");
  if (SHARED_PUBLIC_SUFFIXES.has(lastThree) && parts.length >= 4) {
    return parts.slice(-4).join(".");
  }
  if (SHARED_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return lastThree;
  }
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (tld.length === 2 && SECOND_LEVEL_CCTLD_LABELS.has(sld) && parts.length >= 3) {
    return lastThree;
  }
  return lastTwo;
}

function shareSameEtldPlusOne(urlA, urlB) {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    if (!/^https?:$/i.test(a.protocol) || !/^https?:$/i.test(b.protocol)) return false;
    const regA = getRegistrableDomain(a.hostname);
    const regB = getRegistrableDomain(b.hostname);
    return Boolean(regA && regB && regA === regB);
  } catch {
    return false;
  }
}

async function getCookieHeaderForUrl(targetUrl, fallbackReferer) {
  try {
    if (!chrome.cookies?.getAll || !targetUrl) return "";
    const cookies = await chrome.cookies.getAll({ url: targetUrl });
    if (cookies && cookies.length > 0) {
      return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    }
    if (
      fallbackReferer &&
      /^https?:\/\//i.test(fallbackReferer) &&
      shareSameEtldPlusOne(targetUrl, fallbackReferer)
    ) {
      const refCookies = await chrome.cookies.getAll({ url: fallbackReferer });
      if (refCookies && refCookies.length > 0) {
        return refCookies.map((c) => `${c.name}=${c.value}`).join("; ");
      }
    }
  } catch {
    // ignore cookie read failures
  }
  return "";
}

async function getNetscapeCookiesForUrl(pageUrl) {
  try {
    if (!chrome.cookies?.getAll || !pageUrl || !/^https?:\/\//i.test(pageUrl)) return "";
    const host = new URL(pageUrl).hostname.toLowerCase();
    if (/youtube\.com|youtu\.be/i.test(host)) return "";
    const urlsToRead = /(?:^|\.)(?:vk\.com|vkvideo\.ru|vk\.ru)$/i.test(host)
      ? Array.from(new Set([pageUrl, "https://vk.com/", "https://vkvideo.ru/", "https://vk.ru/"]))
      : [pageUrl];
    const cookieLists = await Promise.all(
      urlsToRead.map((u) => chrome.cookies.getAll({ url: u }).catch(() => []))
    );
    const seen = new Set();
    const lines = ["# Netscape HTTP Cookie File"];
    for (const list of cookieLists) {
      for (const c of list || []) {
        const domain = c.domain || "";
        if (!domain) continue;
        const path = c.path || "/";
        const name = String(c.name || "").replace(/[\r\n\t]/g, "");
        const dedup = `${domain}|${path}|${name}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        const flag = domain.startsWith(".") ? "TRUE" : "FALSE";
        const secure = c.secure ? "TRUE" : "FALSE";
        const exp = c.expirationDate ? Math.floor(c.expirationDate) : 0;
        const value = String(c.value || "").replace(/[\r\n\t]/g, "");
        lines.push(`${domain}\t${flag}\t${path}\t${secure}\t${exp}\t${name}\t${value}`);
      }
    }
    return lines.length > 1 ? lines.join("\n") : "";
  } catch {
    return "";
  }
}

const VALID_VIDEO_BUTTON_STYLES = new Set(["tab", "watermark"]);
const VALID_WATERMARK_CORNERS = new Set(["left", "right"]);
const VALID_VIDEO_TAB_THEMES = new Set(["auto", "light", "dark"]);
const VALID_VIDEO_OVERLAY_SHAPES = new Set(["circle", "rounded-square"]);
const VALID_DESKTOP_THEMES = new Set(["light", "dark"]);
let lastPrefsSyncAt = 0;

function normalizeExtensionPrefs(raw, fallback = {}) {
  const autoCaptureTorrentLinks =
    typeof raw?.autoCaptureTorrentLinks === "boolean"
      ? raw.autoCaptureTorrentLinks
      : typeof fallback.autoCaptureTorrentLinks === "boolean"
      ? fallback.autoCaptureTorrentLinks
      : true;
  const rawStyle = String(raw?.videoButtonStyle || fallback.videoButtonStyle || "watermark").toLowerCase();
  const rawCorner = String(raw?.watermarkCorner || fallback.watermarkCorner || "left").toLowerCase();
  const rawTabTheme = String(raw?.videoTabTheme || fallback.videoTabTheme || "auto").toLowerCase();
  const rawOverlayShape = String(raw?.videoOverlayShape || fallback.videoOverlayShape || "circle").toLowerCase();
  const rawDesktopTheme = String(raw?.desktopTheme || fallback.desktopTheme || "dark").toLowerCase();
  return {
    autoCaptureTorrentLinks,
    videoButtonStyle: VALID_VIDEO_BUTTON_STYLES.has(rawStyle) ? rawStyle : "watermark",
    watermarkCorner: VALID_WATERMARK_CORNERS.has(rawCorner) ? rawCorner : "left",
    videoTabTheme: VALID_VIDEO_TAB_THEMES.has(rawTabTheme) ? rawTabTheme : "auto",
    videoOverlayShape: VALID_VIDEO_OVERLAY_SHAPES.has(rawOverlayShape) ? rawOverlayShape : "circle",
    desktopTheme: VALID_DESKTOP_THEMES.has(rawDesktopTheme) ? rawDesktopTheme : "dark",
  };
}

async function persistExtensionPrefsIfChanged(nextPrefs, prevPrefs) {
  if (
    prevPrefs &&
    prevPrefs.autoCaptureTorrentLinks === nextPrefs.autoCaptureTorrentLinks &&
    prevPrefs.videoButtonStyle === nextPrefs.videoButtonStyle &&
    prevPrefs.watermarkCorner === nextPrefs.watermarkCorner &&
    prevPrefs.videoTabTheme === nextPrefs.videoTabTheme &&
    prevPrefs.videoOverlayShape === nextPrefs.videoOverlayShape &&
    prevPrefs.desktopTheme === nextPrefs.desktopTheme
  ) {
    return;
  }
  try {
    await chrome.storage.local.set(nextPrefs);
  } catch {
    // ignore storage write failure
  }
}

async function getConfig() {
  const localCfg = await chrome.storage.local.get({
    paused: false,
    excludedDomains: ["reddit.com"],
    excludedExtensions: [".dat", ".json", ".tmp"],
    autoCaptureTorrentLinks: true,
    videoButtonStyle: "watermark",
    videoButtonStyleMigratedV2: false,
    watermarkCorner: "left",
    videoTabTheme: "auto",
    videoOverlayShape: "circle",
    desktopTheme: "dark",
  });
  if (!localCfg.videoButtonStyleMigratedV2) {
    localCfg.videoButtonStyle = "watermark";
    localCfg.videoButtonStyleMigratedV2 = true;
    try {
      await chrome.storage.local.set({
        videoButtonStyle: "watermark",
        videoButtonStyleMigratedV2: true,
      });
    } catch {
      // ignore storage write failure
    }
  }
  const localPrefs = normalizeExtensionPrefs(localCfg);
  try {
    const found = await FluxGetBridge.checkStatus();
    const desktop = found?.status;
    if (desktop) {
      lastPrefsSyncAt = Date.now();
      const desktopPrefs = normalizeExtensionPrefs(desktop, localPrefs);
      await persistExtensionPrefsIfChanged(desktopPrefs, localPrefs);
      const effectivePaused = Boolean(localCfg.paused || desktop.interceptionPaused);
      await syncBrowserDownloadUi(true, effectivePaused);
      return {
        paused: effectivePaused,
        excludedDomains: Array.isArray(desktop.excludedDomains)
          ? desktop.excludedDomains
          : localCfg.excludedDomains,
        excludedExtensions: Array.isArray(desktop.excludedExtensions)
          ? desktop.excludedExtensions
          : localCfg.excludedExtensions,
        ...desktopPrefs,
      };
    }
  } catch {
    // Desktop app may not be running
  }
  await syncBrowserDownloadUi(false, Boolean(localCfg.paused));
  return { ...localCfg, ...localPrefs };
}

function refreshDesktopPrefsIfStale(maxAgeMs = 2000) {
  if (Date.now() - lastPrefsSyncAt < maxAgeMs) return;
  lastPrefsSyncAt = Date.now();
  void getConfig().catch(() => {});
}

async function sendToDesktopApp(payload) {
  if (await isBlockedAdultTarget(payload?.url || "", payload?.referer || "")) {
    return {
      ok: false,
      notRunning: false,
      blocked: true,
      error: "Downloads from adult websites are blocked",
    };
  }
  return FluxGetBridge.dispatchDownload(payload);
}

async function probeDirectStream(url, alwaysInspectPrefix = false) {
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, size: 0, mimeType: "" };
  }
  if (SEGMENT_CHUNK_REGEX.test(url)) {
    return { ok: false, size: 0, mimeType: "" };
  }
  try {
    let res = null;
    let headRes = null;
    try {
      const headCtrl = new AbortController();
      const headTimer = setTimeout(() => headCtrl.abort(), 3000);
      headRes = await fetch(url, {
        method: "HEAD",
        credentials: "include",
        signal: headCtrl.signal,
      });
      clearTimeout(headTimer);
      res = headRes;
    } catch {
      res = null;
    }

    const headLen = res && res.ok ? parseInt(res.headers.get("content-length") || "0", 10) : 0;
    let rangeRes = null;
    if (
      alwaysInspectPrefix ||
      !res ||
      res.status === 405 ||
      res.status === 501 ||
      res.status === 403 ||
      res.status === 400 ||
      !res.headers.get("content-length") ||
      (headLen > 0 && headLen < 12 * 1024)
    ) {
      try {
        const rangeCtrl = new AbortController();
        const rangeTimer = setTimeout(() => rangeCtrl.abort(), 3500);
        rangeRes = await fetch(url, {
          method: "GET",
          headers: { Range: "bytes=0-63" },
          credentials: "include",
          signal: rangeCtrl.signal,
        });
        clearTimeout(rangeTimer);
        if (rangeRes.ok || rangeRes.status === 206) {
          headRes?.body?.cancel?.().catch(() => {});
          res = rangeRes;
        } else {
          rangeRes.body?.cancel?.().catch(() => {});
        }
      } catch {
        // keep HEAD response if any
      }
    }
    if (!res || (!res.ok && res.status !== 206)) {
      res?.body?.cancel?.().catch(() => {});
      return { ok: false, size: 0, mimeType: "" };
    }
    const mimeType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (
      mimeType.startsWith("text/") ||
      mimeType.startsWith("image/") ||
      mimeType.startsWith("application/json") ||
      mimeType === "application/xml" ||
      mimeType === "video/mp2t" ||
      mimeType === "video/vnd.dlna.mpeg-tts" ||
      mimeType === "video/f4f" ||
      mimeType === "application/mp2t" ||
      mimeType === "video/iso.segment" ||
      mimeType === "audio/iso.segment" ||
      mimeType.includes("mpegurl") ||
      mimeType.includes("dash+xml")
    ) {
      res.body?.cancel?.().catch(() => {});
      return { ok: false, size: 0, mimeType };
    }
    if (rangeRes && (rangeRes.ok || rangeRes.status === 206)) {
      try {
        const headText = (await rangeRes.text()).slice(0, 64).trimStart().toLowerCase();
        if (
          headText.startsWith("#extm3u") ||
          headText.startsWith("<mpd") ||
          headText.startsWith("<?xml") ||
          headText.startsWith("<!doctype") ||
          headText.startsWith("<html") ||
          headText.startsWith("{")
        ) {
          return { ok: false, size: 0, mimeType };
        }
      } catch {
        // ignore body peek failure
      }
    } else {
      res.body?.cancel?.().catch(() => {});
    }
    const rangeTotal = parseContentRangeTotal(res.headers.get("content-range"));
    const isPartial = res.status === 206 || Boolean(res.headers.get("content-range"));
    const contentLen = !isPartial ? parseInt(res.headers.get("content-length") || "0", 10) : 0;
    const len = rangeTotal > 0 ? rangeTotal : contentLen;
    return {
      ok: true,
      size: Number.isFinite(len) && len > 0 ? len : 0,
      mimeType,
    };
  } catch {
    return { ok: false, size: 0, mimeType: "" };
  }
}

function parseM3u8Attrs(raw) {
  const attrs = {};
  if (!raw) return attrs;
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && (raw[i] === " " || raw[i] === "," || raw[i] === "\t")) i++;
    if (i >= n) break;
    const eq = raw.indexOf("=", i);
    if (eq === -1) break;
    const key = raw.slice(i, eq).trim().toUpperCase();
    i = eq + 1;
    let val = "";
    if (raw[i] === '"') {
      i++;
      const end = raw.indexOf('"', i);
      if (end === -1) {
        val = raw.slice(i);
        i = n;
      } else {
        val = raw.slice(i, end);
        i = end + 1;
      }
    } else {
      const comma = raw.indexOf(",", i);
      if (comma === -1) {
        val = raw.slice(i).trim();
        i = n;
      } else {
        val = raw.slice(i, comma).trim();
        i = comma + 1;
      }
    }
    if (key) attrs[key] = val;
  }
  return attrs;
}

function parseM3u8ManifestCore(m3u8Url, text) {
  if (!text || !text.includes("#EXTM3U")) return [];
  const items = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim());

  if (text.includes("#EXT-X-STREAM-INF")) {
    // Collect #EXT-X-MEDIA:TYPE=AUDIO groups first so separated audio tracks stay linked to video variants
    const audioGroups = new Map();
    for (const line of lines) {
      if (!line.startsWith("#EXT-X-MEDIA:")) continue;
      const attrs = parseM3u8Attrs(line.slice("#EXT-X-MEDIA:".length));
      if ((attrs.TYPE || "").toUpperCase() !== "AUDIO") continue;
      const groupId = attrs["GROUP-ID"] || "__default__";
      const rawUri = attrs.URI || "";
      let resolvedAudioUrl = "";
      if (rawUri) {
        try {
          const candidate = new URL(rawUri, m3u8Url).toString();
          resolvedAudioUrl = /^https?:\/\//i.test(candidate) ? candidate : "";
        } catch {
          resolvedAudioUrl = "";
        }
      }
      if (!resolvedAudioUrl) continue;
      const existing = audioGroups.get(groupId);
      const isPreferred = (attrs.DEFAULT || "").toUpperCase() === "YES" || (attrs.AUTOSELECT || "").toUpperCase() === "YES";
      if (!existing || (isPreferred && !existing.isPreferred)) {
        audioGroups.set(groupId, {
          url: resolvedAudioUrl,
          name: attrs.NAME || attrs.LANGUAGE || "Audio",
          isPreferred,
        });
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const attrs = parseM3u8Attrs(line.slice("#EXT-X-STREAM-INF:".length));
      let nextUri = "";
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j] && !lines[j].startsWith("#")) {
          nextUri = lines[j];
          break;
        }
      }
      if (!nextUri) continue;
      let resolvedUrl = nextUri;
      try {
        resolvedUrl = new URL(nextUri, m3u8Url).toString();
      } catch {
        continue;
      }
      if (!/^https?:\/\//i.test(resolvedUrl)) continue;

      const resMatch = (attrs.RESOLUTION || "").match(/(\d+)x(\d+)/i);
      const width = resMatch ? parseInt(resMatch[1], 10) : 0;
      const height = resMatch ? parseInt(resMatch[2], 10) : 0;
      const bwBps = parseInt(attrs["AVERAGE-BANDWIDTH"] || attrs.BANDWIDTH || "0", 10) || 0;
      const kbps = bwBps > 0 ? Math.round(bwBps / 1000) : 0;
      const audioGroupId = attrs.AUDIO || "";
      const matchedAudio = audioGroupId ? audioGroups.get(audioGroupId) : null;

      let label = "HLS Stream";
      if (height > 0 && kbps > 0) {
        label = `${height}p HLS · ${kbps} Kbps (${width}x${height})`;
      } else if (width > 0 && height > 0) {
        label = `${height}p HLS · ${width}x${height}`;
      } else if (attrs.NAME) {
        label = kbps > 0 ? `${attrs.NAME} HLS · ${kbps} Kbps` : `${attrs.NAME} HLS`;
      } else if (kbps > 0) {
        label = `HLS · ${kbps} Kbps`;
      }

    items.push({
      url: resolvedUrl,
      hlsAudioUrl: matchedAudio ? matchedAudio.url : undefined,
      masterUrl: m3u8Url,
      mimeType: "application/x-mpegURL",
      format: "MP4",
      fileSize: 0,
      bitrateBps: bwBps,
      durationSec: 0,
      isAudioOnly: false,
      hasAudio: true,
      isHls: true,
      height,
      label,
    });
  }
  items.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrateBps || 0) - (a.bitrateBps || 0));

  // Also surface standalone audio track option if master defines separated audio URI
  const seenAudio = new Set();
  for (const audioEntry of audioGroups.values()) {
    if (seenAudio.has(audioEntry.url)) continue;
    seenAudio.add(audioEntry.url);
    items.push({
      url: audioEntry.url,
      masterUrl: m3u8Url,
      mimeType: "audio/mp4",
      format: "M4A",
      fileSize: 0,
      bitrateBps: 0,
      durationSec: 0,
      isAudioOnly: true,
      hasAudio: true,
      isHls: true,
      height: 0,
      label: `Audio · M4A`,
    });
  }

  return items;
  }

  // Media playlist: sum segment durations and optional byte-range sizes
  const totalSec = sumM3u8DurationSecs(text);
  const segCount = (text.match(/#EXTINF:\s*[\d.]+/gi) || []).length;
  let byteRangeTotal = 0;
  for (const bm of text.matchAll(/#EXT-X-BYTERANGE:\s*(\d+)/gi)) {
    byteRangeTotal += parseInt(bm[1], 10) || 0;
  }
  const durSec = Math.round(totalSec || 0);
  const durText = formatDurationClock(durSec);
  const sizeText = formatMb(byteRangeTotal);
  const resInUrl = m3u8Url.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360|240)p?(?:[^0-9]|$)/i);
  const height = resInUrl ? parseInt(resInUrl[1], 10) : 0;
  const qualPrefix = height >= 240 ? `${height}p` : "HLS";
  const labelParts = [qualPrefix, "MP4"];
  if (sizeText) labelParts.push(`~${sizeText}`);
  if (durText) labelParts.push(durText);
  else if (segCount > 0) labelParts.push(`${segCount} segments`);
  const label = labelParts.join(" · ");

  return [
    {
      url: m3u8Url,
      mimeType: "application/x-mpegURL",
      format: "MP4",
      fileSize: byteRangeTotal,
      sizeApprox: byteRangeTotal > 0,
      durationSec: durSec,
      segCount,
      bitrateBps: 0,
      isAudioOnly: false,
      hasAudio: true,
      isHls: true,
      height,
      label,
    },
  ];
}

function sumM3u8DurationSecs(text) {
  let totalSec = 0;
  for (const m of String(text || "").matchAll(/#EXTINF:\s*([\d.]+)/gi)) {
    totalSec += parseFloat(m[1]) || 0;
  }
  return totalSec;
}

function parseIso8601Duration(str) {
  if (!str) return 0;
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(
    str.trim()
  );
  if (!m) return 0;
  const days = parseFloat(m[1] || "0") || 0;
  const hrs = parseFloat(m[2] || "0") || 0;
  const mins = parseFloat(m[3] || "0") || 0;
  const secs = parseFloat(m[4] || "0") || 0;
  return days * 86400 + hrs * 3600 + mins * 60 + secs;
}

function parseMpdManifestCore(mpdUrl, text) {
  if (!text || !/<MPD[\s>]/i.test(text)) return [];
  const items = [];
  const seen = new Set();

  const mpdTagMatch = text.match(/<MPD\b([^>]*)>/i);
  const mpdAttrs = mpdTagMatch ? mpdTagMatch[1] : "";
  const durAttr = (mpdAttrs.match(/mediaPresentationDuration=["']([^"']+)["']/i) || [])[1] || "";
  const durationSec = Math.round(parseIso8601Duration(durAttr) || 0);

  const pushRep = (attrs, body, parentMime, parentContentType, parentBaseUrl) => {
    const bw = parseInt((attrs.match(/bandwidth=["'](\d+)["']/i) || [])[1] || "0", 10);
    const height = parseInt((attrs.match(/height=["'](\d+)["']/i) || [])[1] || "0", 10);
    const repId = (attrs.match(/\bid=["']([^"']+)["']/i) || [])[1] || "";
    const repMime = ((attrs.match(/mimeType=["']([^"']+)["']/i) || [])[1] || "").toLowerCase();
    const mime = repMime || parentMime || "";
    const contentType = (
      (attrs.match(/contentType=["']([^"']+)["']/i) || [])[1] ||
      parentContentType ||
      ""
    ).toLowerCase();
    const baseMatch = body.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
    const rawBase = (baseMatch && baseMatch[1] ? baseMatch[1].trim() : "") || parentBaseUrl || "";

    let targetUrl = mpdUrl;
    let isDirectMp4 = false;
    if (rawBase) {
      try {
        const candidate = new URL(rawBase, mpdUrl).toString();
        if (!/^https?:\/\//i.test(candidate)) return;
        targetUrl = candidate;
        isDirectMp4 = /\.mp4(\?|$)/i.test(targetUrl) || mime.includes("mp4");
      } catch {
        targetUrl = mpdUrl;
      }
    }

    const isText = mime.startsWith("text/") || contentType === "text";
    if (isText) return;
    const isAudio = mime.startsWith("audio/") || contentType === "audio";
    const kbps = bw > 0 ? Math.round(bw / 1000) : 0;
    const dedupe = `${targetUrl}|${repId}|${height}|${kbps}|${isAudio ? "a" : "v"}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);

    const estSize = durationSec > 0 && bw > 0 ? Math.round((bw / 8) * durationSec) : 0;
    const ext = isAudio ? "M4A" : mime.includes("webm") ? "WebM" : "MP4";
    const item = {
      url: targetUrl,
      formatId: targetUrl === mpdUrl && repId ? repId : undefined,
      mimeType: mime || (isAudio ? "audio/mp4" : "video/mp4"),
      format: ext,
      fileSize: estSize,
      sizeApprox: estSize > 0,
      durationSec,
      bitrateBps: bw,
      isAudioOnly: isAudio,
      isHls: !isDirectMp4 || targetUrl === mpdUrl,
      height,
      label: "",
    };
    item.label = formatUnifiedStreamLabel(item, durationSec);
    items.push(item);
  };

  // Parse <AdaptationSet> blocks first so parent mimeType/contentType/BaseURL are inherited
  const asRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let asMatch;
  let foundAdaptationSet = false;
  while ((asMatch = asRegex.exec(text)) !== null) {
    foundAdaptationSet = true;
    const asAttrs = asMatch[1] || "";
    const asBody = asMatch[2] || "";
    const parentMime = ((asAttrs.match(/mimeType=["']([^"']+)["']/i) || [])[1] || "").toLowerCase();
    const parentContentType = (
      (asAttrs.match(/contentType=["']([^"']+)["']/i) || [])[1] || ""
    ).toLowerCase();
    // Only use AdaptationSet-level BaseURL if it appears before any <Representation>
    const beforeRep = asBody.split(/<Representation\b/i)[0] || "";
    const asBaseMatch = beforeRep.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
    const parentBaseUrl = asBaseMatch && asBaseMatch[1] ? asBaseMatch[1].trim() : "";

    const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let repMatch;
    while ((repMatch = repRegex.exec(asBody)) !== null) {
      pushRep(repMatch[1] || "", repMatch[2] || "", parentMime, parentContentType, parentBaseUrl);
    }
  }

  if (!foundAdaptationSet) {
    const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let match;
    while ((match = repRegex.exec(text)) !== null) {
      pushRep(match[1] || "", match[2] || "", "", "", "");
    }
  }

  if (items.length === 0) {
    items.push({
      url: mpdUrl,
      mimeType: "application/dash+xml",
      format: "MP4",
      fileSize: 0,
      bitrateBps: 0,
      isAudioOnly: false,
      isHls: true,
      height: 0,
      label: "DASH Stream",
    });
  }

  items.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrateBps || 0) - (a.bitrateBps || 0));
  return items;
}

// ---- Generic-site stream pipeline: DRM bailout, track pairing, subtitles ------------------------
// Manifests that carry a real DRM scheme can never be downloaded: they are dropped at once
// (and never listed) so nothing waits for them.
const drmManifestUrls = new Set();
const MAX_DRM_MANIFEST_CACHE = 256;

function recordDrmManifest(url) {
  if (!url) return;
  if (drmManifestUrls.has(url)) {
    drmManifestUrls.delete(url);
  }
  drmManifestUrls.add(url);
  while (drmManifestUrls.size > MAX_DRM_MANIFEST_CACHE) {
    const oldest = drmManifestUrls.values().next().value;
    drmManifestUrls.delete(oldest);
  }
}

function manifestHasDrm(text) {
  if (!text) return false;
  // HLS: any #EXT-X-KEY / #EXT-X-SESSION-KEY with a KEYFORMAT other than "identity"
  // (Widevine, PlayReady, FairPlay...). Plain AES-128 has no KEYFORMAT and stays allowed.
  for (const line of String(text).split(/\r?\n/)) {
    if (!/^#EXT-X-(?:SESSION-)?KEY:/i.test(line)) continue;
    const fmt = /KEYFORMAT="?([^",]+)/i.exec(line);
    if (fmt && !/^identity$/i.test(fmt[1].trim())) return true;
  }
  // DASH: any ContentProtection element (cenc / Widevine / PlayReady / ClearKey)
  if (/<ContentProtection\b/i.test(text)) return true;
  return false;
}

function collectHlsSubtitleUrls(m3u8Url, text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const attrs = parseM3u8Attrs(line.slice("#EXT-X-MEDIA:".length));
    if ((attrs.TYPE || "").toUpperCase() !== "SUBTITLES" || !attrs.URI) continue;
    try {
      const u = new URL(attrs.URI, m3u8Url).toString();
      if (/^https?:\/\//i.test(u) && !out.includes(u)) out.push(u);
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, 12);
}

function collectDashSubtitleUrls(mpdUrl, text) {
  const out = [];
  const re = /<AdaptationSet\b[^>]*(?:contentType=["']text["']|mimeType=["']text\/[^"']*["'])[^>]*>([\s\S]*?)<\/AdaptationSet>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const base = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(m[1]);
    if (!base) continue;
    try {
      const u = new URL(base[1].trim(), mpdUrl).toString();
      if (/^https?:\/\//i.test(u) && /\.(?:vtt|srt|ttml|xml)(?:[?#]|$)/i.test(u) && !out.includes(u)) out.push(u);
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, 12);
}

function parseM3u8Manifest(m3u8Url, text) {
  if (manifestHasDrm(text)) {
    recordDrmManifest(m3u8Url);
    return [];
  }
  const items = parseM3u8ManifestCore(m3u8Url, text);
  const subtitleUrls = collectHlsSubtitleUrls(m3u8Url, text);
  for (const it of items) {
    it.streamType = "hls";
    if (it.height) it.quality = `${it.height}p`;
    if (subtitleUrls.length > 0 && !it.isAudioOnly) it.subtitleUrls = subtitleUrls;
  }
  return items;
}

function parseMpdManifest(mpdUrl, text) {
  if (manifestHasDrm(text)) {
    recordDrmManifest(mpdUrl);
    return [];
  }
  // subtitle representations are side files, never a "video" option
  const items = parseMpdManifestCore(mpdUrl, text).filter(
    (i) => !/\.(?:vtt|srt|ttml)(?:[?#]|$)/i.test(i.url || "") && !/^text\//i.test(i.mimeType || "")
  );
  // pair every video representation with the best separate audio track, so nothing is silent
  const bestAudio = items
    .filter((i) => i.isAudioOnly && i.url !== mpdUrl)
    .sort((a, b) => (b.bitrateBps || 0) - (a.bitrateBps || 0))[0];
  const subtitleUrls = collectDashSubtitleUrls(mpdUrl, text);
  for (const it of items) {
    it.streamType = "dash";
    if (it.height) it.quality = `${it.height}p`;
    if (it.isAudioOnly) continue;
    if (bestAudio && it.url !== mpdUrl && !it.hlsAudioUrl) {
      it.hlsAudioUrl = bestAudio.url;
      it.isHls = true; // routes the pair to the desktop mux pipeline
    }
    if (subtitleUrls.length > 0) it.subtitleUrls = subtitleUrls;
  }
  return items;
}

function extractUsefulRequestHeaders(headersArray) {
  const out = {};
  if (!Array.isArray(headersArray)) return out;
  for (const h of headersArray) {
    const name = String(h?.name || "").trim();
    const val = String(h?.value || "");
    if (!name || !val) continue;
    const low = name.toLowerCase();
    if (
      low === "referer" ||
      low === "origin" ||
      low === "user-agent" ||
      low === "authorization" ||
      low === "cookie" ||
      low === "accept-language" ||
      low.startsWith("x-")
    ) {
      out[name] = val;
    }
  }
  return out;
}

function getCapturedRequestMeta(tabId, requestId, url) {
  const byId = requestId ? requestHeadersById.get(requestId) : null;
  const byUrl = tabId >= 0 && url ? requestHeadersByUrl.get(`${tabId}|${url}`) : null;
  const merged = { ...(byUrl || {}), ...(byId || {}) };
  let referer = "";
  for (const [k, v] of Object.entries(merged)) {
    if (k.toLowerCase() === "referer") {
      referer = v;
      break;
    }
  }
  return { headers: Object.keys(merged).length > 0 ? merged : null, referer };
}

function rememberRequestHeaders(details) {
  if (details.tabId < 0 || !details.url || NON_MEDIA_REQUEST_TYPES.has(details.type)) return;
  const pageHint = tabUrlMap.get(details.tabId) || details.initiator || details.documentUrl || "";
  if (isBlockedAdultSync(details.url, pageHint)) return;
  const dmMetaMatch = /dailymotion\.com\/player\/metadata\/video\/([a-zA-Z0-9]+)/i.exec(details.url);
  if (dmMetaMatch) {
    tabDailymotionMetaMap.set(details.tabId, { id: dmMetaMatch[1], ts: Date.now() });
  }
  const extracted = extractUsefulRequestHeaders(details.requestHeaders);
  if (Object.keys(extracted).length === 0) return;
  if (details.requestId) {
    requestHeadersById.set(details.requestId, extracted);
    if (requestHeadersById.size > 800) {
      const first = requestHeadersById.keys().next().value;
      requestHeadersById.delete(first);
    }
  }
  const urlKey = `${details.tabId}|${details.url}`;
  requestHeadersByUrl.set(urlKey, extracted);
  if (requestHeadersByUrl.size > 800) {
    const first = requestHeadersByUrl.keys().next().value;
    requestHeadersByUrl.delete(first);
  }
}

try {
  chrome.webRequest.onSendHeaders.addListener(
    rememberRequestHeaders,
    { urls: ["<all_urls>"] },
    ["requestHeaders", "extraHeaders"]
  );
} catch {
  chrome.webRequest.onSendHeaders.addListener(
    rememberRequestHeaders,
    { urls: ["<all_urls>"] },
    ["requestHeaders"]
  );
}

function storeTabMediaItem(tabId, key, entry) {
  if (tabId < 0 || !entry?.url) return;
  if (!tabMediaMap.has(tabId)) {
    tabMediaMap.set(tabId, new Map());
  }
  const perTab = tabMediaMap.get(tabId);
  const existing = perTab.get(key);
  const existingHasRichQual = Boolean(existing && ((existing.height || 0) > 0 || (existing.bitrateBps || 0) > 0));
  const entryHasRichQual = Boolean((entry.height || 0) > 0 || (entry.bitrateBps || 0) > 0);
  const entrySize =
    entry.isHls && !entry.bitrateBps && (entry.fileSize || 0) > 0 && entry.fileSize < MIN_REAL_MEDIA_BYTES
      ? 0
      : entry.fileSize || 0;
  const existingSize =
    existing?.isHls && !existing?.bitrateBps && (existing.fileSize || 0) > 0 && existing.fileSize < MIN_REAL_MEDIA_BYTES
      ? 0
      : existing?.fileSize || 0;
  const cleanHeaders = stripRangeHeaders(entry.headers || existing?.headers);
  perTab.set(key, {
    ...(existing || {}),
    ...entry,
    height: entry.height || existing?.height || 0,
    bitrateBps: entry.bitrateBps || existing?.bitrateBps || 0,
    durationSec: Math.max(entry.durationSec || 0, existing?.durationSec || 0),
    isAudioOnly: Boolean(entry.isAudioOnly || existing?.isAudioOnly),
    streamType: entry.streamType || existing?.streamType,
    label:
      existingHasRichQual && !entryHasRichQual
        ? existing.label
        : entry.label || existing?.label,
    hlsAudioUrl: entry.hlsAudioUrl || existing?.hlsAudioUrl,
    masterUrl: entry.masterUrl || existing?.masterUrl,
    headers: cleanHeaders,
    referer: entry.referer || existing?.referer,
    fileSize: Math.max(entrySize, existingSize),
    capturedAt: Date.now(),
  });
  while (perTab.size > 100) {
    const oldest = perTab.keys().next().value;
    perTab.delete(oldest);
  }
}

async function expandManifestUrl(manifestUrl, kindHint, capturedHeaders, refererUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const safeFetchHeaders = {};
    if (capturedHeaders && typeof capturedHeaders === "object") {
      for (const [k, v] of Object.entries(capturedHeaders)) {
        const low = k.toLowerCase();
        if (low === "authorization" || low.startsWith("x-")) {
          safeFetchHeaders[k] = v;
        }
      }
    }
    const fetchOpts = {
      method: "GET",
      credentials: "include",
      headers: Object.keys(safeFetchHeaders).length > 0 ? safeFetchHeaders : undefined,
      signal: controller.signal,
    };
    const res = await fetch(manifestUrl, fetchOpts);
    clearTimeout(timer);
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      return [];
    }
    const len = parseInt(res.headers.get("content-length") || "0", 10);
    if (Number.isFinite(len) && len > 4 * 1024 * 1024) {
      res.body?.cancel?.().catch(() => {});
      return [];
    }
    const text = (await res.text()).slice(0, 4 * 1024 * 1024);
    if (text.includes("#EXTM3U") || kindHint === "m3u8") {
      const parsed = parseM3u8Manifest(manifestUrl, text);
      // Estimate variant file sizes by probing one media playlist's #EXTINF duration
      if (text.includes("#EXT-X-STREAM-INF") && parsed.length > 0) {
        const probeVariant = parsed.find((v) => !v.isAudioOnly && v.url && v.url !== manifestUrl);
        if (probeVariant) {
          try {
            const subCtl = new AbortController();
            const subTimer = setTimeout(() => subCtl.abort(), 2500);
            const subRes = await fetch(probeVariant.url, {
              method: "GET",
              credentials: "include",
              headers: Object.keys(safeFetchHeaders).length > 0 ? safeFetchHeaders : undefined,
              signal: subCtl.signal,
            });
            clearTimeout(subTimer);
            if (subRes.ok) {
              const subText = await subRes.text();
              const durSec = Math.round(sumM3u8DurationSecs(subText) || 0);
              if (durSec > 0) {
                for (const v of parsed) {
                  v.durationSec = durSec;
                  if (!v.fileSize && v.bitrateBps > 0) {
                    v.fileSize = Math.round((v.bitrateBps / 8) * durSec);
                    v.sizeApprox = true;
                  }
                  v.label = formatUnifiedStreamLabel(v, durSec);
                }
              }
            }
          } catch {
            /* ignore duration probe failure */
          }
        }
      }
      return parsed;
    }
    if (/<MPD[\s>]/i.test(text) || kindHint === "mpd") {
      return parseMpdManifest(manifestUrl, text);
    }
    return [];
  } catch {
    return [];
  }
}

const expandedManifestCache = new Set();
const expandingManifests = new Set();

function recordTabManifestUrl(tabId, manifestUrl) {
  if (tabId === undefined || tabId < 0 || !manifestUrl) return;
  let set = tabManifestUrls.get(tabId);
  if (!set) {
    set = new Set();
    tabManifestUrls.set(tabId, set);
  }
  set.add(manifestUrl);
  while (set.size > 120) {
    const oldest = set.values().next().value;
    set.delete(oldest);
  }
}

function clearTabProbeState(tabId, { clearMedia = false, clearManifests = false } = {}) {
  if (tabId === undefined || tabId < 0) return;
  const prefix = `${tabId}|`;
  for (const k of tabProbeCache.keys()) {
    if (k.startsWith(prefix)) tabProbeCache.delete(k);
  }
  if (clearMedia) {
    tabMediaMap.delete(tabId);
    tabDailymotionMetaMap.delete(tabId);
  }
  if (clearManifests) {
    const mSet = tabManifestUrls.get(tabId);
    if (mSet) {
      for (const u of mSet) {
        expandedManifestCache.delete(u);
      }
      mSet.clear();
    }
  }
}

// Passively sniff media URLs per tab via webRequest with real Content-Range, clen & manifest auto-expansion
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const disposition = details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === "content-disposition"
    )?.value || "";
    const responseFilename = parseDispositionFilename(disposition);
    if (responseFilename && details.url) {
      const responseMime = details.responseHeaders?.find(
        (header) => header.name.toLowerCase() === "content-type"
      )?.value?.split(";")[0]?.trim()?.toLowerCase() || "";
      downloadResponseMetaByUrl.set(details.url, {
        filename: responseFilename,
        mimeType: responseMime,
        capturedAt: Date.now(),
      });
      if (downloadResponseMetaByUrl.size > 500) {
        const firstUrl = downloadResponseMetaByUrl.keys().next().value;
        downloadResponseMetaByUrl.delete(firstUrl);
      }
    }
    if (details.tabId < 0) return;
    // Reference-downloader rules: successful responses only, never images/fonts/scripts
    if (details.statusCode !== 200 && details.statusCode !== 206) return;
    if (NON_MEDIA_REQUEST_TYPES.has(details.type)) return;

    const urlLow = details.url.toLowerCase();
    // Skip individual HLS/DASH media chunks (.ts / .m4s / seg_1) when playlists exist
    if (SEGMENT_CHUNK_REGEX.test(details.url) && !urlLow.includes(".m3u8") && !urlLow.includes(".mpd")) {
      return;
    }

    const reqMeta = getCapturedRequestMeta(details.tabId, details.requestId, details.url);
    const frameReferer =
      reqMeta.referer || details.initiator || details.documentUrl || tabUrlMap.get(details.tabId) || "";
    const activeTabUrl = tabUrlMap.get(details.tabId) || "";
    const isGoogleVideo = details.url.includes("googlevideo.com/videoplayback");
    const isYoutubeTab =
      /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(
        (() => {
          try {
            return new URL(activeTabUrl || frameReferer).hostname;
          } catch {
            return "";
          }
        })()
      );
    // Completely bypass generic DOM/network sniffing on YouTube & googlevideo chunks
    if (isGoogleVideo || isYoutubeTab) {
      return;
    }

    const contentTypeHeader = details.responseHeaders?.find(
      (h) => h.name.toLowerCase() === "content-type"
    );
    const contentLengthHeader = details.responseHeaders?.find(
      (h) => h.name.toLowerCase() === "content-length"
    );
    const contentRangeHeader = details.responseHeaders?.find(
      (h) => h.name.toLowerCase() === "content-range"
    );

    const mime = contentTypeHeader?.value?.split(";")[0]?.trim()?.toLowerCase() || "";
    const serverHeader = details.responseHeaders?.find((h) => h.name.toLowerCase() === "server");
    const dispositionHeader = details.responseHeaders?.find(
      (h) => h.name.toLowerCase() === "content-disposition"
    );
    if (/DCLK-AdSvr/i.test(serverHeader?.value || "")) return; // DoubleClick ad server
    const rangeTotal = parseContentRangeTotal(contentRangeHeader?.value);
    const isPartialResponse = details.statusCode === 206 || Boolean(contentRangeHeader?.value);
    const headerSize = rangeTotal > 0
      ? rangeTotal
      : !isPartialResponse && contentLengthHeader
      ? parseInt(contentLengthHeader.value || "0", 10)
      : 0;

    const isHls = urlLow.includes(".m3u8") || mime.includes("mpegurl");
    const isMpd = urlLow.includes(".mpd") || mime.includes("dash+xml");
    const isMediaUrl =
      MEDIA_EXT_REGEX.test(details.url) ||
      MEDIA_MIME_REGEX.test(mime) ||
      isHls ||
      isMpd;

    if (!isMediaUrl) return;

    // Generic sites only: MPEG-TS / CMAF segments and ignored names
    if (!isHls && !isMpd) {
      if (
        mime === "video/mp2t" ||
        mime === "video/vnd.dlna.mpeg-tts" ||
        mime === "application/mp2t" ||
        mime === "video/f4f" ||
        mime === "video/iso.segment" ||
        mime === "audio/iso.segment" ||
        mime === "text/vtt" ||
        mime === "application/ttml+xml"
      ) {
        return;
      }
      if (mime === "application/octet-stream" && !MEDIA_EXT_REGEX.test(details.url)) return;
      const nameLow = mediaFileNameFromUrl(details.url).toLowerCase();
      if (IGNORED_MEDIA_NAME_REGEX.test(nameLow)) return;
      if (JUNK_MEDIA_URL_REGEX.test(details.url)) return;
    }

    if (isBlockedAdultSync(details.url, frameReferer) || isBlockedAdultSync(activeTabUrl, details.initiator || "")) {
      tabMediaMap.delete(details.tabId);
      return;
    }

    // Strip byte-range query parameters (range, bytestart, byteend, sq, rn, rbuf) so URL fetches the full video
    const strippedResult = stripByteRangeQueryParams(details.url);
    const fullUrl = strippedResult.url;
    // Never use manifest text length or un-ranged slice Content-Length as the full video byte size
    let size =
      isHls || isMpd
        ? 0
        : strippedResult.stripped && rangeTotal <= 0
        ? 0
        : Number.isFinite(headerSize) && headerSize > 0
        ? headerSize
        : 0;
    let label = "";
    let format = "MP4";
    let isAudioOnly = false;
    let height = 0;
    const dedupeUrl = canonicalMediaDedupeUrl(fullUrl) || fullUrl;

    const dispositionName = fileNameFromContentDisposition(dispositionHeader?.value || "");

    format = isHls || isMpd
      ? "MP4"
      : urlLow.includes(".webm") || mime.includes("webm")
      ? "WebM"
      : mime.startsWith("audio/") || /\.(m4a|mp3|aac|ogg)(\?|$)/i.test(details.url)
      ? "M4A"
      : "MP4";
    isAudioOnly = format === "M4A";
    label = formatUnifiedStreamLabel({
      height,
      format,
      fileSize: size,
      isAudioOnly,
      isHls: isHls || isMpd,
      streamType: isMpd ? "dash" : isHls ? "hls" : "progressive",
    });

    const storeKey = isHls || isMpd ? `manifest:${dedupeUrl}` : dedupeUrl;
    storeTabMediaItem(details.tabId, storeKey, {
      url: fullUrl,
      mimeType: mime || (isAudioOnly ? "audio/mp4" : "video/mp4"),
      format,
      fileSize: size,
      bitrateBps: 0,
      height,
      isAudioOnly,
      isHls: isHls || isMpd,
      referer: frameReferer,
      headers: stripRangeHeaders(reqMeta.headers),
      tabUrl: activeTabUrl,
      fileName: dispositionName || undefined,
      label,
    });

    // Proactively expand master .m3u8 / .mpd in background so all qualities are ready instantly
    if (
      (isHls || isMpd) &&
      !expandedManifestCache.has(fullUrl) &&
      !expandedManifestCache.has(dedupeUrl) &&
      !expandingManifests.has(fullUrl)
    ) {
      expandingManifests.add(fullUrl);
      recordTabManifestUrl(details.tabId, fullUrl);
      expandManifestUrl(fullUrl, isMpd ? "mpd" : "m3u8", reqMeta.headers, frameReferer)
        .then((variants) => {
          if (variants.length > 0 || drmManifestUrls.has(fullUrl)) {
            expandedManifestCache.add(fullUrl);
            expandedManifestCache.add(dedupeUrl);
            if (expandedManifestCache.size > 300) {
              const first = expandedManifestCache.values().next().value;
              expandedManifestCache.delete(first);
            }
          }
          for (const v of variants) {
            const vCanon = canonicalMediaDedupeUrl(v.url) || v.url;
            if (v.masterUrl) {
              expandedManifestCache.add(v.url);
              expandedManifestCache.add(vCanon);
            }
            storeTabMediaItem(details.tabId, `manifest:${vCanon}`, {
              ...v,
              referer: frameReferer,
              headers: stripRangeHeaders(reqMeta.headers),
              tabUrl: activeTabUrl,
            });
          }
        })
        .finally(() => {
          expandingManifests.delete(fullUrl);
        });
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const prev = tabUrlMap.get(tabId);
    tabUrlMap.set(tabId, changeInfo.url);
    if (prev && !sameOriginAndPath(prev, changeInfo.url)) {
      clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
      tabTopMetaMap.delete(tabId);
    }
  }
  const openedUrl = changeInfo.url || (changeInfo.status === "complete" ? tab?.url : "");
  if (openedUrl && isBlockedAdultSync(openedUrl)) {
    clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
    return;
  }
  if (openedUrl && VIDEO_SITE_REGEX.test(openedUrl)) {
    prefetchVideoInfo(openedUrl);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
  tabUrlMap.delete(tabId);
  tabTopMetaMap.delete(tabId);
  tabDailymotionMetaMap.delete(tabId);
  tabManifestUrls.delete(tabId);
  const prefix = `${tabId}|`;
  for (const k of requestHeadersByUrl.keys()) {
    if (k.startsWith(prefix)) requestHeadersByUrl.delete(k);
  }
});

chrome.tabs.onActivated?.addListener(() => {
  refreshDesktopPrefsIfStale(1500);
});

chrome.runtime.onInstalled.addListener(() => {
  void FluxGetBridge.discover({ force: true }).then(() => {
    refreshDesktopPrefsIfStale(0);
  });
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: "fluxget-download-link",
        title: "Download with FluxGet",
        contexts: ["link", "video", "audio", "image"],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "fluxget-download-link") return;
  const targetUrl = info.linkUrl || info.srcUrl;
  if (!targetUrl) return;
  if (await isBlockedAdultTarget(targetUrl, tab?.url || "")) return;
  const isMagnet = /^magnet:\?/i.test(targetUrl);
  const isTorrent = isMagnet || /\.torrent(\?|$)/i.test(targetUrl);
  const cookies = isMagnet ? "" : await getCookieHeaderForUrl(targetUrl, tab?.url || "");
  await sendToDesktopApp({
    url: targetUrl,
    referer: tab?.url || "",
    cookies,
    filename: isMagnet ? "" : extractBestFilename(targetUrl, ""),
    isTorrent,
    source: "context-menu",
  });
});

function safeRespond(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch {
    // channel already closed
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
    safeRespond(sendResponse, { ok: false });
    return false;
  }

  if (msg.type === "BYPASS_STATE") {
    bypassActive = Boolean(msg.active);
    safeRespond(sendResponse, { ok: true });
    return false;
  }

  if (msg.type === "GET_EXTENSION_PREFS") {
    getConfig()
      .then((cfg) =>
        safeRespond(sendResponse, {
          ok: true,
          autoCaptureTorrentLinks: cfg.autoCaptureTorrentLinks !== false,
          videoButtonStyle: cfg.videoButtonStyle || "watermark",
          watermarkCorner: cfg.watermarkCorner || "left",
          videoTabTheme: cfg.videoTabTheme || "auto",
          videoOverlayShape: cfg.videoOverlayShape || "circle",
          desktopTheme: cfg.desktopTheme || "dark",
        })
      )
      .catch(() =>
        safeRespond(sendResponse, {
          ok: false,
          autoCaptureTorrentLinks: true,
          videoButtonStyle: "watermark",
          watermarkCorner: "left",
          videoTabTheme: "auto",
          videoOverlayShape: "circle",
          desktopTheme: "dark",
        })
      );
    return true;
  }

  if (msg.type === "CHECK_ADULT_BLOCK") {
    isBlockedAdultTarget(msg.url || "", msg.referer || sender.tab?.url || "")
      .then((blocked) => safeRespond(sendResponse, { blocked }))
      .catch(() => safeRespond(sendResponse, { blocked: false }));
    return true;
  }

  if (msg.type === "TOP_PAGE_META") {
    const tabId = sender.tab?.id;
    if (tabId !== undefined && (sender.frameId === 0 || msg.isTop)) {
      tabTopMetaMap.set(tabId, {
        title: String(msg.title || "").trim(),
        ogTitle: String(msg.ogTitle || "").trim(),
        h1: String(msg.h1 || "").trim(),
        url: String(msg.url || "").trim(),
      });
    }
    safeRespond(sendResponse, { ok: true });
    return false;
  }

  if (msg.type === "RESET_TAB_MEDIA") {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      const prev = tabUrlMap.get(tabId);
      const forceClear = Boolean(msg.forceClear);
      if (forceClear || (msg.pageUrl && (!prev || !sameOriginAndPath(prev, msg.pageUrl)))) {
        clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
      } else {
        clearTabProbeState(tabId, { clearMedia: false, clearManifests: false });
      }
      if (msg.pageUrl) tabUrlMap.set(tabId, msg.pageUrl);
    }
    safeRespond(sendResponse, { ok: true });
    return false;
  }

  if (msg.type === "MANIFEST_CAPTURED") {
    const tabId = sender.tab?.id;
    const pageRef = msg.pageUrl || sender.tab?.url || "";
    if (isBlockedAdultSync(msg.url, pageRef)) {
      if (tabId !== undefined) clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
      safeRespond(sendResponse, { ok: false, blocked: true });
      return false;
    }
    if (tabId !== undefined && msg.url && msg.body) {
      const reqMeta = getCapturedRequestMeta(tabId, "", msg.url);
      recordTabManifestUrl(tabId, msg.url);
      const parsed =
        msg.kind === "mpd"
          ? parseMpdManifest(msg.url, msg.body)
          : parseM3u8Manifest(msg.url, msg.body);
      if (parsed.length > 0) {
        expandedManifestCache.add(msg.url);
        expandedManifestCache.add(canonicalMediaDedupeUrl(msg.url) || msg.url);
      }
      for (const item of parsed) {
        if (isBlockedAdultSync(item.url, pageRef)) continue;
        const itemCanon = canonicalMediaDedupeUrl(item.url) || item.url;
        if (item.masterUrl) {
          expandedManifestCache.add(item.url);
          expandedManifestCache.add(itemCanon);
        }
        storeTabMediaItem(tabId, `manifest:${itemCanon}`, {
          ...item,
          referer: reqMeta.referer || msg.pageUrl || sender.tab?.url || "",
          headers: stripRangeHeaders(reqMeta.headers),
          tabUrl: sender.tab?.url || msg.pageUrl || "",
          title: msg.title || "",
        });
      }
    }
    safeRespond(sendResponse, { ok: true });
    return false;
  }

  if (msg.type === "GET_VIDEO_FORMATS") {
    (async () => {
      try {
        const tabId = sender.tab?.id;
        const pageUrl = canonicalVideoUrl(msg.pageUrl || sender.tab?.url || "");
        const rawPageUrl = msg.rawPageUrl || sender.tab?.url || pageUrl;
        if (await isBlockedAdultTarget(rawPageUrl || pageUrl, sender.tab?.url || "")) {
          if (tabId !== undefined) clearTabProbeState(tabId, { clearMedia: true, clearManifests: true });
          sendResponse({
            ok: false,
            blocked: true,
            source: "blocked",
            title: "",
            streams: [],
            reason: "Downloads from adult websites are blocked",
          });
          return;
        }
        const directSrc = msg.directSrc || "";
        const sourceUrls = Array.isArray(msg.sourceUrls) ? msg.sourceUrls : [];
        const metaUrls = Array.isArray(msg.metaUrls) ? msg.metaUrls : [];
        const pageStreams = Array.isArray(msg.pageStreams) ? msg.pageStreams : [];
        const activeVideoId = String(msg.activeVideoId || "").trim();
        const videoDuration =
          typeof msg.videoDuration === "number" && Number.isFinite(msg.videoDuration) && msg.videoDuration > 0
            ? Math.round(msg.videoDuration)
            : 0;
        const forceRefresh = Boolean(msg.forceRefresh);
        const captionTitle = sanitizeTitleForFilename(msg.captionTitle || "");
        let pageTitle = resolveBestPageTitle(msg, sender, tabId) || captionTitle || "Video";

        const probeKey = `${tabId ?? -1}|${pageUrl}|${activeVideoId}|${directSrc.slice(0, 140)}`;
        if (forceRefresh) {
          tabProbeCache.delete(probeKey);
        } else {
          const cachedProbe = tabProbeCache.get(probeKey);
          if (cachedProbe) {
            if (cachedProbe.promise) {
              const awaited = await cachedProbe.promise;
              if (awaited) {
                sendResponse(awaited);
                return;
              }
            } else if (
              cachedProbe.data &&
              cachedProbe.data.streams?.length > 0 &&
              Date.now() - cachedProbe.savedAt < 90 * 1000
            ) {
              sendResponse(cachedProbe.data);
              return;
            }
          }
        }

        const resolveFormatsTask = async () => {
          const hostLow = (() => {
            try {
              return new URL(pageUrl || rawPageUrl).hostname.toLowerCase();
            } catch {
              return "";
            }
          })();
          const onYoutube = /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(hostLow);
          const onFacebook = isFacebookUrl(pageUrl) || isFacebookUrl(rawPageUrl);
          const onDailymotion = hostLow.includes("dailymotion.com") || hostLow === "dai.ly";
          const onTikTok = hostLow === "tiktok.com" || hostLow.endsWith(".tiktok.com");
          const onRussianSite = /(?:^|\.)(?:ok\.ru|vk\.com|vkvideo\.ru|vk\.ru|rutube\.ru|my\.mail\.ru)$/i.test(hostLow);

          const cookiesTxt = !onYoutube ? await getNetscapeCookiesForUrl(pageUrl || rawPageUrl) : "";

          // 0a. YouTube: ALWAYS resolve strictly via yt-dlp on canonical watch URL; NEVER fall back to generic DOM/googlevideo sniffing
          if (onYoutube) {
            const yt = await fetchYtdlpItems(pageUrl, pageTitle, "");
            if (yt.items.length > 0) {
              const items = yt.items.slice();
              const hasMp3 = items.some((it) => it.isAudioOnly && String(it.format || "").toUpperCase() === "MP3");
              const bestAudio = items.find((it) => it.isAudioOnly);
              if (!hasMp3 && bestAudio) {
                items.push({
                  ...bestAudio,
                  format: "MP3",
                  mimeType: "audio/mpeg",
                  sizeApprox: true,
                });
              }
              const dedupedItems = dedupeStreamsByQuality(items);
              applyUnifiedMetadata(dedupedItems, yt.durationSec || videoDuration);
              return {
                ok: true,
                source: "yt-dlp",
                title: yt.title || pageTitle,
                streams: sortStreams(dedupedItems).slice(0, 14),
              };
            }
            const errStr = yt.error || "Could not extract YouTube streams.";
            const isNotRunning = errStr === "FluxGet not running";
            return {
              ok: !isNotRunning,
              notRunning: isNotRunning,
              source: "yt-dlp",
              title: pageTitle,
              streams: [],
              reason: isNotRunning
                ? "FluxGet not running"
                : `Could not extract YouTube video (${errStr}).`,
            };
          }

          // 0b. Facebook: fiber + embed/watch/reel HTML + fallback to cookie-authenticated yt-dlp
          let ytdlpError = "";
          if (onFacebook) {
            const fbRes = await resolveFacebookStreams(
              pageUrl,
              msg.pageTitle || "",
              captionTitle,
              activeVideoId,
              pageStreams
            );
            if (fbRes.items.length > 0) {
              const dedupedFb = dedupeStreamsByQuality(fbRes.items);
              applyUnifiedMetadata(dedupedFb, videoDuration);
              return {
                ok: true,
                source: "facebook",
                title: fbRes.title,
                streams: sortStreams(dedupedFb),
              };
            }
          }

          // 0c. Dailymotion: metadata API + yt-dlp authoritative title/duration resolution (never bare player shell URL)
          let dmSkipGenericYtdlp = false;
          if (onDailymotion) {
            const topMetaUrl = tabId !== undefined ? tabTopMetaMap.get(tabId)?.url || "" : "";
            const dmMetaRec = tabId !== undefined ? tabDailymotionMetaMap.get(tabId) : null;
            let dmId =
              dailymotionVideoId(pageUrl) ||
              dailymotionVideoId(rawPageUrl) ||
              dailymotionVideoId(sender?.tab?.url || "") ||
              dailymotionVideoId(topMetaUrl) ||
              (dmMetaRec && Date.now() - dmMetaRec.ts < 30 * 60 * 1000 ? dmMetaRec.id : "");
            if (!dmId && activeVideoId && /^[a-zA-Z0-9]{5,16}$/.test(activeVideoId) && !/^xtv3w$/i.test(activeVideoId)) {
              dmId = activeVideoId;
            }
            if (!dmId) {
              for (const cand of [...sourceUrls, ...metaUrls]) {
                const foundId = dailymotionVideoId(cand);
                if (foundId) {
                  dmId = foundId;
                  break;
                }
              }
            }
            if (!dmId && tabId !== undefined) {
              const prefix = `${tabId}|`;
              for (const k of requestHeadersByUrl.keys()) {
                if (!k.startsWith(prefix)) continue;
                const reqUrl = k.slice(prefix.length);
                const foundId = dailymotionVideoId(reqUrl);
                if (foundId) {
                  dmId = foundId;
                  break;
                }
              }
            }

            if (!dmId) {
              dmSkipGenericYtdlp = isBareDailymotionPlayerShellUrl(pageUrl);
            } else {
              const dmCanonical = `https://www.dailymotion.com/video/${dmId}`;
              const safeTitleHint = !isGenericPlayerTitle(pageTitle) ? pageTitle : "";
              const dmRes = await resolveDailymotionStreams(dmCanonical, safeTitleHint);
              let dmTitle = dmRes.title && !isGenericPlayerTitle(dmRes.title) ? dmRes.title : "";
              let dmDuration = dmRes.durationSec || videoDuration;

              if (dmRes.items.length === 0 || !dmTitle) {
                const ytDm = await fetchYtdlpItems(dmCanonical, dmTitle || safeTitleHint, cookiesTxt);
                if (ytDm.title && !isGenericPlayerTitle(ytDm.title)) {
                  dmTitle = ytDm.title;
                }
                if (ytDm.durationSec > 0 && !dmDuration) {
                  dmDuration = ytDm.durationSec;
                }
                if (dmRes.items.length > 0) {
                  const finalTitle = dmTitle || safeTitleHint || "Dailymotion Video";
                  dmRes.items.forEach((it) => {
                    it.title = finalTitle;
                  });
                  const dedupedDm = dedupeStreamsByQuality(dmRes.items);
                  applyUnifiedMetadata(dedupedDm, dmDuration);
                  return {
                    ok: true,
                    source: "dailymotion",
                    title: finalTitle,
                    streams: sortStreams(dedupedDm).slice(0, 12),
                  };
                }
                if (ytDm.items.length > 0) {
                  const finalTitle = dmTitle || safeTitleHint || "Dailymotion Video";
                  ytDm.items.forEach((it) => {
                    it.title = finalTitle;
                  });
                  const dedupedYtDm = dedupeStreamsByQuality(ytDm.items);
                  applyUnifiedMetadata(dedupedYtDm, dmDuration);
                  return {
                    ok: true,
                    source: "yt-dlp",
                    title: finalTitle,
                    streams: sortStreams(dedupedYtDm).slice(0, 12),
                  };
                }
                ytdlpError = ytDm.error;
              } else {
                const finalTitle = dmTitle || safeTitleHint || "Dailymotion Video";
                dmRes.items.forEach((it) => {
                  it.title = finalTitle;
                });
                const dedupedDm = dedupeStreamsByQuality(dmRes.items);
                applyUnifiedMetadata(dedupedDm, dmDuration);
                return {
                  ok: true,
                  source: "dailymotion",
                  title: finalTitle,
                  streams: sortStreams(dedupedDm).slice(0, 12),
                };
              }
            }
          }

          // 0d. TikTok active card streams extracted directly from MAIN world + webRequest size merging
          if (onTikTok) {
            const rawSniffedTk =
              tabId !== undefined && tabMediaMap.has(tabId)
                ? Array.from(tabMediaMap.get(tabId).values()).filter(
                    (entry) => Date.now() - (entry.capturedAt || 0) < 30 * 60 * 1000
                  )
                : [];
            const tkTitle =
              captionTitle ||
              (!isGenericPlayerTitle(pageTitle) ? pageTitle : "") ||
              (activeVideoId ? `TikTok ${activeVideoId}` : "TikTok Video");

            const normalizeTikTokUrlKey = (rawUrl) => {
              try {
                const u = new URL(rawUrl);
                // Strip volatile CDN tokens/timestamps so mirrors map cleanly
                return `${u.pathname}`.replace(/\/+/g, "/");
              } catch {
                return rawUrl;
              }
            };

            const tkSig = (s) => {
              const h = s.height || 0;
              const brBucket = s.bitrateBps > 0 ? Math.round(s.bitrateBps / 100000) : 0;
              const pathPart = normalizeTikTokUrlKey(s.url || "");
              const vidPart = activeVideoId || (pathPart.match(/(\d{15,21})/)?.[1] || "");
              if (vidPart && (h > 0 || brBucket > 0)) {
                return `tk:${vidPart}:${h}p:br${brBucket}:${s.isHls ? "hls" : "mp4"}`;
              }
              return `tkpath:${pathPart}:${h}p:br${brBucket}`;
            };

            const sniffedSizeByUrl = new Map();
            const sniffedSizeByPath = new Map();
            for (const item of rawSniffedTk) {
              if (!item?.url) continue;
              if (item.fileSize > 0) {
                sniffedSizeByUrl.set(item.url, Math.max(sniffedSizeByUrl.get(item.url) || 0, item.fileSize));
                const pk = normalizeTikTokUrlKey(item.url);
                sniffedSizeByPath.set(pk, Math.max(sniffedSizeByPath.get(pk) || 0, item.fileSize));
              }
            }

            const candidates = [];
            for (const s of pageStreams) {
              if (!s?.url) continue;
              const knownSniffedSize =
                sniffedSizeByUrl.get(s.url) || sniffedSizeByPath.get(normalizeTikTokUrlKey(s.url)) || 0;
              candidates.push({
                url: s.url,
                format: "MP4",
                mimeType: "video/mp4",
                fileSize: Math.max(s.fileSize || 0, knownSniffedSize),
                bitrateBps: s.bitrateBps || 0,
                height: s.height || 0,
                durationSec: videoDuration,
                isAudioOnly: false,
                isHls: Boolean(s.isHls),
                referer: rawPageUrl,
                title: tkTitle,
              });
            }
            for (const item of rawSniffedTk) {
              if (!item?.url) continue;
              const matchesActiveDirect = directSrc && item.url === directSrc;
              const matchesActiveId = activeVideoId && item.url.includes(activeVideoId);
              if (!matchesActiveDirect && !matchesActiveId) continue;
              candidates.push({
                ...item,
                durationSec: item.durationSec || videoDuration,
                referer: item.referer || rawPageUrl,
                title: tkTitle,
              });
            }

            // Deduplicate by signature first before probing sizes, then re-merge after size probe
            const preMerged = new Map();
            for (const cand of candidates) {
              const sig = tkSig(cand);
              const existing = preMerged.get(sig);
              if (!existing) {
                preMerged.set(sig, cand);
              } else if ((cand.fileSize || 0) > (existing.fileSize || 0)) {
                preMerged.set(sig, {
                  ...cand,
                  height: cand.height || existing.height,
                  bitrateBps: cand.bitrateBps || existing.bitrateBps,
                });
              }
            }

            const tkItems = [];
            for (const item of preMerged.values()) {
              let sz = item.fileSize || 0;
              if (sz <= 0 && !item.isHls) {
                sz = await probeRemoteSize(item.url);
              }
              if (sz > 0 && sz < 120 * 1024) continue;
              tkItems.push({ ...item, fileSize: sz });
            }

            // Final dedupe ensuring sized entries always win over unsized duplicates
            const finalTk = new Map();
            for (const item of tkItems) {
              const sig = tkSig(item);
              const existing = finalTk.get(sig);
              if (!existing) {
                finalTk.set(sig, item);
              } else {
                const preferNew =
                  (item.fileSize > 0 && !(existing.fileSize > 0)) ||
                  (item.fileSize > existing.fileSize && existing.fileSize > 0);
                if (preferNew) {
                  finalTk.set(sig, item);
                }
              }
            }

            const tkList = Array.from(finalTk.values());
            if (tkList.length > 0) {
              applyUnifiedMetadata(tkList, videoDuration);
              return {
                ok: true,
                source: "tiktok-active",
                title: tkTitle,
                streams: sortStreams(tkList).slice(0, 12),
              };
            }
          }

          // 0e. Known video platforms -> yt-dlp (passes browser cookies)
          if (pageUrl && VIDEO_SITE_REGEX.test(pageUrl) && !dmSkipGenericYtdlp && !isBareDailymotionPlayerShellUrl(pageUrl)) {
            const yt = await fetchYtdlpItems(pageUrl, pageTitle, cookiesTxt);
            if (yt.items.length > 0) {
              const cleanCap = onFacebook ? cleanFacebookTitle(captionTitle || msg.pageTitle || "") : "";
              const normalized = yt.items.map((it) => {
                if (!onFacebook) {
                  return captionTitle ? { ...it, title: captionTitle } : it;
                }
                const better =
                  !isNumericOrGenericFbTitle(it.title)
                    ? sanitizeTitleForFilename(it.title)
                    : cleanCap || "Facebook Video";
                return { ...it, title: better };
              });
              const dedupedNorm = dedupeStreamsByQuality(normalized);
              applyUnifiedMetadata(dedupedNorm, yt.durationSec || videoDuration);
              return {
                ok: true,
                source: "yt-dlp",
                title: dedupedNorm[0].title || pageTitle,
                streams: sortStreams(dedupedNorm).slice(0, 12),
              };
            }
            ytdlpError = yt.error;
          }

          // 1. Sniffed streams + pageStreams (generic sites, Russian player vars, or fallback)
          const rawSniffed =
            tabId !== undefined && tabMediaMap.has(tabId)
              ? Array.from(tabMediaMap.get(tabId).values()).filter(
                  (entry) => Date.now() - (entry.capturedAt || 0) < 30 * 60 * 1000
                )
              : [];

          const candidateUrls = new Set();
          [directSrc, ...sourceUrls, ...metaUrls].forEach((u) => {
            if (typeof u === "string" && /^https?:\/\//i.test(u)) {
              candidateUrls.add(stripByteRangeQueryParams(u).url);
            }
          });

          const resolvedItems = [];
          const seenCanonicalUrls = new Set();
          const markSeenUrl = (u) => {
            const canon = canonicalMediaDedupeUrl(u) || u;
            seenCanonicalUrls.add(canon);
            return canon;
          };
          const hasSeenUrl = (u) => seenCanonicalUrls.has(canonicalMediaDedupeUrl(u) || u);

          // Integrate pageStreams extracted from player globals/React fiber (VK/OK.ru/FB)
          for (const ps of pageStreams) {
            if (!ps?.url) continue;
            const cleanPsUrl = stripByteRangeQueryParams(ps.url).url;
            if (hasSeenUrl(cleanPsUrl)) continue;
            if (ps.isHls || /\.(m3u8|mpd)(?:[?#]|$)/i.test(cleanPsUrl)) {
              const variants = await expandManifestUrl(
                cleanPsUrl,
                /\.mpd(?:[?#]|$)/i.test(cleanPsUrl) ? "mpd" : "m3u8",
                null,
                rawPageUrl
              );
              for (const v of variants) {
                if (!hasSeenUrl(v.url)) {
                  markSeenUrl(v.url);
                  if (v.masterUrl) expandedManifestCache.add(canonicalMediaDedupeUrl(v.url) || v.url);
                  resolvedItems.push({ ...v, referer: rawPageUrl, title: pageTitle });
                }
              }
              if (variants.length > 0) {
                markSeenUrl(cleanPsUrl);
                continue;
              }
            }
            markSeenUrl(cleanPsUrl);
            const sz = await probeRemoteSize(cleanPsUrl);
            resolvedItems.push({
              url: cleanPsUrl,
              format: ps.format || "MP4",
              mimeType: ps.mimeType || "video/mp4",
              fileSize: sz,
              bitrateBps: ps.bitrateBps || 0,
              height: ps.height || 0,
              durationSec: ps.durationSec || videoDuration,
              isAudioOnly: Boolean(ps.isAudioOnly),
              isHls: Boolean(ps.isHls),
              referer: rawPageUrl,
              title: pageTitle,
            });
          }

          // Expand any DOM or sniffed manifest URLs that haven't expanded yet
          const manifestsToExpand = new Set();
          for (const u of candidateUrls) {
            if (/\.(m3u8|mpd)(?:[?#]|$)/i.test(u)) manifestsToExpand.add(u);
          }
          for (const s of rawSniffed) {
            const sCanon = canonicalMediaDedupeUrl(s.url) || s.url;
            if (
              (s.isHls || /\.(m3u8|mpd)(?:[?#]|$)/i.test(s.url)) &&
              !s.bitrateBps &&
              !s.height &&
              !expandedManifestCache.has(s.url) &&
              !expandedManifestCache.has(sCanon)
            ) {
              manifestsToExpand.add(s.url);
            }
          }

          for (const mUrl of Array.from(manifestsToExpand).slice(0, 4)) {
            const mCanon = canonicalMediaDedupeUrl(mUrl) || mUrl;
            if (expandingManifests.has(mUrl) || expandedManifestCache.has(mCanon)) continue;
            expandingManifests.add(mUrl);
            recordTabManifestUrl(tabId, mUrl);
            let expanded = [];
            const reqMeta = getCapturedRequestMeta(tabId ?? -1, "", mUrl);
            try {
              expanded = await expandManifestUrl(
                mUrl,
                /\.mpd(?:[?#]|$)/i.test(mUrl) ? "mpd" : "m3u8",
                reqMeta.headers,
                reqMeta.referer || rawPageUrl
              );
              if (expanded.length > 0 || drmManifestUrls.has(mUrl)) {
                expandedManifestCache.add(mUrl);
                expandedManifestCache.add(mCanon);
              }
            } finally {
              expandingManifests.delete(mUrl);
            }
            for (const variant of expanded) {
              const vCanon = canonicalMediaDedupeUrl(variant.url) || variant.url;
              if (variant.masterUrl) {
                expandedManifestCache.add(variant.url);
                expandedManifestCache.add(vCanon);
              }
              if (!hasSeenUrl(variant.url)) {
                markSeenUrl(variant.url);
                resolvedItems.push({
                  ...variant,
                  referer: reqMeta.referer || rawPageUrl,
                  headers: stripRangeHeaders(reqMeta.headers),
                  title: pageTitle,
                });
              }
            }
          }

          const hasExpandedVariants =
            resolvedItems.some((i) => i.height > 0 || i.bitrateBps > 0 || Boolean(i.masterUrl)) ||
            rawSniffed.some((i) => i.height > 0 || i.bitrateBps > 0 || Boolean(i.masterUrl));

          for (const item of rawSniffed) {
            const cleanItemUrl = stripByteRangeQueryParams(item.url).url;
            if (hasSeenUrl(cleanItemUrl)) continue;
            if (onTikTok) {
              const matchesActiveDirect = directSrc && item.url === directSrc;
              const matchesActiveId = activeVideoId && item.url.includes(activeVideoId);
              if (!matchesActiveDirect && !matchesActiveId) continue;
            }
            if (hasExpandedVariants && item.isHls && !item.masterUrl && !item.bitrateBps && !item.height) {
              continue;
            }
            markSeenUrl(cleanItemUrl);
            const rawFallbackTitle =
              (onRussianSite ? pageTitle : "") ||
              (!isGenericPlayerTitle(item.title) ? item.title : "") ||
              (item.fileName ? item.fileName.replace(/\.[^./\\]+$/, "") : "") ||
              pageTitle;
            const safeTitle =
              onFacebook && isNumericOrGenericFbTitle(rawFallbackTitle)
                ? cleanFacebookTitle(captionTitle || msg.pageTitle || "") || "Facebook Video"
                : rawFallbackTitle;
            resolvedItems.push({
              ...item,
              url: cleanItemUrl,
              headers: stripRangeHeaders(item.headers),
              durationSec: item.durationSec || videoDuration,
              referer: item.referer || rawPageUrl,
              title: safeTitle,
            });
          }

          // Probe direct DOM / meta candidate URLs (HEAD + Range 0-63)
          for (const candUrl of candidateUrls) {
            if (/\.(m3u8|mpd)(?:[?#]|$)/i.test(candUrl) || hasSeenUrl(candUrl)) continue;
            const probe = await probeDirectStream(candUrl);
            if (!probe.ok) continue;
            markSeenUrl(candUrl);
            const reqMeta = getCapturedRequestMeta(tabId ?? -1, "", candUrl);
            const isAudio =
              probe.mimeType.startsWith("audio/") || /\.(m4a|mp3|aac|ogg)(\?|$)/i.test(candUrl);
            const ext = isAudio
              ? "M4A"
              : probe.mimeType.includes("webm") || candUrl.includes(".webm")
              ? "WebM"
              : "MP4";
            resolvedItems.push({
              url: candUrl,
              format: ext,
              mimeType: probe.mimeType || (isAudio ? "audio/mp4" : "video/mp4"),
              fileSize: probe.size,
              durationSec: videoDuration,
              bitrateBps: 0,
              height: 0,
              isAudioOnly: isAudio,
              isHls: false,
              referer: reqMeta.referer || rawPageUrl,
              headers: stripRangeHeaders(reqMeta.headers),
              title: pageTitle,
            });
          }

          // Probe direct streams that still lack a file size
          const zeroSizeDirect = resolvedItems
            .filter(
              (i) =>
                (!i.fileSize || i.fileSize <= 0) &&
                !i.isHls &&
                !i.formatId &&
                !/\.(m3u8|mpd)(?:[?#]|$)/i.test(i.url || "")
            )
            .slice(0, 5);
          if (zeroSizeDirect.length > 0) {
            await Promise.all(
              zeroSizeDirect.map(async (item) => {
                const probe = await probeDirectStream(item.url);
                if (probe.ok && probe.size > 0) {
                  item.fileSize = probe.size;
                }
              })
            );
          }

          // Remove ads / segments / unplayable URLs from the sniffed list
          for (let i = resolvedItems.length - 1; i >= 0; i--) {
            if (isJunkSniffed(resolvedItems[i], rawPageUrl)) resolvedItems.splice(i, 1);
          }

          // Suppress raw sub-playlist .m3u8 entries (~2-15 KB) whenever master/variant HLS streams are present
          const hasMasterHlsVariants = resolvedItems.some(
            (i) => i.isHls && (Boolean(i.masterUrl) || (i.height > 0 && i.bitrateBps > 0))
          );
          if (hasMasterHlsVariants) {
            const masterChildSet = new Set(
              resolvedItems
                .filter((i) => i.isHls && i.masterUrl)
                .map((i) => canonicalMediaDedupeUrl(i.url) || i.url)
            );
            for (let i = resolvedItems.length - 1; i >= 0; i--) {
              const it = resolvedItems[i];
              if (!it.isHls) continue;
              const itCanon = canonicalMediaDedupeUrl(it.url) || it.url;
              const isRawSubPlaylist =
                !it.masterUrl &&
                !it.bitrateBps &&
                (masterChildSet.has(itCanon) ||
                  /\.m3u8(?:[?#]|$)/i.test(it.url || "") ||
                  (it.fileSize > 0 && it.fileSize < MIN_REAL_MEDIA_BYTES));
              if (isRawSubPlaylist) {
                resolvedItems.splice(i, 1);
              }
            }
          }

          if (onFacebook) {
            const only = filterFacebookSniffed(resolvedItems, pageUrl, activeVideoId);
            resolvedItems.length = 0;
            resolvedItems.push(...only);
          }

          // Discard tiny (< 100 KB) probe artifacts when a real video or HLS stream (> 100 KB) is present
          const hasRealStream = resolvedItems.some(
            (i) =>
              (i.fileSize || 0) > MIN_REAL_MEDIA_BYTES ||
              (i.isHls && (Boolean(i.masterUrl) || i.height > 0 || i.bitrateBps > 0 || i.durationSec > 0))
          );
          if (hasRealStream) {
            for (let i = resolvedItems.length - 1; i >= 0; i--) {
              const sz = resolvedItems[i].fileSize || 0;
              if (sz > 0 && sz < MIN_REAL_MEDIA_BYTES) {
                resolvedItems.splice(i, 1);
              }
            }
          }

          // Deduplicate by (Quality/Resolution, Format) keeping the entry with the largest valid byte size
          const dedupedItems = dedupeStreamsByQuality(resolvedItems);
          resolvedItems.length = 0;
          resolvedItems.push(...dedupedItems);

          sortStreams(resolvedItems);

          if (resolvedItems.length === 0) {
            return {
              ok: ytdlpError !== "FluxGet not running",
              notRunning: ytdlpError === "FluxGet not running",
              source: "none",
              title: pageTitle,
              streams: [],
              reason: ytdlpError
                ? ytdlpError === "FluxGet not running"
                  ? "FluxGet not running"
                  : `Could not read this video (${ytdlpError}).`
                : "Play the video for 1-2 seconds and click Refresh streams.",
            };
          }

          applyUnifiedMetadata(resolvedItems, videoDuration);
          return {
            ok: true,
            source: "sniffed",
            title: pageTitle,
            streams: resolvedItems.slice(0, 12),
          };
        };

        const pendingPromise = resolveFormatsTask();
        tabProbeCache.set(probeKey, { savedAt: Date.now(), promise: pendingPromise, data: null });
        const result = await pendingPromise;
        if (result && result.streams && result.streams.length > 0) {
          tabProbeCache.set(probeKey, { savedAt: Date.now(), promise: null, data: result });
          while (tabProbeCache.size > 64) {
            const oldest = tabProbeCache.keys().next().value;
            tabProbeCache.delete(oldest);
          }
        } else {
          tabProbeCache.delete(probeKey);
        }
        sendResponse(result);
      } catch (err) {
        try {
          sendResponse({
            ok: false,
            source: "error",
            title: "",
            streams: [],
            reason: err instanceof Error ? err.message : "Stream detection error",
          });
        } catch {}
      }
    })();
    return true;
  }

  if (msg.type === "SNIFFED_MEDIA") {
    (async () => {
      try {
        const tabId = sender.tab?.id ?? -1;
        const payload = { ...(msg.payload || {}), source: msg.payload?.source || "sniffed-media" };
        if (payload.url) {
          const reqMeta = getCapturedRequestMeta(tabId, "", payload.url);
          if (!payload.formatId) {
            payload.url = stripByteRangeQueryParams(payload.url).url;
          }
          if (!payload.headers && reqMeta.headers) {
            payload.headers = reqMeta.headers;
          }
          payload.headers = stripRangeHeaders(payload.headers);
          if (!payload.referer && reqMeta.referer) {
            payload.referer = reqMeta.referer;
          }
        }
        if (await isBlockedAdultTarget(payload.url || "", payload.referer || sender.tab?.url || "")) {
          safeRespond(sendResponse, {
            sent: false,
            blocked: true,
            error: "Downloads from adult websites are blocked",
          });
          return;
        }
        if (payload.url && !payload.cookies) {
          const cookies = await getCookieHeaderForUrl(payload.url, payload.referer || "");
          if (cookies) payload.cookies = cookies;
        }
        const result = await sendToDesktopApp(payload);
        safeRespond(sendResponse, {
          sent: result.ok,
          blocked: Boolean(result.blocked),
          notRunning: Boolean(result.notRunning),
          error: result.ok ? undefined : result.error || "FluxGet not running",
        });
      } catch (err) {
        safeRespond(sendResponse, {
          sent: false,
          error: err instanceof Error ? err.message : "Failed to dispatch media",
        });
      }
    })();
    return true;
  }

  if (msg.type === "OPEN_MAGNET") {
    (async () => {
      try {
        if (bypassActive || !msg.url) {
          safeRespond(sendResponse, { sent: false });
          return;
        }
        if (await isBlockedAdultTarget(msg.url, msg.referer || sender.tab?.url || "")) {
          safeRespond(sendResponse, { sent: false, blocked: true });
          return;
        }
        const cfg = await getConfig();
        if (cfg.paused) {
          safeRespond(sendResponse, { sent: false, error: "Interception is paused" });
          return;
        }
        if (cfg.autoCaptureTorrentLinks === false) {
          safeRespond(sendResponse, { sent: false, disabled: true });
          return;
        }
        let dnName = "";
        try {
          const u = new URL(msg.url);
          const dn = u.searchParams.get("dn");
          if (dn && dn.trim()) dnName = dn.trim();
        } catch {
          // ignore
        }
        const result = await sendToDesktopApp({
          url: msg.url,
          referer: msg.referer || "",
          filename: dnName || msg.title || "",
          isTorrent: true,
          source: "magnet-click",
        });
        safeRespond(sendResponse, {
          sent: result.ok,
          blocked: Boolean(result.blocked),
          notRunning: Boolean(result.notRunning),
          error: result.ok ? undefined : result.error || "FluxGet not running",
        });
      } catch (err) {
        safeRespond(sendResponse, {
          sent: false,
          error: err instanceof Error ? err.message : "Failed to dispatch magnet",
        });
      }
    })();
    return true;
  }

  if (msg.type === "CHECK_WS_STATUS") {
    FluxGetBridge.checkStatus()
      .then(async (hit) => {
        const localPausedCfg = await chrome.storage.local.get({ paused: false });
        if (hit?.status) {
          lastPrefsSyncAt = Date.now();
          const localPrefs = normalizeExtensionPrefs(
            await chrome.storage.local.get({
              autoCaptureTorrentLinks: true,
              videoButtonStyle: "watermark",
              watermarkCorner: "left",
              videoTabTheme: "auto",
              videoOverlayShape: "circle",
              desktopTheme: "dark",
            })
          );
          const nextPrefs = normalizeExtensionPrefs(hit.status, localPrefs);
          await persistExtensionPrefsIfChanged(nextPrefs, localPrefs);
          await syncBrowserDownloadUi(
            true,
            Boolean(localPausedCfg.paused || hit.status.interceptionPaused)
          );
        } else {
          await syncBrowserDownloadUi(false, Boolean(localPausedCfg.paused));
        }
        safeRespond(sendResponse, {
          connected: Boolean(hit),
          port: hit ? hit.port : null,
          endpoint: hit ? `127.0.0.1:${hit.port}/download` : null,
        });
      })
      .catch(async () => {
        await syncBrowserDownloadUi(false, false);
        safeRespond(sendResponse, { connected: false, port: null, endpoint: null });
      });
    return true;
  }

  safeRespond(sendResponse, { ok: false });
  return false;
});

function pauseBrowserDownload(downloadId) {
  return new Promise((resolve) => {
    chrome.downloads.pause(downloadId, () => {
      resolve(!chrome.runtime.lastError);
    });
  });
}

function resumeBrowserDownload(downloadId) {
  chrome.downloads.resume(downloadId, () => {
    void chrome.runtime.lastError;
  });
}

function cancelAndEraseBrowserDownload(downloadId) {
  return new Promise((resolve) => {
    chrome.downloads.cancel(downloadId, () => {
      if (!chrome.runtime.lastError) {
        chrome.downloads.erase({ id: downloadId }, () => void chrome.runtime.lastError);
        resolve(true);
        return;
      }

      // A very small file may finish before pause takes effect. Only remove that
      // browser copy after FluxGet has accepted the handoff.
      chrome.downloads.search({ id: downloadId }, (items) => {
        const completed = items?.[0]?.state === "complete";
        if (completed) {
          if (typeof chrome.downloads.removeFile === "function") {
            chrome.downloads.removeFile(downloadId, () => {
              void chrome.runtime.lastError;
              chrome.downloads.erase({ id: downloadId }, () => void chrome.runtime.lastError);
              resolve(true);
            });
            return;
          }
          chrome.downloads.erase({ id: downloadId }, () => void chrome.runtime.lastError);
        }
        resolve(completed);
      });
    });
  });
}

async function handoffBrowserDownload(item, targetUrl, hostLow, pathLow, mimeLow) {
  let paused = false;
  let handedOff = false;
  try {
    // Pause synchronously at the first opportunity so tiny downloads cannot
    // finish (and trigger the browser's auto-open behavior) during metadata lookup.
    paused = await pauseBrowserDownload(item.id);

    if (await isBlockedAdultTarget(targetUrl, item.referrer || "")) return;

    const cfg = await getConfig();
    if (cfg.paused) return;
    if (
      cfg.excludedDomains.some((d) => {
        const pat = String(d || "").trim().toLowerCase().replace(/^\*\./, "");
        return pat && (hostLow === pat || hostLow.endsWith(`.${pat}`));
      })
    ) {
      return;
    }
    if (cfg.excludedExtensions.some((ext) => pathLow.endsWith(ext.toLowerCase()))) return;

    const isTorrent = pathLow.endsWith(".torrent") || mimeLow === "application/x-bittorrent";
    if (isTorrent && cfg.autoCaptureTorrentLinks === false) return;

    const cachedResponseMeta = downloadResponseMetaByUrl.get(targetUrl);
    downloadResponseMetaByUrl.delete(targetUrl);
    const responseMeta =
      cachedResponseMeta && Date.now() - cachedResponseMeta.capturedAt < 30000
        ? cachedResponseMeta
        : null;
    const browserFilename = responseMeta?.filename
      ? ""
      : paused
      ? await waitForBrowserFilename(item.id, item.filename || "")
      : item.filename || "";
    const filename = responseMeta?.filename || extractBestFilename(targetUrl, browserFilename);
    const mimeType = responseMeta?.mimeType || item.mime || "";
    const resolvedName = ensureExtensionForName(filename, mimeType);
    const cookies = await getCookieHeaderForUrl(targetUrl, item.referrer || "");

    const result = await sendToDesktopApp({
      url: targetUrl,
      filename: resolvedName,
      referer: item.referrer || "",
      cookies,
      mimeType,
      fileSize: item.fileSize || 0,
      isTorrent,
    });
    if (!result.ok) return;

    handedOff = await cancelAndEraseBrowserDownload(item.id);
  } catch (err) {
    console.warn("FluxGet download handoff failed:", err);
  } finally {
    if (paused && !handedOff) {
      resumeBrowserDownload(item.id);
    }
  }
}

function extractOriginHostForLocalUrl(targetUrl, urlObj, referer) {
  if (urlObj?.protocol === "blob:" && typeof urlObj.pathname === "string") {
    try {
      const inner = new URL(urlObj.pathname);
      if (inner.hostname) return inner.hostname.toLowerCase();
    } catch {
      // ignore invalid inner URL
    }
  }
  if (referer) {
    try {
      const refUrl = new URL(referer);
      if (refUrl.hostname) return refUrl.hostname.toLowerCase();
    } catch {
      // ignore invalid referer
    }
  }
  return "";
}

async function handoffLocalBrowserFile(item, targetUrl, hostLow, referer, mimeType) {
  if (!item || typeof item.id !== "number") return;
  if (inFlightLocalFileIds.has(item.id)) return;
  inFlightLocalFileIds.add(item.id);
  try {
    if (!item?.filename) return;
    if (await isBlockedAdultTarget(targetUrl, referer || "")) return;

    const cfg = await getConfig();
    if (cfg.paused) return;
    if (
      hostLow &&
      cfg.excludedDomains.some((d) => {
        const pat = String(d || "").trim().toLowerCase().replace(/^\*\./, "");
        return pat && (hostLow === pat || hostLow.endsWith(`.${pat}`));
      })
    ) {
      return;
    }

    const baseName = String(item.filename).split(/[\\/]/).pop() || "";
    const nameLow = baseName.toLowerCase();
    if (cfg.excludedExtensions.some((ext) => nameLow.endsWith(ext.toLowerCase()))) return;

    const resolvedName = ensureExtensionForName(baseName || "download", mimeType || item.mime || "");
    const result = await FluxGetBridge.dispatchLocalImport({
      source: "browser-local-file",
      url: targetUrl,
      localFilePath: item.filename,
      filename: resolvedName,
      mimeType: mimeType || item.mime || "",
      fileSize: item.fileSize || 0,
      referer: referer || "",
    });
    if (!result.ok) return;

    // File was safely moved into FluxGet's category folder; erase browser history entry
    chrome.downloads.erase({ id: item.id }, () => void chrome.runtime.lastError);
  } catch (err) {
    console.warn("FluxGet local file handoff failed:", err);
  } finally {
    inFlightLocalFileIds.delete(item.id);
  }
}

chrome.downloads.onCreated.addListener(async (item) => {
  if (!item || typeof item.id !== "number") return;
  if (bypassActive || processedDownloadIds.has(item.id)) return;

  // Ignore historical/interrupted items replayed when the browser boots,
  // while still capturing ultra-fast downloads that finish within 5s.
  const startedAt = item.startTime ? Date.parse(item.startTime) : NaN;
  const isFreshComplete =
    item.state === "complete" &&
    Date.now() >= startupGraceUntil &&
    Number.isFinite(startedAt) &&
    Date.now() - startedAt <= 5000;
  if (item.state && item.state !== "in_progress" && !isFreshComplete) return;
  if (item.byExtensionId) return;
  if (Number.isFinite(startedAt) && Date.now() - startedAt > 15000) return;

  const targetUrl = item.finalUrl || item.url || "";
  let urlObj;
  try {
    urlObj = new URL(targetUrl);
  } catch {
    return;
  }

  // Handle in-memory blob:/data: downloads (e.g. AI Studio exports) by moving completed file into FluxGet folders
  if (urlObj.protocol === "blob:" || urlObj.protocol === "data:") {
    if (Date.now() < startupGraceUntil && !item.referrer && (!item.fileSize || item.fileSize <= 0)) return;
    const hostLow = extractOriginHostForLocalUrl(targetUrl, urlObj, item.referrer || "");
    processedDownloadIds.add(item.id);
    if (processedDownloadIds.size > 200) {
      processedDownloadIds.delete(processedDownloadIds.values().next().value);
    }

    if (item.state === "complete" && item.filename) {
      await handoffLocalBrowserFile(item, targetUrl, hostLow, item.referrer || "", item.mime || "");
    } else {
      pendingLocalFileDownloads.set(item.id, {
        url: targetUrl,
        hostLow,
        referer: item.referrer || "",
        mimeType: item.mime || "",
        startedAt: Date.now(),
      });
      if (pendingLocalFileDownloads.size > 100) {
        const now = Date.now();
        for (const [k, v] of pendingLocalFileDownloads) {
          if (now - v.startedAt > 600000) pendingLocalFileDownloads.delete(k);
        }
      }
      void getConfig().catch(() => {});
    }
    return;
  }

  if (!["http:", "https:", "ftp:"].includes(urlObj.protocol)) return;

  const hostLow = urlObj.hostname.toLowerCase();
  const pathLow = urlObj.pathname.toLowerCase();
  if (
    /\.(pexe|nexe|pak)$/i.test(pathLow) ||
    hostLow === "clients2.googleusercontent.com" ||
    hostLow === "clients2.google.com" ||
    hostLow === "update.googleapis.com" ||
    hostLow === "msedge.api.cdp.microsoft.com" ||
    (hostLow === "edgedl.me.gvt1.com" && pathLow.includes("chrome_component"))
  ) {
    return;
  }

  const mimeLow = (item.mime || "").split(";")[0].trim().toLowerCase();
  if (mimeLow === "text/html" || mimeLow === "application/xhtml+xml" || mimeLow === "application/json") return;
  if (Date.now() < startupGraceUntil && !item.referrer && (!item.fileSize || item.fileSize <= 0)) return;

  processedDownloadIds.add(item.id);
  if (processedDownloadIds.size > 200) {
    processedDownloadIds.delete(processedDownloadIds.values().next().value);
  }
  await handoffBrowserDownload(item, targetUrl, hostLow, pathLow, mimeLow);
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || typeof delta.id !== "number") return;
  const pending = pendingLocalFileDownloads.get(delta.id);
  if (!pending) return;

  if (delta.state?.current === "interrupted") {
    pendingLocalFileDownloads.delete(delta.id);
    return;
  }

  if (delta.state?.current === "complete" || delta.filename?.current) {
    chrome.downloads.search({ id: delta.id }, async (items) => {
      const found = items?.[0];
      if (!found) {
        pendingLocalFileDownloads.delete(delta.id);
        return;
      }
      if (found.state === "interrupted") {
        pendingLocalFileDownloads.delete(delta.id);
        return;
      }
      if (found.state === "complete" && found.filename) {
        pendingLocalFileDownloads.delete(delta.id);
        await handoffLocalBrowserFile(
          found,
          pending.url,
          pending.hostLow,
          pending.referer,
          found.mime || pending.mimeType
        );
      }
    });
  }
});

// Sync Chrome download UI suppression cleanly on service worker wake-up
void getConfig().catch(() => {});
