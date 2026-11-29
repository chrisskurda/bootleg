// The `secret_*` commands: JS's way into the OS credential store (bootleg_plugin_api::secrets, docs/SECRETS.md).
// async: a keychain call can wait on the user (an unlock or access prompt), which must not block the main thread.
use bootleg_plugin_api::secrets::{self, Status};

/// Never shows a prompt; `access` says whether reading will (async: the quiet look at the keychain is off the main thread).
#[tauri::command]
pub async fn secret_status() -> Status { secrets::status() }
/// Reads the secrets, letting macOS ask: the app calls this after explaining why (docs/SECRETS.md, "The macOS prompt").
#[tauri::command]
pub async fn secret_unlock() -> Result<Status, String> { secrets::unlock().map(|_| secrets::status()) }
#[tauri::command]
pub async fn secret_get(key: String) -> Result<Option<String>, String> { secrets::get(&key) }
#[tauri::command]
pub async fn secret_set(key: String, value: String) -> Result<(), String> { secrets::set(&key, &value) }
#[tauri::command]
pub async fn secret_delete(key: String) -> Result<(), String> { secrets::delete(&key) }
