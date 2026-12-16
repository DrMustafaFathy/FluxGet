use std::collections::HashSet;
use std::sync::OnceLock;

static ADULT_DOMAINS_RAW: &str = include_str!("../resources/adult_domains.txt");
static ADULT_DOMAIN_SET: OnceLock<HashSet<&'static str>> = OnceLock::new();

pub const ADULT_TLDS: &[&str] = &[".xxx", ".porn", ".sex", ".adult"];
pub const BLOCKED_ADULT_ERROR: &str = "Downloads from adult websites are blocked";

const BLOCKED_NSFW_EXTRACTORS: &[&str] = &[
    "pornhub",
    "xvideos",
    "xnxx",
    "xhamster",
    "redtube",
    "youporn",
    "tube8",
    "spankbang",
    "eporner",
    "beeg",
    "tnaflix",
    "empflix",
    "txxx",
    "upornia",
    "porntrex",
    "hqporner",
    "motherless",
    "thumbzilla",
    "chaturbate",
    "stripchat",
    "bongacams",
    "cam4",
    "camsoda",
    "myfreecams",
    "livejasmin",
    "streamate",
    "onlyfans",
    "fansly",
    "manyvids",
    "clips4sale",
    "iwantclips",
    "brazzers",
    "bangbros",
    "realitykings",
    "naughtyamerica",
    "kink",
    "hanime",
    "nhentai",
    "rule34",
    "erome",
    "redgifs",
    "missav",
    "javhd",
    "spankwire",
    "extremetube",
    "keezmovies",
    "drtuber",
    "sunporno",
    "pornone",
    "porntube",
    "vporn",
];

fn adult_domain_set() -> &'static HashSet<&'static str> {
    ADULT_DOMAIN_SET.get_or_init(|| {
        let mut set = HashSet::with_capacity(65_536);
        for line in ADULT_DOMAINS_RAW.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                set.insert(trimmed);
            }
        }
        set
    })
}

/// Extract a normalized lowercase DNS hostname from a URL (or bare host string).
/// Never falls back to raw substring matching across paths/queries.
pub fn extract_normalized_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let raw_host = if let Ok(parsed) = url::Url::parse(trimmed) {
        if !matches!(
            parsed.scheme(),
            "http" | "https" | "ws" | "wss" | "ftp" | "ftps"
        ) {
            return None;
        }
        parsed.host_str()?.to_string()
    } else if !trimmed.contains(':') && !trimmed.contains('/') && !trimmed.contains(' ') {
        trimmed.to_string()
    } else {
        return None;
    };

    let norm = raw_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_matches('.')
        .to_ascii_lowercase();

    if norm.is_empty() || norm.parse::<std::net::IpAddr>().is_ok() {
        return None;
    }

    Some(norm)
}

/// Strict hostname/suffix + TLD check against the compiled adult blocklist.
pub fn is_blocked_adult_host(host: &str) -> bool {
    let norm = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_matches('.')
        .to_ascii_lowercase();

    if norm.is_empty() || !norm.contains('.') {
        return false;
    }

    if ADULT_TLDS.iter().any(|tld| norm.ends_with(tld)) {
        return true;
    }

    let set = adult_domain_set();
    let mut cursor = norm.as_str();
    loop {
        if set.contains(cursor) {
            return true;
        }
        match cursor.find('.') {
            Some(idx) => cursor = &cursor[idx + 1..],
            None => break,
        }
    }

    false
}

/// Check both the target URL and optional referring/page URL using strict hostname parsing.
pub fn is_blocked_adult_url(raw_url: &str, referer: Option<&str>) -> bool {
    if extract_normalized_host(raw_url)
        .map(|h| is_blocked_adult_host(&h))
        .unwrap_or(false)
    {
        return true;
    }

    if let Some(ref_url) = referer {
        if extract_normalized_host(ref_url)
            .map(|h| is_blocked_adult_host(&h))
            .unwrap_or(false)
        {
            return true;
        }
    }

    false
}

/// Inspect yt-dlp JSON metadata to catch NSFW extractors or resolved adult webpage URLs.
pub fn is_blocked_ytdlp_metadata(meta: &serde_json::Value) -> bool {

    for key in ["extractor", "extractor_key"] {
        if let Some(raw) = meta.get(key).and_then(|v| v.as_str()) {
            let low = raw.trim().to_ascii_lowercase();
            let base = low.split(':').next().unwrap_or(&low);
            if BLOCKED_NSFW_EXTRACTORS.contains(&base) || BLOCKED_NSFW_EXTRACTORS.contains(&low.as_str())
            {
                return true;
            }
        }
    }

    if let Some(webpage) = meta.get("webpage_url").and_then(|v| v.as_str()) {
        if is_blocked_adult_url(webpage, None) {
            return true;
        }
    }

    if let Some(orig) = meta.get("original_url").and_then(|v| v.as_str()) {
        if is_blocked_adult_url(orig, None) {
            return true;
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_direct_and_subdomain_adult_hosts() {
        assert!(is_blocked_adult_url("https://pornhub.com/view_video.php?viewkey=1", None));
        assert!(is_blocked_adult_url("https://cdn1.eu.xvideos-cdn.com/video.mp4", None));
        assert!(is_blocked_adult_url("https://www.chaturbate.com/room", None));
        assert!(is_blocked_adult_url("https://onlyfans.com/user", None));
    }

    #[test]
    fn blocks_adult_tlds() {
        assert!(is_blocked_adult_url("https://random-new-site.xxx/video", None));
        assert!(is_blocked_adult_url("https://stream.example.porn/clip.mp4", None));
        assert!(is_blocked_adult_url("https://demo.sex/", None));
        assert!(is_blocked_adult_url("https://demo.adult/watch", None));
    }

    #[test]
    fn blocks_generic_cdn_when_referer_is_adult() {
        assert!(is_blocked_adult_url(
            "https://d1234.cloudfront.net/media/segment.ts",
            Some("https://www.xhamster.com/videos/abc")
        ));
    }

    #[test]
    fn allows_benign_urls_with_sensitive_substrings() {
        assert!(!is_blocked_adult_url("https://analytics.google.com/collect", None));
        assert!(!is_blocked_adult_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ", None));
        assert!(!is_blocked_adult_url("https://www.essex.ac.uk/courses", None));
        assert!(!is_blocked_adult_url(
            "https://en.wikipedia.org/wiki/Pornhub_documentary?note=xxx",
            Some("https://en.wikipedia.org/")
        ));
    }

    #[test]
    fn blocks_ytdlp_nsfw_metadata_and_allows_age_restricted_videos() {
        assert!(!is_blocked_ytdlp_metadata(&serde_json::json!({
            "id": "abc",
            "title": "Age-restricted YouTube documentary",
            "age_limit": 18,
            "extractor": "youtube",
            "webpage_url": "https://www.youtube.com/watch?v=abc12345678"
        })));
        assert!(!is_blocked_ytdlp_metadata(&serde_json::json!({
            "id": "abc",
            "age_limit": 21
        })));
        assert!(is_blocked_ytdlp_metadata(&serde_json::json!({
            "id": "abc",
            "extractor_key": "PornHub",
            "age_limit": 0
        })));
        assert!(is_blocked_ytdlp_metadata(&serde_json::json!({
            "id": "abc",
            "extractor": "generic",
            "webpage_url": "https://cdn.example.adult/embed/1"
        })));
        assert!(!is_blocked_ytdlp_metadata(&serde_json::json!({
            "id": "dQw4w9WgXcQ",
            "title": "Safe Documentary",
            "age_limit": 0,
            "extractor": "youtube",
            "webpage_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        })));
        assert!(!is_blocked_ytdlp_metadata(&serde_json::json!({
            "age_limit": 16,
            "extractor": "vimeo",
            "webpage_url": "https://vimeo.com/12345"
        })));
    }
}
