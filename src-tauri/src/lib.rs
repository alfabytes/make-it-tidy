mod bridge;

use std::sync::Mutex;

use bridge::{BridgeConfig, BridgeProcess};
use tauri::{Manager, RunEvent};

enum BridgeStateInner {
    Running(BridgeProcess),
    Failed(String),
    Stopped,
}

struct BridgeState(Mutex<BridgeStateInner>);

#[tauri::command]
fn get_bridge_config(state: tauri::State<'_, BridgeState>) -> Result<BridgeConfig, String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "Bridge state lock poisoned.".to_string())?;
    match &*guard {
        BridgeStateInner::Running(process) => Ok(process.config()),
        BridgeStateInner::Failed(err) => Err(err.clone()),
        BridgeStateInner::Stopped => Err("Python bridge is not running.".to_string()),
    }
}

fn shutdown_bridge(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<BridgeState>() {
        let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if let BridgeStateInner::Running(mut process) =
            std::mem::replace(&mut *guard, BridgeStateInner::Stopped)
        {
            process.shutdown();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let resource_dir = app.path().resource_dir().ok();
            let initial = match BridgeProcess::spawn(resource_dir.as_deref()) {
                Ok(process) => BridgeStateInner::Running(process),
                Err(err) => {
                    eprintln!("Failed to start Python bridge: {err}");
                    BridgeStateInner::Failed(err)
                }
            };
            app.manage(BridgeState(Mutex::new(initial)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_bridge_config])
        .build(tauri::generate_context!())
        .expect("error while building Make It Tidy Tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            shutdown_bridge(app_handle);
        }
    });
}
