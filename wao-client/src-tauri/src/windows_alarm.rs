// Use the installed app's shortcut identity. The OS owns the schedule, including
// when WAO is closed. Never include account names or credentials in launch data.
use super::{hash, json, text, Engine, Mutex, Result, Value, STANDARD};
use windows::{
    core::HSTRING,
    Data::Xml::Dom::XmlDocument,
    Foundation::DateTime,
    UI::Notifications::{
        NotificationSetting, ScheduledToastNotification, ToastNotificationManager,
    },
};

const EPOCH_MS: i64 = 11_644_473_600_000;
static ALARMS: Mutex<()> = Mutex::new(());

fn valid_key(key: &str) -> bool {
    key.len() <= 512 && serde_json::from_str::<(String, Option<String>)>(key).is_ok()
}

fn content(scope: &str, key: &str, title: &str, child: bool) -> String {
    let heading = if child {
        "子任务闹钟"
    } else {
        "任务闹钟"
    };
    let token = STANDARD.encode(key);
    let body = title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<toast launch="{scope}{token}"><visual><binding template="ToastGeneric"><text>{heading}</text><text>{body}</text></binding></visual></toast>"#
    )
}

pub(super) fn update(app: &str, profile: &str, args: &Value) -> Result<Value> {
    let _serial = ALARMS.lock().map_err(|_| "请重试闹钟操作")?;
    let scope = format!("wao.alarm.{}.", hash(profile.as_bytes()));
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app))?;
    let pending = notifier.GetScheduledToastNotifications()?;
    let mut items = json!({});
    let mut previous = None;
    for i in 0..pending.Size()? {
        let alarm = pending.GetAt(i)?;
        let token = alarm
            .Content()?
            .DocumentElement()?
            .GetAttribute(&HSTRING::from("launch"))?
            .to_string();
        let Some(encoded) = token.strip_prefix(&scope) else {
            continue;
        };
        let key = String::from_utf8(STANDARD.decode(encoded)?)?;
        if !valid_key(&key) {
            continue;
        }
        items[&key] = json!(alarm.DeliveryTime()?.UniversalTime / 10_000 - EPOCH_MS);
        if args["key"] == key {
            previous = Some(alarm)
        }
    }
    if args["key"].is_null() {
        return Ok(json!({"items":items}));
    }
    let key = text(args, "key")?;
    let at = args["at"].as_i64().ok_or("闹钟时间无效")?;
    if !valid_key(key) {
        return Err("闹钟目标无效".into());
    }
    if args["expected"].as_i64() != Some(items[key].as_i64().unwrap_or(0)) {
        return Ok(json!({"items":items, "error":"闹钟已变化，请重新打开后确认"}));
    }
    if at == 0 {
        if let Some(old) = previous {
            notifier.RemoveFromSchedule(&old)?;
        }
        items.as_object_mut().unwrap().remove(key);
    } else {
        let title = text(args, "title")?;
        if title.is_empty() || title.chars().count() > 512 {
            return Err("请检查任务标题".into());
        }
        if at <= chrono::Utc::now().timestamp_millis() {
            return Err("请选择未来的时间".into());
        }
        if notifier.Setting()? != NotificationSetting::Enabled {
            return Err("请在 Windows 系统设置中允许 WAO 通知".into());
        }
        let ticks = at
            .checked_add(EPOCH_MS)
            .and_then(|n| n.checked_mul(10_000))
            .ok_or("闹钟时间无效")?;
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(content(
            &scope,
            key,
            title,
            args["child"] == true,
        )))?;
        let next = ScheduledToastNotification::CreateScheduledToastNotification(
            &xml,
            DateTime {
                UniversalTime: ticks,
            },
        )?;
        // Retain the old schedule if Windows rejects the replacement.
        notifier.AddToSchedule(&next)?;
        if let Some(old) = previous {
            if let Err(error) = notifier.RemoveFromSchedule(&old) {
                notifier.RemoveFromSchedule(&next)?;
                return Err(error.into());
            }
        }
        items[key] = json!(at);
    }
    Ok(json!({"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escapes_task_text_and_encodes_the_target() {
        let key = r#"["a", "x&y"]"#;
        assert!(valid_key(key));
        assert!(!valid_key(r#"["wrong"]"#));
        let xml = content("scope.", key, "<a> & 中文", true);
        assert!(xml.contains("子任务闹钟"));
        assert!(xml.contains("&lt;a&gt; &amp; 中文"));
        assert!(xml.contains(&format!("scope.{}", STANDARD.encode(key))));
    }
}

pub(super) fn notify_message(app: &tauri::AppHandle, profile: &str, room: &str, title: &str) -> Result<()> {
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::ToastNotification;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app.config().identifier.as_str()))?;
    if notifier.Setting()? != NotificationSetting::Enabled {
        return Err("请在系统设置中允许 WAO 发送通知".into());
    }
    let document = XmlDocument::new()?;
    let heading = title.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    document.LoadXml(&HSTRING::from(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{heading}</text><text>收到新消息</text></binding></visual></toast>"#
    )))?;
    let notification = ToastNotification::CreateToastNotification(&document)?;
    let scope = super::communication_label(profile);
    let room = room.to_owned();
    let app = app.clone();
    notification.Activated(&TypedEventHandler::new(move |_, _| {
        super::focus_message(&app, &scope, &room);
        Ok(())
    }))?;
    notifier.Show(&notification)?;
    Ok(())
}
