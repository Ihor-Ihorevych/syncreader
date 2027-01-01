mod updates;

/// The window only shows the web app. Besides updating the app itself, it gets no access to the
/// computer, so a book never can either.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| Ok(updates::setup(app.handle())?))
        .invoke_handler(tauri::generate_handler![updates::find_update, updates::install_update])
        .run(tauri::generate_context!())
        .expect("SyncReader could not start");
}
