import { TorrentFileEntry } from "../types/app";

export interface ParsedTorrentMetadata {
  infoHash: string;
  name: string;
  totalSize: number;
  pieceLength: number;
  piecesCount: number;
  trackers: string[];
  files: TorrentFileEntry[];
  sourceUri: string;
  torrentBase64?: string;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

type BencodeValue =
  | number
  | Uint8Array
  | BencodeValue[]
  | { [key: string]: BencodeValue };

interface DecodeResult {
  value: BencodeValue;
  nextIndex: number;
  infoStart?: number;
  infoEnd?: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function bytesToUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const MAX_BENCODE_DEPTH = 32;

function decodeBencode(buf: Uint8Array, start = 0, depth = 0): DecodeResult {
  if (depth > MAX_BENCODE_DEPTH) {
    throw new Error("Bencode nesting depth exceeded");
  }
  if (start >= buf.length) {
    throw new Error("Unexpected end of bencode stream");
  }
  const ch = buf[start];

  // Integer: i<num>e
  if (ch === 0x69) {
    const endIdx = buf.indexOf(0x65, start + 1);
    if (endIdx < 0) throw new Error("Unterminated bencode integer");
    const numStr = bytesToUtf8(buf.subarray(start + 1, endIdx));
    return { value: Number(numStr), nextIndex: endIdx + 1 };
  }

  // List: l...e
  if (ch === 0x6c) {
    const arr: BencodeValue[] = [];
    let idx = start + 1;
    let infoStart: number | undefined;
    let infoEnd: number | undefined;
    while (idx < buf.length && buf[idx] !== 0x65) {
      const res = decodeBencode(buf, idx, depth + 1);
      arr.push(res.value);
      if (res.infoStart !== undefined) {
        infoStart = res.infoStart;
        infoEnd = res.infoEnd;
      }
      idx = res.nextIndex;
    }
    if (buf[idx] !== 0x65) throw new Error("Unterminated bencode list");
    return { value: arr, nextIndex: idx + 1, infoStart, infoEnd };
  }

  // Dictionary: d...e
  if (ch === 0x64) {
    const dict: { [key: string]: BencodeValue } = Object.create(null);
    let idx = start + 1;
    let infoStart: number | undefined;
    let infoEnd: number | undefined;

    while (idx < buf.length && buf[idx] !== 0x65) {
      const keyRes = decodeBencode(buf, idx, depth + 1);
      if (!(keyRes.value instanceof Uint8Array)) {
        throw new Error("Bencode dictionary key must be bytes");
      }
      const key = bytesToUtf8(keyRes.value);
      const valStart = keyRes.nextIndex;
      const valRes = decodeBencode(buf, valStart, depth + 1);
      if (key !== "__proto__" && key !== "constructor" && key !== "prototype") {
        dict[key] = valRes.value;
      }

      if (key === "info" && infoStart === undefined) {
        infoStart = valStart;
        infoEnd = valRes.nextIndex;
      } else if (valRes.infoStart !== undefined && infoStart === undefined) {
        infoStart = valRes.infoStart;
        infoEnd = valRes.infoEnd;
      }
      idx = valRes.nextIndex;
    }
    if (buf[idx] !== 0x65) throw new Error("Unterminated bencode dictionary");
    return { value: dict, nextIndex: idx + 1, infoStart, infoEnd };
  }

  // Byte string: <len>:<bytes>
  const colonIdx = buf.indexOf(0x3a, start);
  if (colonIdx < 0) throw new Error("Invalid bencode string length");
  const len = parseInt(bytesToUtf8(buf.subarray(start, colonIdx)), 10);
  if (!Number.isFinite(len) || len < 0) throw new Error("Invalid bencode string length value");
  const dataStart = colonIdx + 1;
  const dataEnd = dataStart + len;
  if (dataEnd > buf.length) throw new Error("Bencode byte string out of bounds");
  return { value: buf.subarray(dataStart, dataEnd), nextIndex: dataEnd };
}

function asString(v: BencodeValue | undefined): string {
  return v instanceof Uint8Array ? bytesToUtf8(v) : "";
}

function asDict(v: BencodeValue | undefined): { [key: string]: BencodeValue } | null {
  if (!v || typeof v !== "object" || Array.isArray(v) || v instanceof Uint8Array) return null;
  return v;
}

export async function parseTorrentBuffer(buffer: ArrayBuffer, fallbackName = "torrent_download"): Promise<ParsedTorrentMetadata> {
  const bytes = new Uint8Array(buffer);
  const decoded = decodeBencode(bytes, 0);
  const root = asDict(decoded.value);
  if (!root) throw new Error("Invalid .torrent root structure");

  const info = asDict(root.info);
  if (!info || decoded.infoStart === undefined || decoded.infoEnd === undefined) {
    throw new Error("Missing info dictionary in .torrent file");
  }

  const infoSlice = bytes.subarray(decoded.infoStart, decoded.infoEnd);
  const hashBuf = await crypto.subtle.digest("SHA-1", new Uint8Array(infoSlice));
  const infoHash = bytesToHex(new Uint8Array(hashBuf));

  const name = asString(info.name) || fallbackName.replace(/\.torrent$/i, "");
  const pieceLength = typeof info["piece length"] === "number" ? info["piece length"] : 262144;
  const piecesRaw = info.pieces instanceof Uint8Array ? info.pieces : new Uint8Array(0);
  const piecesCount = Math.floor(piecesRaw.length / 20);

  const files: TorrentFileEntry[] = [];
  let totalSize = 0;

  if (Array.isArray(info.files)) {
    let idx = 1;
    for (const f of info.files) {
      const fDict = asDict(f);
      if (!fDict) continue;
      const length = typeof fDict.length === "number" ? fDict.length : 0;
      const pathParts = Array.isArray(fDict.path) ? fDict.path.map(asString).filter(Boolean) : [];
      files.push({
        index: idx++,
        path: pathParts.join("/") || "file.bin",
        length,
      });
      totalSize += length;
    }
  } else {
    const length = typeof info.length === "number" ? info.length : 0;
    files.push({ index: 1, path: name, length });
    totalSize = length;
  }

  const trackerSet = new Set<string>();
  const primaryAnnounce = asString(root.announce);
  if (primaryAnnounce) trackerSet.add(primaryAnnounce);
  if (Array.isArray(root["announce-list"])) {
    for (const tier of root["announce-list"]) {
      if (Array.isArray(tier)) {
        for (const t of tier) {
          const s = asString(t);
          if (s) trackerSet.add(s);
        }
      }
    }
  }

  const trackers = Array.from(trackerSet);
  const trQuery = trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
  const sourceUri = `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(name)}${trQuery}`;

  return {
    infoHash,
    name,
    totalSize,
    pieceLength,
    piecesCount,
    trackers,
    files,
    sourceUri,
    torrentBase64: arrayBufferToBase64(buffer),
  };
}

function base32ToHex(input: string): string | null {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.trim().toUpperCase().replace(/=+$/, "");
  if (clean.length !== 32) return null;
  let bits = 0;
  let bitCount = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = alphabet.indexOf(clean[i]);
    if (idx < 0) return null;
    bits = (bits << 5) | idx;
    bitCount += 5;
    if (bitCount >= 8) {
      out.push((bits >> (bitCount - 8)) & 0xff);
      bitCount -= 8;
    }
  }
  return out.length === 20 ? bytesToHex(new Uint8Array(out)) : null;
}

export function parseMagnetUri(uri: string): ParsedTorrentMetadata {
  const trimmed = uri.trim();
  if (!/^magnet:\?/i.test(trimmed)) {
    throw new Error("Invalid magnet URI");
  }
  const queryStr = trimmed.slice(trimmed.indexOf("?") + 1);
  const params = new URLSearchParams(queryStr);
  const xts = params.getAll("xt");
  let infoHash = "";
  for (const xt of xts) {
    const match = xt.match(/^urn:btih:([a-zA-Z0-9]+)$/i);
    if (match) {
      const raw = match[1];
      if (raw.length === 40 && /^[a-fA-F0-9]{40}$/.test(raw)) {
        infoHash = raw.toLowerCase();
        break;
      }
      if (raw.length === 32) {
        const hex = base32ToHex(raw);
        if (hex) {
          infoHash = hex.toLowerCase();
          break;
        }
      }
    }
  }
  if (!infoHash) {
    throw new Error("Magnet URI missing valid xt=urn:btih infohash");
  }

  const dn = params.get("dn")?.trim() || `torrent_${infoHash.slice(0, 8)}`;
  const xlRaw = Number(params.get("xl") || "0");
  const totalSize = Number.isFinite(xlRaw) && xlRaw > 0 ? xlRaw : 0;
  const trackers = params.getAll("tr").filter(Boolean);

  return {
    infoHash,
    name: dn,
    totalSize,
    pieceLength: 262144,
    piecesCount: totalSize > 0 ? Math.ceil(totalSize / 262144) : 0,
    trackers,
    files: totalSize > 0 ? [{ index: 1, path: dn, length: totalSize }] : [],
    sourceUri: trimmed,
  };
}

export function sanitizeTorrentFolderName(raw: string): string {
  const withoutExt = raw.trim().replace(/\.torrent$/i, "").trim();
  const cleaned = withoutExt
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "torrent_download";
  }
  return cleaned.slice(0, 180);
}

export function isTorrentOrMagnetInput(value: string): boolean {
  const trimmed = value.trim();
  return /^magnet:\?xt=urn:btih:/i.test(trimmed) || /\.torrent(\?|$)/i.test(trimmed);
}
