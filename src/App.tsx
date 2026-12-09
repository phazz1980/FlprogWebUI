import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './store';
import { generateArduinoCode } from './generator';
import { isLegacyConfig, Panel, tagVars } from './crab';
import { startGlobalBeep, stopGlobalBeep, unlockAudioForBeep, ensureAudioCtx } from './audio';
import './App.css';

/** Подключаемый редактор CrabDashbord (папка public/crablogic, git-подмодуль). */
const EDITOR_URL = `${process.env.PUBLIC_URL || ''}/crablogic/index.html?adapter=none`;

const fmtValue = (value: unknown): string =>
  value === true ? '1' : value === false ? '0' : String(value);

function App() {
  const {
    panel,
    espIp,
    isConnected,
    globalMessage,
    globalBeepMs,
    setPanel,
    setEspIp,
    setConnected,
    setGlobalMessage,
    setGlobalBeepMs,
    setGlobalSoundEnabled,
  } = useEditorStore();

  const [showCode, setShowCode] = useState(false);
  const [copyToastVisible, setCopyToastVisible] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [showLeftPanel, setShowLeftPanel] = useState(false);
  const [editorMissing, setEditorMissing] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<any>(null);
  /** Последнее значение, отправленное на МК как «зеркало» _in -> _out (чтобы не слать одно и то же). */
  const lastEchoRef = useRef<Record<string, string>>({});
  const prevSoundEnabledRef = useRef(false);
  const failsRef = useRef(0);

  // Разблокировка звука по первому клику/касанию (требование браузера)
  useEffect(() => {
    const unlock = () => {
      const ctx = ensureAudioCtx();
      if (ctx?.state === 'suspended') ctx.resume();
    };
    document.body.addEventListener('click', unlock, { once: true });
    document.body.addEventListener('touchstart', unlock, { once: true });
    return () => {
      document.body.removeEventListener('click', unlock);
      document.body.removeEventListener('touchstart', unlock);
    };
  }, []);

  /** Запись из панели -> МК: /set?var=<имя переменной>&value=... */
  const sendWrite = (tagName: string, value: unknown) => {
    const { espIp: ip, isConnected: connected, panel: current } = useEditorStore.getState();
    if (!ip || !connected) return;
    const v = tagVars(current).find((x) => x.tag.name === tagName && x.writable);
    if (!v) return;
    fetch(
      `http://${ip}/set?var=${encodeURIComponent(v.ident)}&value=${encodeURIComponent(fmtValue(value))}`,
    ).catch(() => {});
  };

  // Встраиваем редактор CrabDashbord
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
      embed: false,
      onReady: (info: { panel?: Panel }) => setPanel(info.panel ?? null),
      onChange: (p: Panel) => setPanel(p),
      onWrite: (cmd: { tag: string; value: unknown }) => sendWrite(cmd.tag, cmd.value),
    });
    hostRef.current = host;
    return () => {
      host.destroy();
      hostRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setPanel]);

  const scanNetwork = async () => {
    setIsScanning(true);
    const baseIp = espIp.substring(0, espIp.lastIndexOf('.') + 1) || '192.168.1.';
    const foundIps: string[] = [];
    const batchSize = 20;
    for (let i = 1; i <= 254; i += batchSize) {
      const promises = [];
      for (let j = i; j < i + batchSize && j <= 254; j++) {
        const ip = `${baseIp}${j}`;
        promises.push(
          fetch(`http://${ip}/ping`, { signal: (AbortSignal as any).timeout(1000) })
            .then((res) => res.text())
            .then((text) => { if (text === 'ESP32-WEBUI') foundIps.push(ip); })
            .catch(() => {}),
        );
      }
      await Promise.all(promises);
      if (foundIps.length > 0) break;
    }
    if (foundIps.length > 0) {
      setEspIp(foundIps[0]);
      alert(`Found device at ${foundIps[0]}`);
    } else {
      alert('No devices found.');
    }
    setIsScanning(false);
  };

  const disconnectFromEsp = () => {
    setConnected(false);
    lastEchoRef.current = {};
    prevSoundEnabledRef.current = false;
    failsRef.current = 0;
    hostRef.current?.setStatus('disconnected', '');
  };

  const connectToEsp = async (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    unlockAudioForBeep();

    if (isConnected) {
      disconnectFromEsp();
      return;
    }
    if (!espIp) {
      alert('Please enter ESP32 IP address');
      return;
    }

    try {
      const pingRes = await fetch(`http://${espIp}/ping`, { signal: (AbortSignal as any).timeout(2000) });
      const pingText = (await pingRes.text()).trim();
      if (!pingText.endsWith('ESP32-WEBUI')) {
        alert('Устройство ответило, но не ESP32-WEBUI. Ответ: ' + (pingText.slice(0, 50) || pingRes.status));
        return;
      }

      const cfgRes = await fetch(`http://${espIp}/config`, { signal: (AbortSignal as any).timeout(5000) });
      const raw = await cfgRes.json();

      if (isLegacyConfig(raw) || !raw || typeof raw !== 'object' || !Array.isArray(raw.tags)) {
        alert(
          'Прошивка устройства создана в старом формате (виджеты холста). ' +
          'Нажмите Generate Code, перепрошейте устройство и подключитесь снова.',
        );
        return;
      }

      const current = useEditorStore.getState().panel;
      const hasWork = !!current && Array.isArray(current.widgets) && current.widgets.length > 0;
      if (hasWork && JSON.stringify(current) !== JSON.stringify(raw)) {
        const ok = window.confirm(
          'Панель в редакторе отличается от панели, записанной в устройство. ' +
          'Заменить текущую панель конфигурацией из устройства?',
        );
        if (!ok) return;
      }

      hostRef.current?.loadPanel(raw, { resetHistory: true });
      setPanel(raw as Panel);
      lastEchoRef.current = {};
      failsRef.current = 0;
      setConnected(true);
      hostRef.current?.setView({ edit: false });
      hostRef.current?.setStatus('connected', espIp);
    } catch (err: any) {
      console.error('HTTP connect error', err);
      setConnected(false);
      const msg = err?.message || String(err);
      if (msg.includes('fetch') || msg.includes('Failed')) {
        alert('Не удалось подключиться. Проверьте: 1) IP устройства 2) устройство в той же сети 3) перепрошейте с CORS (Generate Code заново).');
      } else {
        alert('Ошибка: ' + msg);
      }
    }
  };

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

  /** Свежая панель прямо из редактора (на случай, если последнее сообщение ещё не дошло). */
  const currentPanel = (): Panel | null => {
    try {
      const api = (hostRef.current?.iframe?.contentWindow as any)?.CrabDash;
      const fresh = api?.getPanel?.();
      if (fresh) return fresh as Panel;
    } catch {
      // другой origin или редактор ещё не загружен
    }
    return useEditorStore.getState().panel;
  };

  const handleGenerateCode = () => {
    const stamp = getCreationStamp();
    const baseName = `Flprog_WebUI_${stamp}`;
    const code = generateArduinoCode(currentPanel());
    const blob = new Blob([code], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.ino`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerateUbiBlock = () => {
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
      const inoCode = generateArduinoCode(currentPanel());
      const parsed = parserApi.parseArduinoCode(inoCode);
      const setupCode = parserApi.extractFunctionBody(inoCode, 'setup');
      const loopCode = parserApi.extractFunctionBody(inoCode, 'loop');

      const xml = parserApi.createUbiXmlSixx(
        blockName,
        '',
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

      const blob = new Blob([xml], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${blockName}.ubi`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      console.error('UBI generation error', error);
      alert(`Не удалось сформировать блок .ubi: ${error?.message || 'unknown error'}`);
    }
  };

  // Опрос /state: значения тегов -> панель, плашка и звук (ui_message, sound_enabled)
  useEffect(() => {
    if (!isConnected) return;
    const interval = setInterval(async () => {
      const { espIp: ip, panel: current, globalBeepMs: beepMs } = useEditorStore.getState();
      if (!ip) return;
      try {
        const res = await fetch(`http://${ip}/state`, { signal: (AbortSignal as any).timeout(3000) });
        const state = await res.json();
        failsRef.current = 0;

        const byIdent = new Map(tagVars(current).map((v) => [v.ident, v]));
        const values: Record<string, unknown> = {};
        Object.entries(state).forEach(([key, value]) => {
          const v = byIdent.get(key);
          if (!v) return;
          values[v.tag.name] = value;
          if (v.writable) {
            // Зеркалим _in -> _out при изменении, чтобы код МК видел то же значение, что и панель
            const text = fmtValue(value);
            if (lastEchoRef.current[key] !== text) {
              lastEchoRef.current[key] = text;
              fetch(`http://${ip}/set?var=${encodeURIComponent(key)}&value=${encodeURIComponent(text)}`).catch(() => {});
            }
          }
        });
        hostRef.current?.updateValues(values);

        const msg = state.ui_message != null ? String(state.ui_message) : '';
        const soundOn =
          state.sound_enabled === true || state.sound_enabled === 'true' ||
          state.sound_enabled === 1 || state.sound_enabled === '1';
        if (soundOn) setGlobalMessage(msg); // сообщение обновляем только при включённом звуке; убирается по ✕
        setGlobalSoundEnabled(soundOn);
        if (soundOn && !prevSoundEnabledRef.current) {
          unlockAudioForBeep();
          startGlobalBeep(beepMs);
        }
        prevSoundEnabledRef.current = soundOn;
      } catch {
        failsRef.current += 1;
        if (failsRef.current === 3) hostRef.current?.setStatus('error', 'Нет ответа от устройства');
      }
    }, 500);
    return () => clearInterval(interval);
  }, [isConnected, setGlobalMessage, setGlobalSoundEnabled]);

  const code = useMemo(() => (showCode ? generateArduinoCode(currentPanel()) : ''), [showCode, panel]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="App app-root">
      <div className={`sidebar sidebar-left ${showLeftPanel ? 'mobile-open' : 'mobile-closed'}`}>
        <h3 style={{ marginTop: 0 }}>Live Connect</h3>
        <input
          type="text"
          placeholder="192.168.1.100"
          value={espIp}
          onChange={(e) => setEspIp(e.target.value)}
          style={{ width: '100%', padding: '5px', marginBottom: '10px', boxSizing: 'border-box' }}
        />
        <button
          onClick={connectToEsp}
          style={{ width: '100%', padding: '10px', cursor: 'pointer', backgroundColor: isConnected ? '#ef4444' : '#3b82f6', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}
        >
          {isConnected ? 'Disconnect' : 'Connect'}
        </button>
        {!isConnected && (
          <button
            onClick={scanNetwork}
            disabled={isScanning}
            style={{ width: '100%', marginTop: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#6366f1', color: 'white', border: 'none', borderRadius: '4px' }}
          >
            {isScanning ? 'Scanning...' : 'Scan network'}
          </button>
        )}

        <button
          onClick={() => setShowCode(true)}
          style={{ width: '100%', marginTop: '24px', padding: '12px', cursor: 'pointer', backgroundColor: '#000', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}
        >
          Generate Code
        </button>

        <h3 style={{ marginTop: '24px' }}>Global</h3>
        <label style={{ fontSize: '12px' }}>Beep duration (ms):</label>
        <input
          type="number"
          min={0}
          max={60000}
          value={globalBeepMs}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isNaN(v)) setGlobalBeepMs(v);
          }}
          style={{ width: '100%', marginBottom: '10px', boxSizing: 'border-box' }}
        />
        <button
          type="button"
          onMouseDown={() => {
            unlockAudioForBeep();
            startGlobalBeep(globalBeepMs);
          }}
          style={{ width: '100%', marginTop: '4px', padding: '8px', cursor: 'pointer', backgroundColor: '#0ea5e9', color: 'white', border: 'none', borderRadius: '4px' }}
        >
          Бип
        </button>
      </div>

      <div className="canvas-container editor-pane">
        <button
          className="mobile-toggle mobile-toggle-left"
          onClick={() => setShowLeftPanel((prev) => !prev)}
        >
          ☰
        </button>
        <div className="editor-frame" ref={containerRef}>
          {editorMissing && (
            <div className="editor-missing">
              Редактор CrabDashbord не найден. Выполните в папке проекта:
              <code>git submodule update --init</code>
              и перезапустите приложение.
            </div>
          )}
        </div>
        <div className="global-status-bar">
          <span className="global-status-text">{globalMessage || ''}</span>
          {globalMessage && (
            <button
              className="global-status-clear"
              onClick={() => {
                stopGlobalBeep();
                setGlobalMessage('');
              }}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {showCode && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div style={{ backgroundColor: 'white', width: '80%', height: '80%', borderRadius: '8px', display: 'flex', flexDirection: 'column', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
              <h3>Code Preview</h3>
              <button onClick={() => setShowCode(false)}>Close</button>
            </div>
            <textarea readOnly value={code} style={{ flex: 1, fontFamily: 'monospace' }} />
            <div style={{ marginTop: '10px', display: 'flex', gap: '10px' }}>
              <button onClick={handleGenerateCode} style={{ padding: '10px', backgroundColor: '#3b82f6', color: 'white', border: 'none', borderRadius: '4px' }}>Download .ino</button>
              <button
                onClick={handleGenerateUbiBlock}
                style={{ padding: '10px', backgroundColor: '#f59e0b', color: 'white', border: 'none', borderRadius: '4px' }}
              >
                Получить блок (.ubi)
              </button>
              <button
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(code).then(() => {
                      setCopyToastVisible(true);
                      window.setTimeout(() => setCopyToastVisible(false), 2000);
                    }).catch(() => {
                      fallbackCopy(code);
                    });
                  } else {
                    fallbackCopy(code);
                  }
                }}
                style={{ padding: '10px', backgroundColor: '#10b981', color: 'white', border: 'none', borderRadius: '4px' }}
              >
                Copy
              </button>
            </div>
          </div>
        </div>
      )}
      {copyToastVisible && <div className="toast toast-success">Code copied to clipboard</div>}
    </div>
  );
}

export default App;
