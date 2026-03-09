import React, { useRef, useEffect, useState } from 'react';
import { Stage as KonvaStage, Layer as KonvaLayer, Rect, Text, Transformer, Group, Line, Circle } from 'react-konva';
import { useEditorStore, Widget } from './store';
import Konva from 'konva';
import { generateArduinoCode } from './generator';
import './App.css';

// Обертки для исправления ошибок типизации children в React 18
const Stage = (props: any) => <KonvaStage {...props}>{props.children}</KonvaStage>;
const Layer = (props: any) => <KonvaLayer {...props}>{props.children}</KonvaLayer>;

const GRID_SIZE = 10;
const snapToGrid = (value: number) => Math.round(Math.round(value / GRID_SIZE) * GRID_SIZE);

// Web Audio API: глобальный "beep" для сообщений из МК
let audioCtx: AudioContext | null = null;
let currentOsc: OscillatorNode | null = null;
let currentGain: GainNode | null = null;
let currentStopTimeout: number | null = null;
let currentPatternTimeout: number | null = null;

const ensureAudioCtx = () => {
  if (!audioCtx) {
    const Ctor =
      (window as any).AudioContext ||
      (window as any).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  const ctx = audioCtx;
  if (!ctx) return null;
  if (ctx.state === 'suspended') {
    ctx.resume();
  }
  return ctx;
};

/** Вызвать при действии пользователя (клик Connect/Live/Бип). Прогревает контекст тихим импульсом, чтобы МК мог потом включать звук. */
const unlockAudioForBeep = () => {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume();
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0, ctx.currentTime);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.001);
  } catch {
    // игнор при ошибке прогрева
  }
};

const stopGlobalBeep = () => {
  if (currentStopTimeout !== null) {
    window.clearTimeout(currentStopTimeout);
    currentStopTimeout = null;
  }
  if (currentPatternTimeout !== null) {
    window.clearTimeout(currentPatternTimeout);
    currentPatternTimeout = null;
  }
  if (currentOsc) {
    try {
      currentOsc.stop();
    } catch {
      // ignore
    }
    currentOsc.disconnect();
    currentOsc = null;
  }
  if (currentGain) {
    currentGain.disconnect();
    currentGain = null;
  }
};

const startGlobalBeep = (totalDurationMs = 400, freq = 880) => {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const doPlay = () => {
    stopGlobalBeep();
    const beepLengthMs = 400;
    const pauseMs = 200;
    const periodMs = beepLengthMs + pauseMs;
    const repeats = Math.max(1, Math.floor(totalDurationMs / periodMs) || 1);
    let count = 0;

    const playSingleBeep = () => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.3, now + 0.01);
      gain.gain.linearRampToValueAtTime(0, now + beepLengthMs / 1000);
      osc.start(now);
      osc.stop(now + (beepLengthMs + 50) / 1000);
      currentOsc = osc;
      currentGain = gain;
    };

    const loop = () => {
      if (count >= repeats) return;
      playSingleBeep();
      count += 1;
      currentStopTimeout = window.setTimeout(loop, periodMs);
    };
    loop();
    currentPatternTimeout = window.setTimeout(() => {
      stopGlobalBeep();
    }, totalDurationMs + 200);
  };

  if (ctx.state === 'running') {
    doPlay();
  } else if (ctx.state === 'suspended') {
    ctx.resume().then(() => { if (ctx.state === 'running') doPlay(); }).catch(() => {});
  }
};

// Компонент для реального инпута в режиме Live
const HtmlInput = ({ widget, onAction, onTextChange }: { widget: Widget, onAction: any, isConnected: boolean, onTextChange: (id: string, text: string) => void }) => {
  const validateValue = (raw: string): { ok: boolean; error?: string } => {
    const value = raw.trim();

    switch (widget.varType) {
      case 'bool':
        if (value === '0' || value === '1') return { ok: true };
        return { ok: false, error: 'Для типа bool используйте только 0 или 1.' };
      case 'int':
        if (/^-?\d+$/.test(value)) return { ok: true };
        return { ok: false, error: 'Для типа int введите целое число, например 0, -1 или 42.' };
      case 'float':
        if (/^-?\d+(\.\d+)?$/.test(value)) return { ok: true };
        return { ok: false, error: 'Для типа float введите число, например 0, -1 или 3.14 (через точку).' };
      case 'String':
      case 'none':
      default:
        return { ok: true };
    }
  };

  const handleCommit = (inputEl: HTMLInputElement) => {
    const value = inputEl.value;
    const { ok, error } = validateValue(value);
    if (!ok) {
      if (error) alert(error);
      onTextChange(widget.id, widget.text ?? '');
      return;
    }
    onAction(widget.varName, value.trim(), 'input');
  };

  return (
    <input
      type="text"
      value={widget.text ?? ''}
      onChange={(e) => onTextChange(widget.id, e.target.value)}
      style={{
        position: 'absolute',
        left: `${widget.x}px`,
        top: `${widget.y}px`,
        width: `${widget.width}px`,
        height: `${widget.height}px`,
        boxSizing: 'border-box',
        border: '1px solid #ddd',
        borderRadius: '2px',
        padding: '0 5px',
        fontSize: '14px',
        backgroundColor: widget.color,
        zIndex: 10,
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          const target = e.target as HTMLInputElement;
          handleCommit(target);
          target.blur();
        }
      }}
      onBlur={(e) => {
        handleCommit(e.target as HTMLInputElement);
      }}
    />
  );
};

const WidgetComponent = ({ shapeProps, isSelected, onSelect, onChange, mode, onAction, isConnected }: any) => {
  const shapeRef = useRef<Konva.Group>(null);
  const trRef = useRef<Konva.Transformer>(null);
  const [isPressed, setIsPressed] = useState(false);

  useEffect(() => {
    if (isSelected && trRef.current && shapeRef.current && mode === 'edit') {
      trRef.current.nodes([shapeRef.current]);
      trRef.current.getLayer()?.batchDraw();
    }
  }, [isSelected, mode]);

  const handlePress = (pressed: boolean) => {
    if (mode !== 'live' || shapeProps.type !== 'button') return;
    setIsPressed(pressed);
    onAction(shapeProps.varName, pressed ? '1' : '0');
  };

  const handleToggleSwitch = () => {
    if (mode !== 'live' || shapeProps.type !== 'switch') return;
    const newValue = shapeProps.text === '1' ? '0' : '1';
    onAction(shapeProps.varName, newValue, 'switch');
    onChange({ text: newValue });
  };

  return (
    <React.Fragment>
      <Group
        draggable={mode === 'edit'}
        x={shapeProps.x}
        y={shapeProps.y}
        ref={shapeRef}
        onClick={() => {
          if (mode === 'edit') {
            onSelect();
          } else {
            handleToggleSwitch();
          }
        }}
        onMouseDown={() => handlePress(true)}
        onMouseUp={() => handlePress(false)}
        onTouchStart={() => handlePress(true)}
        onTouchEnd={() => handlePress(false)}
        onTap={() => {
          if (mode === 'edit') {
            onSelect();
          } else {
            handleToggleSwitch();
          }
        }}
        onDragEnd={(e: Konva.KonvaEventObject<DragEvent>) => {
          if (mode !== 'edit') return;
          onChange({
            ...shapeProps,
            x: snapToGrid(e.target.x()),
            y: snapToGrid(e.target.y()),
          });
        }}
        onTransformEnd={() => {
          if (mode !== 'edit') return;
          const node = shapeRef.current;
          if (!node) return;
          const scaleX = node.scaleX();
          const scaleY = node.scaleY();
          node.scaleX(1);
          node.scaleY(1);
          onChange({
            ...shapeProps,
            x: snapToGrid(node.x()),
            y: snapToGrid(node.y()),
            width: snapToGrid(Math.max(20, shapeProps.width * scaleX)),
            height: snapToGrid(Math.max(10, shapeProps.height * scaleY)),
          });
        }}
      >
        {shapeProps.type !== 'rect' && (shapeProps.caption ?? '') !== '' && (
          <Text
            text={shapeProps.caption}
            x={0}
            y={-18}
            width={shapeProps.width}
            height={18}
            align="center"
            verticalAlign="middle"
            fill="#374151"
            fontSize={12}
            listening={false}
          />
        )}
        {shapeProps.type === 'led' ? (
          <Circle
            radius={shapeProps.width / 2}
            x={shapeProps.width / 2}
            y={shapeProps.width / 2}
            fill={shapeProps.text === '1' ? shapeProps.color : '#333'}
            stroke="#111"
            strokeWidth={2}
            shadowBlur={shapeProps.text === '1' ? 15 : 0}
            shadowColor={shapeProps.color}
          />
        ) : shapeProps.type === 'label' ? (
          <Text
            text={shapeProps.text}
            width={shapeProps.width}
            height={shapeProps.height}
            align="left"
            verticalAlign="middle"
            fill="#333"
            fontSize={16}
          />
        ) : (
          <Rect
            width={shapeProps.width}
            height={shapeProps.height}
            fill={shapeProps.type === 'switch' ? (shapeProps.text === '1' ? '#22c55e' : '#e5e7eb') : shapeProps.color}
            opacity={isPressed ? 0.7 : 1}
            scaleX={isPressed ? 0.98 : 1}
            scaleY={isPressed ? 0.98 : 1}
            offsetX={isPressed ? shapeProps.width * 0.01 : 0}
            offsetY={isPressed ? shapeProps.height * 0.01 : 0}
            stroke={shapeProps.type === 'input' ? '#ddd' : undefined}
            strokeWidth={shapeProps.type === 'input' ? 1 : 0}
            cornerRadius={shapeProps.type === 'button' ? 5 : shapeProps.type === 'input' ? 2 : shapeProps.type === 'switch' ? shapeProps.height / 2 : 10}
            shadowBlur={(isSelected && mode === 'edit') ? 5 : 0}
          />
        )}
        {shapeProps.type === 'switch' && (
          <Circle
            radius={shapeProps.height / 2 - 3}
            x={shapeProps.text === '1' ? shapeProps.width - shapeProps.height / 2 : shapeProps.height / 2}
            y={shapeProps.height / 2}
            fill="#ffffff"
            shadowBlur={4}
            shadowColor="rgba(0,0,0,0.15)"
          />
        )}
        {shapeProps.type === 'slider' && mode === 'live' && (
          <Rect
            width={shapeProps.width}
            height={shapeProps.height}
            fill="transparent"
            onClick={(e: Konva.KonvaEventObject<MouseEvent>) => {
              const pos = e.target.getStage()?.getPointerPosition();
              if (pos) {
                const raw = ((pos.x - shapeProps.x) / shapeProps.width) * 100;
                const clamped = Math.max(0, Math.min(100, Math.round(raw)));
                const valueStr = String(clamped);
                onAction(shapeProps.varName, valueStr, 'slider');
                onChange({ text: valueStr });
              }
            }}
          />
        )}
        {shapeProps.type === 'slider' && (
          <Text
            text={shapeProps.text ?? ''}
            x={shapeProps.width + 8}
            y={0}
            width={50}
            height={shapeProps.height}
            align="left"
            verticalAlign="middle"
            fill="#111827"
            fontSize={14}
          />
        )}
        {(shapeProps.type === 'button' || (shapeProps.type === 'input' && mode === 'edit')) && (
          <Text
            text={shapeProps.text}
            width={shapeProps.width}
            height={shapeProps.height}
            align="center"
            verticalAlign="middle"
            fill={shapeProps.type === 'button' ? 'white' : '#333'}
            fontSize={14}
          />
        )}
      </Group>
      {isSelected && mode === 'edit' && (
        <Transformer
          ref={trRef}
          boundBoxFunc={(oldBox: any, newBox: any) => {
            if (newBox.width < 20 || newBox.height < 10) return oldBox;
            return newBox;
          }}
        />
      )}
    </React.Fragment>
  );
};

function App() {
  const {
    widgets,
    selectedId,
    canvasConfig,
    espIp,
    isConnected,
    mode,
    addWidget,
    updateWidget,
    updateCanvas,
    removeWidget,
    copyWidget,
    pasteWidget,
    selectWidget,
    setWidgets,
    setEspIp,
    setConnected,
    setMode,
    bringToFront,
    sendToBack,
    tabs,
    activeTabId,
    addTab,
    setActiveTab,
    renameTab,
    globalMessage,
    globalSoundEnabled,
    globalBeepMs,
    setGlobalMessage,
    setGlobalBeepMs,
    setGlobalSoundEnabled,
  } = useEditorStore();
  const [showCode, setShowCode] = useState(false);
  const [copyToastVisible, setCopyToastVisible] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [showLeftPanel, setShowLeftPanel] = useState(false);
  const [showRightPanel, setShowRightPanel] = useState(false);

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
            .then(res => res.text())
            .then(text => { if (text === 'ESP32-WEBUI') foundIps.push(ip); })
            .catch(() => {})
        );
      }
      await Promise.all(promises);
      if (foundIps.length > 0) break;
    }
    if (foundIps.length > 0) {
      setEspIp(foundIps[0]);
      alert(`Found device at ${foundIps[0]}`);
    } else {
      alert("No devices found.");
    }
    setIsScanning(false);
  };

  const connectToEsp = async (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    unlockAudioForBeep();

    if (isConnected) {
      setConnected(false);
      return;
    }

    if (!espIp) {
      alert("Please enter ESP32 IP address");
      return;
    }

    try {
      const pingRes = await fetch(`http://${espIp}/ping`, {
        signal: (AbortSignal as any).timeout(2000),
      });
      const pingText = (await pingRes.text()).trim();
      if (!pingText.endsWith('ESP32-WEBUI')) {
        alert("Устройство ответило, но не ESP32-WEBUI. Ответ: " + (pingText.slice(0, 50) || pingRes.status));
        return;
      }

      const cfgRes = await fetch(`http://${espIp}/config`, {
        signal: (AbortSignal as any).timeout(5000),
      });
      const raw = await cfgRes.json();

      let widgetsRaw: any = raw;
      let tabsFromConfig: string[] | null = null;
      let colorsFromConfig: string[] | null = null;

      if (
        Array.isArray(raw) &&
        raw.length === 3 &&
        Array.isArray(raw[0]) &&
        Array.isArray(raw[1]) &&
        Array.isArray(raw[2])
      ) {
        tabsFromConfig = raw[0] as string[];
        colorsFromConfig = raw[1] as string[];
        widgetsRaw = raw[2];
      } else if (
        Array.isArray(raw) &&
        raw.length === 2 &&
        Array.isArray(raw[0]) &&
        Array.isArray(raw[1])
      ) {
        tabsFromConfig = raw[0] as string[];
        widgetsRaw = raw[1];
      }

      const mapped = Array.isArray(widgetsRaw)
        ? widgetsRaw.map((w: any) => {
            if (Array.isArray(w)) {
              if (tabsFromConfig) {
                const [
                  id,
                  typeCodeOrType,
                  x,
                  y,
                  width,
                  height,
                  colorOrIndex,
                  text,
                  tabIndex,
                  varNameMaybe,
                ] = w;

                let widgetType: any;
                if (typeof typeCodeOrType === 'number') {
                  switch (typeCodeOrType) {
                    case 0:
                      widgetType = 'button';
                      break;
                    case 1:
                      widgetType = 'slider';
                      break;
                    case 2:
                      widgetType = 'input';
                      break;
                    case 3:
                      widgetType = 'led';
                      break;
                    case 4:
                      widgetType = 'label';
                      break;
                    case 5:
                      widgetType = 'rect';
                      break;
                    case 6:
                      widgetType = 'switch';
                      break;
                    default:
                      widgetType = 'button';
                      break;
                  }
                } else {
                  widgetType = typeCodeOrType;
                }

                const tabId =
                  typeof tabIndex === 'number' &&
                  tabIndex >= 0 &&
                  tabIndex < tabsFromConfig.length
                    ? tabsFromConfig[tabIndex]
                    : 'tab_1';

                let color: string;
                if (
                  colorsFromConfig &&
                  typeof colorOrIndex === 'number' &&
                  colorOrIndex >= 0 &&
                  colorOrIndex < colorsFromConfig.length
                ) {
                  color = colorsFromConfig[colorOrIndex];
                } else if (typeof colorOrIndex === 'string') {
                  color = colorOrIndex;
                } else {
                  color = '#ffffff';
                }

                let widget: any = {
                  id,
                  type: widgetType,
                  x,
                  y,
                  width,
                  height,
                  color,
                  text,
                  tabId,
                };

                const varName =
                  typeof varNameMaybe === 'string' && varNameMaybe.length > 0
                    ? varNameMaybe
                    : id;

                let varType: any;
                switch (widget.type) {
                  case 'button':
                  case 'led':
                  case 'switch':
                    varType = 'bool';
                    break;
                  case 'slider':
                    varType = 'int';
                    break;
                  case 'rect':
                    varType = 'none';
                    break;
                  case 'input':
                  case 'label':
                  default:
                    varType = 'String';
                    break;
                }
                widget.varName = varName;
                widget.varType = varType;
                return widget;
              }

              const [
                id,
                typeCodeOrType,
                x,
                y,
                width,
                height,
                color,
                text,
                tabId,
                varNameMaybe,
              ] = w;

              let widgetType: any;
              if (typeof typeCodeOrType === 'number') {
                switch (typeCodeOrType) {
                  case 0:
                    widgetType = 'button';
                    break;
                  case 1:
                    widgetType = 'slider';
                    break;
                  case 2:
                    widgetType = 'input';
                    break;
                  case 3:
                    widgetType = 'led';
                    break;
                  case 4:
                    widgetType = 'label';
                    break;
                  case 5:
                    widgetType = 'rect';
                    break;
                  case 6:
                    widgetType = 'switch';
                    break;
                  default:
                    widgetType = 'button';
                    break;
                }
              } else {
                widgetType = typeCodeOrType;
              }

              let widget: any = {
                id,
                type: widgetType,
                x,
                y,
                width,
                height,
                color,
                text,
                tabId: tabId ?? 'tab_1',
              };
              const varName =
                typeof varNameMaybe === 'string' && varNameMaybe.length > 0
                  ? varNameMaybe
                  : id;
              let varType: any;
              switch (widget.type) {
                case 'button':
                case 'led':
                case 'switch':
                  varType = 'bool';
                  break;
                case 'slider':
                  varType = 'int';
                  break;
                case 'rect':
                  varType = 'none';
                  break;
                case 'input':
                case 'label':
                default:
                  varType = 'String';
                  break;
              }
              widget.varName = varName;
              widget.varType = varType;
              return widget;
            }

            let base = w;
            if (Array.isArray(w.g) && w.g.length >= 4) {
              const [x, y, width, height] = w.g;
              const { g, ...rest } = w;
              base = { ...rest, x, y, width, height };
            }
            if (!base.varType) {
              let varType: any;
              switch (base.type) {
                case 'button':
                case 'led':
                case 'switch':
                  varType = 'bool';
                  break;
                case 'slider':
                  varType = 'int';
                  break;
                case 'rect':
                  varType = 'none';
                  break;
                case 'input':
                case 'label':
                default:
                  varType = 'String';
                  break;
              }
              base = { ...base, varType };
            }
            return base;
          })
        : widgetsRaw;

      setWidgets(mapped);
      setConnected(true);
      setMode('live');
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

  const sendToEsp = (varName: string, value: string, widgetType?: 'switch' | 'slider' | 'input') => {
    if (!espIp) return;
    const setVarName = (widgetType === 'switch' || widgetType === 'slider' || widgetType === 'input')
      ? `${varName}_out`
      : varName;
    fetch(
      `http://${espIp}/set?var=${encodeURIComponent(
        setVarName,
      )}&value=${encodeURIComponent(value)}`,
    ).catch(() => {});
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

  const handleGenerateCode = () => {
    const stamp = getCreationStamp();
    const baseName = `Flprog_WebUI_${stamp}`;
    const code = generateArduinoCode(widgets, canvasConfig);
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
      const inoCode = generateArduinoCode(widgets, canvasConfig);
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
        Boolean(parsed.not_can_many_use_by_marker)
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

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (mode === 'live' || document.activeElement?.tagName === 'INPUT') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) removeWidget(selectedId);
      if ((e.ctrlKey || e.metaKey) && e.key === 'c' && selectedId) { e.preventDefault(); copyWidget(selectedId); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'v') { e.preventDefault(); pasteWidget(); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, removeWidget, copyWidget, pasteWidget, mode]);

  // Опрос /state только в режиме Live — обновление LED, label, slider, switch, input, плашка (ui_message, sound_enabled)
  const prevSoundEnabledRef = useRef(false);
  useEffect(() => {
    if (!isConnected || mode !== 'live') return;
    const interval = setInterval(async () => {
      const { espIp: ip, widgets: ws, updateWidget: upd, mode: currentMode, globalBeepMs: beepMs } = useEditorStore.getState();
      if (!ip || currentMode !== 'live') return;
      try {
        const res = await fetch(`http://${ip}/state`, {
          signal: (AbortSignal as any).timeout(3000),
        });
        const state = await res.json();
        Object.entries(state).forEach(([varName, value]) => {
          if (varName === 'ui_message' || varName === 'sound_enabled') return; // обработаем ниже
          const w = ws.find((x: Widget) => {
            const isBidi = x.type === 'switch' || x.type === 'slider' || x.type === 'input';
            return isBidi ? `${x.varName}_in` === varName : x.varName === varName;
          });
          if (w) {
            if (w.type === 'button') return; // надпись кнопки не перезаписываем состоянием с МК
            const text =
              value === true ? '1' : value === false ? '0' : String(value);
            upd(w.id, { text });
            const isBidi = w.type === 'switch' || w.type === 'slider' || w.type === 'input';
            if (isBidi) {
              fetch(`http://${ip}/set?var=${encodeURIComponent(w.varName + '_out')}&value=${encodeURIComponent(text)}`).catch(() => {});
            }
          }
        });
        const msg = state.ui_message != null ? String(state.ui_message) : '';
        const soundOn = state.sound_enabled === true || state.sound_enabled === 'true' || state.sound_enabled === 1 || state.sound_enabled === '1';
        if (soundOn) setGlobalMessage(msg); // обновляем сообщение только при включённом звуке; при выключении не трогаем (удаляется только по ✕)
        setGlobalSoundEnabled(soundOn);
        // Звук при включении звука (переход в true), без привязки к тексту уведомления
        if (soundOn && !prevSoundEnabledRef.current) {
          unlockAudioForBeep();
          startGlobalBeep(beepMs);
        }
        prevSoundEnabledRef.current = soundOn;
      } catch {
        // таймаут или сеть — просто пропускаем опрос
      }
    }, 500);
    return () => clearInterval(interval);
  }, [isConnected, mode, setGlobalMessage, setGlobalSoundEnabled]);

  const handleSetMode = (newMode: 'edit' | 'live') => {
    if (newMode === 'live') {
      selectWidget(null); // Снимаем выделение при переходе в Live
      unlockAudioForBeep();
    }
    setMode(newMode);
  };

  return (
    <div className="App app-root">
      <div className={`sidebar sidebar-left ${showLeftPanel ? 'mobile-open' : 'mobile-closed'}`}>
        <div style={{ display: 'flex', gap: '5px', marginBottom: '20px' }}>
          <button onClick={() => handleSetMode('edit')} style={{ flex: 1, padding: '8px', cursor: 'pointer', backgroundColor: mode === 'edit' ? '#3b82f6' : '#eee', color: mode === 'edit' ? 'white' : 'black', border: 'none', borderRadius: '4px' }}>Edit</button>
          <button onClick={() => handleSetMode('live')} style={{ flex: 1, padding: '8px', cursor: 'pointer', backgroundColor: mode === 'live' ? '#10b981' : '#eee', color: mode === 'live' ? 'white' : 'black', border: 'none', borderRadius: '4px' }}>Live</button>
        </div>

        {mode === 'edit' ? (
          <>
            <h3 style={{ marginTop: 0 }}>Widgets</h3>
            <button
              className="widget-button"
              onClick={() => addWidget('button')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#3b82f6', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">🔘</span>
              <span>Add Button</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('switch')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#0ea5e9', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">⏽</span>
              <span>Add Switch</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('slider')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#10b981', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">🎚</span>
              <span>Add Slider</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('input')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#6366f1', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">⌨</span>
              <span>Add Input</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('led')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#f43f5e', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">💡</span>
              <span>Add LED</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('label')}
              style={{ width: '100%', marginBottom: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#8b5cf6', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">🔤</span>
              <span>Add Label</span>
            </button>
            <button
              className="widget-button"
              onClick={() => addWidget('rect')}
              style={{ width: '100%', padding: '10px', cursor: 'pointer', backgroundColor: '#64748b', color: 'white', border: 'none', borderRadius: '4px' }}
            >
              <span className="widget-icon">▭</span>
              <span>Add Rectangle</span>
            </button>
            <h3 style={{ marginTop: '30px' }}>Canvas</h3>
            <input type="number" value={canvasConfig.width} onChange={(e) => updateCanvas({ width: Number(e.target.value) })} style={{ width: '100%', marginBottom: '5px' }} />
            <input type="number" value={canvasConfig.height} onChange={(e) => updateCanvas({ height: Number(e.target.value) })} style={{ width: '100%', marginBottom: '5px' }} />
            <input type="color" value={canvasConfig.color} onChange={(e) => updateCanvas({ color: e.target.value })} style={{ width: '100%' }} />
            <button onClick={() => setShowCode(true)} style={{ width: '100%', marginTop: '20px', padding: '12px', cursor: 'pointer', backgroundColor: '#000', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>Generate Code</button>
            <h3 style={{ marginTop: '20px' }}>Global</h3>
            <label style={{ fontSize: '12px' }}>Beep duration (ms):</label>
            <input
              type="number"
              min={0}
              max={60000}
              value={globalBeepMs}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isNaN(v)) {
                  setGlobalBeepMs(v);
                }
              }}
              style={{ width: '100%', marginBottom: '10px' }}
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
          </>
        ) : (
          <>
            <h3 style={{ marginTop: 0 }}>Live Connect</h3>
            <input type="text" placeholder="192.168.1.100" value={espIp} onChange={(e) => setEspIp(e.target.value)} style={{ width: '100%', padding: '5px', marginBottom: '10px' }} />
            <button onClick={connectToEsp} style={{ width: '100%', padding: '10px', cursor: 'pointer', backgroundColor: isConnected ? '#ef4444' : '#3b82f6', color: 'white', border: 'none', borderRadius: '4px', fontWeight: 'bold' }}>{isConnected ? 'Disconnect' : 'Connect'}</button>
            {!isConnected && <button onClick={scanNetwork} disabled={isScanning} style={{ width: '100%', marginTop: '10px', padding: '10px', cursor: 'pointer', backgroundColor: '#6366f1', color: 'white', border: 'none', borderRadius: '4px' }}>{isScanning ? 'Scanning...' : 'Scan Network'}</button>}
          </>
        )}
      </div>

      <div className="canvas-container">
        <div className="tabs-bar">
          <select
            className="tabs-select"
            value={activeTabId}
            onChange={(e) => setActiveTab(e.target.value)}
          >
            {tabs.map((tab) => (
              <option key={tab.id} value={tab.id}>
                {tab.name}
              </option>
            ))}
          </select>
          {mode === 'edit' && (
            <>
              <button className="tab-add-button" onClick={addTab}>
                +
              </button>
              <button
                className="tab-rename-button"
                onClick={() => {
                  const current = tabs.find((t) => t.id === activeTabId);
                  if (!current) return;
                  const nextName = window.prompt('Tab name', current.name);
                  if (nextName && nextName.trim()) {
                    renameTab(current.id, nextName.trim());
                  }
                }}
              >
                ✎
              </button>
            </>
          )}
        </div>
        <button
          className="mobile-toggle mobile-toggle-left"
          onClick={() => setShowLeftPanel(prev => !prev)}
        >
          ☰
        </button>
        {mode === 'edit' && (
          <button
            className="mobile-toggle mobile-toggle-right"
            onClick={() => setShowRightPanel(prev => !prev)}
          >
            ⚙
          </button>
        )}
        <div style={{ width: canvasConfig.width, flexShrink: 0 }}>
          <div
            className="canvas-inner"
            style={{
              width: canvasConfig.width,
              height: canvasConfig.height,
              minWidth: canvasConfig.width,
              minHeight: canvasConfig.height,
              backgroundColor: canvasConfig.color,
              border: '1px solid #94a3b8',
              boxSizing: 'border-box',
            }}
          >
          {mode === 'live' && widgets.filter((w: any) => w.type === 'input' && ((w as any).tabId || 'tab_1') === activeTabId).map((w: any) => (
            <HtmlInput key={`html-${w.id}`} widget={w} onAction={sendToEsp} isConnected={isConnected} onTextChange={(id, text) => updateWidget(id, { text })} />
          ))}
          <Stage width={canvasConfig.width} height={canvasConfig.height} onMouseDown={(e: any) => { if (e.target === e.target.getStage()) selectWidget(null); }}>
            <Layer>
              {/* Grid Lines - показываем только в режиме Edit */}
              {mode === 'edit' && Array.from({ length: Math.floor(canvasConfig.width / GRID_SIZE) + 1 }).map((_, i) => (
                <Line 
                  key={`v-${i}`} 
                  points={[i * GRID_SIZE, 0, i * GRID_SIZE, canvasConfig.height]} 
                  stroke={i % 5 === 0 ? "#ddd" : "#f0f0f0"} 
                  strokeWidth={1} 
                />
              ))}
              {mode === 'edit' && Array.from({ length: Math.floor(canvasConfig.height / GRID_SIZE) + 1 }).map((_, i) => (
                <Line 
                  key={`h-${i}`} 
                  points={[0, i * GRID_SIZE, canvasConfig.width, i * GRID_SIZE]} 
                  stroke={i % 5 === 0 ? "#ddd" : "#f0f0f0"} 
                  strokeWidth={1} 
                />
              ))}
              {widgets.filter((w: any) => ((w as any).tabId || 'tab_1') === activeTabId).map((w: any) => (
                <WidgetComponent
                  key={w.id}
                  shapeProps={w}
                  isSelected={w.id === selectedId}
                  mode={mode}
                  onSelect={() => selectWidget(w.id)}
                  onChange={(attrs: any) => updateWidget(w.id, attrs)}
                  onAction={sendToEsp}
                  isConnected={isConnected}
                />
              ))}
            </Layer>
          </Stage>
          </div>
          <div
            className="global-status-bar"
            style={{
              width: canvasConfig.width,
              boxSizing: 'border-box',
            }}
          >
            <span className="global-status-text">
              {globalMessage || ''}
            </span>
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
      </div>

      {mode === 'edit' && (
        <div className={`sidebar sidebar-right ${showRightPanel ? 'mobile-open' : 'mobile-closed'}`}>
          <button
            className="mobile-sidebar-close"
            onClick={() => setShowRightPanel(false)}
          >
            ×
          </button>
          <h3>Properties</h3>
          {selectedId ? (
            <div>
              {(() => {
                const selectedWidget = widgets.find(w => w.id === selectedId);
                if (!selectedWidget || selectedWidget.type === 'rect') return null;
                const isBoolLocked = selectedWidget.type === 'button' || selectedWidget.type === 'switch' || selectedWidget.type === 'led';
                const isBidiWidget = selectedWidget.type === 'switch' || selectedWidget.type === 'slider' || selectedWidget.type === 'input';
                return (
                  <>
                    {isBidiWidget && (
                      <div style={{ marginBottom: '12px', padding: '8px', background: '#f0f9ff', borderRadius: '6px', border: '1px solid #bae6fd' }}>
                        <div style={{ fontSize: '11px', color: '#0369a1', marginBottom: '6px', fontWeight: 600 }}>Две переменные в коде МК</div>
                        <div style={{ fontSize: '12px', color: '#0c4a6e' }}>
                          <code style={{ background: '#e0f2fe', padding: '2px 4px' }}>{selectedWidget.varName || selectedWidget.id}_out</code> // out<br />
                          <code style={{ background: '#e0f2fe', padding: '2px 4px' }}>{selectedWidget.varName || selectedWidget.id}_in</code> // in
                        </div>
                      </div>
                    )}
                    {selectedWidget.type === 'button' && (
                      <>
                        <label style={{ fontSize: '12px' }}>Текст на кнопке:</label>
                        <input
                          type="text"
                          value={selectedWidget.text ?? ''}
                          onChange={(e) => updateWidget(selectedId, { text: e.target.value })}
                          style={{ width: '100%', marginBottom: '10px' }}
                        />
                      </>
                    )}
                    <>
                      <label style={{ fontSize: '12px' }}>Подпись над виджетом:</label>
                      <input
                        type="text"
                        value={selectedWidget.caption ?? ''}
                        onChange={(e) => updateWidget(selectedId, { caption: e.target.value })}
                        style={{ width: '100%', marginBottom: '10px' }}
                        placeholder="Текст над виджетом"
                      />
                    </>
                    <label style={{ fontSize: '12px' }}>Variable Name:</label>
                    <input
                      type="text"
                      value={selectedWidget.varName || ''}
                      onChange={(e) => updateWidget(selectedId, { varName: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') })}
                      style={{ width: '100%', marginBottom: '10px' }}
                    />
                    {!isBoolLocked && (
                      <>
                        <label style={{ fontSize: '12px' }}>Type:</label>
                        <select
                          value={selectedWidget.varType || 'int'}
                          onChange={(e) => updateWidget(selectedId, { varType: e.target.value as any })}
                          style={{ width: '100%', marginBottom: '10px' }}
                        >
                          <option value="int">int</option>
                          <option value="float">float</option>
                          <option value="bool">bool</option>
                          <option value="String">String</option>
                        </select>
                      </>
                    )}
                  </>
                );
              })()}
              <label style={{ fontSize: '12px' }}>Color:</label>
              <input type="color" value={widgets.find(w => w.id === selectedId)?.color || '#000000'} onChange={(e) => updateWidget(selectedId, { color: e.target.value })} style={{ width: '100%', marginBottom: '10px' }} />
              
              <div style={{ display: 'flex', gap: '5px', marginBottom: '10px' }}>
                <button onClick={() => bringToFront(selectedId)} style={{ flex: 1, padding: '5px', fontSize: '12px', cursor: 'pointer' }}>To Front</button>
                <button onClick={() => sendToBack(selectedId)} style={{ flex: 1, padding: '5px', fontSize: '12px', cursor: 'pointer' }}>To Back</button>
              </div>

              <button onClick={() => removeWidget(selectedId)} style={{ width: '100%', padding: '10px', backgroundColor: '#ef4444', color: 'white', border: 'none', borderRadius: '4px' }}>Delete</button>
            </div>
          ) : <p>Select a widget</p>}
        </div>
      )}

      {showCode && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div style={{ backgroundColor: 'white', width: '80%', height: '80%', borderRadius: '8px', display: 'flex', flexDirection: 'column', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
              <h3>Code Preview</h3>
              <button onClick={() => setShowCode(false)}>Close</button>
            </div>
            <textarea readOnly value={generateArduinoCode(widgets, canvasConfig)} style={{ flex: 1, fontFamily: 'monospace' }} />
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
                  const code = generateArduinoCode(widgets, canvasConfig);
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
      {copyToastVisible && (
        <div className="toast toast-success">
          Code copied to clipboard
        </div>
      )}
    </div>
  );
}

export default App;
