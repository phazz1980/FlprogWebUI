use if_addrs::{get_if_addrs, IfAddr};
use rumqttc::{Client, Event, Incoming, MqttOptions, QoS};
use serde::Serialize;
use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
mod usb;

#[derive(Serialize, Clone)]
struct DiscoveredDevice {
    ip: String,
    port: u16,
    title: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ScanResult {
    devices: Vec<DiscoveredDevice>,
    scanned_subnets: Vec<String>,
}

#[derive(Serialize, Clone)]
struct MqttEventPayload {
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

struct MqttSession {
    client: Client,
    stop: Arc<AtomicBool>,
}

#[derive(Default)]
struct MqttState {
    session: Mutex<Option<MqttSession>>,
}

fn emit_mqtt(app: &AppHandle, payload: MqttEventPayload) {
    let _ = app.emit("mqtt-event", payload);
}

#[tauri::command]
async fn http_get(url: String, timeout_ms: Option<u64>) -> Result<String, String> {
    let ms = timeout_ms.unwrap_or(3000).clamp(300, 15000);
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_millis(ms))
            .timeout_read(Duration::from_millis(ms))
            .build();
        let resp = agent.get(&url).call().map_err(|e| e.to_string())?;
        resp.into_string().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

const FALLBACK_SUBNETS: [[u8; 3]; 4] = [[192, 168, 1], [192, 168, 0], [192, 168, 4], [10, 0, 0]];

fn parse_subnet_from_url(raw: &str) -> Option<[u8; 3]> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("http://") {
        &trimmed[7..]
    } else if lower.starts_with("https://") {
        &trimmed[8..]
    } else {
        trimmed
    };
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host_port.is_empty() || host_port.starts_with('[') {
        return None;
    }
    let host = host_port.split(':').next().unwrap_or("");
    let ip: Ipv4Addr = host.parse().ok()?;
    if ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
    {
        return None;
    }
    let o = ip.octets();
    Some([o[0], o[1], o[2]])
}

fn subnet_priority(prefix: [u8; 3]) -> u8 {
    match prefix {
        [192, 168, 56] | [192, 168, 137] => 2,
        [192, 168, _] => 0,
        [10, _, _] => 1,
        [172, b, _] if (16..=31).contains(&b) => 2,
        _ => 3,
    }
}

fn is_point_to_point_mask(mask: Ipv4Addr) -> bool {
    u32::from(mask).count_ones() >= 30
}

fn prioritize_subnets(prefixes: Vec<[u8; 3]>, limit: usize) -> Vec<[u8; 3]> {
    let has_lan = prefixes.iter().any(|&p| subnet_priority(p) <= 1);
    let mut indexed: Vec<(u8, usize, [u8; 3])> = prefixes
        .into_iter()
        .enumerate()
        .map(|(i, p)| (subnet_priority(p), i, p))
        .filter(|&(prio, _, _)| !has_lan || prio <= 1)
        .collect();
    indexed.sort_by_key(|&(prio, i, _)| (prio, i));
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (_, _, p) in indexed {
        if seen.insert(p) {
            out.push(p);
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

fn format_subnet(prefix: [u8; 3]) -> String {
    format!("{}.{}.{}.x", prefix[0], prefix[1], prefix[2])
}

fn detect_interface_subnets() -> (Vec<[u8; 3]>, HashSet<Ipv4Addr>) {
    let mut prefixes = Vec::new();
    let mut local_ips = HashSet::new();
    if let Ok(addrs) = get_if_addrs() {
        for iface in addrs {
            if let IfAddr::V4(v4) = iface.addr {
                let ip = v4.ip;
                if ip.is_loopback()
                    || ip.is_link_local()
                    || ip.is_unspecified()
                    || is_point_to_point_mask(v4.netmask)
                {
                    continue;
                }
                local_ips.insert(ip);
                if ip.is_private() {
                    let o = ip.octets();
                    prefixes.push([o[0], o[1], o[2]]);
                }
            }
        }
    }
    (prefixes, local_ips)
}

fn build_subnet_ips(
    subnets: &[[u8; 3]],
    exclude: &HashSet<Ipv4Addr>,
    extra_ips: &[Ipv4Addr],
) -> Vec<Ipv4Addr> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for &[a, b, c] in subnets {
        for host in 1..=254u8 {
            let ip = Ipv4Addr::new(a, b, c, host);
            if !exclude.contains(&ip) && seen.insert(ip) {
                out.push(ip);
            }
        }
    }
    for &ip in extra_ips {
        if !exclude.contains(&ip) && seen.insert(ip) {
            out.push(ip);
        }
    }
    out
}

fn probe_esp_ping(ip: Ipv4Addr, port: u16, connect_timeout_ms: u64) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(ip), port);
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(connect_timeout_ms))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!("GET /ping HTTP/1.1\r\nHost: {ip}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let mut total = 0;
    while total < buf.len() {
        match stream.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                if String::from_utf8_lossy(&buf[..total]).contains("ESP32-WEBUI") {
                    return true;
                }
            }
            Err(_) => break,
        }
    }
    false
}

fn scan_targets(ips: &[Ipv4Addr], port: u16, tcp_timeout_ms: u64) -> Vec<DiscoveredDevice> {
    if ips.is_empty() {
        return Vec::new();
    }
    let next_idx = Arc::new(AtomicUsize::new(0));
    let found = Arc::new(Mutex::new(Vec::<DiscoveredDevice>::new()));
    let workers = ips.len().min(64);

    std::thread::scope(|s| {
        for _ in 0..workers {
            let next_idx = Arc::clone(&next_idx);
            let found = Arc::clone(&found);
            s.spawn(move || {
                let agent = ureq::AgentBuilder::new()
                    .timeout_connect(Duration::from_millis(1000))
                    .timeout_read(Duration::from_millis(2000))
                    .build();

                loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    let Some(&ip) = ips.get(idx) else {
                        break;
                    };
                    if !probe_esp_ping(ip, port, tcp_timeout_ms) {
                        continue;
                    }

                    std::thread::sleep(Duration::from_millis(60));

                    let mut title = format!("ESP ({ip})");
                    if let Ok(cfg_resp) = agent.get(&format!("http://{ip}:{port}/config")).call() {
                        if let Ok(cfg_text) = cfg_resp.into_string() {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&cfg_text) {
                                if let Some(t) = val.get("title").and_then(|v| v.as_str()) {
                                    if !t.trim().is_empty() {
                                        title = t.trim().to_string();
                                    }
                                }
                            }
                        }
                    }

                    if let Ok(mut list) = found.lock() {
                        list.push(DiscoveredDevice {
                            ip: ip.to_string(),
                            port,
                            title,
                        });
                    }
                }
            });
        }
    });

    found.lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
async fn scan_lan(
    port: Option<u16>,
    known_urls: Option<Vec<String>>,
) -> Result<ScanResult, String> {
    let port = port.unwrap_or(80);
    let known = known_urls.unwrap_or_default();

    tauri::async_runtime::spawn_blocking(move || {
        let (iface_subnets, local_ips) = detect_interface_subnets();
        let prioritized_iface = prioritize_subnets(iface_subnets, 4);

        let mut stage1_subnets = Vec::new();
        let mut seen_subnets = HashSet::new();

        for url in &known {
            if let Some(prefix) = parse_subnet_from_url(url) {
                if seen_subnets.insert(prefix) {
                    stage1_subnets.push(prefix);
                }
            }
        }
        for prefix in prioritized_iface {
            if seen_subnets.insert(prefix) {
                stage1_subnets.push(prefix);
            }
        }

        let esp_ap_ip = Ipv4Addr::new(192, 168, 4, 1);
        let extra_ips = if !seen_subnets.contains(&[192, 168, 4]) && !local_ips.contains(&esp_ap_ip)
        {
            vec![esp_ap_ip]
        } else {
            Vec::new()
        };

        let mut scanned_subnets: Vec<String> =
            stage1_subnets.iter().map(|&p| format_subnet(p)).collect();
        if !extra_ips.is_empty() {
            scanned_subnets.push(esp_ap_ip.to_string());
        }

        let stage1_ips = build_subnet_ips(&stage1_subnets, &local_ips, &extra_ips);
        let mut devices = scan_targets(&stage1_ips, port, 700);

        if devices.is_empty() {
            let fallback: Vec<[u8; 3]> = FALLBACK_SUBNETS
                .iter()
                .copied()
                .filter(|p| seen_subnets.insert(*p))
                .collect();
            if !fallback.is_empty() {
                for p in &fallback {
                    scanned_subnets.push(format_subnet(*p));
                }
                let fallback_ips = build_subnet_ips(&fallback, &local_ips, &[]);
                devices = scan_targets(&fallback_ips, port, 500);
            }
        }

        let mut seen_ips = HashSet::new();
        devices.retain(|d| seen_ips.insert(d.ip.clone()));
        devices.sort_by_key(|d| {
            d.ip.parse::<Ipv4Addr>()
                .map(|ip| ip.octets())
                .unwrap_or([255, 255, 255, 255])
        });

        Ok(ScanResult {
            devices,
            scanned_subnets,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn stop_existing_session(state: &MqttState) {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(prev) = guard.take() {
            prev.stop.store(true, Ordering::Relaxed);
            let _ = prev.client.disconnect();
        }
    }
}

fn normalize_mqtt_host(raw: &str) -> (&str, Option<u16>) {
    let mut s = raw.trim().trim_end_matches('/');
    for scheme in ["mqtt://", "mqtts://", "tcp://", "ws://", "wss://"] {
        if s.len() >= scheme.len() && s[..scheme.len()].eq_ignore_ascii_case(scheme) {
            s = s[scheme.len()..].trim_end_matches('/');
            break;
        }
    }
    if let Some((host_part, port_part)) = s.rsplit_once(':') {
        if let Ok(p) = port_part.parse::<u16>() {
            return (host_part.trim(), Some(p));
        }
    }
    (s, None)
}

#[tauri::command]
fn mqtt_connect(
    app: AppHandle,
    state: tauri::State<'_, MqttState>,
    host: String,
    port: u16,
    username: String,
    password: String,
    base_topic: String,
) -> Result<(), String> {
    stop_existing_session(&state);

    let client_id = format!(
        "flprog_client_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() % 1_000_000)
            .unwrap_or(1)
    );

    let (clean_host, parsed_port) = normalize_mqtt_host(&host);
    if clean_host.is_empty() {
        return Err("Не указан адрес MQTT-брокера".into());
    }
    let effective_port = parsed_port.unwrap_or(port);

    let mut opts = MqttOptions::new(client_id, clean_host, effective_port);
    opts.set_keep_alive(Duration::from_secs(20));
    opts.set_max_packet_size(256 * 1024, 64 * 1024);
    if !username.trim().is_empty() {
        opts.set_credentials(username.trim(), password);
    }

    let (client, mut connection) = Client::new(opts, 32);
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = Arc::clone(&stop);

    if let Ok(mut guard) = state.session.lock() {
        *guard = Some(MqttSession {
            client: client.clone(),
            stop,
        });
    }

    let sub_client = client;
    let base = base_topic.trim_matches('/').to_string();

    std::thread::spawn(move || {
        for notification in connection.iter() {
            if stop_thread.load(Ordering::Relaxed) {
                break;
            }
            match notification {
                Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                    let _ = sub_client.subscribe(format!("{base}/config"), QoS::AtMostOnce);
                    let _ = sub_client.subscribe(format!("{base}/state"), QoS::AtMostOnce);
                    let _ = sub_client.subscribe(format!("{base}/status"), QoS::AtMostOnce);
                    emit_mqtt(
                        &app,
                        MqttEventPayload {
                            kind: "connected".into(),
                            topic: None,
                            payload: None,
                            message: None,
                        },
                    );
                }
                Ok(Event::Incoming(Incoming::Publish(p))) => {
                    let text = String::from_utf8_lossy(&p.payload).into_owned();
                    emit_mqtt(
                        &app,
                        MqttEventPayload {
                            kind: "message".into(),
                            topic: Some(p.topic),
                            payload: Some(text),
                            message: None,
                        },
                    );
                }
                Err(e) => {
                    emit_mqtt(
                        &app,
                        MqttEventPayload {
                            kind: "error".into(),
                            topic: None,
                            payload: None,
                            message: Some(e.to_string()),
                        },
                    );
                    std::thread::sleep(Duration::from_secs(2));
                }
                _ => {}
            }
        }
        if !stop_thread.load(Ordering::Relaxed) {
            emit_mqtt(
                &app,
                MqttEventPayload {
                    kind: "disconnected".into(),
                    topic: None,
                    payload: None,
                    message: Some("Соединение закрыто".into()),
                },
            );
        }
    });

    Ok(())
}

#[tauri::command]
fn mqtt_publish(
    state: tauri::State<'_, MqttState>,
    topic: String,
    payload: String,
) -> Result<(), String> {
    let client = state
        .session
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|s| s.client.clone())
        .ok_or_else(|| "MQTT не подключён".to_string())?;
    client
        .publish(topic, QoS::AtMostOnce, false, payload.into_bytes())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn mqtt_disconnect(state: tauri::State<'_, MqttState>) -> Result<(), String> {
    stop_existing_session(&state);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(MqttState::default())
        .manage(usb::UsbState::default())
        .invoke_handler(tauri::generate_handler![
            http_get,
            scan_lan,
            mqtt_connect,
            mqtt_publish,
            mqtt_disconnect,
            usb::usb_ports,
            usb::usb_open,
            usb::usb_request,
            usb::usb_close
        ])
        .run(tauri::generate_context!())
        .expect("error while running FlprogWebUI Client");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_subnets_and_rejects_non_lan() {
        assert_eq!(parse_subnet_from_url("http://192.168.1.50"), Some([192, 168, 1]));
        assert_eq!(parse_subnet_from_url("https://10.0.5.12:8080/ping"), Some([10, 0, 5]));
        assert_eq!(parse_subnet_from_url("172.16.4.8"), Some([172, 16, 4]));
        assert_eq!(parse_subnet_from_url("http://127.0.0.1"), None);
        assert_eq!(parse_subnet_from_url("http://169.254.1.2"), None);
        assert_eq!(parse_subnet_from_url("http://esp.local"), None);
        assert_eq!(parse_subnet_from_url("http://[::1]:80"), None);
        assert_eq!(parse_subnet_from_url(""), None);
    }

    #[test]
    fn filters_point_to_point_masks() {
        assert!(is_point_to_point_mask(Ipv4Addr::new(255, 255, 255, 252)));
        assert!(is_point_to_point_mask(Ipv4Addr::new(255, 255, 255, 255)));
        assert!(!is_point_to_point_mask(Ipv4Addr::new(255, 255, 255, 0)));
    }

    #[test]
    fn prioritizes_real_lan_before_virtual_adapters_and_caps() {
        let input = vec![
            [172, 20, 10],
            [192, 168, 56],
            [10, 0, 0],
            [192, 168, 1],
            [192, 168, 1],
            [192, 168, 137],
            [192, 168, 0],
        ];
        assert_eq!(
            prioritize_subnets(input, 4),
            vec![[192, 168, 1], [192, 168, 0], [10, 0, 0]]
        );
        assert_eq!(
            prioritize_subnets(vec![[172, 20, 10], [192, 168, 56]], 4),
            vec![[172, 20, 10], [192, 168, 56]]
        );
    }

    #[test]
    fn normalizes_mqtt_host_schemes() {
        assert_eq!(normalize_mqtt_host("mqtt://m2.wqtt.ru/"), ("m2.wqtt.ru", None));
        assert_eq!(normalize_mqtt_host("m2.wqtt.ru:3401"), ("m2.wqtt.ru", Some(3401)));
        assert_eq!(normalize_mqtt_host("  tcp://192.168.1.10:1883  "), ("192.168.1.10", Some(1883)));
        assert_eq!(normalize_mqtt_host("broker.hivemq.com"), ("broker.hivemq.com", None));
    }

    #[test]
    fn builds_unique_ips_and_excludes_self() {
        let mut exclude = HashSet::new();
        exclude.insert(Ipv4Addr::new(192, 168, 1, 10));
        exclude.insert(Ipv4Addr::new(192, 168, 4, 1));
        let ips = build_subnet_ips(
            &[[192, 168, 1]],
            &exclude,
            &[Ipv4Addr::new(192, 168, 4, 1), Ipv4Addr::new(192, 168, 1, 50)],
        );
        assert_eq!(ips.len(), 253);
        assert!(!ips.contains(&Ipv4Addr::new(192, 168, 1, 10)));
        assert!(!ips.contains(&Ipv4Addr::new(192, 168, 4, 1)));
    }
}
