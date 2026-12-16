export const APP_VERSION = "1.0.0";
export const GITHUB_REPO = "DrMustafaFathy/FluxGet";
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName?: string;
  releaseNotes?: string;
  publishedAt?: string;
  downloadUrl?: string;
  downloadFileName?: string;
  sha256?: string;
  payloadUrl?: string;
  payloadFileName?: string;
  payloadSha256?: string;
  htmlUrl: string;
  error?: string;
}

export function normalizeVersion(raw: string): string {
  return (raw || "").trim().replace(/^v/i, "");
}

export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split(".")
    .map((n) => parseInt(n.replace(/\D.*$/, ""), 10) || 0);
  const pb = normalizeVersion(b)
    .split(".")
    .map((n) => parseInt(n.replace(/\D.*$/, ""), 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export async function getRunningAppVersion(): Promise<string> {
  try {
    if (typeof window !== "undefined" && window.fluxRealm?.getAppVersion) {
      const v = await window.fluxRealm.getAppVersion();
      if (v && v.trim()) return normalizeVersion(v);
    }
  } catch {
    // ignore
  }
  return APP_VERSION;
}

const TRUSTED_GITHUB_RELEASE_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

export function sanitizeTrustedGitHubUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!TRUSTED_GITHUB_RELEASE_HOSTS.has(host)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
  digest?: string;
}

interface GitHubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  html_url?: string;
  assets?: GitHubAsset[];
}

export function parseAssetSha256Digest(rawDigest: string | undefined): string | undefined {
  if (!rawDigest || typeof rawDigest !== "string") return undefined;
  const cleaned = rawDigest.trim().replace(/^sha256:/i, "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(cleaned) ? cleaned : undefined;
}

function buildUpdateResultFromRelease(
  data: GitHubRelease,
  currentVersion: string
): UpdateCheckResult {
  const rawVer = data.tag_name || data.name || currentVersion;
  const latestVersion = normalizeVersion(rawVer);
  const assets = Array.isArray(data.assets) ? data.assets : [];

  // Prefer fluxget-setup-*.exe, then fall back to any .exe release asset on trusted GitHub hosts
  const preferredAsset =
    assets.find((a) => /^fluxget-setup-.*\.exe$/i.test((a.name || "").trim())) ||
    assets.find((a) => /\.exe$/i.test((a.name || "").trim()));

  // Prefer FluxGet-Payload-*.zip for silent in-app background staging & restart
  const payloadAsset =
    assets.find((a) => /^FluxGet-Payload-.*\.zip$/i.test((a.name || "").trim())) ||
    assets.find((a) => /payload.*\.zip$/i.test((a.name || "").trim()));

  const safeDownloadUrl = sanitizeTrustedGitHubUrl(preferredAsset?.browser_download_url);
  const safeSha256 = safeDownloadUrl ? parseAssetSha256Digest(preferredAsset?.digest) : undefined;
  const safePayloadUrl = sanitizeTrustedGitHubUrl(payloadAsset?.browser_download_url);
  const safePayloadSha256 = safePayloadUrl
    ? parseAssetSha256Digest(payloadAsset?.digest)
    : undefined;
  const safeHtmlUrl = sanitizeTrustedGitHubUrl(data.html_url) || GITHUB_RELEASES_PAGE;

  return {
    ok: true,
    currentVersion,
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    releaseName: data.name || `FluxGet v${latestVersion}`,
    releaseNotes: data.body || "",
    publishedAt: data.published_at,
    downloadUrl: safeDownloadUrl,
    downloadFileName: safeDownloadUrl ? preferredAsset?.name : undefined,
    sha256: safeSha256,
    payloadUrl: safePayloadUrl,
    payloadFileName: safePayloadUrl ? payloadAsset?.name : undefined,
    payloadSha256: safePayloadSha256,
    htmlUrl: safeHtmlUrl,
  };
}

const STABLE_RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+$/;

function isStableRelease(release: GitHubRelease | undefined): release is GitHubRelease {
  if (!release || release.draft || release.prerelease) return false;
  return STABLE_RELEASE_TAG_RE.test((release.tag_name || "").trim());
}

export async function checkForFluxGetUpdate(
  explicitVersion?: string
): Promise<UpdateCheckResult> {
  const currentVersion = normalizeVersion(explicitVersion || (await getRunningAppVersion()));
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 10000);

  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: ctrl.signal,
    });

    if (res.ok) {
      const data = (await res.json()) as GitHubRelease;
      if (isStableRelease(data)) {
        return buildUpdateResultFromRelease(data, currentVersion);
      }
    } else if (res.status !== 404) {
      throw new Error(`HTTP ${res.status}`);
    }

    // Fallback: inspect published releases and pick ONLY the newest stable vX.Y.Z non-prerelease
    const listRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=20`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: ctrl.signal,
    });
    if (listRes.ok) {
      const releases = (await listRes.json()) as GitHubRelease[];
      const stable = (Array.isArray(releases) ? releases : []).filter((r) => isStableRelease(r));
      stable.sort((a, b) => compareVersions(b.tag_name || "", a.tag_name || ""));
      const picked = stable[0];
      if (picked) {
        return buildUpdateResultFromRelease(picked, currentVersion);
      }
    }

    return {
      ok: true,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      htmlUrl: GITHUB_RELEASES_PAGE,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      htmlUrl: GITHUB_RELEASES_PAGE,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}
