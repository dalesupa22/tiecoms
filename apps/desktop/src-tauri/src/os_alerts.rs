// CH093: ¿el sistema deja a chaggu mostrar notificaciones?
//
// tauri-plugin-notification siempre responde «concedido» en escritorio, pero macOS (Ajustes › Notificaciones) y
// Windows (Configuración › Notificaciones) pueden tenerlas bloqueadas para chaggu y las descartan en silencio. Con
// el escritorio abierto la web se callaba (CH092) y nadie avisaba. Aquí se lee el permiso real:
//   "granted" → el escritorio avisa y la web le cede el aviso;
//   "denied"  → la web sigue avisando y el escritorio muestra una franja para activarlas;
//   "unknown" → no se pudo saber; se trata como si no pudiera avisar (mejor un aviso de más que ninguno).

#[tauri::command]
pub async fn notification_status(app: tauri::AppHandle, request: bool) -> &'static str {
  let id = app.config().identifier.clone();
  tauri::async_runtime::spawn_blocking(move || status(&id, request)).await.unwrap_or("unknown")
}

/// Abre la pantalla del sistema donde se activan las notificaciones de las apps.
#[tauri::command]
pub fn open_notification_settings() -> Result<(), String> {
  #[cfg(target_os = "macos")]
  let r = std::process::Command::new("open").arg("x-apple.systempreferences:com.apple.Notifications-Settings.extension").spawn();
  #[cfg(target_os = "windows")]
  let r = std::process::Command::new("explorer").arg("ms-settings:notifications").spawn();
  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  let r: std::io::Result<()> = Ok(());
  r.map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub fn is_bundled() -> bool {
  // UNUserNotificationCenter aborta el proceso fuera de un .app (p. ej. `tauri dev`).
  std::env::current_exe().is_ok_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
}

#[cfg(target_os = "macos")]
fn status(_id: &str, request: bool) -> &'static str {
  use std::ptr::NonNull;
  use std::sync::mpsc;
  use std::time::Duration;

  use block2::RcBlock;
  use objc2::runtime::Bool;
  use objc2_foundation::NSError;
  use objc2_user_notifications::{UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter};

  if !is_bundled() { return "unknown"; }

  let read = || -> Option<UNAuthorizationStatus> {
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
      let _ = tx.send(unsafe { settings.as_ref().authorizationStatus() });
    });
    #[allow(unused_unsafe)]
    unsafe { UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&block) };
    rx.recv_timeout(Duration::from_secs(3)).ok()
  };

  let mut st = match read() { Some(s) => s, None => return "unknown" };
  if st == UNAuthorizationStatus::NotDetermined && request {
    // Primera vez: macOS muestra «chaggu quiere enviarte notificaciones».
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |_granted: Bool, _err: *mut NSError| { let _ = tx.send(()); });
    #[allow(unused_unsafe)]
    unsafe {
      UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge,
        &block,
      )
    };
    // Espera a que la persona conteste (sin límite razonable no se bloquea nada: corre fuera del hilo principal).
    let _ = rx.recv_timeout(Duration::from_secs(120));
    st = match read() { Some(s) => s, None => return "unknown" };
  }
  if st == UNAuthorizationStatus::Authorized || st == UNAuthorizationStatus::Provisional || st == UNAuthorizationStatus::Ephemeral {
    "granted"
  } else if st == UNAuthorizationStatus::Denied {
    "denied"
  } else {
    "unknown"
  }
}

#[cfg(target_os = "windows")]
fn status(id: &str, _request: bool) -> &'static str {
  use windows::core::HSTRING;
  use windows::UI::Notifications::{NotificationSetting, ToastNotificationManager};

  // La app instalada (MSI/NSIS) registra su AppUserModelID con el identificador de tauri.conf.json.
  let setting = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id)).and_then(|n| n.Setting());
  match setting {
    Ok(s) if s == NotificationSetting::Enabled => "granted",
    Ok(_) => "denied", // DisabledForApplication, DisabledForUser, DisabledByGroupPolicy o DisabledByManifest
    Err(_) => "unknown",
  }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn status(_id: &str, _request: bool) -> &'static str { "unknown" }
