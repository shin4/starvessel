mod asset;
mod daemon;
mod host;

use asset::SharedScope;
use daemon::DaemonBridge;
use host::*;
use serde_json::Value;
use tauri::{async_runtime, Emitter, Manager, State};

// Mirror the UI's DaemonCommand union. Hello and credentials have separate entry points.
#[tauri::command]
async fn sv_rpc(bridge: State<'_, DaemonBridge>, command: Value) -> Result<Value, String> {
    match command["kind"].as_str() {
        Some(
            "list_model_options" | "set_session_model" | "list_sessions" | "create_session"
            | "open_session" | "fork_session" | "undo_turn" | "search_sessions" | "delete_session"
            | "send_message" | "steer" | "follow_up" | "set_notes" | "cancel_run"
            | "resolve_confirm" | "set_trust_mode" | "subscribe" | "unsubscribe" | "list_rules"
            | "save_rule" | "list_peers" | "delegate_peer",
        ) => bridge.rpc(command).await,
        _ => Err("不支持的请求".into()),
    }
}

pub fn run() {
    let scope = SharedScope::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(scope.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            app.manage(DaemonBridge::start(scope, move |event| {
                let _ = handle.emit("sv:event", event);
            }));
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("sv-asset", |ctx, request, responder| {
            let scope = ctx.app_handle().state::<SharedScope>().inner().clone();
            async_runtime::spawn_blocking(move || {
                responder.respond(asset::serve(
                    &scope.read().unwrap(),
                    &request.uri().to_string(),
                ));
            });
        })
        .invoke_handler(tauri::generate_handler![
            sv_rpc,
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
