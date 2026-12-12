//! Only pin windows in the current unlocked workspace can control the collection.
use super::{Inner, ScreenshotState};
use serde_json::{json, Value};
use tauri::{Emitter, Manager};

pub(super) fn catalog(g: &Inner) -> Value {
    let mut items = g
        .pins
        .values()
        .map(|p| {
            json!({
                "id":p.id, "group":p.group, "order":p.order,"hidden":p.hidden,
                "kind":p.kind,"w":p.width.round(),"h":p.height.round()
            })
        })
        .collect::<Vec<_>>();
    items.sort_by_key(|p| {
        (
            p["order"].as_i64(),
            p["group"].as_str().unwrap_or_default().to_owned(),
            p["id"].to_string(),
        )
    });
    json!({"items":items,"solo":g.solo.is_some()})
}

pub(super) fn batch(app: &tauri::AppHandle, sender: &str, args: &Value) -> Result<Value, String> {
    let state = app.state::<ScreenshotState>();
    let op = args["op"].as_str().unwrap_or("list");
    let changes = {
        let mut g = state.0.lock().map_err(|_| "贴图状态锁定")?;
        if !g.pins.contains_key(sender) {
            return Err("贴图已关闭".into());
        }
        if op == "list" {
            return Ok(catalog(&g));
        }
        let ids = args["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|id| g.pins.contains_key(*id))
            .map(str::to_string)
            .collect::<std::collections::BTreeSet<_>>();
        if ids.is_empty() && op != "restore" {
            return Err("请先选择贴图".into());
        }
        let mut actions = vec![];
        if op == "solo" || op == "restore" {
            if op == "solo" && g.solo.is_none() {
                g.solo = Some(g.pins.values().map(|p| (p.id.clone(), p.hidden)).collect());
            }
            let before = if op == "restore" {
                g.solo.take().unwrap_or_default()
            } else {
                Default::default()
            };
            for p in g.pins.values() {
                let hide = if op == "solo" {
                    !ids.contains(&p.id)
                } else {
                    *before.get(&p.id).unwrap_or(&p.hidden)
                };
                actions.push((p.id.clone(), if hide { "hide" } else { "show" }));
            }
        } else {
            if g.solo.is_some() {
                return Err("请先退出独显".into());
            }
            for id in ids {
                let p = g.pins.get_mut(&id).ok_or("贴图已关闭")?;
                match op {
                    "group" => {
                        p.group = args["name"]
                            .as_str()
                            .unwrap_or("")
                            .trim()
                            .chars()
                            .take(40)
                            .collect();
                        p.order = args["order"].as_i64().unwrap_or(0).clamp(-9999, 9999);
                    }
                    "hide" | "show" => {
                        p.hidden = op == "hide";
                        g.hidden.retain(|old| old != &id);
                        if op == "hide" {
                            g.hidden.push(id.clone());
                        }
                    }
                    "opacity" | "zoom" | "move" | "pass" | "recover" => {}
                    _ => return Err("不支持的批量操作".into()),
                }
                if matches!(op, "group" | "hide" | "show") {
                    g.persist_pin(&id, false)?;
                }
                actions.push((id, op));
            }
        }
        actions
    };
    for (id, action) in changes {
        let Some(win) = app.get_webview_window(&format!("screenshot-pin-{id}")) else {
            continue;
        };
        match action {
            "show" => {
                win.set_ignore_cursor_events(false)
                    .map_err(|e| e.to_string())?;
                win.show().map_err(|e| e.to_string())?;
            }
            "hide" => win.hide().map_err(|e| e.to_string())?,
            "move" => {
                let pos = win.outer_position().map_err(|e| e.to_string())?;
                let scale = win.scale_factor().map_err(|e| e.to_string())?;
                let delta =
                    |key: &str| args[key].as_f64().unwrap_or_default().clamp(-200., 200.) * scale;
                win.set_position(tauri::PhysicalPosition::new(
                    pos.x + delta("x") as i32,
                    pos.y + delta("y") as i32,
                ))
                .map_err(|e| e.to_string())?;
            }
            "pass" | "recover" => win
                .set_ignore_cursor_events(action == "pass")
                .map_err(|e| e.to_string())?,
            _ => win
                .emit_to(
                    win.label(),
                    "pin-change",
                    json!({"op":action,"value":args["value"],"name":args["name"]}),
                )
                .map_err(|e| e.to_string())?,
        }
    }
    let g = state.0.lock().map_err(|_| "贴图状态锁定")?;
    Ok(catalog(&g))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_does_not_expose_content_and_sorts_groups() {
        let mut g = Inner::default();
        for (id, order) in [("one", 2), ("two", 1)] {
            g.pins.insert(
                id.into(),
                super::super::PinRecord {
                    id: id.into(),
                    text: Some("private".into()),
                    order,
                    ..Default::default()
                },
            );
        }
        let result = catalog(&g);
        assert_eq!(result["items"][0]["id"], "two");
        assert!(!result.to_string().contains("private"));
    }
}

// Network import is explicit. Pin the checked address so redirects, proxy
// environment variables and DNS changes cannot retarget the request.
pub(super) fn download(source: &str) -> Result<Value, String> {
    use base64::Engine;
    use std::{io::Read, net::ToSocketAddrs, time::Duration};
    let url = reqwest::Url::parse(source).map_err(|_| "图片链接无效")?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("只支持公开 HTTPS 图片直链".into());
    }
    let host = url.domain().ok_or("请使用图片域名")?;
    let ip = (host, 443)
        .to_socket_addrs()
        .map_err(|_| "图片域名解析失败")?
        .find(|addr| match addr.ip() {
            std::net::IpAddr::V4(v) => {
                let [a, b, _, _] = v.octets();
                a > 0
                    && a < 224
                    && !v.is_private()
                    && !v.is_loopback()
                    && !v.is_link_local()
                    && !v.is_documentation()
                    && !(a == 100 && (64..=127).contains(&b))
                    && !(a == 198 && (b == 18 || b == 19))
                    && !(a == 192 && b == 0)
            }
            _ => false,
        })
        .ok_or("只支持公网 IPv4 图片域名")?;
    let response = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, ip)
        .build()
        .map_err(|_| "图片客户端不可用")?
        .get(url)
        .send()
        .map_err(|_| "无法获取图片")?;
    if !response.status().is_success() {
        return Err("请提供可直接访问的图片链接".into());
    }
    let mut bytes = vec![];
    response
        .take(12 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取图片失败")?;
    if bytes.len() > 12 * 1024 * 1024 {
        return Err("网页图片超过 12 MiB".into());
    }
    let mime = if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if super::region::is_gif(&bytes) {
        "image/gif"
    } else if bytes.starts_with(&[255, 216, 255]) {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return Err("仅支持 PNG、JPEG、GIF 或 WebP 图片".into());
    };
    Ok(json!({"mime":mime,"data":super::STANDARD.encode(bytes)}))
}
