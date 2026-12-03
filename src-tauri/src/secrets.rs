// The `secret_*` commands: JS's way into the OS credential store (bootleg_plugin_api::secrets, docs/SECRETS.md).
// Off the main thread and off the async runtime's own threads: a keychain call can wait on the user (an unlock or access
// prompt), and every other read queues behind it; on runtime threads those waits would stall other commands.
use bootleg_plugin_api::secrets::{self, Status};

async fn off<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string()) }

/// Never shows a prompt; `access` says whether reading will.
#[tauri::command]
pub async fn secret_status() -> Result<Status, String> { off(secrets::status).await }
/// Reads the secrets, letting macOS ask: the app calls this after explaining why (docs/SECRETS.md, "The macOS prompt").
#[tauri::command]
pub async fn secret_unlock() -> Result<Status, String> { off(|| secrets::unlock().map(|_| secrets::status())).await? }
#[tauri::command]
pub async fn secret_get(key: String) -> Result<Option<String>, String> { off(move || secrets::get(&key)).await? }
#[tauri::command]
pub async fn secret_set(key: String, value: String) -> Result<(), String> { off(move || secrets::set(&key, &value)).await? }
#[tauri::command]
pub async fn secret_delete(key: String) -> Result<(), String> { off(move || secrets::delete(&key)).await? }
