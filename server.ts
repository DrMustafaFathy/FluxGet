import express from "express";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import dns from "node:dns/promises";
import net from "node:net";
import { WebSocketServer, WebSocket } from "ws";
import { isBlockedAdultUrl } from "./src/utils/adultBlocklist";

const PORT = 3000;
const HOST = "0.0.0.0";
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) return true;
    if (lower.startsWith("::ffff:")) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function validateExternalUrl(rawUrl: unknown, referer?: unknown): Promise<URL> {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("URL is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs are supported");
  }
  if (isBlockedAdultUrl(parsed.toString(), typeof referer === "string" ? referer : undefined)) {
    throw new Error("Blocked domain");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".local")) {
    throw new Error("Local addresses are not permitted");
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error("Private network addresses are not permitted");
    }
  } else {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new Error("Private network addresses are not permitted");
    }
  }
  return parsed;
}

async function fetchWithValidatedRedirects(
  initialUrl: URL,
  init: { method?: string; headers?: Record<string, string>; referer?: unknown },
  maxHops = 6
): Promise<{ response: Response; finalUrl: string }> {
  let current = initialUrl;
  const reqHeaders: Record<string, string> = { ...(init.headers || {}) };

  for (let hop = 0; hop <= maxHops; hop++) {
    const response = await fetch(current.toString(), {
      method: init.method || "GET",
      headers: reqHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });

    if ([301, 302, 303, 307, 308].includes(response.status) && hop < maxHops) {
      const loc = response.headers.get("location");
      if (loc) {
        const nextUrl = new URL(loc, current);
        await validateExternalUrl(nextUrl.toString(), init.referer);
        if (nextUrl.origin !== current.origin) {
          for (const key of Object.keys(reqHeaders)) {
            const lk = key.toLowerCase();
            if (lk === "cookie" || lk === "authorization" || lk === "proxy-authorization") {
              delete reqHeaders[key];
            }
          }
        }
        current = nextUrl;
        continue;
      }
    }

    return { response, finalUrl: current.toString() };
  }

  throw new Error("Too many redirects");
}

function buildOutboundHeaders(params: {
  referer?: unknown;
  cookiesJson?: unknown;
  headersJson?: unknown;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  };
  if (typeof params.headersJson === "string" && params.headersJson.trim()) {
    try {
      const parsed = JSON.parse(params.headersJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string" && k.toLowerCase() !== "host") {
            headers[k] = v;
          }
        }
      }
    } catch {
      // ignore malformed headersJson
    }
  }
  if (typeof params.referer === "string" && params.referer.trim()) {
    headers["Referer"] = params.referer.trim();
  }
  if (typeof params.cookiesJson === "string" && params.cookiesJson.trim()) {
    try {
      const parsed = JSON.parse(params.cookiesJson);
      if (Array.isArray(parsed)) {
        const cookieStr = parsed
          .filter((c) => c && typeof c.name === "string" && typeof c.value === "string")
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");
        if (cookieStr) headers["Cookie"] = cookieStr;
      } else if (parsed && typeof parsed === "object") {
        const cookieStr = Object.entries(parsed)
          .filter(([, v]) => typeof v === "string")
          .map(([k, v]) => `${k}=${v}`)
          .join("; ");
        if (cookieStr) headers["Cookie"] = cookieStr;
      }
    } catch {
      // ignore malformed cookiesJson
    }
  }
  return headers;
}

function extractFilenameFromHeaders(urlStr: string, headers: Headers): string {
  const disp = headers.get("content-disposition") || "";
  const utfMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(disp);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim().replace(/^["']|["']$/g, ""));
    } catch {
      return utfMatch[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  const basicMatch = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(disp);
  if (basicMatch?.[1]) {
    return basicMatch[1].trim();
  }
  try {
    const u = new URL(urlStr);
    const seg = u.pathname.split("/").filter(Boolean).pop();
    if (seg) return decodeURIComponent(seg);
  } catch {
    // ignore
  }
  return "download.bin";
}

function classifyInterfaceType(name: string): "wifi" | "ethernet" | "usb" | "other" {
  const lower = name.toLowerCase();
  if (/wi-?fi|wlan|wl\d|wireless|airport/.test(lower)) return "wifi";
  if (/eth|en\d|lan|enp|eno/.test(lower)) return "ethernet";
  if (/usb|rndis/.test(lower)) return "usb";
  return "other";
}

function parseM3u8Attributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[3] !== undefined ? m[3] : (m[4] || "").trim();
  }
  return attrs;
}

async function parseHlsPlaylist(
  playlistUrl: string,
  headers: Record<string, string>,
  depth = 0
): Promise<{
  segments: Array<{
    index: number;
    url: string;
    byteRange?: { offset: number; length: number };
    initSegment?: { url: string; byteRange?: { offset: number; length: number } };
    key?: { method: "NONE" | "AES-128" | "SAMPLE-AES"; url?: string; ivHex?: string };
  }>;
  keysByUrl: Record<string, string>;
}> {
  if (depth > 3) throw new Error("Nested HLS playlist depth exceeded");
  await validateExternalUrl(playlistUrl, headers["Referer"]);
  const res = await fetch(playlistUrl, { headers });
  if (!res.ok) throw new Error(`Playlist HTTP ${res.status}`);
  const text = await res.text();
  const lines = text.split(/\r?\n/).map((l) => l.trim());

  if (text.includes("#EXT-X-STREAM-INF")) {
    let bestUrl = "";
    let bestBw = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("#EXT-X-STREAM-INF:")) {
        const attrs = parseM3u8Attributes(lines[i].slice(18));
        const bw = Number(attrs.BANDWIDTH || 0);
        const nextLine = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
        if (nextLine && bw >= bestBw) {
          bestBw = bw;
          bestUrl = new URL(nextLine, playlistUrl).toString();
        }
      }
    }
    if (!bestUrl) throw new Error("No variant stream found in master playlist");
    return parseHlsPlaylist(bestUrl, headers, depth + 1);
  }

  const segments: Array<{
    index: number;
    url: string;
    byteRange?: { offset: number; length: number };
    initSegment?: { url: string; byteRange?: { offset: number; length: number } };
    key?: { method: "NONE" | "AES-128" | "SAMPLE-AES"; url?: string; ivHex?: string };
  }> = [];
  const keysByUrl: Record<string, string> = {};

  let mediaSeq = 0;
  let currentInit: { url: string; byteRange?: { offset: number; length: number } } | undefined;
  let currentKey: { method: "NONE" | "AES-128" | "SAMPLE-AES"; url?: string; ivHex?: string } | undefined;
  let pendingByteRange: { offset: number; length: number } | undefined;
  let lastOffset = 0;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      mediaSeq = Number(line.split(":")[1]) || 0;
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseM3u8Attributes(line.slice(11));
      if (attrs.URI) {
        let br: { offset: number; length: number } | undefined;
        if (attrs.BYTERANGE) {
          const [lenStr, offStr] = attrs.BYTERANGE.split("@");
          br = { length: Number(lenStr) || 0, offset: Number(offStr) || 0 };
        }
        currentInit = { url: new URL(attrs.URI, playlistUrl).toString(), byteRange: br };
      }
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseM3u8Attributes(line.slice(11));
      const method = (attrs.METHOD || "NONE") as "NONE" | "AES-128" | "SAMPLE-AES";
      if (method === "NONE") {
        currentKey = undefined;
      } else {
        const keyUrl = attrs.URI ? new URL(attrs.URI, playlistUrl).toString() : undefined;
        currentKey = { method, url: keyUrl, ivHex: attrs.IV };
        if (keyUrl && !keysByUrl[keyUrl]) {
          try {
            await validateExternalUrl(keyUrl, headers["Referer"]);
            const kRes = await fetch(keyUrl, { headers });
            if (kRes.ok) {
              const buf = Buffer.from(await kRes.arrayBuffer());
              keysByUrl[keyUrl] = buf.toString("base64");
            }
          } catch {
            // ignore key fetch error here; client handles or errors
          }
        }
      }
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const [lenStr, offStr] = line.slice(17).split("@");
      const length = Number(lenStr) || 0;
      const offset = offStr !== undefined ? Number(offStr) || 0 : lastOffset;
      lastOffset = offset + length;
      pendingByteRange = { offset, length };
    } else if (!line.startsWith("#")) {
      const segIndex = segments.length;
      const seqNum = mediaSeq + segIndex;
      const keyCopy = currentKey
        ? {
            ...currentKey,
            ivHex: currentKey.ivHex || `0x${seqNum.toString(16).padStart(32, "0")}`,
          }
        : undefined;
      segments.push({
        index: segIndex,
        url: new URL(line, playlistUrl).toString(),
        byteRange: pendingByteRange,
        initSegment: currentInit,
        key: keyCopy,
      });
      pendingByteRange = undefined;
    }
  }

  return { segments, keysByUrl };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/network-interfaces", (_req, res) => {
    const raw = os.networkInterfaces();
    const interfaces: Array<{
      id: string;
      name: string;
      address: string;
      netmask: string;
      family: "IPv4" | "IPv6";
      mac: string;
      type: "wifi" | "ethernet" | "usb" | "other";
      cidr?: string | null;
    }> = [];

    for (const [name, addrs] of Object.entries(raw)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.internal || addr.family !== "IPv4") continue;
        interfaces.push({
          id: `${name}-${addr.address}`,
          name,
          address: addr.address,
          netmask: addr.netmask,
          family: "IPv4",
          mac: addr.mac,
          type: classifyInterfaceType(name),
          cidr: addr.cidr ?? null,
        });
      }
    }

    res.json({ interfaces });
  });

  app.post("/api/probe", async (req, res) => {
    try {
      const targetUrl = await validateExternalUrl(req.body?.url, req.body?.referer);
      const headers = buildOutboundHeaders(req.body || {});
      let { response, finalUrl } = await fetchWithValidatedRedirects(targetUrl, {
        method: "HEAD",
        headers,
        referer: req.body?.referer,
      });

      if (response.status === 405 || response.status === 501 || !response.ok) {
        const rangeRes = await fetchWithValidatedRedirects(targetUrl, {
          method: "GET",
          headers: { ...headers, Range: "bytes=0-0" },
          referer: req.body?.referer,
        });
        response = rangeRes.response;
        finalUrl = rangeRes.finalUrl;
      }

      const contentRange = response.headers.get("content-range") || "";
      const rangeMatch = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
      const lenHeader = response.headers.get("content-length");
      const totalBytes = rangeMatch?.[1]
        ? Number(rangeMatch[1])
        : lenHeader
        ? Number(lenHeader) || 0
        : 0;
      const acceptRanges =
        response.status === 206 ||
        (response.headers.get("accept-ranges") || "").toLowerCase().includes("bytes");
      const contentType = response.headers.get("content-type") || "application/octet-stream";
      const fileName = extractFilenameFromHeaders(finalUrl, response.headers);

      res.json({
        ok: response.ok || response.status === 206,
        status: response.status,
        finalUrl,
        totalBytes,
        acceptRanges,
        contentType,
        fileName,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        status: 0,
        totalBytes: 0,
        acceptRanges: false,
        contentType: "application/octet-stream",
        fileName: "download.bin",
        error: err instanceof Error ? err.message : "Probe failed",
      });
    }
  });

  app.post("/api/stream-range", async (req, res) => {
    try {
      const targetUrl = await validateExternalUrl(req.body?.url, req.body?.referer);
      const start = Math.max(0, Number(req.body?.start ?? 0));
      const end = Math.max(start, Number(req.body?.end ?? start));
      if (end - start + 1 > MAX_CHUNK_BYTES) {
        return res.status(413).json({ error: "Requested byte range exceeds chunk limit" });
      }
      const headers = buildOutboundHeaders(req.body || {});
      headers["Range"] = `bytes=${start}-${end}`;
      const { response: upstream } = await fetchWithValidatedRedirects(targetUrl, {
        headers,
        referer: req.body?.referer,
      });
      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({ error: `Upstream HTTP ${upstream.status}` });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader("Content-Type", "application/octet-stream");
      res.send(buf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Range stream failed" });
    }
  });

  app.post("/api/stream-full", async (req, res) => {
    try {
      const targetUrl = await validateExternalUrl(req.body?.url, req.body?.referer);
      const headers = buildOutboundHeaders(req.body || {});
      const byteRange = req.body?.byteRange;
      if (
        byteRange &&
        typeof byteRange.offset === "number" &&
        typeof byteRange.length === "number" &&
        byteRange.length > 0
      ) {
        headers["Range"] = `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}`;
      }
      const { response: upstream } = await fetchWithValidatedRedirects(targetUrl, {
        headers,
        referer: req.body?.referer,
      });
      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({ error: `Upstream HTTP ${upstream.status}` });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.status(200);
      res.setHeader("Content-Type", "application/octet-stream");
      res.send(buf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Stream failed" });
    }
  });

  app.post("/api/hls-manifest", async (req, res) => {
    try {
      const targetUrl = await validateExternalUrl(req.body?.url, req.body?.referer);
      const headers = buildOutboundHeaders(req.body || {});
      const videoTrack = await parseHlsPlaylist(targetUrl.toString(), headers);
      let audioTrack: { segments: typeof videoTrack.segments } | undefined;
      const mergedKeys = { ...videoTrack.keysByUrl };

      if (typeof req.body?.audioUrl === "string" && req.body.audioUrl.trim()) {
        const audioUrl = await validateExternalUrl(req.body.audioUrl, req.body?.referer);
        const parsedAudio = await parseHlsPlaylist(audioUrl.toString(), headers);
        audioTrack = { segments: parsedAudio.segments };
        Object.assign(mergedKeys, parsedAudio.keysByUrl);
      }

      res.json({
        ok: true,
        videoTrack: { segments: videoTrack.segments },
        audioTrack,
        keysByUrl: mergedKeys,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : "HLS manifest parse failed",
      });
    }
  });

  app.post("/api/hls-mux", (_req, res) => {
    res.status(501).json({ error: "Server muxing is handled by the desktop FFmpeg engine" });
  });

  app.post("/api/media-extract", async (req, res) => {
    try {
      const targetUrl = await validateExternalUrl(req.body?.url);
      return res.status(400).json({
        ok: false,
        error: `Media extraction for ${targetUrl.hostname} requires the desktop yt-dlp engine`,
      });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : "Invalid URL",
      });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws/download" });
  const clients = new Set<WebSocket>();

  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.send(
      JSON.stringify({
        type: "bridge-status",
        localPort10007Active: true,
        bridgePort: PORT,
      })
    );
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === "incoming-download" && msg.payload?.url) {
          for (const client of clients) {
            if (client.readyState === WebSocket.OPEN) {
              client.send(JSON.stringify(msg));
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    });
    ws.on("close", () => {
      clients.delete(ws);
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  server.listen(PORT, HOST, () => {
    console.log(`FluxGet web server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
