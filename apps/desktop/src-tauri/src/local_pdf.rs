//! CH113: chaggu como visor y firmador de PDFs del computador («Abrir con → chaggu», o «Firmar un PDF…» en la app).
//!
//! La web dibuja, firma y estampa el PDF (pdf.js + pdf-lib, sin subirlo a ningún servidor). Aquí solo va lo que un
//! navegador no puede: recibir el archivo que abrió el sistema, leerlo y guardar el resultado donde la persona elija.
//! La web nunca lee ni escribe una ruta cualquiera: solo las que llegaron por el sistema o por un diálogo del sistema.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const MAX_PDF_BYTES: u64 = 300 * 1024 * 1024;

#[derive(Default)]
pub struct LocalPdfs {
  /// Abiertos antes de que la web escuchara (al lanzar la app con un PDF).
  pending: Mutex<Vec<String>>,
  /// Rutas que la web puede leer: las que dio el sistema o un diálogo.
  allowed: Mutex<HashSet<PathBuf>>,
}

fn is_pdf_path(p: &Path) -> bool {
  p.extension().map(|e| e.eq_ignore_ascii_case("pdf")).unwrap_or(false) && p.is_file()
}

fn allow(app: &AppHandle, p: &Path) -> PathBuf {
  let p = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
  app.state::<LocalPdfs>().allowed.lock().unwrap().insert(p.clone());
  p
}

/// PDFs que abrió el sistema (Finder / Explorador / argumentos): se guardan y se avisa a la web.
pub fn open_paths(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) -> bool {
  let mut any = false;
  for p in paths.into_iter().filter(|p| is_pdf_path(p)) {
    let p = allow(app, &p);
    let s = p.to_string_lossy().to_string();
    app.state::<LocalPdfs>().pending.lock().unwrap().push(s.clone());
    let _ = app.emit("chaggu:open-pdf", s);
    any = true;
  }
  any
}

/// Argumentos de la línea de comandos (Windows: «Abrir con» lanza `chaggu.exe "C:\…\doc.pdf"`).
pub fn open_args(app: &AppHandle, args: &[String]) -> bool {
  open_paths(app, args.iter().skip(1).filter(|a| !a.starts_with('-')).map(PathBuf::from))
}

/// La web, al arrancar o al recibir el aviso, toma los PDFs pendientes (cada uno una sola vez).
#[tauri::command]
pub fn take_opened_pdfs(state: tauri::State<LocalPdfs>) -> Vec<String> {
  std::mem::take(&mut *state.pending.lock().unwrap())
}

#[tauri::command]
pub fn read_local_pdf(state: tauri::State<LocalPdfs>, path: String) -> Result<Response, String> {
  let p = PathBuf::from(&path);
  if !state.allowed.lock().unwrap().contains(&p) {
    return Err("Ruta no permitida".into());
  }
  let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
  if meta.len() > MAX_PDF_BYTES {
    return Err("El PDF es demasiado grande (máximo 300 MB)".into());
  }
  let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
  if !looks_like_pdf(&bytes) {
    return Err("Este archivo no es un PDF".into());
  }
  Ok(Response::new(bytes))
}

fn looks_like_pdf(b: &[u8]) -> bool {
  b.len() > 8 && b[..b.len().min(1024)].windows(5).any(|w| w == b"%PDF-")
}

/// «Firmar un PDF…»: diálogo del sistema para elegir uno.
#[tauri::command]
pub async fn pick_local_pdf(app: AppHandle) -> Result<Option<String>, String> {
  let a = app.clone();
  let picked = tauri::async_runtime::spawn_blocking(move || a.dialog().file().set_title("Elige un PDF").add_filter("PDF", &["pdf"]).blocking_pick_file())
    .await
    .map_err(|e| e.to_string())?;
  let Some(fp) = picked else { return Ok(None) };
  let p = fp.into_path().map_err(|e| e.to_string())?;
  if !is_pdf_path(&p) {
    return Err("Este archivo no es un PDF".into());
  }
  Ok(Some(allow(&app, &p).to_string_lossy().to_string()))
}

fn header(req: &Request<'_>, name: &str) -> Option<String> {
  req.headers().get(name).and_then(|v| v.to_str().ok()).map(percent_decode)
}

fn percent_decode(s: &str) -> String {
  let b = s.as_bytes();
  let mut out = Vec::with_capacity(b.len());
  let mut i = 0;
  while i < b.len() {
    if b[i] == b'%' && i + 2 < b.len() {
      if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
        out.push(v);
        i += 3;
        continue;
      }
    }
    out.push(b[i]);
    i += 1;
  }
  String::from_utf8_lossy(&out).into_owned()
}

fn clean_name(name: &str) -> String {
  let n: String = name.chars().map(|c| if "/\\:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
  let n = n.trim().trim_matches('.').to_string();
  let n = if n.is_empty() { "documento firmado.pdf".to_string() } else { n };
  if n.to_ascii_lowercase().ends_with(".pdf") { n } else { format!("{n}.pdf") }
}

/// Guardar el PDF firmado: el cuerpo son los bytes; `x-name` el nombre sugerido y `x-source` el original (su carpeta
/// es la que se propone). Devuelve la ruta elegida, o nada si la persona canceló.
#[tauri::command]
pub async fn save_local_pdf(app: AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
  let InvokeBody::Raw(bytes) = request.body() else { return Err("Faltan los bytes del PDF".into()) };
  if !looks_like_pdf(bytes) || bytes.len() as u64 > MAX_PDF_BYTES {
    return Err("El resultado no es un PDF válido".into());
  }
  let bytes = bytes.clone();
  let name = clean_name(&header(&request, "x-name").unwrap_or_default());
  let dir = header(&request, "x-source")
    .map(PathBuf::from)
    .filter(|p| app.state::<LocalPdfs>().allowed.lock().unwrap().contains(p))
    .and_then(|p| p.parent().map(Path::to_path_buf))
    .or_else(|| app.path().document_dir().ok());
  let a = app.clone();
  let picked = tauri::async_runtime::spawn_blocking(move || {
    let mut d = a.dialog().file().set_title("Guardar PDF").set_file_name(name).add_filter("PDF", &["pdf"]);
    if let Some(dir) = dir {
      d = d.set_directory(dir);
    }
    d.blocking_save_file()
  })
  .await
  .map_err(|e| e.to_string())?;
  let Some(fp) = picked else { return Ok(None) };
  let mut p = fp.into_path().map_err(|e| e.to_string())?;
  if !p.extension().map(|e| e.eq_ignore_ascii_case("pdf")).unwrap_or(false) {
    p.set_extension("pdf");
  }
  // Escribir a un temporal y renombrar: si falla a mitad, el archivo que había (quizá el original) queda intacto.
  let tmp = p.with_extension("pdf.chaggu-tmp");
  std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &p).map_err(|e| {
    let _ = std::fs::remove_file(&tmp);
    e.to_string()
  })?;
  Ok(Some(allow(&app, &p).to_string_lossy().to_string()))
}

/// «Mostrar en Finder / en la carpeta» de un PDF ya guardado.
#[tauri::command]
pub fn reveal_local_pdf(app: AppHandle, path: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  if !app.state::<LocalPdfs>().allowed.lock().unwrap().contains(&p) {
    return Err("Ruta no permitida".into());
  }
  use tauri_plugin_opener::OpenerExt;
  app.opener().reveal_item_in_dir(&p).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn nombres() {
    assert_eq!(clean_name("Acuerdo comercial (firmado).pdf"), "Acuerdo comercial (firmado).pdf");
    assert_eq!(clean_name("a/b:c"), "a_b_c.pdf");
    assert_eq!(clean_name(""), "documento firmado.pdf");
    assert_eq!(percent_decode("Acuerdo%20comercial%20%C3%B1.pdf"), "Acuerdo comercial ñ.pdf");
    assert_eq!(percent_decode("100%"), "100%");
  }

  #[test]
  fn pdf() {
    assert!(looks_like_pdf(b"%PDF-1.7\n..."));
    assert!(!looks_like_pdf(b"hola mundo"));
  }
}
