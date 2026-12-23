import { DeviceProfile, normalizeHttpUrl } from './storage';
import { connectUsb } from './usb';

export interface TransportCallbacks {
  onStatus: (state: 'connecting' | 'connected' | 'error' | 'disconnected', text: string) => void;
  onConfig: (configJson: any) => void;
  onState: (stateObj: Record<string, unknown>) => void;
}

interface TauriGlobal {
  core?: { invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  event?: { listen: <T = unknown>(event: string, cb: (e: { payload: T }) => void) => Promise<() => void> };
}

function getTauri(): TauriGlobal | null {
  const w = window as unknown as { __TAURI__?: TauriGlobal };
  return w.__TAURI__?.core?.invoke ? w.__TAURI__ : null;
}

async function httpGetText(url: string, timeoutMs = 2500): Promise<string> {
  const tauri = getTauri();
  if (tauri?.core) {
    return tauri.core.invoke<string>('http_get', { url, timeoutMs });
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    window.clearTimeout(timer);
  }
}

export interface DiscoveredDevice {
  ip: string;
  port: number;
  title: string;
}

export interface ScanResult {
  devices: DiscoveredDevice[];
  scannedSubnets: string[];
}

export async function scanLanDevices(port = 80, knownUrls: string[] = []): Promise<ScanResult> {
  const tauri = getTauri();
  if (tauri?.core) {
    return tauri.core.invoke<ScanResult>('scan_lan', { port, knownUrls });
  }
  const res = await fetch('/__dev/scan_lan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ port, knownUrls }),
  });
  if (!res.ok) {
    throw new Error('Автопоиск по сети доступен в Vite dev-сервере или приложении Windows / Android');
  }
  return (await res.json()) as ScanResult;
}

export interface ActiveConnection {
  write: (ident: string, value: string | number | boolean) => Promise<void>;
  disconnect: () => Promise<void>;
}

export async function connectDevice(
  device: DeviceProfile,
  cb: TransportCallbacks,
): Promise<ActiveConnection> {
  if (device.mode === 'usb') return connectUsb(device.usbPort || '', cb, device.usbPanel);
  const httpBase = normalizeHttpUrl(device.httpUrl);
  const hasHttp = Boolean(httpBase);
  const hasMqtt = Boolean(device.mqttHost.trim());

  let useMqtt = device.mode === 'mqtt';
  if (device.mode === 'auto') {
    if (hasHttp) {
      cb.onStatus('connecting', 'Проверка локального HTTP…');
      try {
        const pong = await httpGetText(`${httpBase}/ping`, 1500);
        if (pong.trim().length > 0) {
          useMqtt = false;
        } else {
          useMqtt = hasMqtt;
        }
      } catch {
        useMqtt = hasMqtt;
      }
    } else if (hasMqtt) {
      useMqtt = true;
    }
  }

  if (useMqtt) {
    if (!hasMqtt) throw new Error('Не указан адрес MQTT-брокера');
    return connectMqtt(device, cb);
  }

  if (!hasHttp) throw new Error('Не указан локальный IP/URL устройства');
  return connectHttp(httpBase, cb);
}

async function connectHttp(base: string, cb: TransportCallbacks): Promise<ActiveConnection> {
  let stopped = false;
  let timer = 0;
  let busy = false;

  cb.onStatus('connecting', `HTTP: ${base}`);
  const cfgText = await httpGetText(`${base}/config`, 4000);
  const cfg = JSON.parse(cfgText);
  cb.onConfig(cfg);

  const poll = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const stText = await httpGetText(`${base}/state`, 2500);
      const st = JSON.parse(stText);
      if (!stopped) {
        cb.onState(st);
        cb.onStatus('connected', 'HTTP: на связи');
      }
    } catch (err) {
      if (!stopped) {
        const msg = err instanceof Error ? err.message : String(err);
        cb.onStatus('error', `HTTP: ${msg}`);
      }
    } finally {
      busy = false;
      if (!stopped) {
        timer = window.setTimeout(poll, 250);
      }
    }
  };

  void poll();

  return {
    write: async (ident, value) => {
      const val = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
      const url = `${base}/set?var=${encodeURIComponent(ident)}&value=${encodeURIComponent(val)}`;
      await httpGetText(url, 3000);
      void poll();
    },
    disconnect: async () => {
      stopped = true;
      window.clearTimeout(timer);
      cb.onStatus('disconnected', 'Отключено');
    },
  };
}

interface MqttEventPayload {
  kind: 'connected' | 'disconnected' | 'error' | 'message';
  topic?: string;
  payload?: string;
  message?: string;
}

async function connectMqtt(device: DeviceProfile, cb: TransportCallbacks): Promise<ActiveConnection> {
  const tauri = getTauri();
  if (!tauri?.core || !tauri.event) {
    throw new Error('MQTT доступен в приложении Windows / Android (Tauri)');
  }

  const prefix = (device.mqttPrefix || 'flprog/webui').trim().replace(/^\/+|\/+$/g, '') || 'flprog/webui';
  const deviceId = (device.mqttDeviceId || 'esp_webui_1').trim() || 'esp_webui_1';
  const baseTopic = `${prefix}/${deviceId}`;

  cb.onStatus('connecting', `MQTT: ${device.mqttHost}:${device.mqttPort || 1883}`);

  let configLoaded = false;
  let keepaliveTimer = 0;
  const sendSync = (cmd: 'all' | 'keep' | 'off') =>
    tauri.core!.invoke('mqtt_publish', {
      topic: `${baseTopic}/sync`,
      payload: cmd,
    });

  const unlisten = await tauri.event.listen<MqttEventPayload>('mqtt-event', (event) => {
    const ev = event.payload;
    if (ev.kind === 'connected') {
      // Deltas missed during a disconnect require a new baseline.
      configLoaded = false;
      cb.onStatus('connected', 'MQTT: ожидание /config…');
      void sendSync('all').catch(() => {});
      window.clearInterval(keepaliveTimer);
      keepaliveTimer = window.setInterval(() => {
        void sendSync(configLoaded ? 'keep' : 'all').catch(() => {});
      }, 10000);
    } else if (ev.kind === 'disconnected') {
      window.clearInterval(keepaliveTimer);
      keepaliveTimer = 0;
      cb.onStatus('disconnected', ev.message || 'MQTT: отключено');
    } else if (ev.kind === 'error') {
      window.clearInterval(keepaliveTimer);
      keepaliveTimer = 0;
      cb.onStatus('error', `MQTT: ${ev.message || 'ошибка'}`);
    } else if (ev.kind === 'message' && ev.topic && typeof ev.payload === 'string') {
      if (ev.topic === `${baseTopic}/config`) {
        try {
          const cfg = JSON.parse(ev.payload);
          configLoaded = true;
          cb.onConfig(cfg);
          cb.onStatus('connected', 'MQTT: на связи');
        } catch {
          cb.onStatus('error', 'MQTT: некорректный /config');
        }
      } else if (ev.topic === `${baseTopic}/state`) {
        try {
          const st = JSON.parse(ev.payload);
          cb.onState(st);
          cb.onStatus('connected', configLoaded ? 'MQTT: на связи' : 'MQTT: ожидание /config…');
        } catch {
          // ignore malformed state frame
        }
      } else if (ev.topic === `${baseTopic}/status` && ev.payload.trim() === 'offline') {
        cb.onStatus('error', 'MQTT: устройство offline');
      }
    }
  });

  try {
    await tauri.core.invoke('mqtt_connect', {
      host: device.mqttHost.trim(),
      port: device.mqttPort || 1883,
      username: device.mqttUser.trim(),
      password: device.mqttPass,
      baseTopic,
    });
  } catch (err) {
    unlisten();
    throw err;
  }

  return {
    write: async (ident, value) => {
      const val = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
      await tauri.core!.invoke('mqtt_publish', {
        topic: `${baseTopic}/set`,
        payload: JSON.stringify({ var: ident, value: val }),
      });
    },
    disconnect: async () => {
      window.clearInterval(keepaliveTimer);
      keepaliveTimer = 0;
      await sendSync('off').catch(() => {});
      unlisten();
      await tauri.core!.invoke('mqtt_disconnect').catch(() => {});
      cb.onStatus('disconnected', 'Отключено');
    },
  };
}
