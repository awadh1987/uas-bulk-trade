fn main() {
    let default_url = std::env::var("UAS_DEFAULT_SERVER_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://trading-ye.online".to_string());

    println!("cargo:rustc-env=UAS_DEFAULT_SERVER_URL={default_url}");
    println!("cargo:rerun-if-env-changed=UAS_DEFAULT_SERVER_URL");

    tauri_build::build()
}
