//! Keep phone layout and tour progress independent of WebView storage and desktop settings.
use super::Database;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct MobilePreferences {
    pub intro_done: bool,
    pub tour_done: bool,
    pub navigation: Option<serde_json::Value>,
}

impl Database {
    pub(crate) fn mobile_preferences(&self) -> Result<MobilePreferences, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        Self::read_mobile_preferences(&conn)
    }

    fn read_mobile_preferences(conn: &rusqlite::Connection) -> Result<MobilePreferences, String> {
        let json: Option<String> = conn
            .query_row(
                "SELECT value_json FROM kv_settings WHERE key = 'mobile_ui_v1'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(json
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default())
    }

    pub(crate) fn save_mobile_preferences(&self, change: MobilePreferences) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut saved = Self::read_mobile_preferences(&conn)?;
        // Intro, tour and navigation saves can complete out of order.
        saved.tour_done |= change.tour_done;
        saved.intro_done |= change.intro_done || saved.tour_done;
        if let Some(nav) = change.navigation {
            if !nav["bottom"].is_array() || !nav["sidebar"].is_array() {
                return Err("无效的导航配置".into());
            }
            saved.navigation = Some(nav);
        }
        let json = serde_json::to_string(&saved).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO kv_settings(key, value_json) VALUES('mobile_ui_v1', ?1)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            [json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mobile_layout_and_tour_survive_reopen_and_independent_saves() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let path = dir.join("mobile.sqlite");
        let nav = json!({"bottom": [], "sidebar": [{"label": "我的收件箱"}]});
        {
            let db = Database::open(&path).unwrap();
            assert!(!db.mobile_preferences().unwrap().intro_done);
            db.save_mobile_preferences(MobilePreferences {
                tour_done: true,
                ..Default::default()
            })
            .unwrap();
            db.save_mobile_preferences(MobilePreferences {
                navigation: Some(nav.clone()),
                ..Default::default()
            })
            .unwrap();
            db.save_mobile_preferences(MobilePreferences {
                intro_done: true,
                ..Default::default()
            })
            .unwrap();
            assert!(db
                .save_mobile_preferences(MobilePreferences {
                    navigation: Some(json!({"bottom": false})),
                    ..Default::default()
                })
                .is_err());
            db.save_settings(&Default::default()).unwrap();
        }
        let saved = Database::open(path).unwrap().mobile_preferences().unwrap();
        assert!(saved.intro_done && saved.tour_done);
        assert_eq!(saved.navigation, Some(nav));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
