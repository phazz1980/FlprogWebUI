import './style.css';
import exampleCyberCss from '../examples/cyber-neon.css?raw';
import { APP_VERSION } from './version';
import {
  ConnectionMode,
  createEmptyDevice,
  CustomCssConfig,
  DeviceProfile,
  loadCustomCss,
  loadDevices,
  saveCustomCss,
  saveDevices,
} from './storage';
import { ActiveConnection, connectDevice, DiscoveredDevice, scanLanDevices } from './transport';
import { listUsbPorts } from './usb';

declare const CL: {
  migrate: (json: any) => any;
  Panel: new (el: HTMLElement, model: any, opts?: Record<string, unknown>) => {
    update: (values: Record<string, unknown>) => void;
    onWrite: (fn: (d: { tag: string; value: string | number | boolean }) => void) => void;
    setDisconnected?: () => void;
  };
};

const appEl = document.getElementById('app')!;
let devices: DeviceProfile[] = loadDevices();
let activeDevice: DeviceProfile | null = null;
let activeConn: ActiveConnection | null = null;
let editingDevice: DeviceProfile | null = null;
let scanning = false;
let scanError = '';
let discovered: DiscoveredDevice[] = [];
let scannedSubnets: string[] = [];
let scanRanOnce = false;
let soundLoop = 0;
let audioCtx: AudioContext | null = null;
let toastTimer = 0;
let customCss: CustomCssConfig = loadCustomCss();

function applyCustomCss(cfg: CustomCssConfig): void {
  let styleEl = document.getElementById('flprog-custom-css') as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'flprog-custom-css';
  }
  document.head.appendChild(styleEl);
  styleEl.textContent = cfg.enabled ? cfg.css : '';
}

function isCustomCssActive(cfg: CustomCssConfig = customCss): boolean {
  return cfg.enabled && cfg.css.trim().length > 0;
}

function syncCssButtonState(): void {
  document.getElementById('btnCustomCss')?.classList.toggle('btn-css-on', isCustomCssActive());
}

applyCustomCss(customCss);

function stopBeepLoop(): void {
  if (soundLoop) {
    window.clearInterval(soundLoop);
    soundLoop = 0;
  }
}

function playBeep(): void {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const now = audioCtx.currentTime;
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  } catch {
    // audio may be blocked before first interaction
  }
}

function startBeepLoop(): void {
  if (soundLoop) return;
  playBeep();
  soundLoop = window.setInterval(playBeep, 1200);
}

function showToast(txt: string): void {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = txt;
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast?.classList.remove('show'), 4000);
}

function modeLabel(mode: ConnectionMode): string {
  if (mode === 'usb') return 'USB (COM)';
  if (mode === 'http') return 'Локально (HTTP)';
  if (mode === 'mqtt') return 'Удалённо (MQTT)';
  return 'Авто (HTTP → MQTT)';
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render(): void {
  if (activeDevice) {
    renderPanelView(activeDevice);
  } else {
    renderDeviceList();
  }
}

function renderDeviceList(): void {
  const cards = devices
    .map((d) => {
      const parts: string[] = [];
      if (d.mode === 'usb') parts.push(escapeHtml(d.usbPort || 'COM не выбран'));
  if (d.httpUrl) parts.push(`HTTP: ${escapeHtml(d.httpUrl)}`);
      if (d.mqttHost) {
        parts.push(
          `MQTT: ${escapeHtml(d.mqttHost)}:${d.mqttPort || 1883} (${escapeHtml(d.mqttPrefix || 'flprog/webui')}/${escapeHtml(d.mqttDeviceId || 'esp_webui_1')})`,
        );
      }
      return `
        <div class="device-card" data-id="${escapeHtml(d.id)}">
          <div class="device-head">
            <span class="device-name">${escapeHtml(d.name || 'Без названия')}</span>
            <span class="badge">${modeLabel(d.mode)}</span>
          </div>
          <div class="device-meta">${parts.join('<br/>') || 'Адрес не задан'}</div>
          <div class="device-actions">
            <button type="button" class="btn btn-primary btn-sm" data-act="open">Подключить</button>
            <button type="button" class="btn btn-sm" data-act="edit">Изменить</button>
            <button type="button" class="btn btn-danger btn-sm" data-act="del">Удалить</button>
          </div>
        </div>`;
    })
    .join('');

  document.title = `FlprogWebUI Client v${APP_VERSION}`;
  appEl.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <div class="topbar-title">FlprogWebUI Client</div>
          <span class="topbar-ver">v${escapeHtml(APP_VERSION)}</span>
        </div>
        <div class="topbar-actions">
          <button
            type="button"
            class="btn btn-sm ${isCustomCssActive() ? 'btn-css-on' : ''}"
            id="btnCustomCss"
            title="Пользовательские CSS-стили"
          >CSS</button>
          <button type="button" class="btn btn-sm" id="btnScan" ${scanning ? 'disabled' : ''}>
            ${scanning ? 'Поиск…' : 'Найти в сети'}
          </button>
          <button type="button" class="btn btn-primary btn-sm" id="btnAdd">+ Добавить</button>
        </div>
      </header>
      <main class="content-wrap">
        ${
          scanRanOnce || scanning || scanError
            ? `<section class="scan-box">
                <div class="scan-head">
                  <span>Найденные устройства (LAN)</span>
                  ${!scanning ? '<button type="button" class="btn btn-sm" id="btnClearScan">Скрыть</button>' : ''}
                </div>
                ${
                  scanning
                    ? '<div class="scan-info">Сканирование подсети (/ping)…</div>'
                    : scanError
                      ? `<div class="scan-err">${escapeHtml(scanError)}</div>`
                      : discovered.length === 0
                        ? `<div class="scan-info">Устройства ESP32-WEBUI не найдены.</div>${
                            scannedSubnets.length
                              ? `<div class="scan-info">Проверены подсети: ${escapeHtml(scannedSubnets.join(', '))}</div>`
                              : ''
                          }`
                        : `${
                            scannedSubnets.length
                              ? `<div class="scan-info">Проверены подсети: ${escapeHtml(scannedSubnets.join(', '))}</div>`
                              : ''
                          }${discovered
                            .map((item) => {
                              const url = item.port === 80 ? `http://${item.ip}` : `http://${item.ip}:${item.port}`;
                              const exists = devices.some((d) => d.httpUrl.replace(/\/+$/, '') === url);
                              return `
                                <div class="scan-item">
                                  <div>
                                    <div class="device-name">${escapeHtml(item.title)}</div>
                                    <div class="device-meta">${escapeHtml(url)}</div>
                                  </div>
                                  <button type="button" class="btn btn-primary btn-sm" data-add-ip="${escapeHtml(url)}" data-add-title="${escapeHtml(item.title)}">
                                    ${exists ? 'Открыть' : '+ Добавить'}
                                  </button>
                                </div>`;
                            })
                            .join('')}`
                }
              </section>`
            : ''
        }
        ${
          devices.length
            ? `<div class="device-list">${cards}</div>`
            : `<div class="empty-state">
                <div>Нет сохранённых контроллеров.</div>
                <button type="button" class="btn btn-primary" id="btnEmptyAdd">Добавить устройство</button>
              </div>`
        }
      </main>
    </div>
    ${editingDevice ? renderFormModal(editingDevice) : ''}
  `;

  document.getElementById('btnCustomCss')?.addEventListener('click', openCssModal);
  document.getElementById('btnAdd')?.addEventListener('click', () => {
    editingDevice = createEmptyDevice();
    render();
  });
  document.getElementById('btnScan')?.addEventListener('click', () => {
    if (scanning) return;
    scanning = true;
    scanRanOnce = true;
    scanError = '';
    discovered = [];
    scannedSubnets = [];
    render();
    const knownUrls = devices.map((d) => d.httpUrl).filter(Boolean);
    void scanLanDevices(80, knownUrls)
      .then((res) => {
        discovered = res.devices;
        scannedSubnets = res.scannedSubnets;
      })
      .catch((err) => {
        scanError = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        scanning = false;
        render();
      });
  });
  document.getElementById('btnClearScan')?.addEventListener('click', () => {
    scanRanOnce = false;
    scanError = '';
    discovered = [];
    scannedSubnets = [];
    render();
  });
  appEl.querySelectorAll<HTMLButtonElement>('[data-add-ip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = btn.dataset.addIp || '';
      const title = btn.dataset.addTitle || 'Контроллер';
      const existing = devices.find((d) => d.httpUrl.replace(/\/+$/, '') === url);
      if (existing) {
        void openDevice(existing);
        return;
      }
      const created = createEmptyDevice();
      created.name = title;
      created.httpUrl = url;
      created.mode = 'auto';
      devices.push(created);
      saveDevices(devices);
      render();
    });
  });
  document.getElementById('btnEmptyAdd')?.addEventListener('click', () => {
    editingDevice = createEmptyDevice();
    render();
  });

  appEl.querySelectorAll<HTMLElement>('.device-card').forEach((card) => {
    const id = card.dataset.id;
    const dev = devices.find((x) => x.id === id);
    if (!dev) return;
    card.querySelector('[data-act="open"]')?.addEventListener('click', () => void openDevice(dev));
    card.querySelector('[data-act="edit"]')?.addEventListener('click', () => {
      editingDevice = { ...dev };
      render();
    });
    card.querySelector('[data-act="del"]')?.addEventListener('click', () => {
      devices = devices.filter((x) => x.id !== dev.id);
      saveDevices(devices);
      render();
    });
  });

  if (editingDevice) bindFormModal();
}

function renderFormModal(d: DeviceProfile): string {
  return `
    <div class="modal-backdrop" id="formBackdrop">
      <form class="modal-card" id="deviceForm">
        <h3>${devices.some((x) => x.id === d.id) ? 'Редактировать устройство' : 'Новое устройство'}</h3>
        <label class="field">
          <span>Название</span>
          <input name="name" type="text" required placeholder="Например, Котельная" value="${escapeHtml(d.name)}" />
        </label>
        <label class="field">
          <span>Режим подключения</span>
          <select name="mode">
            <option value="auto" ${d.mode === 'auto' ? 'selected' : ''}>Авто (HTTP → MQTT)</option>
            <option value="http" ${d.mode === 'http' ? 'selected' : ''}>Только локально (HTTP)</option>
            <option value="usb" ${d.mode === 'usb' ? 'selected' : ''}>USB (COM-порт)</option>
            <option value="mqtt" ${d.mode === 'mqtt' ? 'selected' : ''}>Только удалённо (MQTT)</option>
          </select>
        </label>
        <label class="field" id="usbPortField">
          <span>USB COM-порт (Windows)</span>
          <select name="usbPort" id="usbPort"><option value="">Выберите порт</option>${d.usbPort ? `<option value="${escapeHtml(d.usbPort)}" selected>${escapeHtml(d.usbPort)}</option>` : ''}</select>
          <span>Источник панели</span>
          <select name="usbPanelSource" id="usbPanelSource"><option value="board">Из памяти МК</option><option value="file" ${d.usbPanel ? 'selected' : ''}>Из JSON-файла</option></select>
          <input type="file" name="usbPanelFile" id="usbPanelFile" accept=".json,application/json" />
          <small>${d.usbPanel ? 'Локальная панель сохранена в профиле' : 'Выберите JSON, экспортированный из генератора'}</small>
        </label>
        <div id="networkFields">
        <label class="field">
          <span>Локальный IP или URL</span>
          <input name="httpUrl" type="text" placeholder="192.168.1.50" value="${escapeHtml(d.httpUrl)}" />
        </label>
        <div class="field-row">
          <label class="field">
            <span>MQTT Брокер</span>
            <input name="mqttHost" type="text" placeholder="broker.hivemq.com" value="${escapeHtml(d.mqttHost)}" />
          </label>
          <label class="field">
            <span>Порт</span>
            <input name="mqttPort" type="number" min="1" max="65535" value="${d.mqttPort || 1883}" />
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>Префикс топиков</span>
            <input name="mqttPrefix" type="text" placeholder="flprog/webui" value="${escapeHtml(d.mqttPrefix)}" />
          </label>
          <label class="field">
            <span>Device ID</span>
            <input name="mqttDeviceId" type="text" placeholder="esp_webui_1" value="${escapeHtml(d.mqttDeviceId)}" />
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>MQTT Логин</span>
            <input name="mqttUser" type="text" placeholder="необязательно" value="${escapeHtml(d.mqttUser)}" />
          </label>
          <label class="field">
            <span>MQTT Пароль</span>
            <input name="mqttPass" type="password" placeholder="необязательно" value="${escapeHtml(d.mqttPass)}" />
          </label>
        </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" id="btnCancelForm">Отмена</button>
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>
    </div>
  `;
}

function bindFormModal(): void {
  const form = document.getElementById('deviceForm') as HTMLFormElement | null;
  document.getElementById('btnCancelForm')?.addEventListener('click', () => {
    editingDevice = null;
    render();
  });
  const usbSelect = form?.querySelector<HTMLSelectElement>('#usbPort');
  const modeSelect = form?.querySelector<HTMLSelectElement>('select[name="mode"]');
  const usbField = document.getElementById('usbPortField');
  const refreshUsb = async () => {
    if (!usbSelect || !usbField || !modeSelect) return;
    usbField.hidden = modeSelect.value !== 'usb';
    const networkFields = document.getElementById('networkFields');
    if (networkFields) networkFields.hidden = !usbField.hidden;
    if (usbField.hidden) return;
    const selected = usbSelect.value;
    try {
      const ports = await listUsbPorts();
      if (!usbSelect.isConnected) return;
      usbSelect.replaceChildren(new Option('Выберите порт', ''));
      for (const port of ports) usbSelect.add(new Option(port, port));
      if (selected && !ports.includes(selected)) usbSelect.add(new Option(selected + ' (не подключён)', selected));
      if (selected) usbSelect.value = selected;
    } catch (err) {
      if (usbSelect.isConnected) usbSelect.replaceChildren(new Option(String(err), ''));
    }
  };
  const panelSource = form?.querySelector<HTMLSelectElement>('#usbPanelSource');
  const panelFile = form?.querySelector<HTMLInputElement>('#usbPanelFile');
  const refreshPanelFile = () => { if (panelFile) panelFile.hidden = panelSource?.value !== 'file'; };
  panelSource?.addEventListener('change', refreshPanelFile); refreshPanelFile();
  modeSelect?.addEventListener('change', () => void refreshUsb());
  void refreshUsb();
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingDevice) return;
    const fd = new FormData(form);
    let usbPanel = editingDevice.usbPanel;
    if (fd.get('mode') === 'usb') {
      if (fd.get('usbPanelSource') === 'file') {
        const file = fd.get('usbPanelFile');
        if (file instanceof File && file.size) {
          try {
            if (file.size > 1024 * 1024) throw new Error('Размер панели больше 1 МБ');
            const data = await file.text(); const panel = JSON.parse(data);
            if (!Array.isArray(panel.widgets) || !Array.isArray(panel.tags) || !/^[0-9a-f]{8}$/.test(panel.__usbSignature) || !panel.__tagMap) throw new Error('Нужен JSON для клиента из генератора');
            usbPanel = data;
          } catch (err) { showToast(String(err)); return; }
        }
        if (!usbPanel) { showToast('Выберите JSON панели'); return; }
      } else { usbPanel = undefined; }
    }
    if (!editingDevice || !form.isConnected) return;
    const updated: DeviceProfile = {
      ...editingDevice,
      name: String(fd.get('name') || '').trim(),
      mode: (String(fd.get('mode') || 'auto') as ConnectionMode),
      httpUrl: String(fd.get('httpUrl') || '').trim(),
      usbPort: String(fd.get('usbPort') || '').trim(),
      usbPanel,
      mqttHost: String(fd.get('mqttHost') || '').trim(),
      mqttPort: Number(fd.get('mqttPort')) || 1883,
      mqttPrefix: String(fd.get('mqttPrefix') || 'flprog/webui').trim(),
      mqttDeviceId: String(fd.get('mqttDeviceId') || 'esp_webui_1').trim(),
      mqttUser: String(fd.get('mqttUser') || '').trim(),
      mqttPass: String(fd.get('mqttPass') || ''),
    };
    const idx = devices.findIndex((x) => x.id === updated.id);
    const next = devices.slice();
    if (idx >= 0) next[idx] = updated;
    else next.push(updated);
    try { saveDevices(next); } catch { showToast('Не удалось сохранить профиль: хранилище заполнено или недоступно'); return; }
    devices = next;
    editingDevice = null;
    render();
  });
}

function openCssModal(): void {
  if (document.getElementById('cssModalRoot')) return;
  const saved: CustomCssConfig = { ...customCss };
  const root = document.createElement('div');
  root.id = 'cssModalRoot';
  root.innerHTML = `
    <div class="modal-backdrop css-modal-backdrop" id="cssBackdrop">
      <div class="modal-card css-modal-card" role="dialog" aria-modal="true" aria-label="Пользовательский CSS">
        <h3>Пользовательский CSS</h3>
        <label class="css-toggle">
          <input type="checkbox" id="cssEnabled" />
          <span>Включить свои CSS-стили</span>
        </label>
        <div class="css-tools">
          <button type="button" class="btn btn-sm" id="btnLoadExample">Пример: Cyber Neon</button>
          <label class="btn btn-sm">
            Файл .css
            <input type="file" id="cssFileInput" accept=".css,text/css" hidden />
          </label>
          <button type="button" class="btn btn-danger btn-sm" id="btnClearCss">Сбросить</button>
        </div>
        <textarea
          id="cssEditor"
          class="css-editor"
          spellcheck="false"
          placeholder="/* Вставьте свои CSS-стили для панели и виджетов (.cl-panel, .cl-card, .cl-w ...) */"
        ></textarea>
        <div class="css-hint">Изменения сразу отображаются в приложении; нажмите «Сохранить» для записи.</div>
        <div class="modal-actions">
          <button type="button" class="btn" id="btnCancelCss">Отмена</button>
          <button type="button" class="btn btn-primary" id="btnSaveCss">Сохранить</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const enabledChk = document.getElementById('cssEnabled') as HTMLInputElement;
  const editor = document.getElementById('cssEditor') as HTMLTextAreaElement;
  const fileInput = document.getElementById('cssFileInput') as HTMLInputElement;
  enabledChk.checked = saved.enabled;
  editor.value = saved.css;

  let previewTimer = 0;
  const readDraft = (): CustomCssConfig => ({
    enabled: enabledChk.checked,
    css: editor.value,
  });
  const applyDraftNow = () => {
    window.clearTimeout(previewTimer);
    applyCustomCss(readDraft());
  };

  const cleanup = () => {
    window.clearTimeout(previewTimer);
    window.removeEventListener('keydown', onKeyDown);
    root.remove();
  };
  const cancel = () => {
    applyCustomCss(saved);
    cleanup();
  };
  const save = () => {
    window.clearTimeout(previewTimer);
    customCss = readDraft();
    saveCustomCss(customCss);
    applyCustomCss(customCss);
    syncCssButtonState();
    cleanup();
    showToast(isCustomCssActive() ? 'CSS-стили сохранены' : 'Пользовательский CSS отключён');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancel();
  };

  window.addEventListener('keydown', onKeyDown);
  document.getElementById('cssBackdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) cancel();
  });
  document.getElementById('btnCancelCss')?.addEventListener('click', cancel);
  document.getElementById('btnSaveCss')?.addEventListener('click', save);

  enabledChk.addEventListener('change', applyDraftNow);
  editor.addEventListener('input', () => {
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => applyCustomCss(readDraft()), 150);
  });

  document.getElementById('btnLoadExample')?.addEventListener('click', () => {
    editor.value = exampleCyberCss;
    enabledChk.checked = true;
    applyDraftNow();
  });

  document.getElementById('btnClearCss')?.addEventListener('click', () => {
    editor.value = '';
    enabledChk.checked = false;
    applyDraftNow();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    void file.text().then((text) => {
      editor.value = text;
      enabledChk.checked = true;
      applyDraftNow();
    });
  });
}

async function closeActiveConnection(): Promise<void> {
  stopBeepLoop();
  if (activeConn) {
    const conn = activeConn;
    activeConn = null;
    await conn.disconnect();
  }
}

async function openDevice(dev: DeviceProfile): Promise<void> {
  await closeActiveConnection();
  activeDevice = dev;
  render();
}

function renderPanelView(dev: DeviceProfile): void {
  appEl.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="btn btn-sm" id="btnBack">← Назад</button>
          <div class="topbar-title">${escapeHtml(dev.name || 'Устройство')}</div>
        </div>
        <div class="topbar-actions">
          <button
            type="button"
            class="btn btn-sm ${isCustomCssActive() ? 'btn-css-on' : ''}"
            id="btnCustomCss"
            title="Пользовательские CSS-стили"
          >CSS</button>
          <span class="badge" id="connStatus">Подключение…</span>
        </div>
      </header>
      <div class="mobile-panel-frame">
        <div id="panelHost">
          <div class="panel-placeholder">Загрузка конфигурации панели…</div>
        </div>
      </div>
    </div>
  `;

  const statusEl = document.getElementById('connStatus')!;
  const panelHost = document.getElementById('panelHost')!;

  document.getElementById('btnCustomCss')?.addEventListener('click', openCssModal);
  document.getElementById('btnBack')?.addEventListener('click', () => {
    void closeActiveConnection().then(() => {
      activeDevice = null;
      render();
    });
  });

  let panelInstance: InstanceType<typeof CL.Panel> | null = null;
  let tagMap: Record<string, string> = {};
  let revMap: Record<string, string> = {};
  let soundKey = 'sound_enabled';
  let notifyKey = 'ui_message';
  let prevNotify = '';

  const rebuildMap = () => {
    revMap = {};
    Object.keys(tagMap).forEach((ident) => {
      revMap[tagMap[ident]] = ident;
    });
  };

  void connectDevice(dev, {
    onStatus: (state, text) => {
      statusEl.textContent = text;
      statusEl.className = `badge ${state === 'connected' ? 'ok' : state === 'error' ? 'err' : ''}`;
      if (!panelInstance) {
        panelHost.innerHTML = `<div class="panel-placeholder">${escapeHtml(text)}</div>`;
      }
      if (dev.mode === 'usb') {
        panelHost.inert = state !== 'connected';
        if (state === 'error' || state === 'disconnected') panelInstance?.setDisconnected?.();
      }
      if (state === 'error' || state === 'disconnected') stopBeepLoop();
    },
    onConfig: (json) => {
      if (json && json.__tagMap) {
        tagMap = json.__tagMap;
        rebuildMap();
      }
      const model = CL.migrate(json);
      soundKey = model.soundTag || 'sound_enabled';
      notifyKey = model.notifyTag || 'ui_message';
      panelHost.innerHTML = '';
      panelInstance = new CL.Panel(panelHost, model, { showHeader: true, writeHoldMs: 200 });
      if (dev.mode === 'usb') panelHost.inert = true;
      panelInstance.onWrite((d) => {
        const ident = revMap[d.tag] || d.tag;
        if (activeConn) {
          void activeConn.write(ident, d.value).catch((err) => {
            showToast(`Ошибка записи: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      });
    },
    onState: (st) => {
      if (!panelInstance) return;
      const mapped: Record<string, unknown> = {};
      Object.keys(st).forEach((k) => {
        mapped[tagMap[k] || k] = st[k];
      });
      panelInstance.update(mapped);
      if (Object.prototype.hasOwnProperty.call(mapped, soundKey)) {
        if (mapped[soundKey]) startBeepLoop();
        else stopBeepLoop();
      }
      if (Object.prototype.hasOwnProperty.call(mapped, notifyKey)) {
        const nVal = mapped[notifyKey] == null ? '' : String(mapped[notifyKey]);
        if (nVal && nVal !== prevNotify) showToast(nVal);
        prevNotify = nVal;
      }
    },
  })
    .then((conn) => {
      if (activeDevice?.id !== dev.id) {
        void conn.disconnect();
        return;
      }
      activeConn = conn;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      statusEl.textContent = msg;
      statusEl.className = 'badge err';
      panelHost.innerHTML = `<div class="panel-placeholder">Ошибка подключения: ${escapeHtml(msg)}</div>`;
    });
}

render();
