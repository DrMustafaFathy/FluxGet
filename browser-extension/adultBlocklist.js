(function (root) {
  "use strict";

  const ADULT_TLDS = [".xxx", ".porn", ".sex", ".adult"];
  const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

  // Immediate synchronous guard before adult_domains.txt finishes loading asynchronously
  const domainSet = new Set([
    "pornhub.com",
    "pornhubpremium.com",
    "phncdn.com",
    "phprcdn.com",
    "xvideos.com",
    "xvideos-cdn.com",
    "xv-ru.com",
    "xnxx.com",
    "xnxx-cdn.com",
    "xhamster.com",
    "xhamsterlive.com",
    "xhcdn.com",
    "redtube.com",
    "rdtcdn.com",
    "youporn.com",
    "ypncdn.com",
    "tube8.com",
    "spankbang.com",
    "sb-cd.com",
    "eporner.com",
    "epcdn.com",
    "beeg.com",
    "tnaflix.com",
    "empflix.com",
    "txxx.com",
    "upornia.com",
    "porntrex.com",
    "hqporner.com",
    "motherless.com",
    "thumbzilla.com",
    "chaturbate.com",
    "stripchat.com",
    "bongacams.com",
    "cam4.com",
    "camsoda.com",
    "myfreecams.com",
    "livejasmin.com",
    "streamate.com",
    "onlyfans.com",
    "fansly.com",
    "manyvids.com",
    "clips4sale.com",
    "iwantclips.com",
    "brazzers.com",
    "bangbros.com",
    "realitykings.com",
    "naughtyamerica.com",
    "kink.com",
    "hanime.tv",
    "nhentai.net",
    "rule34.xxx",
    "erome.com",
    "redgifs.com",
    "missav.com",
    "javhd.com",
    "ahcdn.com",
    "trafficjunky.com",
    "trafficjunky.net",
    "exoclick.com",
  ]);

  let loadPromise = null;
  let fullyLoaded = false;

  function extractNormalizedHost(rawUrl) {
    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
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

  function isBlockedAdultHost(host) {
    const normalized = (typeof host === "string" ? host : "")
      .trim()
      .replace(/^\[+/, "")
      .replace(/\]+$/, "")
      .replace(/^\.+|\.+$/g, "")
      .toLowerCase();

    if (!normalized || !normalized.includes(".") || IPV4_RE.test(normalized)) {
      return false;
    }

    for (let i = 0; i < ADULT_TLDS.length; i += 1) {
      if (normalized.endsWith(ADULT_TLDS[i])) {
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
  }

  function isBlockedAdultUrl(rawUrl, refererUrl) {
    const host = extractNormalizedHost(rawUrl);
    if (host && isBlockedAdultHost(host)) {
      return true;
    }
    if (refererUrl) {
      const refHost = extractNormalizedHost(refererUrl);
      if (refHost && isBlockedAdultHost(refHost)) {
        return true;
      }
    }
    return false;
  }

  function ingestText(rawText) {
    if (!rawText) return;
    const lines = rawText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim().toLowerCase();
      if (line && !line.startsWith("#")) {
        domainSet.add(line);
      }
    }
    fullyLoaded = true;
  }

  async function ensureLoaded() {
    if (fullyLoaded) return true;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      try {
        if (
          typeof chrome !== "undefined" &&
          chrome.runtime &&
          typeof chrome.runtime.getURL === "function"
        ) {
          const url = chrome.runtime.getURL("adult_domains.txt");
          const resp = await fetch(url);
          if (resp && resp.ok) {
            const text = await resp.text();
            ingestText(text);
          }
        }
      } catch {
        // Core fallback domains remain active even if resource fetch fails
      }
      return fullyLoaded;
    })();

    return loadPromise;
  }

  root.FluxGetAdultBlocklist = {
    extractNormalizedHost,
    isBlockedAdultHost,
    isBlockedAdultUrl,
    ensureLoaded,
    isFullyLoaded: () => fullyLoaded,
    getSize: () => domainSet.size,
  };
})(typeof self !== "undefined" ? self : globalThis);
