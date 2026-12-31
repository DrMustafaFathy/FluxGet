const PAGE_NONCE = (() => {
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return `${Date.now().toString(16)}_${Math.random().toString(16).slice(2)}_${Math.random().toString(16).slice(2)}`;
  }
})();

function safeSendMessage(payload, callback) {
  try {
    if (!chrome?.runtime?.id) {
      if (typeof callback === "function") callback(undefined, new Error("Extension context invalidated"));
      return;
    }
    if (typeof callback === "function") {
      chrome.runtime.sendMessage(payload, (res) => {
        const err = chrome.runtime.lastError;
        callback(err ? undefined : res, err || null);
      });
    } else {
      const p = chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch (err) {
    if (typeof callback === "function") callback(undefined, err);
  }
}

let pageBlockedByFullList = Boolean(
  globalThis.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(window.location.href)
);

function isCurrentPageAdultBlocked() {
  if (pageBlockedByFullList) return true;
  if (globalThis.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(window.location.href)) {
    pageBlockedByFullList = true;
    return true;
  }
  return false;
}

const trackedFloatingBars = new Set();
let activeFloatingBar = null;

function destroyFloatingBar(bar) {
  if (!bar) return;
  try {
    if (bar.__video && attachedBars.get(bar.__video) === bar) {
      attachedBars.delete(bar.__video);
    }
    if (bar.__container && containerBars.get(bar.__container) === bar) {
      containerBars.delete(bar.__container);
    }
  } catch {}
  try {
    bar.__destroy?.();
  } catch {}
  try {
    bar.remove();
  } catch {}
  trackedFloatingBars.delete(bar);
  if (activeFloatingBar === bar) {
    activeFloatingBar = null;
  }
}

const PORTAL_ID = "fluxget-tab-portal";

function ensureFloatingBarPortal(video) {
  const targetParent =
    document.fullscreenElement && isVideoAllowedInFullscreen(video)
      ? document.fullscreenElement
      : document.documentElement || document.body;
  if (!targetParent) return null;
  let portal = document.getElementById(PORTAL_ID);
  if (!portal) {
    portal = document.createElement("div");
    portal.id = PORTAL_ID;
  }
  portal.style.cssText =
    "position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:auto;";
  if (portal.parentElement !== targetParent) {
    targetParent.appendChild(portal);
  }
  return portal;
}

function clearFloatingDownloadBars() {
  try {
    for (const bar of Array.from(trackedFloatingBars)) {
      destroyFloatingBar(bar);
    }
    document.querySelectorAll(".fluxget-external-bar").forEach((el) => {
      try {
        el.__destroy?.();
      } catch {}
      el.remove();
    });
    const portal = document.getElementById(PORTAL_ID);
    if (portal && portal.childElementCount === 0) {
      portal.remove();
    }
    activeFloatingBar = null;
  } catch {}
}

function sendTopPageMeta() {
  if (window !== window.top || isCurrentPageAdultBlocked()) return;
  try {
    const ogTitle =
      document
        .querySelector('meta[property="og:title"], meta[name="twitter:title"]')
        ?.getAttribute("content") || "";
    const h1El = document.querySelector("h1");
    const h1 = ((h1El?.innerText || h1El?.textContent || "").replace(/\s+/g, " ").trim()).slice(0, 180);
    safeSendMessage({
      type: "TOP_PAGE_META",
      isTop: true,
      url: window.location.href,
      title: document.title || "",
      ogTitle,
      h1,
    });
  } catch {}
}

function refreshPageAdultBlockStatus() {
  pageBlockedByFullList = Boolean(
    globalThis.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(window.location.href)
  );
  if (pageBlockedByFullList) {
    clearFloatingDownloadBars();
  }
  safeSendMessage(
    { type: "CHECK_ADULT_BLOCK", url: window.location.href },
    (res) => {
      if (res && res.blocked) {
        pageBlockedByFullList = true;
        clearFloatingDownloadBars();
      }
    }
  );
}
refreshPageAdultBlockStatus();

// Hold Delete key to temporarily bypass FluxGet interception
let deleteBypassHeld = false;
window.addEventListener("keydown", (e) => {
  if (e.key === "Delete") {
    deleteBypassHeld = true;
    safeSendMessage({ type: "BYPASS_STATE", active: true });
  }
});

window.addEventListener("keyup", (e) => {
  if (e.key === "Delete") {
    deleteBypassHeld = false;
    safeSendMessage({ type: "BYPASS_STATE", active: false });
  }
});

let extensionPrefs = {
  autoCaptureTorrentLinks: true,
  videoButtonStyle: "watermark",
  watermarkCorner: "left",
  videoTabTheme: "auto",
  videoTabCorner: "right",
  videoOverlayShape: "circle",
  desktopTheme: "dark",
};
let lastPrefsRequestAt = 0;

function normalizeExtensionPrefs(raw) {
  const styleRaw = String(raw?.videoButtonStyle || "").toLowerCase();
  const cornerRaw = String(raw?.watermarkCorner || "").toLowerCase();
  const tabThemeRaw = String(raw?.videoTabTheme || "").toLowerCase();
  const tabCornerRaw = String(raw?.videoTabCorner || "").toLowerCase();
  const overlayShapeRaw = String(raw?.videoOverlayShape || "").toLowerCase();
  const desktopThemeRaw = String(raw?.desktopTheme || "").toLowerCase();
  return {
    autoCaptureTorrentLinks:
      typeof raw?.autoCaptureTorrentLinks === "boolean"
        ? raw.autoCaptureTorrentLinks
        : extensionPrefs.autoCaptureTorrentLinks,
    videoButtonStyle:
      styleRaw === "watermark" || styleRaw === "icon"
        ? "watermark"
        : styleRaw === "tab"
        ? "tab"
        : extensionPrefs.videoButtonStyle,
    watermarkCorner: cornerRaw === "right" ? "right" : cornerRaw === "left" ? "left" : extensionPrefs.watermarkCorner,
    videoTabTheme:
      tabThemeRaw === "light" || tabThemeRaw === "dark" || tabThemeRaw === "auto"
        ? tabThemeRaw
        : extensionPrefs.videoTabTheme,
    videoTabCorner:
      tabCornerRaw === "left" ? "left" : tabCornerRaw === "right" ? "right" : extensionPrefs.videoTabCorner,
    videoOverlayShape:
      overlayShapeRaw === "rounded-square"
        ? "rounded-square"
        : overlayShapeRaw === "circle"
        ? "circle"
        : extensionPrefs.videoOverlayShape,
    desktopTheme:
      desktopThemeRaw === "light" || desktopThemeRaw === "dark"
        ? desktopThemeRaw
        : extensionPrefs.desktopTheme,
  };
}

function applyExtensionPrefs(nextRaw) {
  const next = normalizeExtensionPrefs(nextRaw);
  const changed =
    next.autoCaptureTorrentLinks !== extensionPrefs.autoCaptureTorrentLinks ||
    next.videoButtonStyle !== extensionPrefs.videoButtonStyle ||
    next.watermarkCorner !== extensionPrefs.watermarkCorner ||
    next.videoTabTheme !== extensionPrefs.videoTabTheme ||
    next.videoTabCorner !== extensionPrefs.videoTabCorner ||
    next.videoOverlayShape !== extensionPrefs.videoOverlayShape ||
    next.desktopTheme !== extensionPrefs.desktopTheme;
  extensionPrefs = next;
  if (changed) {
    if (activeFloatingBar && typeof activeFloatingBar.__applyPrefs === "function") {
      activeFloatingBar.__applyPrefs();
    }
    if (typeof scheduleReposition === "function") {
      scheduleReposition();
    }
  }
}

function requestExtensionPrefsSync(force = false) {
  const now = Date.now();
  if (!force && now - lastPrefsRequestAt < 1500) return;
  lastPrefsRequestAt = now;
  try {
    chrome.storage?.local?.get(
      {
        autoCaptureTorrentLinks: true,
        videoButtonStyle: "watermark",
        watermarkCorner: "left",
        videoTabTheme: "auto",
        videoOverlayShape: "circle",
        desktopTheme: "dark",
      },
      (items) => {
        if (!chrome.runtime?.lastError && items) {
          applyExtensionPrefs(items);
        }
      }
    );
  } catch {}
  safeSendMessage({ type: "GET_EXTENSION_PREFS" }, (res) => {
    if (res && typeof res === "object") {
      applyExtensionPrefs(res);
    }
  });
}

try {
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes) return;
    const patch = {};
    if ("autoCaptureTorrentLinks" in changes) {
      patch.autoCaptureTorrentLinks = changes.autoCaptureTorrentLinks.newValue;
    }
    if ("videoButtonStyle" in changes) {
      patch.videoButtonStyle = changes.videoButtonStyle.newValue;
    }
    if ("watermarkCorner" in changes) {
      patch.watermarkCorner = changes.watermarkCorner.newValue;
    }
    if ("videoTabTheme" in changes) {
      patch.videoTabTheme = changes.videoTabTheme.newValue;
    }
    if ("videoOverlayShape" in changes) {
      patch.videoOverlayShape = changes.videoOverlayShape.newValue;
    }
    if ("desktopTheme" in changes) {
      patch.desktopTheme = changes.desktopTheme.newValue;
    }
    if (Object.keys(patch).length > 0) {
      applyExtensionPrefs(patch);
    }
  });
} catch {}

window.addEventListener("focus", () => requestExtensionPrefsSync(false));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) requestExtensionPrefsSync(false);
});
setInterval(() => {
  if (!document.hidden) requestExtensionPrefsSync(false);
}, 4000);
requestExtensionPrefsSync(true);

// Intercept magnet:? clicks directly so they open in FluxGet when auto-capture is enabled
document.addEventListener(
  "click",
  (e) => {
    if (isCurrentPageAdultBlocked()) return;
    if (extensionPrefs.autoCaptureTorrentLinks === false) return;
    if (deleteBypassHeld || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const target = e.target;
    const anchor = target && target.closest ? target.closest("a[href]") : null;
    if (!anchor) return;
    const rawHref = (anchor.getAttribute("href") || anchor.href || "").trim();
    if (!/^magnet:\?/i.test(rawHref)) return;

    e.preventDefault();
    e.stopPropagation();

    safeSendMessage(
      {
        type: "OPEN_MAGNET",
        url: rawHref,
        referer: window.location.href,
        title: (anchor.textContent || "").trim(),
      },
      (res, err) => {
        if (err || !res || !res.sent) {
          // FluxGet desktop app is closed or paused or disabled: fall back to system protocol handler
          window.location.assign(rawHref);
        }
      }
    );
  },
  true
);

const VIDEO_PLATFORM_REGEX =
  /(?:youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|dai\.ly|twitch\.tv|tiktok\.com|facebook\.com|fb\.watch|instagram\.com|x\.com|twitter\.com|reddit\.com|rumble\.com|streamable\.com|bilibili\.com|ok\.ru|vk\.com|vkvideo\.ru|vk\.ru|rutube\.ru|my\.mail\.ru)/i;
const ON_PLATFORM = VIDEO_PLATFORM_REGEX.test(window.location.hostname);
const IS_YOUTUBE = /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(window.location.hostname);
const IS_FACEBOOK = /(?:^|\.)(?:facebook\.com|fb\.watch)$/i.test(window.location.hostname);
const IS_TIKTOK = /(?:^|\.)tiktok\.com$/i.test(window.location.hostname);
const IS_RUSSIAN_SITE = /(?:^|\.)(?:ok\.ru|vk\.com|vkvideo\.ru|vk\.ru|rutube\.ru|my\.mail\.ru)$/i.test(
  window.location.hostname
);
const IS_VK = /(?:^|\.)(?:vk\.com|vkvideo\.ru|vk\.ru)$/i.test(window.location.hostname);
const IS_DAILYMOTION = /(?:^|\.)(?:dailymotion\.com|dai\.ly)$/i.test(window.location.hostname);

// Link patterns that point to ONE specific video (used to find the real video URL of a feed item)
const VIDEO_PERMALINK_REGEX =
  /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/|facebook\.com\/(?:[^?#]*\/)?(?:reel|reels|videos?)\/|facebook\.com\/watch\/?\?v=|fb\.watch\/|instagram\.com\/(?:reel|reels|p|tv)\/|tiktok\.com\/@[^/]+\/video\/\d+|(?:x|twitter)\.com\/[^/]+\/status\/\d+|dailymotion\.com\/(?:embed\/)?video\/|geo\.dailymotion\.com\/player|vimeo\.com\/\d+|twitch\.tv\/(?:videos|[^/]+\/clip)\/|reddit\.com\/r\/[^/]+\/comments\/|rumble\.com\/v|streamable\.com\/\w+|ok\.ru\/(?:video|videoembed|live)\/\d+|(?:vk\.com|vkvideo\.ru|vk\.ru)\/(?:(?:playlist\/[^?#]+\/)?(?:video|clip)-?\d+_\d+|.*[?&]z=(?:video|clip)-?\d+_\d+)|rutube\.ru\/video\/[a-z0-9]+)/i;

const DEDICATED_VIDEO_ROUTE_REGEX =
  /(?:youtube\.com\/(?:watch|shorts|live)|youtu\.be\/|vimeo\.com\/\d+|dailymotion\.com\/(?:embed\/)?video|geo\.dailymotion\.com\/player|twitch\.tv\/|tiktok\.com\/.*\/video\/\d+|facebook\.com\/.*(?:reel|videos|watch)|fb\.watch\/|instagram\.com\/(?:reel|reels|p|tv)\/|x\.com\/.*\/status|twitter\.com\/.*\/status|ok\.ru\/(?:video|videoembed|live)|(?:vk\.com|vkvideo\.ru|vk\.ru)\/(?:video|clip|video_ext\.php|playlist\/.*video|.*[?&]z=(?:video|clip))|rutube\.ru\/(?:video|play\/embed)|my\.mail\.ru\/)/i;

const attachedBars = new WeakMap();
const containerBars = new WeakMap();
const videoStateMap = new WeakMap();
const observedShadowRoots = new WeakSet();
const attachedContainers = new WeakSet();

let hoveredVideo = null;
let lastActiveVideo = null;
let hoverLeaveTimer = null;
const observedResizeElements = new Set();
let globalSourceGeneration = 0;
const videoResizeObserver =
  typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => scheduleReposition())
    : null;

function getYoutubeRouteIdentity() {
  try {
    const u = new URL(window.location.href);
    if (u.pathname === "/watch" && u.searchParams.get("v")) {
      return `yt:${u.searchParams.get("v")}`;
    }
    const m = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/i.exec(u.pathname);
    if (m) return `yt:${m[1]}`;
  } catch {}
  return window.location.href;
}

function resetCapturedStreamsAndProbes(reason, { clearUiBars = false } = {}) {
  globalSourceGeneration++;
  if (clearUiBars) {
    clearFloatingDownloadBars();
  } else if (activeFloatingBar && typeof activeFloatingBar.__invalidateProbes === "function") {
    activeFloatingBar.__invalidateProbes(true);
  }
  safeSendMessage({
    type: "RESET_TAB_MEDIA",
    pageUrl: window.location.href,
    forceClear: true,
    reason,
  });
}

function sanitizeVideoFilenameTitle(raw) {
  return String(raw || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 90)
    .trim();
}

function getVideoContainer(video) {
  if (!video) return null;
  if (IS_TIKTOK) {
    return (
      video.closest(
        '[data-e2e="recommend-list-item-container"], [data-e2e="browse-video"], [class*="DivItemContainer"], [class*="DivVideoWrapper"], [class*="DivPlayerContainer"], article'
      ) || video.parentElement
    );
  }
  if (IS_RUSSIAN_SITE) {
    const localContainer = video.closest?.(
      '[class*="videoplayer"], [id*="mv_player"], .video_box_wrap, [data-testid="video_player"], [data-testid="mv_box"]'
    );
    if (localContainer) return localContainer;
    const root = video.getRootNode ? video.getRootNode() : null;
    if (root && root.host) return root.host;
  }
  return video.parentElement;
}

function isGenericPlatformCaption(text) {
  const clean = String(text || "").replace(/^\(\d+\)\s*/, "").trim();
  if (!clean) return true;
  if (/^\d{5,}$/.test(clean)) return true;
  if (/^(?:facebook|watch|reels?|videos?|tiktok|home|explore|following|for you|see more|like|comment|share|follow|audio|original sound)$/i.test(clean)) {
    return true;
  }
  if (/^[\d.,KMB\s]+(?:views?|reactions?|likes?|plays?|comments?|shares?)\b/i.test(clean)) {
    return true;
  }
  if (/^\d+\s*[smhdwy]$/i.test(clean)) return true;
  return false;
}

function extractFacebookCaptionFromDom(video) {
  if (!IS_FACEBOOK) return "";
  const candidates = [];
  let scope = video;
  for (let i = 0; i < 16 && scope && scope !== document.body; i++) {
    if (
      scope.getAttribute("role") === "article" ||
      scope.getAttribute("role") === "dialog" ||
      scope.querySelector?.('[data-ad-preview="message"], [data-ad-comet-preview="message"]')
    ) {
      break;
    }
    scope = scope.parentElement;
  }
  const roots = scope && scope !== document.body ? [scope, document] : [document];
  const selectors = [
    '[data-ad-preview="message"]',
    '[data-ad-comet-preview="message"]',
    '[data-ad-rendering-role="story_message"]',
    'div[dir="auto"]',
    'span[dir="auto"]',
    "h1",
    "h2",
  ];
  for (const root of roots) {
    for (const sel of selectors) {
      root.querySelectorAll?.(sel).forEach((el) => {
        if (el.closest(".fluxget-external-bar")) return;
        const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (txt.length >= 3 && txt.length <= 240 && !isGenericPlatformCaption(txt)) {
          candidates.push(txt);
        }
      });
      if (candidates.length > 0 && sel.includes("ad-")) break;
    }
    if (candidates.length > 0) break;
  }
  for (const metaSel of [
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[name="description"]',
  ]) {
    const content = document.querySelector(metaSel)?.getAttribute("content") || "";
    const parts = content
      .replace(/^\(\d+\)\s*/, "")
      .split(/\s[|•]\s|\s-\s(?=Facebook$)/)
      .map((p) => p.trim())
      .filter((p) => p && !isGenericPlatformCaption(p));
    if (parts[0]) candidates.push(parts[0]);
  }
  const best = candidates.find((c) => c.length >= 6) || candidates[0] || "";
  return sanitizeVideoFilenameTitle(best);
}

function extractTikTokCaptionFromDom(video) {
  if (!IS_TIKTOK) return "";
  const container = getVideoContainer(video) || document;
  for (const sel of [
    '[data-e2e="browse-video-desc"]',
    '[data-e2e="video-desc"]',
    '[data-e2e="new-desc-span"]',
    '[class*="DivDescription"]',
  ]) {
    const el = container.querySelector?.(sel) || document.querySelector(sel);
    const txt = (el?.textContent || "").replace(/\s+/g, " ").trim();
    if (txt.length >= 2 && !isGenericPlatformCaption(txt)) {
      return sanitizeVideoFilenameTitle(txt);
    }
  }
  return "";
}

function extractRussianSiteTitle(video) {
  if (!IS_RUSSIAN_SITE) return "";
  const cleanRussian = (s) =>
    sanitizeVideoFilenameTitle(
      String(s || "")
        .replace(/\s*[|\u2014\-]\s*(?:VK\s*(?:Видео|Video|Clips|Клипы)?|ВКонтакте)\s*$/i, "")
        .trim()
    );
  const scope = getVideoContainer(video) || document;
  for (const sel of [
    '[data-testid="video_modal_title"]',
    '[class*="VideoModalTitle"]',
    ".mv_title",
    "#mv_title",
    ".vp-title",
    ".vid-card_n",
    "h1",
  ]) {
    const el = scope.querySelector?.(sel) || document.querySelector(sel);
    const txt = (el?.textContent || "").replace(/\s+/g, " ").trim();
    const cleaned = cleanRussian(txt);
    if (cleaned.length >= 2) return cleaned;
  }
  const og = document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
  const cleanedOg = cleanRussian(og);
  if (cleanedOg) return cleanedOg;
  return "";
}

function inspectActiveVideoInPage(video) {
  if (!video || IS_YOUTUBE || !ON_PLATFORM) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reqId = `fg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let done = false;
    const cleanup = () => {
      try {
        delete video.dataset.fgInspect;
      } catch {}
      window.removeEventListener("message", onMsg);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      resolve(null);
    }, 180);

    const onMsg = (ev) => {
      if (
        ev.source !== window ||
        !ev.data ||
        !ev.data.__fluxgetInspectResult ||
        ev.data.__fluxgetNonce !== PAGE_NONCE
      ) {
        return;
      }
      if (ev.data.reqId !== reqId) return;
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      resolve(ev.data.result || null);
    };

    window.addEventListener("message", onMsg);
    try {
      video.dataset.fgInspect = reqId;
      window.postMessage(
        { __fluxgetInspectActiveVideo: true, reqId, __fluxgetNonce: PAGE_NONCE },
        "*"
      );
    } catch {
      if (!done) {
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve(null);
      }
    }
  });
}

function getVideoState(video) {
  let st = videoStateMap.get(video);
  if (!st) {
    st = {
      userInteracted: false,
      hovered: false,
      listenersAttached: false,
      lastSrc: video.currentSrc || video.src || "",
      hasTopRightControl: false,
      topRightLockKey: "",
    };
    videoStateMap.set(video, st);
  }
  return st;
}

function handleVideoSourceMutation(video, reason) {
  if (!video) return;
  const st = getVideoState(video);
  const nextSrc = video.currentSrc || video.src || "";
  if (IS_YOUTUBE) {
    if (st.lastSrc !== nextSrc) {
      st.hasTopRightControl = false;
      st.topRightLockKey = "";
    }
    st.lastSrc = nextSrc;
    if (activeFloatingBar && activeFloatingBar.__getVideo?.() === video) {
      activeFloatingBar.__scheduleEagerProbe?.(300);
    }
    return;
  }
  if (reason === "emptied" || (nextSrc && st.lastSrc && nextSrc !== st.lastSrc)) {
    st.lastSrc = nextSrc;
    st.hasTopRightControl = false;
    st.topRightLockKey = "";
    const bar = attachedBars.get(video) || activeFloatingBar;
    if (bar && typeof bar.__invalidateProbes === "function") {
      bar.__invalidateProbes(true);
    }
    resetCapturedStreamsAndProbes(reason || "source-switch");
    if (bar && typeof bar.__scheduleEagerProbe === "function" && video.isConnected) {
      bar.__scheduleEagerProbe(320);
    }
  } else if (nextSrc && !st.lastSrc) {
    st.lastSrc = nextSrc;
    if (activeFloatingBar && activeFloatingBar.__getVideo?.() === video) {
      activeFloatingBar.__scheduleEagerProbe?.(300);
    }
  }
}

function attachVideoLifecycleListeners(video) {
  const st = getVideoState(video);
  if (st.listenersAttached) return;
  st.listenersAttached = true;

  const markInteracted = () => {
    st.userInteracted = true;
    lastActiveVideo = video;
    scheduleReposition();
  };

  video.addEventListener("play", () => {
    // Only mark user-opened/active on non-muted playback or dedicated video routes or after user click
    if (!video.muted || DEDICATED_VIDEO_ROUTE_REGEX.test(window.location.href)) {
      st.userInteracted = true;
      lastActiveVideo = video;
    }
    scheduleReposition();
  });

  video.addEventListener("volumechange", () => {
    if (!video.muted && !video.paused) {
      markInteracted();
    }
  });

  video.addEventListener("click", markInteracted, true);
  video.addEventListener("emptied", () => {
    handleVideoSourceMutation(video, "video-emptied");
    scheduleReposition();
  });
  video.addEventListener("loadstart", () => {
    handleVideoSourceMutation(video, "source-switch");
  });
  video.addEventListener("loadedmetadata", () => {
    handleVideoSourceMutation(video, "loadedmetadata");
    scheduleReposition();
  });
  video.addEventListener("loadeddata", scheduleReposition);
  video.addEventListener("ended", scheduleReposition);
  video.addEventListener("pause", scheduleReposition);

  video.addEventListener("mouseenter", () => {
    if (hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    st.hovered = true;
    hoveredVideo = video;
    scheduleReposition();
  });

  video.addEventListener("mouseleave", () => {
    hoverLeaveTimer = setTimeout(() => {
      st.hovered = false;
      if (hoveredVideo === video) hoveredVideo = null;
      scheduleReposition();
    }, 450);
  });

  if (IS_RUSSIAN_SITE) {
    const container = getVideoContainer(video);
    if (container && container !== video && !attachedContainers.has(container)) {
      attachedContainers.add(container);
      container.addEventListener("click", markInteracted, true);
      container.addEventListener("mouseenter", () => {
        if (hoverLeaveTimer) {
          clearTimeout(hoverLeaveTimer);
          hoverLeaveTimer = null;
        }
        st.hovered = true;
        hoveredVideo = video;
        scheduleReposition();
      });
      container.addEventListener("mouseleave", () => {
        hoverLeaveTimer = setTimeout(() => {
          st.hovered = false;
          if (hoveredVideo === video) hoveredVideo = null;
          scheduleReposition();
        }, 450);
      });
    }
  }
}

function isDecorativeAnimation(video) {
  const hasControls = video.controls || video.hasAttribute("controls");
  const isLoopingMuted = video.muted && (video.loop || video.hasAttribute("loop")) && !hasControls;
  const dur = Number.isFinite(video.duration) ? video.duration : 0;

  // Short silent looping clips without controls are almost always UI animations/GIF replacements
  if (isLoopingMuted && dur > 0 && dur <= 8) {
    return true;
  }

  const cs = window.getComputedStyle(video);
  // Background/decorative video with pointer-events: none and no controls
  if (cs.pointerEvents === "none" && video.muted && !hasControls && !VIDEO_PLATFORM_REGEX.test(window.location.hostname)) {
    return true;
  }

  // Non-video-platform muted autoplay loop without controls and without audio track
  if (isLoopingMuted && !VIDEO_PLATFORM_REGEX.test(window.location.hostname)) {
    const hasDecodedAudio =
      typeof video.webkitAudioDecodedByteCount === "number"
        ? video.webkitAudioDecodedByteCount > 0
        : true;
    const hasAudioTracks =
      video.audioTracks && typeof video.audioTracks.length === "number"
        ? video.audioTracks.length > 0
        : true;
    if (!hasDecodedAudio || !hasAudioTracks) {
      return true;
    }
    if (dur === 0 || dur <= 15) {
      return true;
    }
  }

  return false;
}

const OVERFLOW_CLIP_VALUES = new Set(["hidden", "clip", "scroll", "auto"]);

function getVisiblePlayerRect(el) {
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  if (!el || !el.isConnected) {
    return { rawRect: null, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  let rawRect;
  try {
    rawRect = el.getBoundingClientRect();
  } catch {
    return { rawRect: null, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  let left = Math.max(0, rawRect.left);
  let top = Math.max(0, rawRect.top);
  let right = Math.min(vw, rawRect.right);
  let bottom = Math.min(vh, rawRect.bottom);

  let cur = el.parentElement;
  if (!cur) {
    const root = el.getRootNode ? el.getRootNode() : null;
    cur = root && root.host ? root.host : null;
  }

  for (let depth = 0; depth < 32 && cur; depth++) {
    if (cur === document.body || cur === document.documentElement) break;
    let cs = null;
    try {
      cs = window.getComputedStyle(cur);
    } catch {}
    if (cs) {
      if (cs.display === "none" || cs.visibility === "hidden") {
        return { rawRect, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      }
      if (cs.display !== "contents") {
        const clipX =
          OVERFLOW_CLIP_VALUES.has(cs.overflow) ||
          OVERFLOW_CLIP_VALUES.has(cs.overflowX);
        const clipY =
          OVERFLOW_CLIP_VALUES.has(cs.overflow) ||
          OVERFLOW_CLIP_VALUES.has(cs.overflowY);
        if (clipX || clipY) {
          let ar = null;
          try {
            ar = cur.getBoundingClientRect();
          } catch {}
          if (ar) {
            if (clipX) {
              left = Math.max(left, ar.left);
              right = Math.min(right, ar.right);
            }
            if (clipY) {
              top = Math.max(top, ar.top);
              bottom = Math.min(bottom, ar.bottom);
            }
          }
        }
      }
    }
    if (cur.parentElement) {
      cur = cur.parentElement;
    } else {
      const root = cur.getRootNode ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
    }
  }

  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { rawRect, left, top, right, bottom, width, height };
}

function getVisibleRectMetrics(el) {
  const vr = getVisiblePlayerRect(el);
  return {
    rect: vr.rawRect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    visLeft: vr.left,
    visTop: vr.top,
    visRight: vr.right,
    visBottom: vr.bottom,
    visWidth: vr.width,
    visHeight: vr.height,
  };
}

function isVideoOccluded(video, metrics) {
  const cx = metrics.visLeft + metrics.visWidth / 2;
  const cy = metrics.visTop + metrics.visHeight / 2;
  if (cx <= 0 || cy <= 0 || cx >= window.innerWidth || cy >= window.innerHeight) {
    return true;
  }
  const hit = document.elementFromPoint(cx, cy);
  if (!hit) return true;
  if (hit === video || video.contains(hit)) return false;
  if (hit.closest && hit.closest(".fluxget-external-bar")) return false;

  // Allow transparent player overlay controls inside the same bounded player wrapper
  const hitRect = hit.getBoundingClientRect();
  const coversVideoArea =
    Math.abs(hitRect.width - metrics.rect.width) < 120 &&
    Math.abs(hitRect.height - metrics.rect.height) < 120;
  if (coversVideoArea) return false;

  // Also check if hit shares a compact player container with the video
  let p = video.parentElement;
  for (let depth = 0; depth < 5 && p && p !== document.body; depth++) {
    if (p.contains(hit)) {
      const pRect = p.getBoundingClientRect();
      if (pRect.width <= metrics.rect.width + 140 && pRect.height <= metrics.rect.height + 140) {
        return false;
      }
      break;
    }
    p = p.parentElement;
  }

  return true;
}

function isVideoAllowedInFullscreen(video) {
  const fs = document.fullscreenElement;
  if (!fs) return true;
  if (!video) return false;
  return fs === video || (typeof fs.contains === "function" && fs.contains(video));
}

function isEligibleVideo(video) {
  if (!video.isConnected) return false;
  if (video.dataset.fluxgetDismissed === "1") return false;
  if (!isVideoAllowedInFullscreen(video)) return false;
  if (!ON_PLATFORM && (video.hasAttribute("aria-hidden") || video.closest("[aria-hidden='true']"))) {
    return false;
  }

  const isTabMode = extensionPrefs.videoButtonStyle !== "watermark";
  const cs = window.getComputedStyle(video);
  if (cs.display === "none" || cs.visibility === "hidden") {
    return false;
  }
  if (!isTabMode && !IS_TIKTOK && parseFloat(cs.opacity || "1") < 0.1) {
    return false;
  }

  const metrics = getVisibleRectMetrics(video);
  if (metrics.rect.width < 150 || metrics.rect.height < 95) return false;
  if (metrics.visWidth < 8 || metrics.visHeight < 8) return false;

  if (isDecorativeAnimation(video)) return false;

  if (isTabMode) {
    // Tab Mode: never hide/unmount based on elementFromPoint() occlusion, video.paused,
    // video.currentTime > 0, or player control visibility.
    return true;
  }

  // Must actually have loaded a playable media frame & source in watermark mode
  const hasSrc = Boolean(video.currentSrc || video.src || video.querySelector("source[src]"));
  if (!ON_PLATFORM && !hasSrc) return false;
  const minReadyState = IS_TIKTOK ? 0 : ON_PLATFORM ? 1 : 2;
  if (video.readyState < minReadyState) return false;

  const onDedicatedPlatformPage = ON_PLATFORM && DEDICATED_VIDEO_ROUTE_REGEX.test(window.location.href);
  if (!onDedicatedPlatformPage && !IS_TIKTOK && !IS_RUSSIAN_SITE && isVideoOccluded(video, metrics)) return false;

  const st = getVideoState(video);
  const bar = attachedBars.get(video);
  const menuOpen = bar && bar.querySelector(".fluxget-quality-menu")?.style.display === "block";

  if (menuOpen || st.hovered || hoveredVideo === video) {
    return true;
  }

  if (IS_VK) {
    return metrics.visWidth >= 180 && metrics.visHeight >= 130;
  }

  if (IS_RUSSIAN_SITE) {
    return !video.paused || video.currentTime > 0 || st.userInteracted;
  }

  if (IS_TIKTOK) {
    return metrics.visWidth >= 150 && metrics.visHeight >= 95 && (hasSrc || video.readyState >= 1 || !video.paused);
  }

  const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
  const isDedicatedPage = DEDICATED_VIDEO_ROUTE_REGEX.test(window.location.href);

  if (isDedicatedPage) {
    return isPlaying || (st.userInteracted && lastActiveVideo === video);
  }

  if (isPlaying && (!video.muted || video.controls || st.userInteracted)) {
    return true;
  }
  if (st.userInteracted && lastActiveVideo === video) {
    return true;
  }

  return false;
}

function collectCandidateUrlsFromDom(video) {
  const sourceUrls = [];
  if (video.currentSrc && !video.currentSrc.startsWith("blob:")) {
    sourceUrls.push(video.currentSrc);
  }
  if (video.src && !video.src.startsWith("blob:") && !sourceUrls.includes(video.src)) {
    sourceUrls.push(video.src);
  }
  video.querySelectorAll("source").forEach((srcEl) => {
    const u = srcEl.src || srcEl.getAttribute("src") || "";
    if (u && /^https?:\/\//i.test(u) && !sourceUrls.includes(u)) {
      sourceUrls.push(u);
    }
  });

  const metaUrls = [];
  const metaSelectors = [
    'meta[property="og:video:secure_url"]',
    'meta[property="og:video:url"]',
    'meta[property="og:video"]',
    'meta[name="twitter:player:stream"]',
  ];
  metaSelectors.forEach((sel) => {
    document.querySelectorAll(sel).forEach((el) => {
      const content = el.getAttribute("content") || "";
      if (/^https?:\/\//i.test(content) && !metaUrls.includes(content)) {
        metaUrls.push(content);
      }
    });
  });

  return { sourceUrls, metaUrls };
}

function resolvePlayerContainerElement(video) {
  if (!video || !video.isConnected) return video;
  let videoRect;
  try {
    videoRect = video.getBoundingClientRect();
  } catch {
    return video;
  }
  if (!videoRect || videoRect.width <= 0 || videoRect.height <= 0) return video;

  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  const videoIsFullViewport = vw > 0 && vh > 0 && videoRect.width >= vw * 0.96 && videoRect.height >= vh * 0.96;

  let playerEl = video;
  let cur = video.parentElement;
  if (!cur) {
    const root = video.getRootNode ? video.getRootNode() : null;
    cur = root && root.host ? root.host : null;
  }

  for (let depth = 0; depth < 14 && cur; depth++) {
    if (cur === document.body || cur === document.documentElement) break;
    const tag = (cur.tagName || "").toUpperCase();
    if (tag === "MAIN" || tag === "YTD-APP" || tag === "BODY" || tag === "HTML") break;

    let pCs = null;
    try {
      pCs = window.getComputedStyle(cur);
    } catch {}
    if (pCs) {
      if (pCs.display === "none" || pCs.visibility === "hidden") break;
      if (pCs.display === "contents") {
        cur = cur.parentElement || (cur.getRootNode?.()?.host ?? null);
        continue;
      }
    }

    let pRect = null;
    try {
      pRect = cur.getBoundingClientRect();
    } catch {}
    if (!pRect) break;

    // Skip layout-collapsed positioning wrappers (e.g. 0-height relative shells around absolute video)
    if (pRect.width <= 1 || pRect.height <= 1) {
      cur = cur.parentElement || (cur.getRootNode?.()?.host ?? null);
      continue;
    }

    if (!videoIsFullViewport && vw > 0 && vh > 0 && pRect.width >= vw * 0.96 && pRect.height >= vh * 0.96) {
      break;
    }

    if (
      Math.abs(pRect.width - videoRect.width) <= 12 &&
      Math.abs(pRect.height - videoRect.height) <= 12
    ) {
      playerEl = cur;
      cur = cur.parentElement || (cur.getRootNode?.()?.host ?? null);
      continue;
    }
    break;
  }

  return playerEl;
}

function getTopRightObstructionLockKey(video) {
  if (IS_YOUTUBE) {
    return getYoutubeRouteIdentity();
  }
  if (IS_DAILYMOTION || /dailymotion\.com|dai\.ly/i.test(window.location.href)) {
    const dmId = resolveDailymotionVideoIdFromContext(video);
    return dmId ? `dm:${dmId}` : window.location.href;
  }
  return `${window.location.href}|${video?.currentSrc || video?.src || ""}`;
}

function isDomElementRenderedInVideoCorner(el) {
  if (!el || el.closest?.(".fluxget-external-bar")) return null;
  const cs = window.getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden") return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 2 || r.height <= 2) return null;
  return r;
}

function resolveTopRightObstruction(video, rect) {
  if (!video || !rect) return null;
  const st = getVideoState(video);
  const lockKey = getTopRightObstructionLockKey(video);
  if (st.topRightLockKey && st.topRightLockKey !== lockKey) {
    st.hasTopRightControl = false;
  }
  st.topRightLockKey = lockKey;

  // Latch permanently for the active video so mouseout fade-outs never snap the icon back to top-right
  if (st.hasTopRightControl) {
    return "right";
  }

  try {
    const midX = rect.left + rect.width / 2;

    if (IS_YOUTUBE) {
      const playerRoot = video.closest?.(".html5-video-player") || document;
      // Do NOT check opacity — YouTube fades .ytp-chrome-top to opacity:0 when idle
      const cardEls = playerRoot.querySelectorAll?.(".ytp-cards-button, .ytp-cards-teaser") || [];
      for (const cardEl of cardEls) {
        const cRect = isDomElementRenderedInVideoCorner(cardEl);
        if (!cRect) continue;
        const cCenterX = cRect.left + cRect.width / 2;
        if (cCenterX >= midX) {
          st.hasTopRightControl = true;
          return "right";
        }
      }

      const topBtns = playerRoot.querySelector?.(".ytp-chrome-top-buttons");
      if (topBtns) {
        const tbRect = isDomElementRenderedInVideoCorner(topBtns);
        if (tbRect && tbRect.width > 4 && tbRect.height > 4) {
          const tbCenterX = tbRect.left + tbRect.width / 2;
          if (tbCenterX >= midX) {
            st.hasTopRightControl = true;
            return "right";
          }
          return "left";
        }
      }
      return null;
    }

    if (IS_TIKTOK) {
      const playerRoot =
        video.closest?.(
          '[data-e2e="recommend-list-item-container"], [data-e2e="browse-video"], [class*="DivPlayerContainer"], [class*="DivVideoWrapper"]'
        ) || getVideoContainer(video) || document;
      const muteControls =
        playerRoot.querySelectorAll?.(
          '[data-e2e*="mute" i], [data-e2e*="volume" i], button[aria-label*="mute" i], button[aria-label*="volume" i], [role="button"][aria-label*="mute" i], [role="button"][aria-label*="volume" i], button[title*="mute" i], button[title*="volume" i]'
        ) || [];
      const topLimit = rect.top + Math.max(100, rect.height * 0.4);
      for (const control of muteControls) {
        const controlRect = isDomElementRenderedInVideoCorner(control);
        if (!controlRect || controlRect.width > 96 || controlRect.height > 96) continue;
        const centerX = controlRect.left + controlRect.width / 2;
        const centerY = controlRect.top + controlRect.height / 2;
        if (centerX >= rect.left + rect.width * 0.55 && centerY <= topLimit) {
          st.hasTopRightControl = true;
          return "right";
        }
      }
      return null;
    }

    const isDailymotionContext =
      IS_DAILYMOTION ||
      /dailymotion\.com\/player/i.test(window.location.href) ||
      Boolean(video.closest?.('[class*="dmp_"], [id*="dmp_"]'));

    if (isDailymotionContext) {
      const dmRoot =
        video.closest?.('[class*="dmp_Player"], [class*="dmp_"], [class*="player" i], [id*="player" i]') ||
        getVideoContainer(video) ||
        document;
      const upperThresholdY = rect.top + Math.max(96, rect.height * 0.42);
      const gearSelectors = [
        ".dmp_SettingsButton",
        ".dmp_Button--settings",
        '[class*="SettingsButton" i]',
        'button[aria-label*="Settings" i]',
        'button[aria-label*="Quality" i]',
        'button[title*="Settings" i]',
        'button[title*="Quality" i]',
        '[role="button"][aria-label*="Settings" i]',
        '[role="button"][aria-label*="Quality" i]',
      ].join(", ");

      const candidates = dmRoot.querySelectorAll?.(gearSelectors) || [];
      for (const el of candidates) {
        const r = isDomElementRenderedInVideoCorner(el);
        if (!r || r.width < 8 || r.height < 8) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx >= midX && cy <= upperThresholdY) {
          st.hasTopRightControl = true;
          return "right";
        }
      }

      const cornerBtns = dmRoot.querySelectorAll?.('button, [role="button"]') || [];
      const cornerLeft = Math.max(midX, rect.right - Math.max(120, rect.width * 0.25));
      for (const btn of cornerBtns) {
        const r = isDomElementRenderedInVideoCorner(btn);
        if (!r || r.width < 10 || r.height < 10 || r.width > 72 || r.height > 72) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx >= cornerLeft && cy >= rect.top - 8 && cy <= upperThresholdY) {
          st.hasTopRightControl = true;
          return "right";
        }
      }
    }
  } catch {
    return st.hasTopRightControl ? "right" : null;
  }
  return null;
}

function parseRgbBrightness(colorStr) {
  const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?))?\s*\)$/i.exec(
    String(colorStr || "").trim()
  );
  if (!m) return null;
  const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
  if (!Number.isFinite(alpha) || alpha <= 0.15) return null;
  const r = parseFloat(m[1]);
  const g = parseFloat(m[2]);
  const b = parseFloat(m[3]);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isPlayerContainerElement(el, video, videoRect) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "VIDEO" || tag === "MAIN" || tag === "YTD-APP") return tag === "VIDEO";
  const meta = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
  if (/(?:player|video|vp-|vjs-|jw-|plyr|html5-video|mejs|xgplayer|dplayer|artplayer|shaka|media-wrapper|embed)/i.test(meta)) {
    return true;
  }
  if (videoRect && videoRect.width > 0 && videoRect.height > 0) {
    try {
      const r = el.getBoundingClientRect();
      if (Math.abs(r.width - videoRect.width) <= 48 && Math.abs(r.height - videoRect.height) <= 48) {
        return true;
      }
    } catch {}
  }
  return false;
}

function isSurfaceDarkForVideo(video) {
  try {
    const docEl = document.documentElement;
    const bodyEl = document.body;
    const ytdApp = document.querySelector("ytd-app");

    // 1. Explicit Host Theme Signals
    if (
      docEl?.hasAttribute("dark") ||
      bodyEl?.hasAttribute("dark") ||
      ytdApp?.hasAttribute("dark") ||
      docEl?.classList?.contains("dark") ||
      bodyEl?.classList?.contains("dark")
    ) {
      return true;
    }

    for (const el of [docEl, bodyEl]) {
      if (!el) continue;
      for (const attr of ["data-theme", "data-bs-theme", "data-color-mode"]) {
        const val = (el.getAttribute(attr) || "").toLowerCase();
        if (!val) continue;
        if (val.includes("dark") || val.includes("night")) return true;
        if (val.includes("light")) return false;
      }
    }

    for (const el of [docEl, bodyEl]) {
      if (!el) continue;
      const csScheme = (window.getComputedStyle(el).colorScheme || "").toLowerCase();
      if (csScheme) {
        const hasDark = /\bdark\b/.test(csScheme);
        const hasLight = /\blight\b/.test(csScheme);
        if (hasDark && !hasLight) return true;
        if (hasLight && !hasDark) return false;
      }
    }

    // 2. Surrounding Page Luminance (skipping the black <video> player box)
    let videoRect = null;
    try {
      videoRect = video?.getBoundingClientRect?.() || null;
    } catch {}

    const candidates = [];
    const seen = new Set();
    let cur = video?.parentElement || null;
    let steps = 0;
    while (cur && steps < 18) {
      steps++;
      if (!seen.has(cur) && !isPlayerContainerElement(cur, video, videoRect)) {
        seen.add(cur);
        candidates.push(cur);
      }
      cur = cur.parentElement;
    }
    for (const extra of [
      document.querySelector("main"),
      document.getElementById("app"),
      document.getElementById("root"),
      ytdApp,
      bodyEl,
      docEl,
    ]) {
      if (extra && !seen.has(extra)) {
        seen.add(extra);
        candidates.push(extra);
      }
    }

    for (const el of candidates) {
      if (!el) continue;
      const brightness = parseRgbBrightness(window.getComputedStyle(el).backgroundColor);
      if (brightness !== null) {
        return brightness < 128;
      }
    }
  } catch {}

  // 3. Indeterminate/transparent page -> fall back to FluxGet's active desktop theme
  return extensionPrefs.desktopTheme !== "light";
}

function hasVisibleOccluderPaint(el) {
  if (!el) return false;
  try {
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "IFRAME" || tag === "IMG" || tag === "VIDEO" || tag === "CANVAS" || tag === "SVG") {
      return true;
    }
    const role = (el.getAttribute?.("role") || "").toLowerCase();
    if (role === "dialog" || role === "alertdialog" || role === "navigation" || role === "banner") {
      return true;
    }
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    if (parseFloat(cs.opacity || "1") <= 0.02) return false;
    const bg = (cs.backgroundColor || "").trim().toLowerCase();
    let hasBgColor = false;
    if (bg && bg !== "transparent") {
      const m = /^rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(bg);
      if (m) {
        const a = m[1] !== undefined ? parseFloat(m[1]) : 1;
        if (Number.isFinite(a) && a > 0.04) hasBgColor = true;
      } else {
        hasBgColor = true;
      }
    }
    const hasBgImg = Boolean(cs.backgroundImage && cs.backgroundImage !== "none");
    const hasBackdrop = Boolean(
      (cs.backdropFilter && cs.backdropFilter !== "none") ||
        (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none")
    );
    const hasText = Boolean(el.childNodes && Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim()));
    return hasBgColor || hasBgImg || hasBackdrop || hasText;
  } catch {
    return false;
  }
}

function findExternalOccluderAtPoint(x, y, video, playerEl, playerRect) {
  if (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight) {
    return { occluded: true, el: null };
  }
  let stack;
  try {
    stack = document.elementsFromPoint(x, y);
  } catch {
    return { occluded: false, el: null };
  }
  if (!Array.isArray(stack) || stack.length === 0) {
    return { occluded: false, el: null };
  }

  for (const hit of stack) {
    if (!hit) continue;
    if (hit === document.documentElement || hit === document.body) {
      break;
    }
    if (hit.closest && (hit.closest(`#${PORTAL_ID}`) || hit.closest(".fluxget-external-bar"))) {
      continue;
    }
    if (hit === video || video.contains(hit)) {
      break;
    }
    if (playerEl && (hit === playerEl || playerEl.contains(hit))) {
      break;
    }
    if (hit.contains(video)) {
      // Nearest ancestor containing the video -> we've reached the video's layer
      break;
    }

    // Ignore internal transparent overlay / compact player-control siblings wrapping the same player bounds
    let insideCompactPlayerParent = false;
    let p = video.parentElement;
    for (let depth = 0; depth < 5 && p && p !== document.body && p !== document.documentElement; depth++) {
      if (p.contains(hit)) {
        try {
          const pRect = p.getBoundingClientRect();
          if (
            pRect.width <= playerRect.width + 90 &&
            pRect.height <= playerRect.height + 90
          ) {
            insideCompactPlayerParent = true;
          }
        } catch {}
        break;
      }
      p = p.parentElement;
    }
    if (insideCompactPlayerParent) {
      break;
    }

    if (hasVisibleOccluderPaint(hit)) {
      return { occluded: true, el: hit };
    }
  }

  return { occluded: false, el: null };
}

function computeOverlayVisibleClip(rawLeft, rawTop, barWidth, barHeight, visibleRect, video, playerEl, playerRect) {
  let left = Math.max(rawLeft, visibleRect.left);
  let top = Math.max(rawTop, visibleRect.top);
  let right = Math.min(rawLeft + barWidth, visibleRect.right);
  let bottom = Math.min(rawTop + barHeight, visibleRect.bottom);

  if (right - left <= 2 || bottom - top <= 2) {
    return { visible: false, clipTop: barHeight, clipRight: barWidth, clipBottom: barHeight, clipLeft: barWidth };
  }

  // Sample a 5x5 grid across the currently unclipped intersection to detect external covering elements
  // (e.g. sticky headers, cookie banners, modals, sidebars) and clip/hide cleanly as part of the video.
  const cols = 5;
  const rows = 5;
  let freeCount = 0;
  let freeMinX = Infinity;
  let freeMinY = Infinity;
  let freeMaxX = -Infinity;
  let freeMaxY = -Infinity;
  const occluders = new Set();

  const spanW = right - left;
  const spanH = bottom - top;
  for (let r = 0; r < rows; r++) {
    const py = top + ((r + 0.5) / rows) * spanH;
    for (let c = 0; c < cols; c++) {
      const px = left + ((c + 0.5) / cols) * spanW;
      const res = findExternalOccluderAtPoint(px, py, video, playerEl, playerRect);
      if (res.occluded) {
        if (res.el) occluders.add(res.el);
      } else {
        freeCount++;
        if (px < freeMinX) freeMinX = px;
        if (py < freeMinY) freeMinY = py;
        if (px > freeMaxX) freeMaxX = px;
        if (py > freeMaxY) freeMaxY = py;
      }
    }
  }

  if (freeCount === 0) {
    return { visible: false, clipTop: barHeight, clipRight: barWidth, clipBottom: barHeight, clipLeft: barWidth };
  }

  if (occluders.size > 0) {
    const stepX = spanW / cols;
    const stepY = spanH / rows;
    let exactApplied = false;
    for (const occ of occluders) {
      let er = null;
      try {
        er = occ.getBoundingClientRect();
      } catch {}
      if (!er) continue;
      // Full horizontal band overlap -> exact vertical edge clip (e.g. sticky top navbar or bottom bar)
      if (er.left <= left + 1.5 && er.right >= right - 1.5) {
        if (er.top <= top + 1.5 && er.bottom > top) {
          top = Math.max(top, er.bottom);
          exactApplied = true;
        }
        if (er.bottom >= bottom - 1.5 && er.top < bottom) {
          bottom = Math.min(bottom, er.top);
          exactApplied = true;
        }
      }
      // Full vertical band overlap -> exact horizontal edge clip (e.g. side drawer or floating sidebar)
      if (er.top <= top + 1.5 && er.bottom >= bottom - 1.5) {
        if (er.left <= left + 1.5 && er.right > left) {
          left = Math.max(left, er.right);
          exactApplied = true;
        }
        if (er.right >= right - 1.5 && er.left < right) {
          right = Math.min(right, er.left);
          exactApplied = true;
        }
      }
    }
    if (!exactApplied && freeCount < cols * rows) {
      // Corner/irregular overlap fallback: snap clip bounds tightly to unoccluded grid span
      left = Math.max(left, freeMinX - stepX * 0.5);
      right = Math.min(right, freeMaxX + stepX * 0.5);
      top = Math.max(top, freeMinY - stepY * 0.5);
      bottom = Math.min(bottom, freeMaxY + stepY * 0.5);
    }
  }

  if (right - left <= 2 || bottom - top <= 2) {
    return { visible: false, clipTop: barHeight, clipRight: barWidth, clipBottom: barHeight, clipLeft: barWidth };
  }

  return {
    visible: true,
    clipTop: Math.max(0, top - rawTop),
    clipRight: Math.max(0, rawLeft + barWidth - right),
    clipBottom: Math.max(0, rawTop + barHeight - bottom),
    clipLeft: Math.max(0, left - rawLeft),
  };
}

function getTopStickyHeaderBottom(sampleX, maxTopY) {
  if (maxTopY <= 4 || typeof document.elementFromPoint !== "function") return 4;
  try {
    const cx = Math.max(8, Math.min(window.innerWidth - 8, sampleX));
    const el = document.elementFromPoint(cx, 6);
    if (!el) return 4;
    let cur = el;
    for (let i = 0; i < 6 && cur && cur !== document.body && cur !== document.documentElement; i++) {
      if (cur.id === PORTAL_ID || cur.classList?.contains("fluxget-external-bar")) {
        cur = cur.parentElement;
        continue;
      }
      const st = window.getComputedStyle(cur);
      if (st.position === "fixed" || st.position === "sticky") {
        const r = cur.getBoundingClientRect();
        if (r.top <= 10 && r.bottom > 0 && r.bottom <= 160 && r.width >= window.innerWidth * 0.45) {
          return Math.max(4, Math.ceil(r.bottom) + 4);
        }
      }
      cur = cur.parentElement;
    }
  } catch {}
  return 4;
}

function positionBarOutsideVideo(video, bar) {
  if (!video || !video.isConnected) {
    destroyFloatingBar(bar);
    return false;
  }
  const styleMode = extensionPrefs.videoButtonStyle === "tab" ? "tab" : "watermark";
  const cs = window.getComputedStyle(video);
  if (cs.display === "none" || cs.visibility === "hidden") {
    bar.__closeTransientPopovers?.();
    bar.style.display = "none";
    return false;
  }
  if (styleMode === "watermark" && !IS_TIKTOK && parseFloat(cs.opacity || "1") < 0.1) {
    destroyFloatingBar(bar);
    return false;
  }

  const videoMetrics = getVisiblePlayerRect(video);
  const videoRect = videoMetrics.rawRect;
  if (
    !videoRect ||
    videoRect.width < 150 ||
    videoRect.height < 95 ||
    videoMetrics.width <= 0 ||
    videoMetrics.height <= 0
  ) {
    bar.__closeTransientPopovers?.();
    bar.style.display = "none";
    return false;
  }

  const inFullscreen = Boolean(document.fullscreenElement && isVideoAllowedInFullscreen(video));
  const autoIsDark = inFullscreen ? true : isSurfaceDarkForVideo(video);
  const tabThemePref = extensionPrefs.videoTabTheme;
  const isDark =
    styleMode === "tab"
      ? tabThemePref === "light"
        ? false
        : tabThemePref === "dark"
        ? true
        : autoIsDark
      : autoIsDark;
  const menu = bar.querySelector(".fluxget-quality-menu");

  const playerEl = resolvePlayerContainerElement(video);
  const playerMetrics =
    playerEl && playerEl !== video ? getVisiblePlayerRect(playerEl) : videoMetrics;
  const visibleRect =
    playerMetrics.rawRect &&
    playerMetrics.rawRect.width >= 150 &&
    playerMetrics.rawRect.height >= 95
      ? playerMetrics
      : videoMetrics;
  if (visibleRect.width <= 0 || visibleRect.height <= 0) {
    bar.__closeTransientPopovers?.();
    bar.style.display = "none";
    return false;
  }
  const playerRect = visibleRect.rawRect || videoRect;

  // Hide when the video frame itself is scrolled completely outside the viewport
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 720;
  if (
    playerRect.bottom < 24 ||
    playerRect.top > vh - 24 ||
    playerRect.right < 24 ||
    playerRect.left > vw - 24
  ) {
    bar.__closeTransientPopovers?.();
    bar.style.display = "none";
    return false;
  }

  bar.style.position = "fixed";
  bar.style.display = "flex";

  const effectiveCorner = extensionPrefs.watermarkCorner === "right" ? "right" : "left";
  const defaultW = styleMode === "watermark" ? 32 : 152;
  const defaultH = styleMode === "watermark" ? 32 : 26;
  const barWidth = bar.__getSurfaceSize?.().width || bar.offsetWidth || defaultW;
  const barHeight = bar.__getSurfaceSize?.().height || bar.offsetHeight || defaultH;

  const GAP = 6;
  const horizontalMargin = 4;
  let rawLeft =
    effectiveCorner === "right" ? playerRect.right - barWidth : playerRect.left;
  rawLeft = Math.max(horizontalMargin, Math.min(vw - barWidth - horizontalMargin, rawLeft));

  const topSafeEdge = inFullscreen
    ? 8
    : playerRect.top < 180
    ? getTopStickyHeaderBottom(rawLeft + barWidth / 2, playerRect.top)
    : 4;
  const barTopAbove = playerRect.top - barHeight - GAP;
  const barTopBelow = playerRect.bottom + GAP;

  let rawTop = barTopAbove;
  let placement = "above";
  let inward = false;

  if (inFullscreen) {
    // Fullscreen fallback: subtle corner pill inside top edge
    placement = "fullscreen";
    inward = true;
    rawTop = Math.max(playerRect.top + 12, 12);
    rawLeft =
      effectiveCorner === "right"
        ? Math.min(vw - barWidth - 12, playerRect.right - barWidth - 12)
        : Math.max(12, playerRect.left + 12);
  } else if (barTopAbove >= topSafeEdge) {
    // Default: strictly outside and directly above the video frame
    placement = "above";
    inward = false;
    rawTop = barTopAbove;
  } else if (barTopBelow + barHeight <= vh - 4) {
    // Fallback 1: no room above — place directly below the video frame (still outside)
    placement = "below";
    inward = false;
    rawTop = barTopBelow;
  } else {
    // Fallback 2: viewport-filling video with no room above or below — subtle top inner corner
    placement = "fallback-inset";
    inward = true;
    rawTop = Math.max(playerRect.top + 8, topSafeEdge + 2);
    rawLeft =
      effectiveCorner === "right"
        ? Math.min(vw - barWidth - 8, playerRect.right - barWidth - 8)
        : Math.max(8, playerRect.left + 8);
  }

  bar.setAttribute("data-fluxget-placement", placement);
  bar.__applyAppearance?.({
    mode: styleMode,
    isDark,
    inward,
    corner: effectiveCorner,
  });

  // Only apply overlay clipping when actually rendered inside the video frame as a fallback
  if (inward) {
    const clipRes = computeOverlayVisibleClip(
      rawLeft,
      rawTop,
      barWidth,
      barHeight,
      visibleRect,
      video,
      playerEl,
      playerRect
    );
    if (!clipRes.visible) {
      bar.__closeTransientPopovers?.();
      bar.style.display = "none";
      return false;
    }
    bar.__setClipInsets?.(
      clipRes.clipTop,
      clipRes.clipRight,
      clipRes.clipBottom,
      clipRes.clipLeft
    );
  } else {
    bar.__setClipInsets?.(0, 0, 0, 0);
  }

  bar.style.top = `${Math.round(rawTop)}px`;
  bar.style.left = `${Math.round(rawLeft)}px`;
  bar.style.transform = "none";

  if (menu) {
    const openUpward = rawTop + barHeight + 220 > vh && rawTop > 220;
    if (openUpward) {
      menu.style.top = "auto";
      menu.style.bottom = `${barHeight + 6}px`;
    } else {
      menu.style.bottom = "auto";
      menu.style.top = `${barHeight + 6}px`;
    }
    if (effectiveCorner === "right") {
      menu.style.right = "0";
      menu.style.left = "auto";
    } else {
      menu.style.left = "0";
      menu.style.right = "auto";
    }
  }
  return true;
}

// Real title for generic sites: player aria-label, nearest heading, og:title, cleaned document.title
function extractGenericVideoTitle(video) {
  const generic = /^(?:dailymotion\s+video\s+player|video\s*player|media\s*player|player|video|embed|iframe|dailymotion|vimeo|untitled|loading\.*)$/i;
  const pick = (s) => {
    const t = sanitizeVideoFilenameTitle(String(s || "").replace(/\s+/g, " ").trim());
    return t && t.length >= 3 && !generic.test(t) ? t : "";
  };
  let node = video;
  for (let d = 0; d < 6 && node; d++, node = node.parentElement) {
    const t = pick(
      node.getAttribute && (node.getAttribute("aria-label") || node.getAttribute("title") || node.getAttribute("data-title"))
    );
    if (t) return t;
  }
  node = video.parentElement;
  for (let d = 0; d < 8 && node; d++, node = node.parentElement) {
    const h = node.querySelector && node.querySelector("h1, h2, h3, [role='heading']");
    const t = h ? pick(h.textContent) : "";
    if (t) return t;
  }
  for (const sel of ['meta[property="og:title"]', 'meta[name="twitter:title"]', 'meta[itemprop="name"]']) {
    const m = document.querySelector(sel);
    const t = m ? pick(m.getAttribute("content")) : "";
    if (t) return t;
  }
  return pick((document.title || "").replace(/\s*[|\-\u2013\u2014\u2022\u00b7]\s*[^|\-\u2013\u2014\u2022\u00b7]{2,40}$/, ""));
}

function extractDailymotionVideoId(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    const u = new URL(raw, window.location.href);
    const host = u.hostname.toLowerCase();
    const isDmHost = host === "dai.ly" || host.endsWith(".dai.ly") || host === "dailymotion.com" || host.endsWith(".dailymotion.com");
    if (!isDmHost) return "";

    const pathMatch = /\/(?:embed\/|player\/metadata\/)?video\/([a-zA-Z0-9]+)/i.exec(u.pathname);
    if (pathMatch) return pathMatch[1];

    if (host === "dai.ly" || host.endsWith(".dai.ly")) {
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
      } catch {}
    }
  } catch {
    // ignore malformed URL
  }
  return "";
}

function resolveDailymotionVideoIdFromContext(video) {
  const fromHere = extractDailymotionVideoId(window.location.href);
  if (fromHere) return fromHere;

  if (document.referrer) {
    const fromRef = extractDailymotionVideoId(document.referrer);
    if (fromRef) return fromRef;
  }

  try {
    if (window.top && window.top !== window && window.top.location?.href) {
      const fromTop = extractDailymotionVideoId(window.top.location.href);
      if (fromTop) return fromTop;
    }
  } catch {}

  try {
    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      const entries = performance.getEntriesByType("resource");
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i]?.name || "";
        if (!name.includes("dailymotion.com")) continue;
        const m = /dailymotion\.com\/player\/metadata\/video\/([a-zA-Z0-9]+)/i.exec(name);
        if (m) return m[1];
      }
    }
  } catch {}

  for (const sel of [
    'link[rel="canonical"]',
    'meta[property="og:url"]',
    'meta[property="og:video:url"]',
    'meta[property="og:video:secure_url"]',
    'meta[property="og:video"]',
  ]) {
    const val = document.querySelector(sel)?.getAttribute("href") || document.querySelector(sel)?.getAttribute("content") || "";
    const id = extractDailymotionVideoId(val);
    if (id) return id;
  }

  const attrNodes = [video, video?.parentElement, document.querySelector("[data-video], [data-video-id], [data-xid]")].filter(Boolean);
  for (const node of attrNodes) {
    for (const attr of ["data-video", "data-video-id", "data-xid"]) {
      const v = (node.getAttribute?.(attr) || "").trim();
      if (/^[a-zA-Z0-9]{5,16}$/.test(v) && !/^xtv3w$/i.test(v)) return v;
    }
  }

  if (IS_DAILYMOTION) {
    try {
      const scripts = document.querySelectorAll("script:not([src])");
      for (const sc of scripts) {
        const txt = sc.textContent || "";
        if (txt.length > 200000) continue;
        const m =
          /dailymotion\.com\/player\/metadata\/video\/([a-zA-Z0-9]+)/i.exec(txt) ||
          /"xid"\s*:\s*"([a-zA-Z0-9]{5,16})"/i.exec(txt) ||
          /"video_id"\s*:\s*"([a-zA-Z0-9]{5,16})"/i.exec(txt);
        if (m && !/^xtv3w$/i.test(m[1])) return m[1];
      }
    } catch {}
  }

  if (!IS_DAILYMOTION) {
    for (const ifr of document.querySelectorAll('iframe[src*="dailymotion.com"], iframe[src*="dai.ly"]')) {
      const id = extractDailymotionVideoId(ifr.getAttribute("src") || ifr.src || "");
      if (id) return id;
    }
  }

  return "";
}

function resolveVideoPageUrl(video, pageMeta) {
  const here = window.location.href;
  if (IS_YOUTUBE) return here;

  if (IS_DAILYMOTION || /dailymotion\.com\/player/i.test(here)) {
    const dmId =
      extractDailymotionVideoId(pageMeta?.permalink || "") ||
      extractDailymotionVideoId(here) ||
      resolveDailymotionVideoIdFromContext(video);
    if (dmId) {
      return `https://www.dailymotion.com/video/${dmId}`;
    }
  }

  if (pageMeta && typeof pageMeta.permalink === "string" && /^https?:\/\//i.test(pageMeta.permalink)) {
    return pageMeta.permalink;
  }

  // TikTok feed (/ , /following , /explore) often omits the video ID in location.href -> build exact permalink from active card/fiber
  if (IS_TIKTOK) {
    if (/\/video\/\d{10,}/i.test(here)) return here;
    let tikId = pageMeta?.videoId || "";
    let authorHandle = "";
    const container = getVideoContainer(video);
    if (container && container.querySelectorAll) {
      for (const a of container.querySelectorAll("a[href]")) {
        const href = a.href || "";
        if (/tiktok\.com\/@[^/]+\/video\/\d+/i.test(href)) return href;
        const authM = /tiktok\.com\/(@[A-Za-z0-9._-]+)/i.exec(href);
        if (authM && !authorHandle) authorHandle = authM[1];
      }
    }
    if (!tikId) {
      let cur = video;
      for (let d = 0; d < 12 && cur; d++) {
        const snowflakeMatch = (cur.id || "").match(/(\d{15,21})/);
        if (snowflakeMatch) {
          tikId = snowflakeMatch[1];
          break;
        }
        const attr =
          cur.getAttribute?.("data-vid") ||
          cur.getAttribute?.("data-video-id") ||
          cur.getAttribute?.("data-item-id") ||
          "";
        if (/^\d{15,21}$/.test(attr)) {
          tikId = attr;
          break;
        }
        cur = cur.parentElement;
      }
    }
    if (tikId) {
      return `https://www.tiktok.com/${authorHandle || "@_"}/video/${tikId}`;
    }
  }

  // Facebook /watch/ or home feed or reels wrapper without digits -> use active videoId or permalink
  const fbFeedWithoutId =
    IS_FACEBOOK &&
    !/(?:\/(?:reel|reels|videos?)\/(?:[^/?#]+\/)?\d{6,}|[?&]v=\d{6,})/i.test(here);
  if (IS_FACEBOOK && fbFeedWithoutId) {
    if (pageMeta?.videoId && /^\d{6,}$/.test(pageMeta.videoId)) {
      return `https://www.facebook.com/watch/?v=${pageMeta.videoId}`;
    }
  }

  // VK (?z=video-123_456, ?z=clip-123_456, Shadow DOM host or ancestor link)
  if (IS_VK) {
    try {
      const u = new URL(here);
      const z = u.searchParams.get("z") || "";
      const zm = /^(video|clip)(-?\d+_\d+)/i.exec(z);
      if (zm) return `https://vkvideo.ru/${zm[1].toLowerCase()}${zm[2]}`;
      const pm = /\/((?:video|clip)-?\d+_\d+)/i.exec(u.pathname);
      if (pm) return `https://${u.hostname}/${pm[1]}`;
    } catch {}
    let cur = getVideoContainer(video) || video;
    for (let depth = 0; depth < 16 && cur && cur !== document.body; depth++) {
      if (cur.querySelectorAll) {
        for (const a of cur.querySelectorAll("a[href]")) {
          const href = a.href || "";
          const zMatch = /[?&]z=(video|clip)(-?\d+_\d+)/i.exec(href);
          if (zMatch) return `https://vkvideo.ru/${zMatch[1].toLowerCase()}${zMatch[2]}`;
          if (VIDEO_PERMALINK_REGEX.test(href)) return href;
        }
      }
      const dv = cur.getAttribute?.("data-video") || cur.getAttribute?.("data-vid") || "";
      if (/^-?\d+_\d+$/.test(dv)) return `https://vkvideo.ru/video${dv}`;
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = cur.getRootNode ? cur.getRootNode() : null;
        cur = root && root.host ? root.host : null;
      }
    }
  }

  if (!ON_PLATFORM || (DEDICATED_VIDEO_ROUTE_REGEX.test(here) && !fbFeedWithoutId)) return here;
  let node = video;
  for (let depth = 0; depth < 16 && node && node !== document.body; depth++) {
    node = node.parentElement;
    if (!node || !node.querySelectorAll) continue;
    for (const a of node.querySelectorAll("a[href]")) {
      const href = a.href || "";
      if (VIDEO_PERMALINK_REGEX.test(href)) return href;
    }
    if (IS_FACEBOOK) {
      const dv = node.getAttribute?.("data-video-id") || node.getAttribute?.("data-vid") || "";
      if (/^\d{6,}$/.test(dv)) return `https://www.facebook.com/watch/?v=${dv}`;
    }
  }
  return here;
}

// Largest on-screen video, with relaxed checks (used on dedicated video/reel pages)
function pickLargestVisibleVideo(videos) {
  let best = null;
  let bestArea = 0;
  for (const v of videos) {
    if (!v.isConnected || v.dataset.fluxgetDismissed === "1" || !isVideoAllowedInFullscreen(v)) continue;
    const cs = window.getComputedStyle(v);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const m = getVisibleRectMetrics(v);
    if (m.rect.width < 150 || m.rect.height < 95 || m.visWidth < 8 || m.visHeight < 8) continue;
    const area = m.visWidth * m.visHeight;
    if (area > bestArea) {
      best = v;
      bestArea = area;
    }
  }
  return best;
}

const CONTENT_SEGMENT_CHUNK_REGEX =
  /\.(ts|m4s|m4f|f4f|f4s|cmfv|cmfa|vtt|srt)(?:[?#]|$|\/)|(?:^|[/_-])(?:seg|segment|chunk|frag|fragment)[_-]?[a-z0-9]*(?:[._/?-]|$)|(?:^|[/_-])part[_-]?\d+(?:[._/?-]|$)|[/_-]init(?:[_-]?\d+)?\.(?:mp4|m4s|m4v|m4a|cmfv|cmfa)(?:[?#]|$)|(?:^|[/_-])(?:(?:seg|segment|chunk|frag|fragment|part|hls|init|media|audio|video)[_-]?\d+|(?:seg|chunk|frag)[_-]?[a-z0-9]+|\d{1,6})\.aac(?:[?#]|$)/i;
const CONTENT_RANGE_QUERY_PARAMS = new Set(["range", "bytestart", "byteend", "sq", "rn", "rbuf"]);
const CONTENT_VOLATILE_DEDUPE_PARAMS = new Set(["range", "bytestart", "byteend", "sq", "rn", "rbuf", "oh", "oe"]);

function stripRangeParamsForContentUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
  try {
    const u = new URL(rawUrl);
    let changed = false;
    for (const key of Array.from(u.searchParams.keys())) {
      if (CONTENT_RANGE_QUERY_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? u.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

function canonicalContentDedupeKey(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const u = new URL(rawUrl);
    for (const key of Array.from(u.searchParams.keys())) {
      const low = key.toLowerCase();
      if (CONTENT_VOLATILE_DEDUPE_PARAMS.has(low) || low.startsWith("_nc_")) {
        u.searchParams.delete(key);
      }
    }
    u.searchParams.sort();
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function deduplicatePageStreams(list, activeVideoId) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const byUrl = new Map();
  for (const s of list) {
    if (!s?.url) continue;
    if (CONTENT_SEGMENT_CHUNK_REGEX.test(s.url) && !/\.(m3u8|mpd)(?:[?#]|$)/i.test(s.url)) continue;
    const cleanUrl = stripRangeParamsForContentUrl(s.url);
    const canonUrl = canonicalContentDedupeKey(cleanUrl) || cleanUrl;
    const candidate = cleanUrl === s.url ? s : { ...s, url: cleanUrl };
    const existingUrlItem = byUrl.get(canonUrl);
    if (!existingUrlItem || (candidate.fileSize || 0) > (existingUrlItem.fileSize || 0)) {
      byUrl.set(canonUrl, candidate);
    }
  }

  let items = Array.from(byUrl.values());
  const minRealBytes = 100 * 1024;
  const hasReal = items.some(
    (it) =>
      (it.fileSize || 0) > minRealBytes ||
      (it.isHls && ((it.height || 0) > 0 || (it.bitrateBps || 0) > 0 || Boolean(it.masterUrl)))
  );
  if (hasReal) {
    items = items.filter((it) => !(it.fileSize > 0 && it.fileSize < minRealBytes));
  }

  const byQuality = new Map();
  for (const s of items) {
    const fmt = String(s.format || (s.isAudioOnly ? "M4A" : "MP4")).trim().toUpperCase();
    const qual = s.isAudioOnly
      ? "audio"
      : s.height && s.height > 0
      ? `${s.height}p`
      : s.quality && !/^(?:mp4|webm|m4a|mp3|hls|dash)$/i.test(s.quality)
      ? String(s.quality).trim().toLowerCase()
      : s.isHls
      ? "hls"
      : "video";
    const sig = IS_TIKTOK && activeVideoId
      ? `tk:${activeVideoId}|${s.isAudioOnly ? "a" : "v"}|${qual}|${fmt}`
      : `${s.isAudioOnly ? "a" : "v"}|${qual}|${fmt}`;
    const existing = byQuality.get(sig);
    if (!existing) {
      byQuality.set(sig, s);
      continue;
    }
    const newSz = s.fileSize || 0;
    const oldSz = existing.fileSize || 0;
    const preferNew =
      newSz !== oldSz ? newSz > oldSz : (s.bitrateBps || 0) > (existing.bitrateBps || 0);
    if (preferNew) {
      byQuality.set(sig, s);
    }
  }
  return Array.from(byQuality.values());
}

function resolveBestQualityText(res) {
  const streams = Array.isArray(res?.streams) ? res.streams : [];
  if (streams.length === 0) return "Best";
  const videoStream = streams.find((s) => !s?.isAudioOnly) || streams[0];
  if (!videoStream) return "Best";
  if (videoStream.height && videoStream.height > 0) {
    return `${videoStream.height}p`;
  }
  const q = String(videoStream.quality || "").trim();
  if (q && !/^(?:mp4|webm|hls|dash|video)$/i.test(q)) {
    return q.slice(0, 10);
  }
  return "Best";
}

function buildBrandMarkSvg(size, variant, uid) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.style.display = "block";
  svg.style.flexShrink = "0";

  if (variant === "light-tab") {
    const bgRect = document.createElementNS(ns, "rect");
    bgRect.setAttribute("width", "24");
    bgRect.setAttribute("height", "24");
    bgRect.setAttribute("rx", "5.5");
    bgRect.setAttribute("fill", "#6366F1");
    svg.appendChild(bgRect);
  } else if (variant === "brand") {
    const defs = document.createElementNS(ns, "defs");
    const bgGradId = `fg_bg_${uid}`;
    const bgGrad = document.createElementNS(ns, "linearGradient");
    bgGrad.setAttribute("id", bgGradId);
    bgGrad.setAttribute("x1", "0");
    bgGrad.setAttribute("y1", "0");
    bgGrad.setAttribute("x2", "24");
    bgGrad.setAttribute("y2", "24");
    bgGrad.setAttribute("gradientUnits", "userSpaceOnUse");
    for (const [offset, color] of [
      ["0%", "#6366F1"],
      ["100%", "#4F46E5"],
    ]) {
      const st = document.createElementNS(ns, "stop");
      st.setAttribute("offset", offset);
      st.setAttribute("stop-color", color);
      bgGrad.appendChild(st);
    }
    defs.appendChild(bgGrad);
    svg.appendChild(defs);

    const bgRect = document.createElementNS(ns, "rect");
    bgRect.setAttribute("width", "24");
    bgRect.setAttribute("height", "24");
    bgRect.setAttribute("rx", "5.5");
    bgRect.setAttribute("fill", `url(#${bgGradId})`);
    svg.appendChild(bgRect);
  } else if (variant === "dark") {
    const darkRect = document.createElementNS(ns, "rect");
    darkRect.setAttribute("x", "0.5");
    darkRect.setAttribute("y", "0.5");
    darkRect.setAttribute("width", "23");
    darkRect.setAttribute("height", "23");
    darkRect.setAttribute("rx", "5.2");
    darkRect.setAttribute("fill", "#1E293B");
    darkRect.setAttribute("stroke", "rgba(255,255,255,0.12)");
    darkRect.setAttribute("stroke-width", "1");
    svg.appendChild(darkRect);
  } else if (variant === "glyph") {
    svg.style.filter = "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.38))";
  }

  const glyphPaths = [
    {
      d: "M6.2 8.3C6.2 6.81 7.41 5.6 8.9 5.6H16.4C16.4 7.35 15.05 8.4 13.2 8.4H9.1C7.6 8.4 6.65 9.15 6.2 10.5V8.3Z",
      fill: "#F8FAFC",
    },
    {
      d: "M6.2 12.2C6.2 10.8 7.35 9.8 8.8 9.8H13.1C13.1 11.4 11.9 12.4 10.3 12.4H8.9V15.2C8.9 16.85 7.75 17.9 6.2 18.2V12.2Z",
      fill: "#F8FAFC",
    },
    {
      d: "M13.4 11.6H16V15H17.8L14.7 18.2L11.6 15H13.4V11.6Z",
      fill: "#22D3EE",
    },
  ];
  for (const def of glyphPaths) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", def.d);
    p.setAttribute("fill", def.fill);
    svg.appendChild(p);
  }

  return svg;
}

let floatingBarUidCounter = 0;

function ensureFluxgetPopoverStyles(targetNode) {
  try {
    const root = targetNode?.getRootNode?.();
    const styleParent =
      root && root.nodeType === 11
        ? root
        : document.head || document.documentElement;
    if (!styleParent || styleParent.querySelector?.('style[data-fluxget-popover-styles="1"]')) {
      return;
    }
    const styleEl = document.createElement("style");
    styleEl.setAttribute("data-fluxget-popover-styles", "1");
    styleEl.textContent =
      ".fluxget-quality-list{scrollbar-width:thin;scrollbar-color:rgba(148,163,184,0.35) transparent;}" +
      ".fluxget-quality-list::-webkit-scrollbar{width:4px;}" +
      ".fluxget-quality-list::-webkit-scrollbar-track{background:transparent;}" +
      ".fluxget-quality-list::-webkit-scrollbar-thumb{background:rgba(148,163,184,0.35);border-radius:9999px;}" +
      ".fluxget-quality-list::-webkit-scrollbar-thumb:hover{background:rgba(148,163,184,0.55);}";
    styleParent.appendChild(styleEl);
  } catch {}
}

function formatPopoverClock(totalSec) {
  const s = Math.round(Number(totalSec || 0));
  if (!Number.isFinite(s) || s <= 0) return "";
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function formatPopoverBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

function buildStreamRowDisplayParts(item) {
  const isAudio = Boolean(item?.isAudioOnly);
  const rawFmt = String(item?.format || (isAudio ? "M4A" : "MP4")).trim();
  const containerTag = rawFmt ? rawFmt.toUpperCase().slice(0, 8) : isAudio ? "M4A" : "MP4";

  let badgeLabel = "";
  if (isAudio) {
    badgeLabel = "Audio";
  } else if (item?.height && Number(item.height) > 0) {
    badgeLabel = `${Math.round(Number(item.height))}p`;
  } else if (item?.quality && !/^(?:mp4|webm|m4a|mp3|hls|dash)$/i.test(String(item.quality))) {
    badgeLabel = String(item.quality).trim().slice(0, 10);
  } else if (item?.isHls) {
    badgeLabel = item.streamType === "dash" ? "DASH" : "HLS";
  } else {
    badgeLabel = "Video";
  }

  const dur = Math.round(Number(item?.durationSec || 0));
  let bytes = Number(item?.fileSize || 0);
  let approx = Boolean(item?.sizeApprox);
  if ((!bytes || bytes <= 0) && Number(item?.bitrateBps || 0) > 0 && dur > 0) {
    bytes = Math.round((Number(item.bitrateBps) / 8) * dur);
    approx = true;
  }

  const metaParts = [];
  const sizeStr = formatPopoverBytes(bytes);
  if (sizeStr) {
    metaParts.push(`${approx ? "~" : ""}${sizeStr}`);
  }
  const durStr = formatPopoverClock(dur);
  if (durStr) {
    metaParts.push(durStr);
  } else if (!sizeStr && Number(item?.segCount || 0) > 0) {
    metaParts.push(`${Math.round(Number(item.segCount))} segments`);
  }

  if (metaParts.length === 0 && typeof item?.label === "string" && item.label.includes("·")) {
    const rawParts = item.label
      .split("·")
      .map((p) => p.trim())
      .filter(Boolean);
    if (rawParts.length > 2) {
      metaParts.push(...rawParts.slice(2));
    }
  }

  return {
    isAudio,
    badgeLabel,
    containerTag,
    metaText: metaParts.join(" · "),
  };
}

function buildDownloadArrowIcon(color) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.style.display = "block";
  svg.style.flexShrink = "0";
  svg.style.color = color;

  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("d", "M8 2.5V10.5M8 10.5L4.75 7.25M8 10.5L11.25 7.25");
  p1.setAttribute("stroke", "currentColor");
  p1.setAttribute("stroke-width", "1.7");
  p1.setAttribute("stroke-linecap", "round");
  p1.setAttribute("stroke-linejoin", "round");

  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("d", "M3 13.25H13");
  p2.setAttribute("stroke", "currentColor");
  p2.setAttribute("stroke-width", "1.7");
  p2.setAttribute("stroke-linecap", "round");

  svg.appendChild(p1);
  svg.appendChild(p2);
  return svg;
}

function createNonIntrusiveVideoBar(initialVideo) {
  const barUid = ++floatingBarUidCounter;
  let currentVideo = initialVideo;
  let barDestroyed = false;
  let probeGenerationId = 0;
  let probeDebounceTimer = null;
  let activeProbeKey = "";
  let inFlightProbeKey = "";
  let inFlightProbePromise = null;
  let isDownloading = false;
  let barHovered = false;
  let bestQualityLabel = "Best";
  let lastVisualState = { mode: "watermark", isDark: true, inward: false, corner: "left" };
  const localProbeCache = new Map();

  const wrapper = document.createElement("div");
  wrapper.className = "fluxget-external-bar";
  wrapper.style.cssText =
    "position:fixed;z-index:2147483647;pointer-events:none;display:none;align-items:center;overflow:visible;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;direction:ltr;opacity:1;";
  wrapper.__video = initialVideo;
  wrapper.__container = resolvePlayerContainerElement(initialVideo) || getVideoContainer(initialVideo);
  wrapper.__isDestroyed = () => barDestroyed;
  trackedFloatingBars.add(wrapper);

  // Isolate pointer events inside the bar so host player overlays (VK, TikTok, etc.) cannot intercept or swallow clicks
  for (const evtName of ["pointerdown", "mousedown", "pointerup", "mouseup", "touchstart", "click"]) {
    wrapper.addEventListener(evtName, (ev) => {
      ev.stopPropagation();
    });
  }

  const surfaceShell = document.createElement("div");
  surfaceShell.style.cssText =
    "position:relative;display:inline-flex;align-items:center;pointer-events:auto;box-sizing:border-box;overflow:hidden;will-change:background,border-color,box-shadow,opacity;transition:background 180ms cubic-bezier(0.22, 1, 0.36, 1),border-color 180ms cubic-bezier(0.22, 1, 0.36, 1),box-shadow 180ms cubic-bezier(0.22, 1, 0.36, 1);";

  const darkPillTint = document.createElement("div");
  darkPillTint.style.cssText =
    "position:absolute;inset:0;border-radius:inherit;background:rgba(15, 23, 42, 0.92);pointer-events:none;z-index:0;opacity:0;display:none;";

  const mainBtn = document.createElement("button");
  mainBtn.type = "button";
  mainBtn.style.cssText =
    "position:relative;z-index:1;display:inline-flex;align-items:center;gap:0;height:auto;pointer-events:auto;background:transparent;border:none;padding:0;margin:0;cursor:pointer;font:inherit;color:inherit;outline:none;";

  const iconSlot = document.createElement("span");
  iconSlot.style.cssText =
    "width:32px;height:32px;flex-shrink:0;display:grid;place-items:center;";
  const brandMarkLightTabSvg = buildBrandMarkSvg(15, "light-tab", `${barUid}_lt`);
  const brandMarkDarkSvg = buildBrandMarkSvg(15, "dark", `${barUid}_d`);
  const brandMarkWatermarkSvg = buildBrandMarkSvg(24, "glyph", `${barUid}_w`);
  iconSlot.appendChild(brandMarkDarkSvg);

  const controlsClip = document.createElement("span");
  controlsClip.style.cssText =
    "display:flex;align-items:center;overflow:hidden;white-space:nowrap;max-width:0px;padding-right:0px;";

  const controlsInner = document.createElement("span");
  controlsInner.style.cssText =
    "display:inline-flex;align-items:center;gap:5px;opacity:0;";

  const labelSpan = document.createElement("span");
  labelSpan.textContent = "Download";
  labelSpan.style.cssText = "font-size:12px;font-weight:600;letter-spacing:-0.01em;line-height:1.2;";

  const qualityBadge = document.createElement("span");
  qualityBadge.style.cssText =
    "display:inline-flex;align-items:center;gap:2.5px;font-size:11px;font-weight:500;line-height:1.2;";
  const qualityTextNode = document.createElement("span");
  qualityTextNode.textContent = bestQualityLabel;
  const chevronSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  chevronSvg.setAttribute("width", "8");
  chevronSvg.setAttribute("height", "8");
  chevronSvg.setAttribute("viewBox", "0 0 10 10");
  chevronSvg.setAttribute("fill", "none");
  const chevronPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  chevronPath.setAttribute("d", "M2 3.5L5 6.5L8 3.5H2Z");
  chevronPath.setAttribute("fill", "currentColor");
  chevronSvg.appendChild(chevronPath);
  qualityBadge.appendChild(qualityTextNode);
  qualityBadge.appendChild(chevronSvg);

  controlsInner.appendChild(labelSpan);
  controlsInner.appendChild(qualityBadge);
  controlsClip.appendChild(controlsInner);

  mainBtn.appendChild(iconSlot);
  mainBtn.appendChild(controlsClip);

  surfaceShell.appendChild(darkPillTint);
  surfaceShell.appendChild(mainBtn);

  const menu = document.createElement("div");
  menu.className = "fluxget-quality-menu";
  menu.style.cssText =
    "display:none;opacity:0;transform:none;position:absolute;top:34px;right:0;z-index:2147483647;pointer-events:auto;min-width:244px;max-width:298px;background:linear-gradient(155deg, rgba(99, 102, 241, 0.16), rgba(79, 70, 229, 0.10)), rgba(15, 23, 42, 0.72);backdrop-filter:blur(20px) saturate(165%);-webkit-backdrop-filter:blur(20px) saturate(165%);color:#F8FAFC;border:1px solid rgba(255, 255, 255, 0.18);border-radius:12px;padding:5px;box-shadow:none;font-size:11.5px;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;transition:opacity 150ms cubic-bezier(0.22, 1, 0.36, 1);";

  const dismissCurrentVideo = () => {
    try {
      if (currentVideo) {
        currentVideo.dataset.fluxgetDismissed = "1";
      }
    } finally {
      destroyFloatingBar(wrapper);
    }
  };

  const isArHideLabel = (navigator.language || "").toLowerCase().startsWith("ar");
  const hideContextPill = document.createElement("button");
  hideContextPill.type = "button";
  hideContextPill.setAttribute("aria-label", isArHideLabel ? "إخفاء" : "Hide");
  hideContextPill.style.cssText =
    "display:none;opacity:0;position:absolute;top:50%;transform:translateY(-50%) scale(0.96);z-index:2147483647;pointer-events:auto;align-items:center;gap:4px;padding:4px 10px;border-radius:9999px;background:linear-gradient(0deg,rgba(99,102,241,0.22),rgba(99,102,241,0.22)),rgba(15,23,42,0.78);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid rgba(165,180,252,0.36);box-shadow:0 6px 18px rgba(15,23,42,0.36);color:#f8fafc;font-family:inherit;font-size:11px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;outline:none;transition:opacity 140ms cubic-bezier(0.22,1,0.36,1),transform 140ms cubic-bezier(0.22,1,0.36,1),background 140ms ease,border-color 140ms ease;";

  const hidePillIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  hidePillIcon.setAttribute("width", "11");
  hidePillIcon.setAttribute("height", "11");
  hidePillIcon.setAttribute("viewBox", "0 0 24 24");
  hidePillIcon.setAttribute("fill", "none");
  hidePillIcon.setAttribute("stroke", "currentColor");
  hidePillIcon.setAttribute("stroke-width", "2.2");
  hidePillIcon.setAttribute("stroke-linecap", "round");
  hidePillIcon.setAttribute("stroke-linejoin", "round");
  hidePillIcon.style.display = "block";
  hidePillIcon.style.flexShrink = "0";
  for (const d of [
    "M9.88 9.88a3 3 0 1 0 4.24 4.24",
    "M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68",
    "M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61",
    "M2 2l20 20",
  ]) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", d);
    hidePillIcon.appendChild(p);
  }
  const hidePillText = document.createElement("span");
  hidePillText.textContent = isArHideLabel ? "إخفاء" : "Hide";
  hideContextPill.appendChild(hidePillIcon);
  hideContextPill.appendChild(hidePillText);

  let hidePillHovered = false;
  const styleHideContextPill = () => {
    if (lastVisualState.mode === "watermark") {
      hideContextPill.style.background = hidePillHovered
        ? "linear-gradient(0deg,rgba(99,102,241,0.34),rgba(99,102,241,0.34)),rgba(15,23,42,0.84)"
        : "linear-gradient(0deg,rgba(99,102,241,0.22),rgba(99,102,241,0.22)),rgba(15,23,42,0.78)";
      hideContextPill.style.border = hidePillHovered
        ? "1px solid rgba(165,180,252,0.55)"
        : "1px solid rgba(165,180,252,0.36)";
      hideContextPill.style.color = "#f8fafc";
      hideContextPill.style.boxShadow = "0 6px 18px rgba(15,23,42,0.36)";
    } else if (lastVisualState.isDark) {
      hideContextPill.style.background = hidePillHovered
        ? "linear-gradient(0deg,rgba(99,102,241,0.28),rgba(99,102,241,0.28)),rgba(15,23,42,0.86)"
        : "linear-gradient(0deg,rgba(99,102,241,0.16),rgba(99,102,241,0.16)),rgba(15,23,42,0.80)";
      hideContextPill.style.border = hidePillHovered
        ? "1px solid rgba(165,180,252,0.52)"
        : "1px solid rgba(129,140,248,0.34)";
      hideContextPill.style.color = "#f8fafc";
      hideContextPill.style.boxShadow = "0 6px 18px rgba(15,23,42,0.36)";
    } else {
      hideContextPill.style.background = hidePillHovered
        ? "linear-gradient(0deg,rgba(99,102,241,0.18),rgba(99,102,241,0.18)),rgba(255,255,255,0.94)"
        : "linear-gradient(0deg,rgba(99,102,241,0.10),rgba(99,102,241,0.10)),rgba(255,255,255,0.88)";
      hideContextPill.style.border = hidePillHovered
        ? "1px solid rgba(99,102,241,0.48)"
        : "1px solid rgba(99,102,241,0.28)";
      hideContextPill.style.color = "#0f172a";
      hideContextPill.style.boxShadow = "0 6px 16px rgba(15,23,42,0.14)";
    }
  };

  hideContextPill.addEventListener("mouseenter", () => {
    hidePillHovered = true;
    styleHideContextPill();
  });
  hideContextPill.addEventListener("mouseleave", () => {
    hidePillHovered = false;
    styleHideContextPill();
  });
  hideContextPill.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    dismissCurrentVideo();
  });

  const positionHideContextPill = () => {
    if (lastVisualState.mode === "watermark") {
      if (lastVisualState.corner === "right") {
        hideContextPill.style.right = "38px";
        hideContextPill.style.left = "auto";
      } else {
        hideContextPill.style.left = "38px";
        hideContextPill.style.right = "auto";
      }
    } else if (lastVisualState.corner === "left") {
      hideContextPill.style.left = "calc(100% + 6px)";
      hideContextPill.style.right = "auto";
    } else {
      hideContextPill.style.right = "calc(100% + 6px)";
      hideContextPill.style.left = "auto";
    }
  };

  const openHideContextPill = () => {
    positionHideContextPill();
    styleHideContextPill();
    hideContextPill.style.display = "inline-flex";
    hideContextPill.style.opacity = "0";
    hideContextPill.style.transform = "translateY(-50%) scale(0.96)";
    requestAnimationFrame(() => {
      if (!barDestroyed && hideContextPill.style.display === "inline-flex") {
        hideContextPill.style.opacity = "1";
        hideContextPill.style.transform = "translateY(-50%) scale(1)";
      }
    });
  };

  const closeHideContextPill = () => {
    hidePillHovered = false;
    hideContextPill.style.display = "none";
    hideContextPill.style.opacity = "0";
    hideContextPill.style.transform = "translateY(-50%) scale(0.96)";
  };

  const openMenuWithAnimation = () => {
    closeHideContextPill();
    const alreadyOpen = menu.style.display === "block";
    menu.style.display = "block";
    menu.style.transform = "none";
    if (!alreadyOpen) {
      menu.style.opacity = "0";
      requestAnimationFrame(() => {
        if (!barDestroyed && menu.style.display === "block") {
          menu.style.opacity = "1";
        }
      });
    }
  };

  const closeMenuReset = () => {
    menu.style.display = "none";
    menu.style.opacity = "0";
    menu.style.transform = "none";
  };

  const applyAppearance = (nextState) => {
    if (nextState) {
      lastVisualState = { ...lastVisualState, ...nextState };
    }
    const { mode, isDark, inward } = lastVisualState;
    const isMenuOpen = menu.style.display === "block";

    if (mode === "watermark") {
      const activeHover = barHovered || isMenuOpen;
      wrapper.style.opacity = "1";
      if (iconSlot.firstChild !== brandMarkWatermarkSvg) {
        iconSlot.textContent = "";
        iconSlot.appendChild(brandMarkWatermarkSvg);
      }

      iconSlot.style.width = "32px";
      iconSlot.style.height = "32px";
      iconSlot.style.display = "grid";
      iconSlot.style.placeItems = "center";

      surfaceShell.style.boxSizing = "content-box";
      surfaceShell.style.overflow = "hidden";
      surfaceShell.style.height = "32px";
      surfaceShell.style.width = "32px";
      surfaceShell.style.minWidth = "32px";
      surfaceShell.style.padding = "0";
      surfaceShell.style.gap = "0";
      surfaceShell.style.justifyContent = "center";
      surfaceShell.style.borderRadius =
        extensionPrefs.videoOverlayShape === "rounded-square" ? "10px" : "50%";
      surfaceShell.style.background = activeHover
        ? "linear-gradient(0deg, rgba(99, 102, 241, 0.28), rgba(99, 102, 241, 0.28)), rgba(15, 23, 42, 0.56)"
        : "linear-gradient(0deg, rgba(99, 102, 241, 0.18), rgba(99, 102, 241, 0.18)), rgba(15, 23, 42, 0.56)";
      surfaceShell.style.color = "#f8fafc";
      surfaceShell.style.border = activeHover
        ? "1px solid rgba(165, 180, 252, 0.45)"
        : "1px solid rgba(165, 180, 252, 0.28)";
      surfaceShell.style.backdropFilter = "blur(8px)";
      surfaceShell.style.webkitBackdropFilter = "blur(8px)";
      surfaceShell.style.boxShadow = "0 4px 12px rgba(15, 23, 42, 0.28)";

      darkPillTint.style.display = "none";
      darkPillTint.style.opacity = "0";

      mainBtn.style.height = "32px";
      mainBtn.style.gap = "0";

      controlsClip.style.maxWidth = "0px";
      controlsClip.style.paddingRight = "0px";
      controlsInner.style.transition = "none";
      controlsInner.style.opacity = "0";

      wrapper.style.flexDirection = "row";
      wrapper.style.alignItems = "center";
      surfaceShell.style.zIndex = "1";
      qualityBadge.style.color = "#cbd5e1";
    } else {
      // Mode A: Download Bar (frosted-glass pill overlaid at video-icon percentage coordinates)
      wrapper.style.opacity = "1";
      wrapper.style.flexDirection = "row";
      wrapper.style.alignItems = "center";

      const targetTabIcon = isDark ? brandMarkDarkSvg : brandMarkLightTabSvg;
      if (iconSlot.firstChild !== targetTabIcon) {
        iconSlot.textContent = "";
        iconSlot.appendChild(targetTabIcon);
      }

      darkPillTint.style.display = "none";
      iconSlot.style.width = "15px";
      iconSlot.style.height = "15px";
      iconSlot.style.display = "inline-flex";
      iconSlot.style.placeItems = "";

      surfaceShell.style.zIndex = "1";
      surfaceShell.style.boxSizing = "content-box";
      surfaceShell.style.overflow = "hidden";
      surfaceShell.style.height = "auto";
      surfaceShell.style.width = "auto";
      surfaceShell.style.minWidth = "0px";
      surfaceShell.style.justifyContent = "flex-start";
      surfaceShell.style.padding = "4px 9px";
      surfaceShell.style.gap = "5px";
      surfaceShell.style.borderRadius = "9px";
      surfaceShell.style.backdropFilter = "blur(10px)";
      surfaceShell.style.webkitBackdropFilter = "blur(10px)";

      if (isDark) {
        surfaceShell.style.background =
          "linear-gradient(0deg, rgba(99, 102, 241, 0.16), rgba(99, 102, 241, 0.16)), rgba(15, 23, 42, 0.78)";
        surfaceShell.style.color = "#ffffff";
        surfaceShell.style.border = "1px solid rgba(129, 140, 248, 0.32)";
        surfaceShell.style.boxShadow = "0 4px 14px rgba(15, 23, 42, 0.38)";
        qualityBadge.style.color = "#cbd5e1";
      } else {
        surfaceShell.style.background =
          "linear-gradient(0deg, rgba(99, 102, 241, 0.10), rgba(99, 102, 241, 0.10)), rgba(255, 255, 255, 0.86)";
        surfaceShell.style.color = "#0f172a";
        surfaceShell.style.border = "1px solid rgba(99, 102, 241, 0.28)";
        surfaceShell.style.boxShadow = "0 4px 12px rgba(15, 23, 42, 0.14)";
        qualityBadge.style.color = "#475569";
      }

      mainBtn.style.height = "auto";
      mainBtn.style.gap = "5px";
      controlsClip.style.maxWidth = "200px";
      controlsClip.style.paddingRight = "0px";
      controlsInner.style.transition = "none";
      controlsInner.style.opacity = "1";
    }
    if (hideContextPill.style.display !== "none") {
      positionHideContextPill();
      styleHideContextPill();
    }
    const useLightPopover = mode === "tab" && !isDark;
    menu.style.backdropFilter = "blur(20px) saturate(165%)";
    menu.style.webkitBackdropFilter = "blur(20px) saturate(165%)";
    menu.style.borderRadius = "12px";
    if (!useLightPopover) {
      menu.style.background =
        "linear-gradient(155deg, rgba(99, 102, 241, 0.16), rgba(79, 70, 229, 0.10)), rgba(15, 23, 42, 0.72)";
      menu.style.color = "#F8FAFC";
      menu.style.border = "1px solid rgba(255, 255, 255, 0.18)";
      menu.style.boxShadow = "none";
    } else {
      menu.style.background =
        "linear-gradient(155deg, rgba(99, 102, 241, 0.12), rgba(129, 140, 248, 0.06)), rgba(255, 255, 255, 0.78)";
      menu.style.color = "#0F172A";
      menu.style.border = "1px solid rgba(15, 23, 42, 0.18)";
      menu.style.boxShadow = "none";
    }
  };

  wrapper.__applyAppearance = applyAppearance;
  wrapper.__applyPrefs = () => {
    applyAppearance();
    if (currentVideo && currentVideo.isConnected) {
      positionBarOutsideVideo(currentVideo, wrapper);
    }
  };
  wrapper.__getSurfaceSize = () => ({
    width: surfaceShell.offsetWidth,
    height: surfaceShell.offsetHeight,
  });
  wrapper.__setClipInsets = (top, right, bottom, left) => {
    const val =
      top <= 0.5 && right <= 0.5 && bottom <= 0.5 && left <= 0.5
        ? "none"
        : `inset(${top.toFixed(1)}px ${right.toFixed(1)}px ${bottom.toFixed(1)}px ${left.toFixed(1)}px)`;
    surfaceShell.style.clipPath = val;
    surfaceShell.style.webkitClipPath = val;
  };
  wrapper.__closeTransientPopovers = () => {
    closeMenuReset();
    closeHideContextPill();
  };
  applyAppearance(lastVisualState);

  const computeProbeKey = (video) => {
    if (IS_YOUTUBE) {
      return getYoutubeRouteIdentity();
    }
    if (IS_DAILYMOTION) {
      const dmId = resolveDailymotionVideoIdFromContext(video);
      if (dmId) return `dm:${dmId}`;
    }
    const srcPart = video?.currentSrc || video?.src || "";
    const routePart = window.location.href;
    if (IS_TIKTOK || IS_FACEBOOK) {
      const containerKey = getVideoContainer(video)?.id || "";
      return `${routePart}|${srcPart.slice(0, 120)}|${containerKey}`;
    }
    return `${routePart}|${srcPart.slice(0, 160)}`;
  };
  activeProbeKey = computeProbeKey(initialVideo);

  const updateQualityBadgeFromResult = (res) => {
    const nextLabel = resolveBestQualityText(res);
    if (nextLabel !== bestQualityLabel) {
      bestQualityLabel = nextLabel;
      qualityTextNode.textContent = nextLabel;
      if (currentVideo && currentVideo.isConnected && wrapper.style.display !== "none") {
        positionBarOutsideVideo(currentVideo, wrapper);
      }
    }
  };

  const invalidateProbes = (clearCache = true) => {
    probeGenerationId++;
    if (probeDebounceTimer) {
      clearTimeout(probeDebounceTimer);
      probeDebounceTimer = null;
    }
    inFlightProbeKey = "";
    inFlightProbePromise = null;
    bestQualityLabel = "Best";
    qualityTextNode.textContent = bestQualityLabel;
    if (clearCache) {
      localProbeCache.clear();
      closeMenuReset();
      applyAppearance();
    }
  };

  const runProbe = async ({ forceRefresh = false } = {}) => {
    if (barDestroyed || !currentVideo || !currentVideo.isConnected) return null;
    const probeKey = computeProbeKey(currentVideo);
    activeProbeKey = probeKey;

    if (!forceRefresh) {
      const cached = localProbeCache.get(probeKey);
      if (cached && cached.streams?.length > 0 && Date.now() - cached.probedAt < 90 * 1000) {
        updateQualityBadgeFromResult(cached);
        return cached;
      }
      if (inFlightProbePromise && inFlightProbeKey === probeKey) {
        return inFlightProbePromise;
      }
    } else {
      localProbeCache.delete(probeKey);
    }

    const myGen = ++probeGenerationId;
    const myGlobalGen = globalSourceGeneration;
    const targetVideo = currentVideo;

    const promise = (async () => {
      try {
        const { sourceUrls, metaUrls } = IS_YOUTUBE
          ? { sourceUrls: [], metaUrls: [] }
          : collectCandidateUrlsFromDom(targetVideo);
        const pageMeta = IS_YOUTUBE ? null : await inspectActiveVideoInPage(targetVideo);
        if (
          barDestroyed ||
          myGen !== probeGenerationId ||
          myGlobalGen !== globalSourceGeneration ||
          !targetVideo.isConnected
        ) {
          return null;
        }
        const resolvedPageUrl = resolveVideoPageUrl(targetVideo, pageMeta);
        const dmResolvedId = IS_DAILYMOTION ? extractDailymotionVideoId(resolvedPageUrl) || resolveDailymotionVideoIdFromContext(targetVideo) : "";
        const captionTitle =
          sanitizeVideoFilenameTitle(pageMeta?.caption || pageMeta?.title) ||
          (IS_FACEBOOK
            ? extractFacebookCaptionFromDom(targetVideo)
            : IS_TIKTOK
            ? extractTikTokCaptionFromDom(targetVideo)
            : IS_RUSSIAN_SITE
            ? extractRussianSiteTitle(targetVideo)
            : IS_DAILYMOTION || !ON_PLATFORM
            ? extractGenericVideoTitle(targetVideo)
            : "");
        const videoDuration =
          Number.isFinite(targetVideo.duration) && targetVideo.duration > 0
            ? Math.round(targetVideo.duration)
            : 0;
        const activeVideoId = pageMeta?.videoId || dmResolvedId || "";
        const dedupedPageStreams = deduplicatePageStreams(pageMeta?.streams, activeVideoId);

        const res = await new Promise((resolve) => {
          let settled = false;
          const timeoutId = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          }, 65000);
          safeSendMessage(
            {
              type: "GET_VIDEO_FORMATS",
              pageUrl: resolvedPageUrl,
              rawPageUrl: window.location.href,
              directSrc: IS_YOUTUBE ? "" : targetVideo.currentSrc || targetVideo.src || "",
              sourceUrls,
              metaUrls,
              pageTitle: document.title || "",
              captionTitle,
              activeVideoId,
              videoDuration,
              pageStreams: dedupedPageStreams,
              forceRefresh,
            },
            (response) => {
              if (!settled) {
                settled = true;
                clearTimeout(timeoutId);
                resolve(response || null);
              }
            }
          );
        });

        if (
          barDestroyed ||
          myGen !== probeGenerationId ||
          myGlobalGen !== globalSourceGeneration ||
          !targetVideo.isConnected
        ) {
          return null;
        }

        const enriched = res ? { ...res, captionTitle, probedAt: Date.now() } : null;
        if (enriched && Array.isArray(enriched.streams) && enriched.streams.length > 0) {
          localProbeCache.set(probeKey, enriched);
          updateQualityBadgeFromResult(enriched);
        }
        return enriched;
      } catch {
        return null;
      } finally {
        if (inFlightProbeKey === probeKey && myGen === probeGenerationId) {
          inFlightProbeKey = "";
          inFlightProbePromise = null;
        }
      }
    })();

    inFlightProbeKey = probeKey;
    inFlightProbePromise = promise;
    return promise;
  };

  const scheduleEagerProbe = (delayMs = 300) => {
    if (barDestroyed || !currentVideo || !currentVideo.isConnected) return;
    const key = computeProbeKey(currentVideo);
    const cached = localProbeCache.get(key);
    if (cached && cached.streams?.length > 0 && Date.now() - cached.probedAt < 90 * 1000) {
      updateQualityBadgeFromResult(cached);
      return;
    }
    if (inFlightProbePromise && inFlightProbeKey === key) return;
    if (probeDebounceTimer) clearTimeout(probeDebounceTimer);
    probeDebounceTimer = setTimeout(() => {
      probeDebounceTimer = null;
      if (barDestroyed || !currentVideo || !currentVideo.isConnected) return;
      void runProbe({ forceRefresh: false });
    }, delayMs);
  };

  let menuRenderSeq = 0;

  const renderMenuFromResult = (res) => {
    ensureFluxgetPopoverStyles(menu);
    menu.textContent = "";
    const useLightPopover = lastVisualState.mode === "tab" && !lastVisualState.isDark;
    const isDarkPopover = !useLightPopover;
    const genericTitleRx = /^(?:dailymotion\s+video\s+player|video\s*player|player|embed|untitled)$/i;
    const rawDisplayTitle = res?.title || res?.captionTitle || document.title || "Video";
    const displayTitle = genericTitleRx.test(rawDisplayTitle.trim()) ? "Video" : rawDisplayTitle;

    const headerRow = document.createElement("div");
    headerRow.style.cssText = isDarkPopover
      ? "display:flex;align-items:center;gap:6px;padding:4px 6px 6px;margin-bottom:3px;border-bottom:1px solid rgba(165,180,252,0.20);"
      : "display:flex;align-items:center;gap:6px;padding:4px 6px 6px;margin-bottom:3px;border-bottom:1px solid rgba(99,102,241,0.16);";

    const miniBadgeIcon = buildBrandMarkSvg(15, "brand", `${barUid}_mh_${++menuRenderSeq}`);
    const titleSpan = document.createElement("span");
    titleSpan.textContent = displayTitle.slice(0, 56);
    titleSpan.style.cssText = isDarkPopover
      ? "flex:1;min-width:0;font-size:11px;font-weight:600;letter-spacing:-0.01em;color:#F8FAFC;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"
      : "flex:1;min-width:0;font-size:11px;font-weight:600;letter-spacing:-0.01em;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    headerRow.appendChild(miniBadgeIcon);
    headerRow.appendChild(titleSpan);
    menu.appendChild(headerRow);

    const rawStreams = Array.isArray(res?.streams) ? res.streams : [];
    const dedupedMenuMap = new Map();
    for (const cand of rawStreams) {
      if (!cand) continue;
      const parts = buildStreamRowDisplayParts(cand);
      const dedupeKey = `${parts.isAudio ? "a" : "v"}|${parts.badgeLabel.toLowerCase()}|${parts.containerTag.toLowerCase()}`;
      const existing = dedupedMenuMap.get(dedupeKey);
      if (!existing) {
        dedupedMenuMap.set(dedupeKey, cand);
        continue;
      }
      const newSz = Number(cand.fileSize || 0);
      const oldSz = Number(existing.fileSize || 0);
      const newBitrate = Number(cand.bitrateBps || 0);
      const oldBitrate = Number(existing.bitrateBps || 0);
      const newHasAudio = cand.hasAudio !== false && (!cand.isHls || Boolean(cand.hlsAudioUrl)) ? 1 : 0;
      const oldHasAudio = existing.hasAudio !== false && (!existing.isHls || Boolean(existing.hlsAudioUrl)) ? 1 : 0;
      const newDirect = cand.isHls ? 0 : 1;
      const oldDirect = existing.isHls ? 0 : 1;
      const preferNew =
        newSz !== oldSz
          ? newSz > oldSz
          : newBitrate !== oldBitrate
          ? newBitrate > oldBitrate
          : newHasAudio !== oldHasAudio
          ? newHasAudio > oldHasAudio
          : newDirect > oldDirect;
      const winner = preferNew ? cand : existing;
      const loser = preferNew ? existing : cand;
      dedupedMenuMap.set(dedupeKey, {
        ...winner,
        durationSec: winner.durationSec || loser.durationSec || 0,
        hlsAudioUrl: winner.hlsAudioUrl || loser.hlsAudioUrl,
        subtitleUrls: winner.subtitleUrls || loser.subtitleUrls,
        headers: winner.headers || loser.headers,
        referer: winner.referer || loser.referer,
        title: winner.title || loser.title,
      });
    }
    const streams = Array.from(dedupedMenuMap.values());
    if (streams.length === 0) {
      const empty = document.createElement("div");
      empty.textContent =
        res?.reason ||
        "No downloadable stream detected yet. Play the video briefly or open FluxGet Desktop.";
      empty.style.cssText = isDarkPopover
        ? "padding:8px 10px;color:#E2E8F0;font-size:11px;line-height:1.45;"
        : "padding:8px 10px;color:#334155;font-size:11px;line-height:1.45;";
      menu.appendChild(empty);

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.textContent = "↻ Refresh streams";
      retryBtn.style.cssText = isDarkPopover
        ? "display:block;width:100%;pointer-events:auto;text-align:center;padding:7px 10px;margin-top:4px;border:1px solid rgba(165,180,252,0.28);background:rgba(99,102,241,0.20);color:#F8FAFC;border-radius:9px;cursor:pointer;font-size:11px;font-weight:600;transition:background 130ms ease;"
        : "display:block;width:100%;pointer-events:auto;text-align:center;padding:7px 10px;margin-top:4px;border:1px solid rgba(99,102,241,0.24);background:rgba(99,102,241,0.12);color:#312E81;border-radius:9px;cursor:pointer;font-size:11px;font-weight:600;transition:background 130ms ease;";
      retryBtn.onmouseenter = () => {
        retryBtn.style.background = isDarkPopover
          ? "rgba(99, 102, 241, 0.30)"
          : "rgba(99, 102, 241, 0.18)";
      };
      retryBtn.onmouseleave = () => {
        retryBtn.style.background = isDarkPopover
          ? "rgba(99, 102, 241, 0.20)"
          : "rgba(99, 102, 241, 0.12)";
      };
      retryBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          void populateMenu({ forceRefresh: true });
        } catch {
          // ignore
        }
      });
      menu.appendChild(retryBtn);
      return;
    }

    const listEl = document.createElement("div");
    listEl.className = "fluxget-quality-list";
    listEl.style.cssText =
      "display:flex;flex-direction:column;gap:1.5px;max-height:212px;overflow-y:auto;overflow-x:hidden;padding-right:2px;";

    streams.slice(0, 14).forEach((item) => {
      const { isAudio, badgeLabel, containerTag, metaText } = buildStreamRowDisplayParts(item);

      const opt = document.createElement("button");
      opt.type = "button";
      opt.style.cssText = isDarkPopover
        ? "display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;pointer-events:auto;text-align:left;padding:5px 7px;border:none;background:transparent;color:#F8FAFC;border-radius:7px;cursor:pointer;font-size:11.5px;transition:background 130ms ease;"
        : "display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;pointer-events:auto;text-align:left;padding:5px 7px;border:none;background:transparent;color:#0F172A;border-radius:7px;cursor:pointer;font-size:11.5px;transition:background 130ms ease;";

      const leadingWrap = document.createElement("span");
      leadingWrap.style.cssText =
        "display:inline-flex;align-items:center;gap:6px;min-width:0;flex-shrink:0;";

      const pillEl = document.createElement("span");
      pillEl.textContent = badgeLabel;
      pillEl.style.cssText = isAudio
        ? isDarkPopover
          ? "display:inline-flex;align-items:center;padding:1.5px 6px;border-radius:5px;font-size:10.5px;font-weight:700;line-height:1.25;font-variant-numeric:tabular-nums;background:rgba(6,182,212,0.22);color:#67E8F9;"
          : "display:inline-flex;align-items:center;padding:1.5px 6px;border-radius:5px;font-size:10.5px;font-weight:700;line-height:1.25;font-variant-numeric:tabular-nums;background:rgba(6,182,212,0.14);color:#0E7490;"
        : isDarkPopover
        ? "display:inline-flex;align-items:center;padding:1.5px 6px;border-radius:5px;font-size:10.5px;font-weight:700;line-height:1.25;font-variant-numeric:tabular-nums;background:rgba(99,102,241,0.28);color:#C7D2FE;"
        : "display:inline-flex;align-items:center;padding:1.5px 6px;border-radius:5px;font-size:10.5px;font-weight:700;line-height:1.25;font-variant-numeric:tabular-nums;background:rgba(99,102,241,0.14);color:#4338CA;";

      const fmtEl = document.createElement("span");
      fmtEl.textContent = containerTag;
      fmtEl.style.cssText = isDarkPopover
        ? "font-size:10.5px;font-weight:600;letter-spacing:0.02em;color:#F8FAFC;white-space:nowrap;"
        : "font-size:10.5px;font-weight:600;letter-spacing:0.02em;color:#0F172A;white-space:nowrap;";

      leadingWrap.appendChild(pillEl);
      leadingWrap.appendChild(fmtEl);

      const trailingWrap = document.createElement("span");
      trailingWrap.style.cssText =
        "display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;min-width:0;flex:1;";

      if (metaText) {
        const metaEl = document.createElement("span");
        metaEl.textContent = metaText;
        metaEl.style.cssText = isDarkPopover
          ? "font-size:10.5px;font-weight:500;font-variant-numeric:tabular-nums;color:#E2E8F0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"
          : "font-size:10.5px;font-weight:500;font-variant-numeric:tabular-nums;color:#334155;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        trailingWrap.appendChild(metaEl);
      }

      const arrowIcon = buildDownloadArrowIcon(isDarkPopover ? "#A5B4FC" : "#4F46E5");
      arrowIcon.style.opacity = "0";
      arrowIcon.style.transition = "opacity 130ms ease";
      trailingWrap.appendChild(arrowIcon);

      const statusSpan = document.createElement("span");
      statusSpan.style.cssText = isDarkPopover
        ? "display:none;width:100%;font-size:11.5px;font-weight:600;color:#C7D2FE;text-align:center;"
        : "display:none;width:100%;font-size:11.5px;font-weight:600;color:#4338CA;text-align:center;";

      const setRowStatus = (msg) => {
        if (msg) {
          leadingWrap.style.display = "none";
          trailingWrap.style.display = "none";
          statusSpan.textContent = msg;
          statusSpan.style.display = "block";
        } else {
          statusSpan.style.display = "none";
          statusSpan.textContent = "";
          leadingWrap.style.display = "inline-flex";
          trailingWrap.style.display = "inline-flex";
        }
      };

      opt.appendChild(leadingWrap);
      opt.appendChild(trailingWrap);
      opt.appendChild(statusSpan);

      opt.onmouseenter = () => {
        opt.style.background = isDarkPopover
          ? "rgba(99, 102, 241, 0.22)"
          : "rgba(99, 102, 241, 0.12)";
        arrowIcon.style.opacity = "1";
      };
      opt.onmouseleave = () => {
        opt.style.background = "transparent";
        arrowIcon.style.opacity = "0";
      };

      opt.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (isDownloading) return;
        isDownloading = true;
        try {
          const safeName =
            sanitizeVideoFilenameTitle(item.title || res?.title || res?.captionTitle || displayTitle) ||
            "captured_video";
          const rawFmt = (item.format || "mp4").toLowerCase();
          const ext = item.isAudioOnly
            ? rawFmt === "mp3" || rawFmt === "m4a" || rawFmt === "opus" || rawFmt === "webm"
              ? rawFmt
              : "m4a"
            : item.isHls
            ? "mp4"
            : rawFmt;

          const resolvedReferer =
            item.referer ||
            (IS_DAILYMOTION ? resolveVideoPageUrl(currentVideo, null) : window.location.href);

          setRowStatus("Sending to FluxGet...");
          const { sendRes, sendErr } = await new Promise((resolve) => {
            let settled = false;
            const timeoutId = setTimeout(() => {
              if (!settled) {
                settled = true;
                resolve({ sendRes: null, sendErr: new Error("Timed out") });
              }
            }, 12000);
            safeSendMessage(
              {
                type: "SNIFFED_MEDIA",
                payload: {
                  url: item.url,
                  referer: resolvedReferer,
                  headers: item.headers || undefined,
                  filename: `${safeName}.${ext}`,
                  mimeType: item.mimeType,
                  fileSize: item.fileSize || 0,
                  formatId: item.formatId || undefined,
                  isAudioOnly: Boolean(item.isAudioOnly),
                  isHls: Boolean(item.isHls),
                  hlsAudioUrl: item.hlsAudioUrl || undefined,
                  audioUrl: item.hlsAudioUrl || undefined,
                  subtitleUrls:
                    Array.isArray(item.subtitleUrls) && item.subtitleUrls.length > 0 ? item.subtitleUrls : undefined,
                  streamType: item.streamType || (item.isHls ? "hls" : "progressive"),
                  quality: item.quality || (item.height ? `${item.height}p` : undefined),
                  userAgent: navigator.userAgent,
                  origin: window.location.origin,
                },
              },
              (r, err) => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timeoutId);
                  resolve({ sendRes: r, sendErr: err });
                }
              }
            );
          });

          if (sendRes && sendRes.sent) {
            setRowStatus(null);
            closeMenuReset();
            applyAppearance();
          } else {
            setRowStatus(
              (sendRes && sendRes.error) ||
                (sendErr ? "Reload tab & try again" : "FluxGet not running")
            );
            setTimeout(() => {
              setRowStatus(null);
            }, 2200);
          }
        } catch {
          setRowStatus(null);
        } finally {
          isDownloading = false;
        }
      });
      listEl.appendChild(opt);
    });

    menu.appendChild(listEl);
  };

  const populateMenu = async ({ forceRefresh = false } = {}) => {
    try {
      const key = computeProbeKey(currentVideo);
      if (!forceRefresh) {
        const cached = localProbeCache.get(key);
        if (cached && cached.streams?.length > 0 && Date.now() - cached.probedAt < 90 * 1000) {
          updateQualityBadgeFromResult(cached);
          renderMenuFromResult(cached);
          return;
        }
      }

      menu.textContent = "";
      const useLightPopover = lastVisualState.mode === "tab" && !lastVisualState.isDark;
      const loadingEl = document.createElement("div");
      loadingEl.textContent = "Fetching real video streams...";
      loadingEl.style.cssText = !useLightPopover
        ? "padding:10px 10px;font-size:11.5px;color:#94a3b8;"
        : "padding:10px 10px;font-size:11.5px;color:#475569;";
      menu.appendChild(loadingEl);

      const reqGen = probeGenerationId;
      const res = await runProbe({ forceRefresh });
      if (barDestroyed || menu.style.display !== "block") return;
      if (res === null && reqGen !== probeGenerationId) return;
      renderMenuFromResult(res);
    } catch {
      if (!barDestroyed && menu.style.display === "block") {
        renderMenuFromResult(null);
      }
    }
  };

  const isEventInsideWrapper = (ev) => {
    try {
      if (typeof ev.composedPath === "function" && ev.composedPath().includes(wrapper)) {
        return true;
      }
    } catch {}
    return Boolean(ev.target && wrapper.contains(ev.target));
  };

  const isEventInsideHidePill = (ev) => {
    try {
      if (typeof ev.composedPath === "function" && ev.composedPath().includes(hideContextPill)) {
        return true;
      }
    } catch {}
    return Boolean(ev.target && hideContextPill.contains(ev.target));
  };

  const onDocClick = (ev) => {
    if (hideContextPill.style.display !== "none" && !isEventInsideHidePill(ev)) {
      closeHideContextPill();
    }
    if (!isEventInsideWrapper(ev)) {
      if (menu.style.display !== "none") {
        closeMenuReset();
        applyAppearance();
        if (currentVideo && currentVideo.isConnected) {
          positionBarOutsideVideo(currentVideo, wrapper);
        }
      }
    }
  };

  const onDocMouseDown = (ev) => {
    if (hideContextPill.style.display !== "none" && !isEventInsideHidePill(ev) && !isEventInsideWrapper(ev)) {
      closeHideContextPill();
    }
  };

  const onDocKeyDown = (ev) => {
    if (ev.key === "Escape" && hideContextPill.style.display !== "none") {
      closeHideContextPill();
    }
  };

  document.addEventListener("click", onDocClick, true);
  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("contextmenu", onDocMouseDown, true);
  document.addEventListener("keydown", onDocKeyDown, true);

  wrapper.__getVideo = () => currentVideo;
  wrapper.__setVideo = (v) => {
    wrapper.__video = v;
    wrapper.__container = getVideoContainer(v);
    if (v !== currentVideo) {
      currentVideo = v;
      const nextKey = computeProbeKey(v);
      if (nextKey !== activeProbeKey) {
        closeMenuReset();
        closeHideContextPill();
        invalidateProbes(false);
        applyAppearance();
        scheduleEagerProbe(300);
      }
    } else {
      const nextKey = computeProbeKey(v);
      if (activeProbeKey && nextKey !== activeProbeKey) {
        invalidateProbes(true);
        scheduleEagerProbe(300);
      }
    }
  };
  wrapper.__invalidateProbes = invalidateProbes;
  wrapper.__scheduleEagerProbe = scheduleEagerProbe;
  wrapper.__destroy = () => {
    barDestroyed = true;
    probeGenerationId++;
    if (probeDebounceTimer) {
      clearTimeout(probeDebounceTimer);
      probeDebounceTimer = null;
    }
    inFlightProbeKey = "";
    inFlightProbePromise = null;
    isDownloading = false;
    localProbeCache.clear();
    document.removeEventListener("click", onDocClick, true);
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("contextmenu", onDocMouseDown, true);
    document.removeEventListener("keydown", onDocKeyDown, true);
  };

  wrapper.onmouseenter = () => {
    if (hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    barHovered = true;
    const st = getVideoState(currentVideo);
    st.hovered = true;
    hoveredVideo = currentVideo;
    applyAppearance();
    if (lastVisualState.mode === "watermark" && currentVideo && currentVideo.isConnected) {
      positionBarOutsideVideo(currentVideo, wrapper);
    }
  };
  wrapper.onmouseleave = () => {
    barHovered = false;
    applyAppearance();
    if (lastVisualState.mode === "watermark" && currentVideo && currentVideo.isConnected) {
      positionBarOutsideVideo(currentVideo, wrapper);
    }
    if (menu.style.display !== "block") {
      hoverLeaveTimer = setTimeout(() => {
        const st = getVideoState(currentVideo);
        st.hovered = false;
        if (hoveredVideo === currentVideo) hoveredVideo = null;
        scheduleReposition();
      }, 350);
    }
  };

  surfaceShell.addEventListener("mousedown", (ev) => {
    if (ev.button === 1) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  });

  surfaceShell.addEventListener("auxclick", (ev) => {
    if (ev.button === 1) {
      ev.preventDefault();
      ev.stopPropagation();
      dismissCurrentVideo();
    }
  });

  surfaceShell.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (menu.style.display === "block") {
      closeMenuReset();
      applyAppearance();
    }
    if (hideContextPill.style.display !== "none") {
      closeHideContextPill();
    } else {
      openHideContextPill();
    }
  });

  mainBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    closeHideContextPill();
    if (hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    try {
      const isOpen = menu.style.display === "block";
      if (isOpen) {
        closeMenuReset();
        applyAppearance();
        if (lastVisualState.mode === "watermark" && currentVideo && currentVideo.isConnected) {
          positionBarOutsideVideo(currentVideo, wrapper);
        }
      } else {
        openMenuWithAnimation();
        applyAppearance();
        if (lastVisualState.mode === "watermark" && currentVideo && currentVideo.isConnected) {
          positionBarOutsideVideo(currentVideo, wrapper);
        }
        void populateMenu({ forceRefresh: false });
      }
    } catch {
      // ignore
    }
  });

  wrapper.appendChild(surfaceShell);
  wrapper.appendChild(hideContextPill);
  wrapper.appendChild(menu);

  scheduleEagerProbe(300);
  return wrapper;
}

// <video> elements, including the ones inside open shadow roots (some ok.ru / VK players)
function collectAllVideos() {
  const list = Array.from(document.querySelectorAll("video"));
  if (!IS_RUSSIAN_SITE) return list;
  const walk = (root) => {
    root.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot) {
        if (!observedShadowRoots.has(el.shadowRoot)) {
          observedShadowRoots.add(el.shadowRoot);
          try {
            observer.observe(el.shadowRoot, { childList: true, subtree: true });
          } catch {}
        }
        el.shadowRoot.querySelectorAll("video").forEach((v) => list.push(v));
        walk(el.shadowRoot);
      }
    });
  };
  try {
    walk(document);
  } catch {
    /* ignore */
  }
  return list;
}

function attachVideoSnifferButtons() {
  if (isCurrentPageAdultBlocked()) {
    clearFloatingDownloadBars();
    return;
  }
  const videos = collectAllVideos();

  // Register listeners & detect src changes on all videos first
  videos.forEach((video) => {
    attachVideoLifecycleListeners(video);
    const st = getVideoState(video);
    const curSrc = video.currentSrc || video.src || "";
    if (!IS_YOUTUBE && curSrc && st.lastSrc && curSrc !== st.lastSrc) {
      handleVideoSourceMutation(video, "source-switch");
    } else if (curSrc && !st.lastSrc) {
      st.lastSrc = curSrc;
    }
  });

  // Evaluate which videos are genuinely eligible right now
  const eligible = [];
  videos.forEach((video) => {
    if (isEligibleVideo(video)) {
      const metrics = getVisibleRectMetrics(video);
      const st = getVideoState(video);
      const bar = attachedBars.get(video);
      const menuOpen = bar && bar.querySelector(".fluxget-quality-menu")?.style.display === "block";
      const score =
        (menuOpen ? 1000000 : 0) +
        (st.hovered || hoveredVideo === video ? 500000 : 0) +
        (!video.paused ? 100000 : 0) +
        (!video.muted ? 50000 : 0) +
        (video.readyState >= 2 ? 20000 : 0) +
        metrics.visWidth * metrics.visHeight;
      eligible.push({ video, score });
    }
  });

  // Support multiple eligible visible videos on the same page (capped for feed performance)
  const MAX_SIMULTANEOUS_BARS = 12;
  eligible.sort((a, b) => b.score - a.score);
  let chosenVideos = eligible.slice(0, MAX_SIMULTANEOUS_BARS).map((e) => e.video);
  if (
    chosenVideos.length === 0 &&
    (IS_TIKTOK || IS_RUSSIAN_SITE || (ON_PLATFORM && DEDICATED_VIDEO_ROUTE_REGEX.test(window.location.href)))
  ) {
    const largest = pickLargestVisibleVideo(videos);
    if (largest) chosenVideos = [largest];
  }

  // If a video is currently fullscreen, only show its bar inside the fullscreen element
  if (document.fullscreenElement) {
    const fsVideos = chosenVideos.filter((v) => isVideoAllowedInFullscreen(v));
    if (fsVideos.length > 0) {
      chosenVideos = fsVideos.slice(0, 1);
    }
  }

  // Keep ResizeObserver synchronized across all active videos and player containers
  if (videoResizeObserver) {
    const nextObserved = new Set();
    for (const v of chosenVideos) {
      nextObserved.add(v);
      const p = resolvePlayerContainerElement(v);
      if (p && p !== v) nextObserved.add(p);
    }
    for (const el of Array.from(observedResizeElements)) {
      if (!nextObserved.has(el) || !el.isConnected) {
        try {
          videoResizeObserver.unobserve(el);
        } catch {}
        observedResizeElements.delete(el);
      }
    }
    for (const el of nextObserved) {
      if (!observedResizeElements.has(el) && el.isConnected) {
        try {
          videoResizeObserver.observe(el);
        } catch {}
        observedResizeElements.add(el);
      }
    }
  }

  if (chosenVideos.length === 0) {
    clearFloatingDownloadBars();
    return;
  }

  const keepBars = new Set();
  const usedContainers = new Set();
  let primaryBar = null;

  for (const video of chosenVideos) {
    const playerEl = resolvePlayerContainerElement(video);
    const activeContainer = playerEl || getVideoContainer(video);
    // Avoid placing two duplicate bars on the exact same player container
    if (activeContainer && usedContainers.has(activeContainer)) {
      continue;
    }
    if (activeContainer) usedContainers.add(activeContainer);

    let bar =
      attachedBars.get(video) ||
      (activeContainer ? containerBars.get(activeContainer) : null) ||
      null;

    if (bar && bar.__isDestroyed?.()) {
      bar = null;
    }
    if (bar && keepBars.has(bar)) {
      bar = null;
    }

    if (!bar) {
      bar = createNonIntrusiveVideoBar(video);
    } else if (typeof bar.__setVideo === "function") {
      bar.__setVideo(video);
    }

    const mountHost =
      ensureFloatingBarPortal(video) ||
      (document.fullscreenElement && isVideoAllowedInFullscreen(video)
        ? document.fullscreenElement
        : document.documentElement || document.body);
    if (bar.parentElement !== mountHost) {
      mountHost.appendChild(bar);
    }

    attachedBars.set(video, bar);
    if (activeContainer) containerBars.set(activeContainer, bar);
    keepBars.add(bar);
    if (!primaryBar) primaryBar = bar;

    positionBarOutsideVideo(video, bar);
  }

  activeFloatingBar = primaryBar;

  // Destroy only bars whose videos are no longer in the active visible set
  for (const otherBar of Array.from(trackedFloatingBars)) {
    if (!keepBars.has(otherBar)) {
      destroyFloatingBar(otherBar);
    }
  }
  document.querySelectorAll(".fluxget-external-bar").forEach((el) => {
    if (!keepBars.has(el)) {
      destroyFloatingBar(el);
    }
  });
}

let repositionScheduled = false;
function scheduleReposition() {
  if (repositionScheduled) return;
  repositionScheduled = true;
  requestAnimationFrame(() => {
    repositionScheduled = false;
    attachVideoSnifferButtons();
  });
}

// Forward M3U8/MPD manifests captured in MAIN world to background sniffer
window.addEventListener("message", (event) => {
  if (
    event.source !== window ||
    !event.data ||
    !event.data.__fluxgetManifest ||
    event.data.__fluxgetNonce !== PAGE_NONCE
  ) {
    return;
  }
  if (isCurrentPageAdultBlocked()) return;
  if (globalThis.FluxGetAdultBlocklist?.isBlockedAdultUrl?.(event.data.url || "", window.location.href)) return;
  safeSendMessage({
    type: "MANIFEST_CAPTURED",
    kind: event.data.kind,
    url: event.data.url,
    body: event.data.body,
    pageUrl: window.location.href,
    title: document.title || "",
  });
});

let lastObservedHref = window.location.href;
let lastObservedTitle = document.title || "";
let lastObservedBase = (() => {
  try {
    const u = new URL(window.location.href);
    return `${u.origin}${u.pathname}`;
  } catch {
    return window.location.href;
  }
})();

function handleSpaNavigation() {
  if (window === window.top && (document.title || "") !== lastObservedTitle) {
    lastObservedTitle = document.title || "";
    sendTopPageMeta();
  }
  if (window.location.href !== lastObservedHref) {
    lastObservedHref = window.location.href;
    refreshPageAdultBlockStatus();
    sendTopPageMeta();
    let nextBase = lastObservedHref;
    try {
      const u = new URL(lastObservedHref);
      nextBase = `${u.origin}${u.pathname}`;
    } catch {
      nextBase = lastObservedHref;
    }
    const routeChanged = nextBase !== lastObservedBase;
    lastObservedBase = nextBase;

    const activeStillVisible =
      IS_TIKTOK &&
      ((lastActiveVideo &&
        lastActiveVideo.isConnected &&
        getVisibleRectMetrics(lastActiveVideo).visHeight > 95) ||
        Boolean(pickLargestVisibleVideo(collectAllVideos())));

    if (!activeStillVisible) {
      hoveredVideo = null;
      lastActiveVideo = null;
    }
    collectAllVideos().forEach((v) => {
      delete v.dataset.fluxgetDismissed;
      const st = videoStateMap.get(v);
      if (st) {
        st.userInteracted = false;
        st.hovered = false;
        st.hasTopRightControl = false;
        st.topRightLockKey = "";
      }
    });
    if (routeChanged) {
      resetCapturedStreamsAndProbes("spa-route", { clearUiBars: !activeStillVisible });
    }
  }
  scheduleReposition();
}

function isPlayerIframe(el) {
  if (!el || el.tagName !== "IFRAME") return false;
  try {
    const r = el.getBoundingClientRect();
    if (r.width >= 200 && r.height >= 120) return true;
    const src = el.getAttribute("src") || el.src || "";
    return /(?:player|embed|video|dailymotion|ok\.ru|vk\.com|vkvideo|rutube|vimeo|stream|m3u8)/i.test(src);
  } catch {
    return false;
  }
}

// Track iframe src mutations & SPA/class/style DOM updates (ignoring FluxGet's own portal)
const observer = new MutationObserver((mutations) => {
  let hasExternalMutation = false;
  let hasStructuralOrSrcMutation = false;
  let iframeSwitched = false;
  if (Array.isArray(mutations)) {
    for (const m of mutations) {
      const target = m.target;
      if (target && target.closest && (target.closest(`#${PORTAL_ID}`) || target.closest(".fluxget-external-bar"))) {
        continue;
      }
      hasExternalMutation = true;
      if (m.type === "childList" || (m.type === "attributes" && m.attributeName === "src")) {
        hasStructuralOrSrcMutation = true;
      }
      if (m.type === "attributes" && m.attributeName === "src" && isPlayerIframe(m.target)) {
        iframeSwitched = true;
        break;
      }
    }
  }
  if (!hasExternalMutation) return;
  if (iframeSwitched) {
    resetCapturedStreamsAndProbes("iframe-switch");
  }
  if (hasStructuralOrSrcMutation) {
    handleSpaNavigation();
  } else {
    scheduleReposition();
  }
});
observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["src", "class", "style", "hidden"],
});

// React live when the host site switches Dark/Light theme in "auto" Tab Mode
const observedThemeTargets = new WeakSet();
const rootThemeObserver = new MutationObserver(() => {
  if (extensionPrefs.videoButtonStyle !== "watermark" && extensionPrefs.videoTabTheme === "auto") {
    if (activeFloatingBar && typeof activeFloatingBar.__applyPrefs === "function") {
      activeFloatingBar.__applyPrefs();
    } else {
      scheduleReposition();
    }
  }
});
const themeObserveOpts = {
  attributes: true,
  attributeFilter: ["class", "style", "dark", "data-theme", "data-bs-theme", "data-color-mode"],
};
const ensureThemeRootsObserved = () => {
  for (const el of [document.documentElement, document.body, document.querySelector("ytd-app")]) {
    if (el && !observedThemeTargets.has(el)) {
      observedThemeTargets.add(el);
      try {
        rootThemeObserver.observe(el, themeObserveOpts);
      } catch {}
    }
  }
};
ensureThemeRootsObserved();
if (!document.body) {
  document.addEventListener("DOMContentLoaded", ensureThemeRootsObserved, { once: true });
}

// Detect player iframe reloads (e.g. multi-server sites swapping embed URLs)
if (window === window.top) {
  document.addEventListener(
    "load",
    (ev) => {
      if (isPlayerIframe(ev.target)) {
        resetCapturedStreamsAndProbes("iframe-reload");
      }
    },
    true
  );
}

// Detect clicks on server-switch controls on multi-server streaming pages
document.addEventListener(
  "click",
  (ev) => {
    if (IS_YOUTUBE || isCurrentPageAdultBlocked()) return;
    const target = ev.target;
    if (!target || (target.closest && target.closest(".fluxget-external-bar"))) return;
    const ctrl = target.closest
      ? target.closest(
          "button, a, [role='button'], li, [data-server], [data-link], [data-url], [data-embed], [data-source], [data-player], [data-id]"
        )
      : null;
    if (!ctrl) return;
    const hasPlayerOnPage = Boolean(
      document.querySelector("video") || Array.from(document.querySelectorAll("iframe")).some(isPlayerIframe)
    );
    if (!hasPlayerOnPage) return;
    const serverContainer = ctrl.closest?.(
      "[class*='server' i], [id*='server' i], [class*='mirror' i], [id*='mirror' i], [class*='source' i], [class*='player-nav' i], [class*='watch-servers' i]"
    );
    const hasServerAttr =
      ctrl.hasAttribute?.("data-server") ||
      ctrl.hasAttribute?.("data-embed") ||
      ctrl.hasAttribute?.("data-source") ||
      ctrl.hasAttribute?.("data-player");
    const labelMeta = `${ctrl.className || ""} ${ctrl.id || ""} ${ctrl.getAttribute?.("aria-label") || ""} ${
      ctrl.textContent || ""
    }`.slice(0, 120);
    const looksLikeServerBtn =
      Boolean(serverContainer) ||
      hasServerAttr ||
      /\b(?:server|mirror|source|سيرفر|السيرفر|مشغل|مصدر)\b/i.test(labelMeta);
    if (looksLikeServerBtn) {
      resetCapturedStreamsAndProbes("server-switch");
      setTimeout(() => {
        if (activeFloatingBar && typeof activeFloatingBar.__scheduleEagerProbe === "function") {
          activeFloatingBar.__scheduleEagerProbe(350);
        }
        scheduleReposition();
      }, 250);
    }
  },
  true
);

for (const videoEvt of ["playing", "loadeddata", "loadedmetadata", "canplay", "play"]) {
  document.addEventListener(
    videoEvt,
    (ev) => {
      const target = ev.target;
      if (!target || target.tagName !== "VIDEO") return;
      attachVideoLifecycleListeners(target);
      if (videoEvt === "playing" && (!target.muted || DEDICATED_VIDEO_ROUTE_REGEX.test(window.location.href))) {
        getVideoState(target).userInteracted = true;
        lastActiveVideo = target;
      }
      scheduleReposition();
    },
    true
  );
}

for (const animEvt of ["transitionrun", "transitionend", "animationend"]) {
  document.addEventListener(
    animEvt,
    (ev) => {
      const target = ev.target;
      if (target && target.closest && (target.closest(`#${PORTAL_ID}`) || target.closest(".fluxget-external-bar"))) {
        return;
      }
      if (activeFloatingBar || document.querySelector("video")) {
        scheduleReposition();
      }
    },
    { passive: true, capture: true }
  );
}

window.addEventListener("scroll", scheduleReposition, { passive: true, capture: true });
window.addEventListener("resize", scheduleReposition, { passive: true });
window.addEventListener("yt-navigate-finish", handleSpaNavigation);
window.addEventListener("popstate", handleSpaNavigation);
window.addEventListener("hashchange", handleSpaNavigation);
document.addEventListener("fullscreenchange", scheduleReposition);
document.addEventListener("webkitfullscreenchange", scheduleReposition);
setInterval(() => {
  if (document.hidden) return;
  if (IS_TIKTOK || IS_RUSSIAN_SITE || activeFloatingBar || document.querySelector("video")) {
    scheduleReposition();
  }
}, 500);
try {
  window.postMessage({ __fluxgetFlushManifests: true, __fluxgetNonce: PAGE_NONCE }, "*");
} catch {}
sendTopPageMeta();
attachVideoSnifferButtons();
