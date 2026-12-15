// 只在用户点预览时从指定站点读取 HTML 头部。与工作区客户端隔离，不携带登录态。
use std::{io::Read, time::Duration};

fn target(raw: &str) -> Option<tauri::Url> {
    if raw.len() > 8192 {
        return None;
    }
    let mut url = super::external_link(raw)?;
    if url.scheme() != "https" || url.port().is_some() {
        return None;
    }
    let path = url.path().trim_end_matches('/');
    let allowed = match url.host_str()? {
        "r.qq.com" => path == "/wetype/voicerecorder",
        "mp.weixin.qq.com" => path == "/s" || path.starts_with("/s/"),
        "www.bilibili.com" => path.starts_with("/video/"),
        "www.yuque.com" => path.split('/').skip(1).filter(|s| !s.is_empty()).count() >= 3,
        "github.com" => {
            let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
            let valid = |s: &str| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            };
            matches!(parts.as_slice(), [owner, repo] if valid(owner) && valid(repo))
                || matches!(parts.as_slice(), [owner, repo, "pull" | "issues", id]
                    if valid(owner) && valid(repo) && id.parse::<u64>().is_ok())
        }
        _ => false,
    };
    url.set_fragment(None);
    allowed.then_some(url)
}

pub(super) fn fetch_head(raw: &str) -> Option<String> {
    let url = target(raw)?;
    let response = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .user_agent("WAO-LinkPreview/1.0")
        .build()
        .ok()?
        .get(url)
        .header("Accept", "text/html")
        .send()
        .ok()?;
    let mime = response
        .headers()
        .get("content-type")?
        .to_str()
        .ok()?
        .split(';')
        .next()?;
    if !response.status().is_success() || !mime.trim().eq_ignore_ascii_case("text/html") {
        return None;
    }
    let mut bytes = Vec::new();
    response.take(192 * 1024).read_to_end(&mut bytes).ok()?;
    let head = String::from_utf8_lossy(&bytes);
    let end = head.to_ascii_lowercase().find("</head>")?;
    Some(head[..end].to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_only_known_https_pages() {
        for url in [
            "https://r.qq.com/wetype/voicerecorder?share_token=example#part",
            "https://mp.weixin.qq.com/s/example",
            "https://www.bilibili.com/video/example",
            "https://www.yuque.com/team/book/page",
            "https://github.com/team/project/issues/12",
        ] {
            assert!(target(url).unwrap().fragment().is_none());
        }
        for url in [
            "http://r.qq.com/wetype/voicerecorder",
            "https://r.qq.com.evil.test/wetype/voicerecorder",
            "https://r.qq.com:1234/wetype/voicerecorder",
            "https://r.qq.com/wetype/voicerecorder/../other",
            "https://r.qq.com@127.0.0.1/wetype/voicerecorder",
            "https://me:secret@github.com/team/project",
            "https://github.com/team/project/raw/main/",
            "https://github.com/",
            "https://127.0.0.1/",
        ] {
            assert!(target(url).is_none());
        }
    }
}
