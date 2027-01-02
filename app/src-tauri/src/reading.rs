//! While a book is open on a phone, the screen stays on and the volume keys turn pages. See `ReadingPlugin.kt`.

use tauri::AppHandle;

#[tauri::command]
#[cfg_attr(desktop, allow(unused_variables))]
pub async fn set_reading(app: AppHandle, open: bool, awake: bool) -> Result<(), String> {
    #[cfg(mobile)]
    {
        use tauri::Manager;
        let arguments = serde_json::json!({ "open": open, "awake": awake });
        app.state::<Native>().0.run_mobile_plugin_async::<()>("set", arguments).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(mobile)]
struct Native(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(mobile)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::new("reading")
        .setup(|app, api| {
            app.manage(Native(api.register_android_plugin("app.syncreader.reader", "ReadingPlugin")?));
            Ok(())
        })
        .build()
}
