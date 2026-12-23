import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './store';
import { encodeUtf16LeWithBom, generateArduinoCode, generateUbiDescription, generateClientPanel, MqttConfig } from './generator';
import { Panel } from './crab';
import { buildAssembledPreviewHtml } from './assembledPreview';
import { APP_VERSION } from './version';
import './App.css';
import { Workspace, DashboardInfo } from './Workspace';
import type { UsbMode } from './usbGenerator';

/** Подключаемый редактор CrabDashbord (папка public/crablogic, git-подмодуль). */
const EDITOR_URL = `${process.env.PUBLIC_URL || ''}/flprog-editor.html?adapter=none`;

function App() {
  const { panel, setPanel } = useEditorStore();

  const [showCode, setShowCode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [info, setInfo] = useState<DashboardInfo | null>(null);
  const [copyToastVisible, setCopyToastVisible] = useState(false);
  const [editorMissing, setEditorMissing] = useState(false);
  const [usb, setUsb] = useState<UsbMode>(() => {
    try { const v = localStorage.getItem('flprog_webui_usb'); return v === 'only' || v === 'alongside' ? v : 'off'; } catch { return 'off'; }
  });
  useEffect(() => { try { localStorage.setItem('flprog_webui_usb', usb); } catch {} }, [usb]);
  const [usbManualPanel, setUsbManualPanel] = useState(() => { try { return localStorage.getItem('flprog_usb_manual_panel') === 'true'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('flprog_usb_manual_panel', String(usbManualPanel)); } catch {} }, [usbManualPanel]);
  const [mqtt, setMqtt] = useState<MqttConfig>(() => {
    try {
      const saved = localStorage.getItem('flprog_webui_mqtt');
      if (saved) return JSON.parse(saved) as MqttConfig;
    } catch {
      // ignore invalid storage
    }
    return {
      enabled: false,
      host: '',
      port: 1883,
      username: '',
      password: '',
      prefix: 'flprog/webui',
      deviceId: 'esp_webui_1',
    };
  });

  useEffect(() => {
    try {
      localStorage.setItem('flprog_webui_mqtt', JSON.stringify(mqtt));
    } catch {
      // ignore storage errors
    }
  }, [mqtt]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<any>(null);
  const previewBlobUrlRef = useRef<string | null>(null);
  const previewOpenedRef = useRef(false);

  /** Свежая панель прямо из редактора (на случай, если последнее сообщение ещё не дошло). */
  const currentPanel = useCallback((): Panel | null => {
    try {
      const api = (hostRef.current?.iframe?.contentWindow as any)?.CrabDash;
      const fresh = api?.getPanel?.();
      if (fresh) return fresh as Panel;
    } catch {
      // другой origin или редактор ещё не загружен
    }
    return useEditorStore.getState().panel;
  }, []);

  const openBlobPreviewTab = useCallback((html: string) => {
    const targetWin = hostRef.current?.iframe?.contentWindow || window;
    const targetDoc = targetWin.document || document;
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    previewBlobUrlRef.current = url;
    const popup = targetWin.open(url, '_blank');
    if (!popup) {
      const a = targetDoc.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      targetDoc.body.appendChild(a);
      a.click();
      targetDoc.body.removeChild(a);
    }
  }, []);

  const openExternalPreview = useCallback(() => {
    previewOpenedRef.current = true;
    const html = buildAssembledPreviewHtml(currentPanel() ?? useEditorStore.getState().panel);
    const tauriInvoke =
      (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;

    if (typeof tauriInvoke === 'function') {
      void Promise.resolve(tauriInvoke('open_preview_in_browser', { html })).catch((err) => {
        console.error('Failed to open preview in external browser via Tauri', err);
        openBlobPreviewTab(html);
      });
      return;
    }

    openBlobPreviewTab(html);
  }, [currentPanel, openBlobPreviewTab]);

  useEffect(() => {
    if (!previewOpenedRef.current) return;
    const timer = window.setTimeout(() => {
      const html = buildAssembledPreviewHtml(currentPanel() ?? panel);
      const tauriInvoke =
        (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;
      if (typeof tauriInvoke === 'function') {
        void Promise.resolve(tauriInvoke('update_preview_html', { html })).catch(() => {});
      } else if (typeof BroadcastChannel === 'function') {
        const ch = new BroadcastChannel('flprog-webui-preview');
        ch.postMessage({ type: 'preview-html', html });
        ch.close();
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [panel, currentPanel]);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowHelp(false);
    };
    window.addEventListener('keydown', onKeyDown);
    let iframeWin: Window | null = null;
    try {
      iframeWin = hostRef.current?.iframe?.contentWindow ?? null;
      iframeWin?.addEventListener('keydown', onKeyDown);
    } catch {
      // ignore cross-origin iframe
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      try {
        iframeWin?.removeEventListener('keydown', onKeyDown);
      } catch {
        // ignore cross-origin iframe
      }
    };
  }, [showHelp]);

  useEffect(() => {
    return () => {
      if (previewBlobUrlRef.current) {
        URL.revokeObjectURL(previewBlobUrlRef.current);
        previewBlobUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const api = (window as any).CrabDashHost;
    const container = containerRef.current;
    if (!api || !container) {
      setEditorMissing(true);
      return;
    }
    setEditorMissing(false);
    const host = api.mount(container, {
      url: EDITOR_URL,
      embed: true,
      onReady: (data: DashboardInfo) => { setInfo(data); setPanel(data.panel ?? null); },
      onSchema: (data: DashboardInfo) => setInfo(prev => ({ ...prev, ...data })),
      onChange: (p: Panel) => setPanel(p),
    });
    hostRef.current = host;
    return () => { host.destroy(); hostRef.current = null; };
  }, [setPanel]);

  const fallbackCopy = (text: string) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      if (document.execCommand('copy')) {
        setCopyToastVisible(true);
        window.setTimeout(() => setCopyToastVisible(false), 2000);
      } else {
        alert('Скопируйте код вручную (Ctrl+C после выделения).');
      }
    } finally {
      document.body.removeChild(ta);
    }
  };

  const getCreationStamp = () => {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mi = String(now.getMinutes()).padStart(2, '0');
    return `${yy}${mm}${dd}_${hh}${mi}`;
  };

  const saveGeneratedFile = useCallback(
    async (filename: string, data: string | Uint8Array, mimeType: string) => {
      const tauriInvoke =
        (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;

      if (typeof tauriInvoke === 'function') {
        const bytes =
          typeof data === 'string' ? Array.from(new TextEncoder().encode(data)) : Array.from(data);
        await tauriInvoke('save_file', { filename, bytes });
        return;
      }

      const blobPart: BlobPart =
        typeof data === 'string'
          ? data
          : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      const blob = new Blob([blobPart], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    [],
  );

  const handleGenerateCode = async () => {
    try {
      const stamp = getCreationStamp();
      const baseName = `Flprog_WebUI_${stamp}`;
      const code = generateArduinoCode(currentPanel(), { mqtt, usb, usbManualPanel });
      await saveGeneratedFile(`${baseName}.ino`, code, 'text/plain;charset=utf-8');
    } catch (error: any) {
      console.error('INO save error', error);
      alert(`Не удалось сохранить файл .ino: ${error?.message || 'unknown error'}`);
    }
  };

  const handleGenerateUbiBlock = async () => {
    const parserApi = window as any;
    if (
      typeof parserApi.parseArduinoCode !== 'function' ||
      typeof parserApi.extractFunctionBody !== 'function' ||
      typeof parserApi.createUbiXmlSixx !== 'function'
    ) {
      alert('Parser scripts are not loaded yet. Please reload the page and try again.');
      return;
    }

    try {
      const stamp = getCreationStamp();
      const blockName = `Flprog_WebUI_${stamp}`;
      const panelSnapshot = currentPanel();
      const inoCode = generateArduinoCode(panelSnapshot, { mqtt, usb, usbManualPanel });
      const description = generateUbiDescription(panelSnapshot, { mqtt, usb, usbManualPanel });
      const parsed = parserApi.parseArduinoCode(inoCode);
      const setupCode = parserApi.extractFunctionBody(inoCode, 'setup');
      const loopCode = parserApi.extractFunctionBody(inoCode, 'loop');

      const xml = parserApi.createUbiXmlSixx(
        blockName,
        description,
        parsed.variables || {},
        parsed.functions || {},
        parsed.global_includes || [],
        parsed.defines || [],
        parsed.extra_declarations || [],
        parsed.static_declarations || [],
        setupCode || '',
        loopCode || '',
        Boolean(parsed.enable_input_by_marker),
        parsed.block_name_by_marker || blockName,
        Boolean(parsed.not_can_many_use_by_marker),
      );

      const bytes = encodeUtf16LeWithBom(xml);
      await saveGeneratedFile(`${blockName}.ubi`, bytes, 'application/xml');
    } catch (error: any) {
      console.error('UBI generation error', error);
      alert(`Не удалось сформировать блок .ubi: ${error?.message || 'unknown error'}`);
    }
  };

  const code = useMemo(() => {
    if (!showCode) return '';
    return generateArduinoCode(currentPanel() ?? panel, { mqtt, usb, usbManualPanel });
  }, [showCode, panel, currentPanel, mqtt, usb, usbManualPanel]);

  return (
    <div className="App app-root">
      <Workspace mqtt={mqtt} setMqtt={setMqtt} usb={usb} setUsb={setUsb} usbManualPanel={usbManualPanel} setUsbManualPanel={setUsbManualPanel} help={() => setShowHelp(true)} info={info} panel={panel} host={hostRef} preview={openExternalPreview} code={() => setShowCode(true)}>
        <div className="editor-frame" ref={containerRef}>
          {editorMissing && (
            <div className="editor-missing">
              Редактор CrabDashbord не найден. Выполните в папке проекта:
              <code>git submodule update --init</code>
              и перезапустите приложение.
            </div>
          )}
        </div>
      </Workspace>

      {showCode && (
        <div className="code-modal-backdrop" role="dialog" aria-label="Код прошивки">
          <div className="code-modal">
            <div className="code-modal-head">
              <h3>Код прошивки (.ino / .ubi) · v{APP_VERSION}</h3>
              <button type="button" className="code-modal-close" onClick={() => setShowCode(false)}>
                Закрыть
              </button>
            </div>
            <textarea readOnly value={code} className="code-modal-textarea" />
            <div className="code-modal-actions">
              <button type="button" onClick={handleGenerateCode} className="code-btn code-btn-ino">
                Скачать .ino
              </button>
              {usb !== 'off' && <button type="button" className="code-btn code-btn-json" onClick={() => void saveGeneratedFile('panel-client.json', generateClientPanel(currentPanel()), 'application/json').catch(e => alert(String(e)))}>Панель для клиента (.json)</button>}
              <button type="button" onClick={handleGenerateUbiBlock} className="code-btn code-btn-ubi">
                Получить блок (.ubi)
              </button>
              <button
                type="button"
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard
                      .writeText(code)
                      .then(() => {
                        setCopyToastVisible(true);
                        window.setTimeout(() => setCopyToastVisible(false), 2000);
                      })
                      .catch(() => {
                        fallbackCopy(code);
                      });
                  } else {
                    fallbackCopy(code);
                  }
                }}
                className="code-btn code-btn-copy"
              >
                Копировать
              </button>
            </div>
          </div>
        </div>
      )}
      {showHelp && (
        <div
          className="code-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Справка FlprogWebUI"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowHelp(false);
          }}
        >
          <div className="code-modal help-modal">
            <div className="code-modal-head">
              <h3>Справка FlprogWebUI · v{APP_VERSION}</h3>
              <button type="button" className="code-modal-close" onClick={() => setShowHelp(false)}>
                Закрыть
              </button>
            </div>
            <div className="help-modal-body">
              <section>
                <h4>О программе</h4>
                <p>
                  Визуальный редактор веб-интерфейсов для ESP8266 и ESP32 в FLProg. Генерирует скетч <code>.ino</code>{' '}
                  и готовый пользовательский блок <code>.ubi</code>; веб-страница сжимается в <code>gzip</code>,
                  хранится во Flash-памяти контроллера (<code>PROGMEM</code>) и работает в локальной сети без
                  интернета.
                </p>
              </section>
              <section>
                <h4>Порядок работы</h4>
                <ol>
                  <li>Соберите панель: добавляйте страницы, карточки и виджеты из правой панели (или через ПКМ на холсте).</li>
                  <li>Дважды щёлкните по виджету, чтобы настроить его свойства и привязку тегов. Для выпадающего списка задайте пункты в формате «0=Выкл; 1=Авто».</li>
                  <li>Кнопка «Включить симуляцию» запускает просмотр с данными. Выключите симуляцию, чтобы вернуться к редактированию.</li>
                  <li>
                    Проверьте панель через кнопку предпросмотра (↗) — интерфейс откроется в браузере с живой
                    симуляцией и будет обновляться при правках.
                  </li>
                  <li>
                    Нажмите <strong>«Код (.ino / .ubi)»</strong> → <strong>«Получить блок (.ubi)»</strong> и
                    импортируйте блок в FLProg (или сохраните скетч <code>.ino</code>).
                  </li>
                  <li>Подключите входы/выходы блока в проекте FLProg, прошейте контроллер и откройте его IP в браузере.</li>
                </ol>
              </section>
              <section>
                <h4>Теги и входы/выходы блока</h4>
                <ul>
                  <li>
                    Только чтение (датчики, индикаторы, графики) — один вход блока <code>&lt;имя&gt;</code> (<code>{'// in'}</code>).
                  </li>
                  <li>
                    Запись с обратной связью (переключатели, слайдеры, уставки, кнопки) — пара{' '}
                    <code>&lt;имя&gt;_out</code> (команда с веб-страницы) и <code>&lt;имя&gt;_in</code>{' '}
                    (фактическое значение с контроллера).
                  </li>
                  <li>
                    Режим «Только выход» — один выход <code>&lt;имя&gt;</code> (<code>{'// out'}</code>), без обратной связи.
                  </li>
                  <li>
                    В настройках «Веб-страница» можно выбрать теги для звукового сигнала (<code>soundTag</code>) и
                    всплывающих уведомлений (<code>notifyTag</code>).
                  </li>
                </ul>
              </section>
              <section>
                <h4>MQTT и клиентское приложение</h4>
                <ul>
                  <li>
                    В левой панели включите <strong>«MQTT (удалённый доступ)»</strong> и задайте брокер, порт,{' '}
                    <code>Device ID</code> и префикс (по умолчанию <code>flprog/webui</code>).
                  </li>
                  <li>
                    Для работы MQTT в прошивке нужна библиотека <code>PubSubClient</code> (для встроенного HTTP-сервера
                    используется <code>Flprog_Ethernet</code>).
                  </li>
                  <li>
                    Топики: <code>&lt;префикс&gt;/&lt;deviceId&gt;/config</code>, <code>/state</code>, <code>/set</code>,{' '}
                    <code>/sync</code>, <code>/status</code>.
                  </li>
                  <li>Клиент-пульт для Windows и Android подключается как локально по IP, так и удалённо через MQTT.</li>
                </ul>
              </section>
              <section>
                <h4>HTTP-адреса контроллера</h4>
                <p>
                  <code>/</code> — веб-интерфейс, <code>/config</code> — JSON панели, <code>/state</code> — текущие
                  значения тегов, <code>/set?var=&lt;имя&gt;&amp;value=&lt;значение&gt;</code> — запись тега,{' '}
                  <code>/ping</code> — проверка доступности.
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
      {copyToastVisible && <div className="toast toast-success">Код скопирован в буфер обмена</div>}
    </div>
  );
}

export default App;
