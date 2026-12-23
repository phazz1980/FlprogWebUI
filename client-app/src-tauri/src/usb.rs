//! Local USB transport for the explicitly selected FLProg controller.
use serde_json::Value;
use std::sync::{Arc, Mutex};

#[cfg(target_os = "windows")]
mod desktop {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    const PREFIX: &str = "FWUI1";
    const MAX_LINE: usize = 256 * 1024;
    static IDS: AtomicU64 = AtomicU64::new(1);
    pub struct Session {
        id: u64,
        port: Box<dyn serialport::SerialPort>,
        seq: u32,
    }
    #[derive(Default)]
    pub struct UsbState(pub Arc<Mutex<Option<Session>>>);

    fn command(
        op: &str,
        offset: Option<u32>,
        ident: Option<String>,
        value: Option<Value>,
    ) -> Result<String, String> {
        match op {
            "ping" => Ok("PING".into()),
            "config" => Ok(format!("CONFIG {}", offset.ok_or("Нет смещения")?)),
            "state" => Ok("STATE".into()),
            "set" => {
                let name = ident.ok_or("Нет тега")?;
                if name.is_empty()
                    || name.len() > 128
                    || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                {
                    return Err("Недопустимое имя тега".into());
                }
                let v = value.ok_or("Нет значения")?;
                let raw = match v {
                    Value::Bool(b) => {
                        if b {
                            "1".into()
                        } else {
                            "0".into()
                        }
                    }
                    Value::Number(n) => n.to_string(),
                    Value::String(s) => s,
                    _ => return Err("Недопустимый тип значения".into()),
                };
                if raw.len() > 256 || raw.contains('\0') {
                    return Err("Значение USB должно занимать не более 256 байт".into());
                }
                let encoded: String = raw.bytes().map(|b| format!("{b:02x}")).collect();
                Ok(format!(
                    "SET {name} {}",
                    if encoded.is_empty() { "-" } else { &encoded }
                ))
            }
            _ => Err("Неизвестная команда USB".into()),
        }
    }

    fn response(line: &[u8], seq: u32) -> Option<Result<String, String>> {
        let text = std::str::from_utf8(line).ok()?.trim_end_matches('\r');
        let mut fields = text.splitn(4, ' ');
        if fields.next()? != PREFIX || fields.next()?.parse::<u32>().ok()? != seq {
            return None;
        }
        let status = fields.next()?;
        let payload = fields.next().unwrap_or("").to_owned();
        Some(match status {
            "OK" => Ok(payload),
            "ERR" => Err(format!("Контроллер: {payload}")),
            _ => Err("Некорректный ответ USB".into()),
        })
    }
    fn exchange(s: &mut Session, op: &str) -> Result<String, String> {
        s.seq = s.seq.wrapping_add(1).max(1);
        let seq = s.seq;
        s.port
            .write_all(format!("{PREFIX} {seq} {op}\n").as_bytes())
            .map_err(|e| e.to_string())?;
        s.port.flush().map_err(|e| e.to_string())?;
        let end = Instant::now() + Duration::from_secs(3);
        let mut line = Vec::new();
        let mut buf = [0u8; 512];
        while Instant::now() < end {
            match s.port.read(&mut buf) {
                Ok(n) => {
                    for &b in &buf[..n] {
                        if b == b'\n' {
                            if let Some(result) = response(&line, seq) {
                                return result;
                            }
                            line.clear();
                        } else {
                            if line.len() >= MAX_LINE {
                                return Err("Слишком большой ответ USB".into());
                            }
                            line.push(b);
                        }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => (),
                Err(e) => return Err(e.to_string()),
            }
        }
        Err("Контроллер не ответил по USB. Проверьте прошивку и порт.".into())
    }

    pub fn ports() -> Result<Vec<String>, String> {
        let mut names: Vec<_> = serialport::available_ports()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|p| p.port_name)
            .collect();
        names.sort();
        names.dedup();
        Ok(names)
    }
    pub async fn open(state: &UsbState, name: String) -> Result<(u64, String), String> {
        let state = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut guard = state.lock().map_err(|_| "USB state poisoned")?;
            if guard.is_some() {
                return Err("USB уже подключён".into());
            }
            if !ports()?.contains(&name) {
                return Err("Выбранный COM-порт недоступен".into());
            }
            let mut port = serialport::new(name, 115200)
                .timeout(Duration::from_millis(100))
                .dtr_on_open(false)
                .open()
                .map_err(|e| e.to_string())?;
            port.write_data_terminal_ready(false)
                .map_err(|e| e.to_string())?;
            port.write_request_to_send(false)
                .map_err(|e| e.to_string())?;
            let id = IDS.fetch_add(1, Ordering::Relaxed);
            let mut session = Session {
                id,
                port,
                seq: (id as u32).wrapping_mul(100_003),
            };
            // Some USB-UART boards reset when opening; accept only the protocol's handshake.
            let mut pong = exchange(&mut session, "PING");
            if pong.is_err() {
                pong = exchange(&mut session, "PING");
            }
            let pong = pong?;
            let signature = pong
                .strip_prefix("FLPROG ")
                .filter(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("Порт не соответствует FLProg Web UI")?
                .to_owned();
            *guard = Some(session);
            Ok((id, signature))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    pub async fn request(
        state: &UsbState,
        id: u64,
        op: String,
        offset: Option<u32>,
        ident: Option<String>,
        value: Option<Value>,
    ) -> Result<String, String> {
        let cmd = command(&op, offset, ident, value)?;
        let state = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut guard = state.lock().map_err(|_| "USB state poisoned")?;
            let session = guard
                .as_mut()
                .filter(|s| s.id == id)
                .ok_or("USB отключён")?;
            exchange(session, &cmd)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    pub async fn close(state: &UsbState, id: u64) -> Result<(), String> {
        let state = state.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut guard = state.lock().map_err(|_| "USB state poisoned")?;
            if guard.as_ref().is_some_and(|s| s.id == id) {
                *guard = None;
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn validates_commands_and_frames() {
            assert_eq!(
                command(
                    "set",
                    None,
                    Some("a".into()),
                    Some(Value::String("Авто\n".into()))
                )
                .unwrap(),
                "SET a d090d0b2d182d0be0a"
            );
            assert_eq!(
                command(
                    "set",
                    None,
                    Some("a".into()),
                    Some(Value::String("".into()))
                )
                .unwrap(),
                "SET a -"
            );
            assert!(command("set", None, Some("a\nSET".into()), Some(Value::Bool(true))).is_err());
            assert!(command(
                "set",
                None,
                Some("a".into()),
                Some(Value::String("x".repeat(257)))
            )
            .is_err());
            assert!(response(b"boot message", 9).is_none());
            assert!(response(b"FWUI1 8 OK stale", 9).is_none());
            assert_eq!(
                response(b"FWUI1 9 OK {\"x\":1}\r", 9).unwrap().unwrap(),
                "{\"x\":1}"
            );
            assert!(response(b"FWUI1 9 ERR readonly", 9).unwrap().is_err());
        }
    }
}

#[cfg(target_os = "windows")]
pub use desktop::UsbState;
#[cfg(not(target_os = "windows"))]
#[derive(Default)]
pub struct UsbState;

#[tauri::command]
pub fn usb_ports() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        desktop::ports()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("USB пока доступен только в Windows".into())
    }
}
#[tauri::command]
pub async fn usb_open(
    state: tauri::State<'_, UsbState>,
    port: String,
) -> Result<(u64, String), String> {
    #[cfg(target_os = "windows")]
    {
        desktop::open(&state, port).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (state, port);
        Err("USB пока доступен только в Windows".into())
    }
}
#[tauri::command]
pub async fn usb_request(
    state: tauri::State<'_, UsbState>,
    id: u64,
    op: String,
    offset: Option<u32>,
    ident: Option<String>,
    value: Option<Value>,
) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        desktop::request(&state, id, op, offset, ident, value).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (state, id, op, offset, ident, value);
        Err("USB пока доступен только в Windows".into())
    }
}
#[tauri::command]
pub async fn usb_close(state: tauri::State<'_, UsbState>, id: u64) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        desktop::close(&state, id).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (state, id);
        Ok(())
    }
}
