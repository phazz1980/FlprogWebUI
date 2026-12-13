export type ConnectionMode = 'auto' | 'http' | 'mqtt';

export interface DeviceProfile {
  id: string;
  name: string;
  mode: ConnectionMode;
  httpUrl: string;
  mqttHost: string;
  mqttPort: number;
  mqttPrefix: string;
  mqttDeviceId: string;
  mqttUser: string;
  mqttPass: string;
}

const STORAGE_KEY = 'flprog_client_devices_v1';

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function loadDevices(): DeviceProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveDevices(devices: DeviceProfile[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(devices));
}

export function createEmptyDevice(): DeviceProfile {
  return {
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: '',
    mode: 'auto',
    httpUrl: '',
    mqttHost: '',
    mqttPort: 1883,
    mqttPrefix: 'flprog/webui',
    mqttDeviceId: 'esp_webui_1',
    mqttUser: '',
    mqttPass: '',
  };
}
