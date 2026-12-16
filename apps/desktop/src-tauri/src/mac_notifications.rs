// CH118. macOS rechaza los envíos de NSUserNotificationCenter (notify-rust) si la app
// ya consultó el permiso con UNUserNotificationCenter. Usar este último también para
// publicar, tanto desde la web empaquetada como desde las descargas en Rust.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2_foundation::{NSError, NSString, NSUUID};
use objc2_user_notifications::{UNMutableNotificationContent, UNNotificationRequest, UNUserNotificationCenter};
use tauri::plugin::{Builder, Plugin, TauriPlugin};

pub fn init() -> TauriPlugin<tauri::Wry> {
  // Conservar window.Notification y los permisos de IPC del plugin sin instalar su emisor antiguo.
  let js = tauri_plugin_notification::init::<tauri::Wry>().initialization_script()
    .expect("tauri-plugin-notification debe proporcionar window.Notification");
  Builder::new("notification")
    .js_init_script(js)
    .invoke_handler(tauri::generate_handler![notify, is_permission_granted, request_permission])
    .build()
}

// Igual que el plugin de escritorio, el puente indica que está disponible. El permiso
// efectivo lo consulta os_alerts::notification_status al arrancar y recuperar el foco.
#[tauri::command]
fn is_permission_granted() -> bool { true }

#[tauri::command]
fn request_permission() -> &'static str { "granted" }

#[derive(serde::Deserialize)]
struct Options {
  title: String,
  body: Option<String>,
}

#[tauri::command]
fn notify(options: Options) {
  show(&options.title, options.body.as_deref().unwrap_or_default());
}

fn request(title: &str, body: &str) -> Retained<UNNotificationRequest> {
  let content = UNMutableNotificationContent::new();
  content.setTitle(&NSString::from_str(title));
  content.setBody(&NSString::from_str(body));
  // Chaggu ya reproduce el sonido. Un identificador por envío evita reemplazos silenciosos.
  UNNotificationRequest::requestWithIdentifier_content_trigger(&NSUUID::new().UUIDString(), &content, None)
}

pub fn show(title: &str, body: &str) {
  if !crate::os_alerts::is_bundled() { return; }
  let done = RcBlock::new(|error: *mut NSError| {
    if !error.is_null() {
      // No enviar título ni contenido al registro.
      eprintln!("macOS rechazó el aviso (código {})", unsafe { (*error).code() });
    }
  });
  UNUserNotificationCenter::currentNotificationCenter()
    .addNotificationRequest_withCompletionHandler(&request(title, body), Some(&done));
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn avisos_inmediatos_distintos_sin_duplicar_sonido() {
    let first = request("Prueba", "Mensaje");
    let second = request("Prueba", "Mensaje");
    assert_ne!(first.identifier(), second.identifier());
    assert_eq!(second.content().title().to_string(), "Prueba");
    assert_eq!(second.content().body().to_string(), "Mensaje");
    assert!(second.trigger().is_none());
    assert!(second.content().sound().is_none());
  }

  #[test]
  fn interfaz_de_notificaciones_del_plugin() {
    let js = init().initialization_script().unwrap();
    for command in ["notify", "is_permission_granted", "request_permission"] {
      assert!(js.contains(&format!("plugin:notification|{command}")));
    }
  }
}
