//! EmbyBond Desktop — Tauri 2 application entry.

mod build_info;
mod clash;
mod commands;
mod config;
mod status;
mod supervisor;
#[cfg(windows)]
mod winutil;

use commands::{AppState, AppStateInner};
use config::AppPaths;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

const APP_TITLE: &str = "EmbyBond Desktop";

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let start = MenuItem::with_id(app, "start", "启动服务", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", "停止服务", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 EmbyBond Desktop", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &start, &stop, &quit])?;
    let icon = app.default_window_icon().cloned();
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(APP_TITLE)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "start" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let inner = state.inner.clone();
                    inner.auto_resume.store(true, Ordering::SeqCst);
                    std::thread::spawn(move || {
                        let store = config::load_store(&inner.paths);
                        if let Some(applied) = store.applied {
                            let _ = commands::do_apply(&inner, applied, None, false);
                        }
                    });
                }
            }
            "stop" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let inner = state.inner.clone();
                    std::thread::spawn(move || {
                        let _guard = inner.op_lock.lock().unwrap_or_else(|e| e.into_inner());
                        inner.auto_resume.store(false, Ordering::SeqCst);
                        let _ = inner.sup.stop();
                    });
                }
            }
            "quit" => commands::quit_now(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(ic) = icon {
        builder = builder.icon(ic);
    }
    builder.build(app)?;
    Ok(())
}

pub fn run() {
    let minimized_at_start = std::env::args().any(|a| a == "--minimized" || a == "--tray");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .setup(move |app| {
            let handle = app.handle().clone();
            let paths = AppPaths::from_env();
            paths.ensure().ok();
            let sup = supervisor::Supervisor::new(paths.clone());
            sup.attach_app(handle.clone());
            let clash_state = Arc::new(clash::ClashState::new());
            let inner = Arc::new(AppStateInner {
                paths: paths.clone(),
                sup: sup.clone(),
                clash: clash_state.clone(),
                op_lock: Arc::new(Mutex::new(())),
                status_cache: Default::default(),
                quitting: Arc::new(AtomicBool::new(false)),
                auto_resume: AtomicBool::new(false),
                memory_secret: Mutex::new(None),
            });
            app.manage(AppState { inner: inner.clone() });
            sup.spawn_watchdog();

            // Low-frequency Clash controller monitor (reads applied settings each tick).
            let mon_inner = inner.clone();
            let mon_op_lock = inner.op_lock.clone();
            clash::spawn_monitor(clash_state.clone(), paths.clone(), mon_op_lock, move || commands::get_secret(&mon_inner));

            build_tray(&handle)?;

            // Keep cores running after app restarts when a config was applied before.
            let store = config::load_store(&paths);
            let has_applied = store.applied.as_ref().map(|s| s.mode != config::MODE_OFF).unwrap_or(false);
            if has_applied {
                inner.auto_resume.store(true, Ordering::SeqCst);
                let inner2 = inner.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(600));
                    let store = config::load_store(&inner2.paths);
                    if let Some(applied) = store.applied {
                        let _ = commands::do_apply(&inner2, applied, None, false);
                    }
                });
            }
            commands::spawn_auto_resume(inner.clone());

            if minimized_at_start {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let quitting = app
                    .try_state::<AppState>()
                    .map(|s| s.inner.quitting.load(Ordering::SeqCst))
                    .unwrap_or(false);
                if !quitting {
                    // Default: closing the window only hides it to the tray;
                    // the app and cores keep running until "退出" in the tray.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap,
            commands::get_status,
            commands::get_playback_history,
            commands::save_draft,
            commands::apply_settings,
            commands::start_service,
            commands::stop_service,
            commands::clash_probe,
            commands::get_extension_script,
            commands::clear_secret,
            commands::quit_app,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build EmbyBond Desktop")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<AppState>() {
                    state.inner.sup.shutdown_for_exit();
                    state.inner.quitting.store(true, Ordering::SeqCst);
                }
            }
        });
}