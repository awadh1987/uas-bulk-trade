use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::Manager;
use url::Url;

pub const DEFAULT_SERVER_URL: &str = env!("UAS_DEFAULT_SERVER_URL");
pub const APP_IDENTIFIER: &str = "com.uas.tradingye";
pub const PRODUCT_NAME: &str = "UAS Trading-YE";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalConfig {
    pub identifier: String,
    pub product_name: String,
    pub default_server_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    pub sqlite_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalInfo {
    pub identifier: String,
    pub product_name: String,
    pub default_server_url: String,
    pub local_data_dir: String,
    pub sqlite_dir: String,
    pub config_dir: String,
}

fn build_portal_info(
    local_data_dir: &PathBuf,
    sqlite_dir: &PathBuf,
    config_dir: &PathBuf,
) -> PortalInfo {
    PortalInfo {
        identifier: APP_IDENTIFIER.to_string(),
        product_name: PRODUCT_NAME.to_string(),
        default_server_url: DEFAULT_SERVER_URL.to_string(),
        local_data_dir: local_data_dir.to_string_lossy().into_owned(),
        sqlite_dir: sqlite_dir.to_string_lossy().into_owned(),
        config_dir: config_dir.to_string_lossy().into_owned(),
    }
}

#[tauri::command]
fn get_portal_info(app: tauri::AppHandle) -> Result<PortalInfo, String> {
    let local_data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("Failed to resolve local data dir: {e}"))?;
    let app_config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config dir: {e}"))?;
    let sqlite_dir = local_data_dir.join("sqlite");
    let config_dir = local_data_dir.join("config");
    let _ = &app_config_dir;
    Ok(build_portal_info(&local_data_dir, &sqlite_dir, &config_dir))
}

fn is_allowed_portal_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return false;
    };
    if parsed.username() != "" || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    match parsed.scheme() {
        "https" => host == "trading-ye.online" || host.ends_with(".trading-ye.online"),
        "http" => host == "127.0.0.1" || host == "localhost",
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_portal_info])
        .setup(|app| {
            let local_data_dir = app.path().app_local_data_dir()?;
            let app_config_dir = app.path().app_config_dir()?;
            let sqlite_dir = local_data_dir.join("sqlite");
            let config_dir = local_data_dir.join("config");

            fs::create_dir_all(&sqlite_dir)?;
            fs::create_dir_all(&config_dir)?;
            fs::create_dir_all(&app_config_dir)?;

            let portal_json_path = config_dir.join("portal.json");
            let mut override_url: Option<String> = None;

            if portal_json_path.exists() {
                if let Ok(raw) = fs::read_to_string(&portal_json_path) {
                    if let Ok(parsed) = serde_json::from_str::<PortalConfig>(&raw) {
                        if let Some(candidate) = parsed.server_url {
                            let trimmed = candidate.trim().to_string();
                            if is_allowed_portal_url(&trimmed) {
                                override_url = Some(trimmed);
                            }
                        }
                    }
                }
            } else {
                let default_cfg = PortalConfig {
                    identifier: APP_IDENTIFIER.to_string(),
                    product_name: PRODUCT_NAME.to_string(),
                    default_server_url: DEFAULT_SERVER_URL.to_string(),
                    server_url: None,
                    sqlite_dir: sqlite_dir.to_string_lossy().into_owned(),
                };
                if let Ok(serialized) = serde_json::to_string_pretty(&default_cfg) {
                    let _ = fs::write(&portal_json_path, format!("{serialized}\n"));
                }
            }

            if let Some(target_url) = override_url {
                if target_url != DEFAULT_SERVER_URL {
                    if let Ok(parsed_url) = Url::parse(&target_url) {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.navigate(parsed_url);
                        }
                    }
                }
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running UAS Trading-YE desktop application");
}
