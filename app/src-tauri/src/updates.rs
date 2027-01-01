//! Finds, downloads and installs new versions. The page can only start these two steps: where updates
//! come from and which key must have signed them is fixed when the app is built.
//! Only builds made by `.github/workflows/release.yml` have that setting, so others never update themselves.

use tauri::{AppHandle, Manager, State};

fn enabled(app: &AppHandle) -> bool {
    app.config().plugins.0.contains_key("updater")
}

#[tauri::command]
pub async fn find_update(app: AppHandle, native: State<'_, Native>) -> Result<Option<String>, String> {
    if !enabled(&app) {
        return Ok(None);
    }
    native.find(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_update(native: State<'_, Native>) -> Result<(), String> {
    native.install().await.map_err(|e| e.to_string())
}

type Outcome<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[cfg(desktop)]
#[derive(Default)]
pub struct Native(std::sync::Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>);

#[cfg(desktop)]
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.manage(Native::default());
    if enabled(app) {
        app.plugin(tauri_plugin_updater::Builder::new().build())?;
    }
    Ok(())
}

#[cfg(desktop)]
impl Native {
    async fn find(&self, app: &AppHandle) -> Outcome<Option<String>> {
        use tauri_plugin_updater::UpdaterExt;
        let Some(update) = app.updater()?.check().await? else { return Ok(None) };
        let version = update.version.clone();
        let have = self.0.lock().unwrap().as_ref().is_some_and(|(old, _)| old.version == version);
        if !have {
            let installer = update.download(|_, _| {}, || {}).await?; // also checks the signature
            *self.0.lock().unwrap() = Some((update, installer));
        }
        Ok(Some(version))
    }

    async fn install(&self) -> Outcome<()> {
        let ready = self.0.lock().unwrap().clone();
        let (update, installer) = ready.ok_or("There is no update to install")?;
        Ok(update.install(installer)?) // closes the app
    }
}

/// See `UpdatePlugin.kt`.
#[cfg(mobile)]
pub struct Native(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(mobile)]
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("updates")
            .setup(|app, api| {
                app.manage(Native(api.register_android_plugin("app.syncreader.reader", "UpdatePlugin")?));
                Ok(())
            })
            .build(),
    )
}

#[cfg(mobile)]
impl Native {
    async fn find(&self, app: &AppHandle) -> Outcome<Option<String>> {
        #[derive(serde::Deserialize)]
        struct Found {
            version: Option<String>,
        }
        let manifest = &app.config().plugins.0["updater"]["endpoints"][0];
        let found: Found = self.0.run_mobile_plugin_async("find", serde_json::json!({ "manifest": manifest })).await?;
        Ok(found.version)
    }

    async fn install(&self) -> Outcome<()> {
        Ok(self.0.run_mobile_plugin_async("install", ()).await?)
    }
}
