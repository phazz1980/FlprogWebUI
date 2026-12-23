import type { ActiveConnection, TransportCallbacks } from './transport';
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
function invoke(): Invoke {
  const api = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke;
  if (!api) throw new Error('USB доступен в приложении Windows, не в браузере');
  return api;
}
export async function listUsbPorts(): Promise<string[]> { return invoke()<string[]>('usb_ports'); }
export function parseConfigChunk(text: string, offset: number, prevTotal?: number) {
  const m = /^(\d+) (\d+) ([0-9a-f]+|-)$/.exec(text);
  if (!m) throw new Error('Некорректная часть конфигурации USB');
  const at = Number(m[1]), total = Number(m[2]), hex = m[3] === '-' ? '' : m[3];
  if (at !== offset || total < 1 || total > 1024 * 1024 || (prevTotal !== undefined && total !== prevTotal)
      || hex.length % 2 || hex.length > 384 || at + hex.length / 2 > total || (!hex && at < total)) {
    throw new Error('Нарушен порядок частей конфигурации USB');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i*2, i*2+2), 16);
  return { total, bytes };
}
export async function connectUsb(port: string, cb: TransportCallbacks, panelFile?: string): Promise<ActiveConnection> {
  if (!port) throw new Error('Выберите COM-порт');
  const call = invoke();
  cb.onStatus('connecting', 'USB: подключение…');
  const [id, signature] = await call<[number,string]>('usb_open', { port });
  let stopped = false, timer = 0, busy = false;
  const close = async () => {
    if (stopped) return;
    stopped = true; window.clearTimeout(timer);
    await call<void>('usb_close', { id });
  };
  const request = (op: string, extra?: Record<string, unknown>) => call<string>('usb_request', { id, op, ...extra });
  try {
    let config: any;
    if (panelFile) { config = JSON.parse(panelFile); } else {
    let buffer: Uint8Array | undefined;
    let off = 0;
    do {
      const part = parseConfigChunk(await request('config', { offset: off }), off, buffer?.length);
      buffer ??= new Uint8Array(part.total);
      buffer.set(part.bytes, off); off += part.bytes.length;
    } while (off < buffer.length);
    config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    }
    if (!config || !Array.isArray(config.widgets) || !Array.isArray(config.tags)) throw new Error('Некорректная панель USB');
    if (config.__usbSignature !== signature) throw new Error('Панель не соответствует набору тегов прошивки. Экспортируйте JSON из того же проекта.');
    cb.onConfig(config);
  } catch (e) { await close().catch(() => undefined); throw e; }
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(fn: () => Promise<T>) => {
    const p = queue.then(() => { if (stopped) throw new Error('USB отключён'); return fn(); });
    queue = p.catch(() => undefined); return p;
  };
  const fail = async (e: unknown) => {
    if (stopped) return;
    await close().catch(() => undefined);
    cb.onStatus('error', 'USB: ' + (e instanceof Error ? e.message : String(e)));
  };
  const poll = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const state = JSON.parse(await run(() => request('state')));
      if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Некорректное состояние USB');
      if (!stopped) { cb.onState(state); cb.onStatus('connected', 'USB: ' + port); }
    } catch (e) { await fail(e); }
    finally { busy = false; if (!stopped) timer = window.setTimeout(poll, 250); }
  };
  void poll();
  return {
    write: async (ident, value) => { await run(() => request('set', { ident, value })); },
    disconnect: async () => { await close(); cb.onStatus('disconnected', 'Отключено'); },
  };
}
