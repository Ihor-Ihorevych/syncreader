mod opened;
mod reading;
mod updates;

/// The window only shows the web app. Besides updating the app itself and the files that the user
/// opens with it, it gets no access to the computer, so a book never can either.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = {
        // With its data somewhere else it is another app, as in the tests, and may run beside this one.
        if let Some(folder) = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER") {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut hash = DefaultHasher::new();
            folder.hash(&mut hash);
            context.config_mut().identifier += &format!(".{:x}", hash.finish());
        }
        builder.plugin(tauri_plugin_single_instance::init(opened::started_again)).setup(|app| {
            updates::setup(app.handle())?;
            Ok(opened::setup(app.handle())?)
        })
    };
    // Not in `setup`: the window is loading by then, and each would wait for the other for ever.
    #[cfg(mobile)]
    let builder = builder.plugin(updates::plugin()).plugin(reading::plugin()).plugin(opened::plugin());
    builder
        .invoke_handler(tauri::generate_handler![
            updates::find_update,
            updates::install_update,
            opened::opened_files,
            reading::set_reading
        ])
        .run(context)
        .expect("SyncReader could not start");
}
