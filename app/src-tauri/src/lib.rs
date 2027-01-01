/// The window only shows the web app. It gets no access to the computer, so a book never can either.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("SyncReader could not start");
}
