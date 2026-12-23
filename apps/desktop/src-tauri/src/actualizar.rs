//! Actualizar sin descargar ni reemplazar a mano (docs/ACTUALIZAR.md). La web muestra la franja y pide cada paso; aquí se busca el paquete
//! para esta instalación, se baja, se comprueba su firma y se instala. Si algo falla, la app queda como estaba y la web ofrece la descarga
//! de siempre. La llave pública va en tauri.conf.json: mientras esté vacía, no se busca nada.
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::task::Poll;
use std::time::Duration;

use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{ipc::Channel, AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Un paquete de chaggu pesa unos 20 MB. Lo que pase de aquí no es uno, y se deja de bajar.
const MAX: u64 = 300 << 20;

/// Lo que se encontró y, ya bajado y comprobado, su paquete.
#[derive(Default)]
pub struct Found(Mutex<Option<(Update, Option<Vec<u8>>)>>);

fn text(e: impl std::fmt::Display) -> String { e.to_string() }

fn setting<'a>(app: &'a AppHandle, path: &str) -> &'a str {
  app.config().plugins.0.get("updater").and_then(|c| c.pointer(path)).and_then(|v| v.as_str()).unwrap_or_default()
}

/// El paquete tiene que venir del mismo sitio que el aviso. La firma ya impide instalar uno ajeno; esto evita bajarlo.
fn same_site(notice: &str, package: &Url) -> bool { Url::parse(notice).is_ok_and(|n| n.origin() == package.origin()) }

/// De cuánto va la bajada, de 0 a 100. Sin tamaño conocido se queda en 0.
fn percent(done: u64, total: Option<u64>) -> u8 {
  match total { Some(t) if t > 0 => (done.saturating_mul(100) / t).min(100) as u8, _ => 0 }
}

/// El icono junto al reloj, en Windows: si no se quita antes de cerrar, queda ahí uno que ya no hace nada.
fn show_tray(app: &AppHandle, on: bool) { if let (true, Some(tray)) = (cfg!(windows), app.tray_by_id("tray")) { let _ = tray.set_visible(on); } }

/// La versión que hay para esta instalación (Mac o el .exe de Windows), o nada.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<String>, String> {
  // El .msi lo pone sistemas: actualizarlo pide clave de administrador y, si quien usa el computador no la tiene, chaggu se cierra y no vuelve a abrir.
  if setting(&app, "/pubkey").is_empty() || matches!(bundle_type(), Some(BundleType::Msi)) { return Ok(None); }
  let before = app.clone();
  let updater = app.updater_builder()
    // En Windows corre antes de abrir el instalador. Lo de fábrica esconde las ventanas y borra el icono, y si el antivirus no deja abrirlo
    // la app queda prendida sin que se vea: aquí solo se esconde el icono, y vuelve si algo falla (update_install). Sale sin avisar a los
    // demás, así que el tamaño y el lugar de la ventana se guardan aquí.
    .on_before_exit(move || { let _ = before.save_window_state(StateFlags::all()); show_tray(&before, false); })
    .timeout(Duration::from_secs(20))
    // Sin límite para bajar (hay redes lentas), pero si deja de llegar algo por medio minuto se da por perdida.
    .configure_client(|c| c.connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(30)))
    .build().map_err(text)?;
  let found = updater.check().await.map_err(text)?;
  if found.as_ref().is_some_and(|u| !same_site(setting(&app, "/endpoints/0"), &u.download_url)) { return Err("el paquete no está en el sitio de chaggu".into()); }
  let version = found.as_ref().map(|u| u.version.clone());
  let state = app.state::<Found>();
  let mut slot = state.0.lock().unwrap();
  // Lo que ya se bajó de ese mismo paquete se conserva.
  if !matches!((&*slot, &found), (Some((old, Some(_))), Some(new)) if old.version == new.version && old.signature == new.signature) { *slot = found.map(|u| (u, None)); }
  Ok(version)
}

/// Baja el paquete, avisando cada punto, y comprueba que lo firmó chaggu y que es de esa versión.
#[tauri::command]
pub async fn update_download(app: AppHandle, progress: Channel<u8>) -> Result<(), String> {
  let update = app.state::<Found>().0.lock().unwrap().as_ref().map(|(u, _)| u.clone()).ok_or("sin actualización")?;
  let (size, mut done, mut told) = (AtomicU64::new(0), 0u64, 0u8);
  let bytes = {
    let mut package = std::pin::pin!(update.download(|n, total| {
      done += n as u64;
      size.store(done.max(total.unwrap_or(0)), Relaxed);
      let now = percent(done, total);
      if now > told { told = now; let _ = progress.send(now); }
    }, || {}));
    std::future::poll_fn(|cx| if size.load(Relaxed) > MAX { Poll::Ready(Err("el paquete pesa demasiado".into())) } else { package.as_mut().poll(cx).map_err(text) }).await?
  };
  *app.state::<Found>().0.lock().unwrap() = Some((update, Some(bytes)));
  Ok(())
}

/// Instala esa versión, si es la que se bajó, y vuelve a abrir. En Windows el instalador cierra la app y la abre al terminar.
#[tauri::command]
pub async fn update_install(app: AppHandle, version: String) -> Result<(), String> {
  let (update, bytes) = match app.state::<Found>().0.lock().unwrap().take() {
    Some((update, Some(bytes))) if update.version == version => (update, bytes),
    _ => return Err("sin paquete".into()),
  };
  // Aparte: descomprime y, si la carpeta no es de esta persona, el Mac le pide la clave y espera.
  let done = tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await.map_err(text).and_then(|r| r.map_err(text));
  if done.is_err() { show_tray(&app, true); }
  done?;
  app.request_restart();
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::{percent, same_site};
  use tauri::Url;

  #[test]
  fn mismo_sitio() {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let notice = conf["plugins"]["updater"]["endpoints"][0].as_str().unwrap();
    let from = |url: &str| same_site(notice, &Url::parse(url).unwrap());
    assert!(from("https://www.chaggu.com/descargas/chaggu-0.3.33-mac.app.tar.gz"));
    assert!(!from("http://www.chaggu.com/descargas/chaggu-0.3.33-mac.app.tar.gz"), "sin cifrar");
    assert!(!from("https://www.chaggu.com.otro.co/chaggu.tar.gz"), "otro sitio");
    assert!(!same_site("", &Url::parse("https://www.chaggu.com/x").unwrap()), "sin dirección");
  }

  #[test]
  fn porcentaje() {
    assert_eq!(percent(0, Some(200)), 0);
    assert_eq!(percent(50, Some(200)), 25);
    assert_eq!(percent(200, Some(200)), 100);
    assert_eq!(percent(300, Some(200)), 100, "llegó más de lo anunciado");
    assert_eq!(percent(50, None), 0, "sin tamaño");
    assert_eq!(percent(50, Some(0)), 0);
  }
}
