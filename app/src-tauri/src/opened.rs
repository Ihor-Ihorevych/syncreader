//! Hands the page the files that the user opened with this app, from the file manager for example.
//! The page cannot ask for a file by its path, so a book never gets to read anything else.

use std::{io::Read, path::PathBuf};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    AppHandle, Manager,
};

type Outcome<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
const PART: usize = 4 * 1024 * 1024;

#[derive(serde::Serialize)]
pub struct File {
    name: String,
    size: usize,
}

/// Names the files and sends what is in them, one after another, through `contents`.
#[tauri::command(async)]
pub fn opened_files(app: AppHandle, contents: Channel<InvokeResponseBody>) -> Result<Vec<File>, String> {
    let paths = app.state::<Opened>().take().map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for path in paths {
        // An empty file tells the page that it could not be read.
        let size = send(&path, &contents).unwrap_or(0);
        files.push(File { name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(), size });
        #[cfg(mobile)] // a copy made for this
        let _ = std::fs::remove_file(path);
    }
    Ok(files)
}

fn send(path: &PathBuf, contents: &Channel<InvokeResponseBody>) -> Outcome<usize> {
    // Read first, so that a file that fails halfway leaves nothing in the stream.
    let mut whole = Vec::new();
    std::fs::File::open(path)?.read_to_end(&mut whole)?;
    for part in whole.chunks(PART) {
        contents.send(InvokeResponseBody::Raw(part.to_vec()))?;
    }
    Ok(whole.len())
}

/// Files from the command line, of this start and of later ones while the app is running.
#[cfg(desktop)]
#[derive(Default)]
pub struct Opened(std::sync::Mutex<Vec<PathBuf>>);

#[cfg(desktop)]
impl Opened {
    fn take(&self) -> Outcome<Vec<PathBuf>> {
        Ok(std::mem::take(&mut *self.0.lock().unwrap()))
    }

    fn add(&self, arguments: impl Iterator<Item = PathBuf>, folder: PathBuf) {
        self.0.lock().unwrap().extend(arguments.skip(1).map(|path| folder.join(path)).filter(|path| path.is_file()));
    }
}

#[cfg(desktop)]
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let opened = Opened::default();
    opened.add(std::env::args_os().map(PathBuf::from), std::env::current_dir().unwrap_or_default());
    app.manage(opened);
    Ok(())
}

/// The app was started again: shows the window that is there, with the files meant for it.
#[cfg(desktop)]
pub fn started_again(app: &AppHandle, arguments: Vec<String>, folder: String) {
    // Nothing is managed yet if it was started twice at the same moment.
    let Some(opened) = app.try_state::<Opened>() else { return };
    opened.add(arguments.into_iter().map(PathBuf::from), folder.into());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.eval("dispatchEvent(new Event('opened-files'))");
    }
}

/// See `OpenedPlugin.kt`.
#[cfg(mobile)]
pub struct Opened(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(mobile)]
impl Opened {
    fn take(&self) -> Outcome<Vec<PathBuf>> {
        #[derive(serde::Deserialize)]
        struct Copied {
            paths: Vec<PathBuf>,
        }
        Ok(self.0.run_mobile_plugin::<Copied>("take", ())?.paths)
    }
}

#[cfg(mobile)]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("opened")
        .setup(|app, api| {
            app.manage(Opened(api.register_android_plugin("app.syncreader.reader", "OpenedPlugin")?));
            Ok(())
        })
        .build()
}
