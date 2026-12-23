import React, { useEffect, useRef, useState } from 'react';
import { FilePlus, FolderOpen, Save, Undo2, Redo2, PanelLeft, PanelRight, Monitor, Tablet, Smartphone, Moon, Sun, ExternalLink, Code, CircleHelp, X } from 'lucide-react';
import type { MqttConfig } from './generator';
import type { UsbMode } from './usbGenerator';
import { Panel } from './crab';
import './Workspace.css';
import { APP_VERSION } from './version';

type FieldDef = {
  key: string; label: string; type: string; default?: any; min?: number; max?: number;
  step?: number; hint?: string; placeholder?: string; options?: Array<{ value: string; label: string }>;
};
type Widget = {
  type: string; title: string; description: string; iconSvg: string;
};
export interface DashboardInfo {
  panel?: Panel;
  manifests: Widget[];
  pageProps: FieldDef[];
  viewModes: Array<{ id: string; label: string }>;
}

function Field({ def, value, save }: { def: FieldDef; value: any; save: (v: any) => void }) {
  const v = value ?? def.default ?? '';
  return <label className={'fp-field fp-' + def.type + ' fp-' + def.key} title={def.hint || def.label}>
    <span>{def.label}</span>
    {def.type === 'bool' ? <input type="checkbox" checked={!!v} onChange={e => save(e.target.checked)} />
      : def.type === 'select' ? <select value={v} onChange={e => save(e.target.value)}>
          {def.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      : def.type === 'color' ? <div className="fp-colorbox">
          <input type="color" aria-label={def.label} disabled={v === 'inherit'} value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#ffffff'}
            onChange={e => save(e.target.value)} />
          <input key={String(v)} placeholder="авто" disabled={v === 'inherit'} defaultValue={v === 'inherit' ? '' : v}
            onBlur={e => { if (e.target.value !== v) save(e.target.value); }} />
          {v && v !== 'inherit' && <button title="Сбросить цвет" onClick={() => save('')}><X /></button>}
        </div>
      : <input placeholder={def.placeholder} key={String(v)} type={['number','password'].includes(def.type) ? def.type : 'text'}
          min={def.min} max={def.max} step={def.step ?? 'any'} defaultValue={v}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={e => {
            const input = e.currentTarget;
            if (input.value === String(v)) return;
            if (!input.checkValidity()) { input.value = String(v); return; }
            save(def.type === 'number' ? (input.value === '' ? def.default : input.valueAsNumber) : input.value);
          }} />}
  </label>;
}

interface Props {
  mqtt: MqttConfig; setMqtt: React.Dispatch<React.SetStateAction<MqttConfig>>; usb: UsbMode; setUsb: (mode: UsbMode) => void; usbManualPanel: boolean; setUsbManualPanel: (value: boolean) => void; help: () => void;
  host: React.RefObject<any>; info: DashboardInfo | null; panel: Panel | null;
  preview: () => void; code: () => void; children: React.ReactNode;
}
export function Workspace({ mqtt, setMqtt, usb, setUsb, usbManualPanel, setUsbManualPanel, help, host, info, panel, preview, code, children }: Props) {
  const [check, setCheck] = useState(false);
  const [width, setWidth] = useState('desktop');
  const [status, setStatus] = useState('');

  const [left, setLeft] = useState(window.innerWidth > 850);
  const [right, setRight] = useState(window.innerWidth > 850);
  const [sim, setSim] = useState(false);

  const file = useRef<HTMLInputElement>(null);
  const api = () => host.current?.iframe?.contentWindow?.CrabDash;
  const issues: string[] = api()?.check?.() ?? [];
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.source !== host.current?.iframe.contentWindow) return;
      if (e.data?.cl === 'view') { setSim(!e.data.view.edit); setWidth(e.data.view.width); }
      if (e.data?.cl === 'flprog-save') setStatus(e.data.status);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [host]);

  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(api().getPanel(), null, 2)], { type: 'application/json' }));
    a.download = 'panel.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function open(f?: File) {
    if (!f) return;
    try {
      const p = JSON.parse(await f.text());
      if (!p || !Array.isArray(p.widgets) || !Array.isArray(p.tags)) throw Error();
      api().loadPanel(p);
    } catch { window.alert('Не удалось открыть файл панели. Проверьте формат JSON.'); }
  }
  const dark = panel?.theme === 'dark';
  const review = issues.length ? 'Замечаний: ' + issues.length : 'Ошибок нет';
  return <div className="fp">
    <div className="fp-body">
      {left && <aside className="fp-left" aria-label="Проект">
        <header><strong>Проект</strong><fieldset disabled={!info}>
        <button title="Новый проект" onClick={() => {
          if (window.confirm('Создать пустую панель? Изменение можно отменить.'))
            api().loadPanel({ title: 'Панель управления', pages: ['Главная'], tags: [], widgets: [] });
        }}><FilePlus /></button>
        <button title="Открыть JSON" onClick={() => file.current?.click()}><FolderOpen /></button>
        <input ref={file} type="file" accept=".json" hidden onChange={e => { open(e.target.files?.[0]); e.target.value = ''; }} />
        <button title="Сохранить JSON" onClick={download}><Save /></button>
        <button title="Отменить" onClick={() => api().undo()}><Undo2 /></button>
        <button title="Повторить" onClick={() => api().redo()}><Redo2 /></button>
        </fieldset></header>
        <div className="fp-scroll">
          <div className="fp-modes">
            {info?.viewModes.map(v => {
              const Icon = v.id === 'desktop' ? Monitor : v.id.startsWith('tablet') ? Tablet : Smartphone;
              return <button key={v.id} title={v.label} aria-pressed={width === v.id}
                onClick={() => host.current.setView({ width: v.id })}>
                <Icon className={v.id.endsWith('-land') ? 'fp-land' : ''} />
              </button>;
            })}
            <button title="Светлая / тёмная тема панели" className="fp-theme" disabled={!info}
              onClick={() => host.current.setPageProps({ theme: dark ? 'light' : 'dark' })}>
              {dark ? <Moon /> : <Sun />}
            </button>
            <button title="Предпросмотр в браузере" className="fp-preview" onClick={preview} disabled={!info}><ExternalLink /></button>
          </div>
          <details open><summary>Веб-страница</summary>
            {panel && info?.pageProps.filter(d => d.key !== 'theme').map(d => <Field key={d.key} def={d}
              value={d.key === 'rows' ? panel.grid?.rows : d.key === 'cardInherit' ? panel.cardBg === 'inherit' : panel[d.key]}
              save={v => host.current.setPageProps({ [d.key]: v })} />)}
          </details>
          <details>
            <summary>USB (локальное управление)</summary>
            <label className="fp-field">
              <span>Режим прошивки</span>
              <select value={usb} onChange={e => setUsb(e.target.value as UsbMode)}>
                <option value="off">Без USB</option>
                <option value="alongside">USB + сеть</option>
                <option value="only">Только USB</option>
              </select>
            </label>
            {usb === 'only' && <label className="fp-field fp-bool"><span>Панель из файла (не хранить на МК)</span><input type="checkbox" checked={usbManualPanel} onChange={e => setUsbManualPanel(e.target.checked)} /></label>}
            <small>115200 бод, Windows-клиент. USB занимает последовательный порт; не открывайте одновременно монитор порта.</small>
          </details>
          <details>
            <summary>MQTT (удалённый доступ)</summary>
            <label className="fp-field fp-bool">Включить MQTT
              <input type="checkbox" checked={mqtt.enabled && usb !== 'only'} disabled={usb === 'only'} onChange={e => setMqtt({ ...mqtt, enabled: e.target.checked })} />
            </label>
            {mqtt.enabled && usb !== 'only' && <>
              {([
                { key: 'host', label: 'Брокер', type: 'text', placeholder: 'Адрес или IP' },
                { key: 'port', label: 'Порт', type: 'number', min: 1, max: 65535, step: 1, default: 1883 },
                { key: 'deviceId', label: 'Device ID', type: 'text', placeholder: 'esp_webui_1' },
                { key: 'prefix', label: 'Префикс', type: 'text', placeholder: 'flprog/webui' },
                { key: 'username', label: 'Логин', type: 'text', placeholder: 'Необязательно' },
                { key: 'password', label: 'Пароль', type: 'password', placeholder: 'Необязательно' },
              ] as const).map(d => <Field key={d.key} def={d} value={mqtt[d.key]}
                save={v => setMqtt(prev => ({ ...prev, [d.key]: v }))} />)}
              {!mqtt.host?.trim() && <p>Укажите адрес брокера для включения MQTT в прошивку.</p>}
              <small>Пароль сохраняется локально и попадает в код прошивки.</small>
            </>}
          </details>
        </div>
      </aside>}
      <main className="canvas-container editor-pane">
        {children}
        <div className="fp-actions">
          <button title="Проект" aria-pressed={left} onClick={() => setLeft(!left)}><PanelLeft /></button>
          <button className="fp-code" title="Код (.ino / .ubi)" disabled={!info} onClick={code}><Code /><span>Код (.ino / .ubi)</span></button>
          <button className="fp-help" title="Справка" onClick={help}><CircleHelp /><span>Справка</span></button>
          <button title="Виджеты" aria-pressed={right} onClick={() => setRight(!right)}><PanelRight /></button>
        </div>
      </main>
      {right && <aside className="fp-right" aria-label="Виджеты и проверка">
        <div className="fp-pills">
          <button aria-pressed={!check} onClick={() => setCheck(false)}>Виджеты</button>
          <button aria-pressed={check} onClick={() => setCheck(true)}>Проверка{issues.length ? ' · ' + issues.length : ''}</button>
        </div>
        <div className="fp-scroll">
        {check ? <section><h2>{review}</h2>{issues.map((msg, i) => <p key={i}>{msg}</p>)}</section> : <>
        <details open><summary>Виджеты <small>{info?.manifests.length}</small></summary>
        <div className="fp-grid">{info?.manifests.slice().sort((a,b) => a.title.localeCompare(b.title, "ru")).map(m =>
          <button key={m.type} title={m.description} draggable onDragStart={e => e.dataTransfer.setData('text/plain', 'type:' + m.type)}
            onClick={() => host.current.addWidget(m.type)}>
            <img alt="" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(m.iconSvg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/currentColor/g, '#64748b'))} />{m.title}
          </button>)}</div>
        {panel?.widgets.filter(w => w.placed === false).map(w => <button className="fp-row" key={w.id} draggable
          onDragStart={e => e.dataTransfer.setData('text/plain', 'unplaced:' + w.id)}
          onClick={() => host.current.select(w.id, true)}>Не размещён · {w.id}</button>)}
        </details>
        </>}
        </div>
      </aside>}
    </div>
    <footer>
      <span>{panel?.title}</span><i />Виджетов: {panel?.widgets.length ?? 0}<i />
      <button onClick={() => { setRight(true); setCheck(true); }}>{review}</button>
      <button className="fp-sim" disabled={!info} aria-pressed={sim} onClick={() => api().simulate(!sim)}>
        {sim ? 'Выключить симуляцию' : 'Включить симуляцию'}</button>
      <i />{status}<small>v{APP_VERSION}</small>
    </footer>

  </div>;
}
