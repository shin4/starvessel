mod asset;
mod daemon;
mod host;

use asset::SharedScope;
use daemon::DaemonBridge;
use host::*;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{async_runtime, AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

const KEEP: &str = "继续运行";
const STOP: &str = "停止并退出";

/// Set while a quit is being decided, so repeated ⌘Q presses show one dialog.
#[derive(Default)]
struct Quitting(AtomicBool);

// Mirror the UI's DaemonCommand union. Hello and credentials have separate entry points.
fn is_ui_command(kind: Option<&str>) -> bool {
    matches!(
        kind,
        Some(
            "list_model_options"
                | "set_provider_endpoint"
                | "set_session_model"
                | "list_sessions"
                | "create_session"
                | "open_session"
                | "fork_session"
                | "undo_turn"
                | "search_sessions"
                | "delete_session"
                | "send_message"
                | "steer"
                | "set_notes"
                | "cancel_run"
                | "resolve_confirm"
                | "set_trust_mode"
                | "subscribe"
                | "unsubscribe"
                | "list_rules"
                | "save_rule"
        )
    )
}

#[tauri::command]
async fn sv_rpc(bridge: State<'_, DaemonBridge>, command: Value) -> Result<Value, String> {
    if !is_ui_command(command["kind"].as_str()) {
        return Err("不支持的请求".into());
    }
    bridge.rpc(command).await
}

#[test]
fn retired_commands_and_credential_operations_never_pass_through_sv_rpc() {
    for kind in [
        "follow_up",
        "list_peers",
        "delegate_peer",
        "keychain_get",
        "keychain_set",
        "keychain_delete",
        "keychain_status",
        "hello",
    ] {
        assert!(!is_ui_command(Some(kind)));
    }
    assert!(!is_ui_command(None));
    for kind in [
        "steer",
        "cancel_run",
        "resolve_confirm",
        "send_message",
        "set_provider_endpoint",
    ] {
        assert!(is_ui_command(Some(kind)));
    }
}

#[tauri::command]
fn sv_reconnect(bridge: State<'_, DaemonBridge>) {
    bridge.reconnect();
}

fn request_quit(app: &AppHandle) {
    if app.state::<Quitting>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    async_runtime::spawn(async move {
        if app
            .state::<DaemonBridge>()
            .active_sessions()
            .await
            .is_empty()
        {
            return app.exit(0);
        }
        // macOS makes the first button the default. Closing the Windows dialog picks the second.
        let (first, second) = if cfg!(windows) {
            (STOP, KEEP)
        } else {
            (KEEP, STOP)
        };
        let mut dialog = app
            .dialog()
            .message("退出会停止正在运行的任务和命令，已完成的修改会保留。")
            .title("还有任务在运行，停止并退出？")
            .buttons(MessageDialogButtons::OkCancelCustom(
                first.into(),
                second.into(),
            ));
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        dialog.show_with_result(move |answer| {
            if matches!(answer, MessageDialogResult::Custom(label) if label == STOP) {
                app.exit(0);
            } else {
                app.state::<Quitting>().0.store(false, Ordering::SeqCst);
            }
        });
    });
}

/// The stock Quit item terminates the app without an event that could be held back.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    if let Some(submenu) = items.first().and_then(|item| item.as_submenu()) {
        if let Some(last) = submenu.items()?.len().checked_sub(1) {
            submenu.remove_at(last)?;
        }
        let text = format!("Quit {}", app.package_info().name);
        submenu.append(&MenuItem::with_id(app, "quit", text, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

pub fn run() {
    let scope = SharedScope::default();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu).on_menu_event(|app, event| {
        if event.id() == "quit" {
            request_quit(app);
        }
    });
    builder
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                request_quit(window.app_handle());
            }
        })
        .manage(Quitting::default())
        .plugin(tauri_plugin_dialog::init())
        .manage(scope.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            let bridge = DaemonBridge::start(scope, move |event| {
                let _ = handle.emit("sv:event", event);
            });
            let mut online = bridge.online();
            app.manage(bridge);
            let handle = app.handle().clone();
            async_runtime::spawn(async move {
                while online.changed().await.is_ok() {
                    if !*online.borrow_and_update() {
                        let _ = handle.emit("sv:offline", ());
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sv_rpc,
            sv_reconnect,
            host_pick_folder,
            host_open_external,
            host_reveal_path,
            host_keychain_status,
            host_keychain_set,
            host_keychain_delete
        ])
        .build(tauri::generate_context!())
        .expect("无法启动星舟")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                async_runtime::block_on(app.state::<DaemonBridge>().shutdown());
            }
        });
}
