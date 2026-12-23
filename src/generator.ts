import { Panel, TagVar, tagVars } from './crab';
import { WEBUI_HTML_GZ, WEBUI_HTML_GZ_LEN } from './webuiHtml';
import { UsbMode, usbCode, usbSignature } from './usbGenerator';

const escapeCppString = (value: string): string =>
  (value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');

const escapeJsonNonAscii = (json: string): string =>
  json.replace(/[\u007f-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));

export interface MqttConfig {
  enabled: boolean;
  host: string;
  port: number;
  username?: string;
  password?: string;
  prefix?: string;
  deviceId?: string;
}

export interface GenerateOptions {
  mqtt?: MqttConfig;
  usb?: UsbMode;
  usbManualPanel?: boolean;
}

const DEFAULT_MQTT: MqttConfig = {
  enabled: false,
  host: '',
  port: 1883,
  username: '',
  password: '',
  prefix: 'flprog/webui',
  deviceId: 'esp_webui_1',
};

const normalizeMqtt = (mqtt?: MqttConfig): MqttConfig => {
  if (!mqtt?.enabled) return DEFAULT_MQTT;
  const port = Number.isFinite(mqtt.port) && mqtt.port > 0 && mqtt.port <= 65535 ? Math.round(mqtt.port) : 1883;
  const prefix = (mqtt.prefix || 'flprog/webui').trim().replace(/^\/+|\/+$/g, '') || 'flprog/webui';
  const deviceId = (mqtt.deviceId || 'esp_webui_1').trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'esp_webui_1';
  return {
    enabled: true,
    host: (mqtt.host || '').trim(),
    port,
    username: (mqtt.username || '').trim(),
    password: mqtt.password || '',
    prefix,
    deviceId,
  };
};

/**
 * Прошивка отдаёт внешнему приложению (CrabDashbord):
 *   /config  - JSON панели (теги и виджеты),
 *   /state   - значения тегов: ключ = имя переменной (ident), для записываемых тегов значение берётся из <ident>_in,
 *   /set     - запись: var=<ident>&value=..., пишет в <ident>_out,
 *   /ping    - ESP32-WEBUI.
 */
export const generateArduinoCode = (panel: Panel | null | undefined, options?: GenerateOptions): string => {
  const mqtt = normalizeMqtt(options?.mqtt);
  const usb = options?.usb ?? 'off';
  const usbEnabled = usb !== 'off';
  const mqttEnabled = usb !== 'only' && mqtt.enabled && mqtt.host.length > 0;
  const vars: TagVar[] = tagVars(panel);
  const tagMap: Record<string, string> = {};
  vars.forEach((v) => {
    tagMap[v.ident] = v.tag.name;
  });
  const basePanel = panel ?? { version: 1, tags: [], widgets: [] };
  const signature = usbSignature(vars);
  const rawConfigJson = escapeJsonNonAscii(JSON.stringify({ ...basePanel, __tagMap: tagMap, ...(usbEnabled ? { __usbSignature: signature } : {}) }));
  const configJson = rawConfigJson.includes(')rawliteral')
    ? rawConfigJson.replace(/\)rawliteral/g, '\\u0029rawliteral')
    : rawConfigJson;

  const soundVar =
    (panel?.soundTag ? vars.find((v) => v.tag.name === panel.soundTag) : undefined) ??
    vars.find((v) => v.ident === 'sound_enabled');
  const notifyVar =
    (panel?.notifyTag ? vars.find((v) => v.tag.name === panel.notifyTag) : undefined) ??
    vars.find((v) => v.ident === 'ui_message');

  const globalVars = vars
    .map((v) =>
      v.outputOnly
        ? `${v.ctype} ${v.ident}; // out`
        : v.writable
          ? `${v.ctype} ${v.ident}_out; // out\n${v.ctype} ${v.ident}_in; // in`
          : `${v.ctype} ${v.ident}; // in`,
    )
    .join('\n');

  const assignFor = (v: TagVar): string => {
    const target = v.writable && !v.outputOnly ? `${v.ident}_out` : v.ident;
    if (v.ctype === 'int') return `${target} = varVal.toInt();`;
    if (v.ctype === 'float') return `${target} = varVal.toFloat();`;
    if (v.ctype === 'bool') return `${target} = (varVal == "1" || varVal.equalsIgnoreCase("true"));`;
    return `${target} = varVal;`;
  };

  // Записывать по /set можно только записываемые теги
  const setHandlers = vars
    .filter((v) => v.writable)
    .map(
      (v) => `  else if (varName == "${escapeCppString(v.ident)}") {
    ${assignFor(v)}
  }`,
    )
    .join('\n');

  const stateStatements: string[] = [];
  const addState = (key: string, body: string) => stateStatements.push(`${key}\u0000${body}`);
  vars.forEach((v) => {
    const src = v.writable && !v.outputOnly ? `${v.ident}_in` : v.ident;
    if (v.ctype === 'bool') {
      addState(v.ident, `server->print(${src} ? "true" : "false");`);
    } else if (v.ctype === 'int') {
      addState(v.ident, `server->print(${src});`);
    } else if (v.ctype === 'float') {
      addState(v.ident, `if (isnan(${src}) || isinf(${src})) server->print("null"); else server->print(String(${src}).c_str());`);
    } else {
      addState(v.ident, `printJsonStr(server, ${src});`);
    }
  });
  if (!soundVar) {
    addState('sound_enabled', `server->print(sound_enabled ? "true" : "false");`);
  }
  if (!notifyVar) {
    addState('ui_message', `printJsonStr(server, ui_message);`);
  }

  const stateEntries = stateStatements
    .map((s, i) => {
      const [key, body] = s.split('\u0000');
      const open = i === 0 ? '{' : ',';
      return `  server->print("${open}\\"${escapeCppString(key)}\\":"); ${body}`;
    })
    .join('\n');

  const loopSound = soundVar && soundVar.writable && !soundVar.outputOnly ? '  sound_enabled_in = sound_enabled_out;\n' : '';
  const mqttBaseTopic = `${mqtt.prefix}/${mqtt.deviceId}`;

  const mqttStateEntries = stateStatements
    .map((s, i) => {
      const [key, body] = s.split('\u0000');
      const open = i === 0 ? '{' : ',';
      let appendExpr = '';
      if (body.includes('printJsonStr(server,')) {
        const srcExpr = body.replace(/^printJsonStr\(server,\s*/, '').replace(/\);$/, '');
        appendExpr = `_appendJsonStr(_st, ${srcExpr});`;
      } else if (body.includes('isnan(')) {
        const srcExpr = body.split('isnan(')[1].split(')')[0];
        appendExpr = `if (isnan(${srcExpr}) || isinf(${srcExpr})) _st += "null"; else _st += String(${srcExpr});`;
      } else if (body.includes('? "true" : "false"')) {
        const srcExpr = body.replace(/^server->print\(/, '').replace(/\s*\?\s*"true"\s*:\s*"false"\);$/, '');
        appendExpr = `_st += (${srcExpr} ? "true" : "false");`;
      } else {
        const srcExpr = body.replace(/^server->print\(/, '').replace(/\);$/, '');
        appendExpr = `_st += String(${srcExpr});`;
      }
      return `  _st += "${open}\\"${escapeCppString(key)}\\":"; ${appendExpr}`;
    })
    .join('\n');

  const mqttInclude = mqttEnabled ? '#include <PubSubClient.h>\n' : '';
  const mqttDecls = mqttEnabled
    ? `
WiFiClient _mqttWifi;
PubSubClient _mqttClient(_mqttWifi);
unsigned long _mqttLastReconnect = 0;
unsigned long _mqttLastState = 0;
bool _mqttClientActive = false;
unsigned long _mqttActiveSince = 0;
String _mqttLastStateJson = "";
const char* _MQTT_HOST = "${escapeCppString(mqtt.host)}";
const uint16_t _MQTT_PORT = ${mqtt.port};
const char* _MQTT_USER = "${escapeCppString(mqtt.username || '')}";
const char* _MQTT_PASS = "${escapeCppString(mqtt.password || '')}";
const char* _MQTT_ID = "${escapeCppString(mqtt.deviceId || 'esp_webui_1')}";
const char* _MQTT_BASE = "${escapeCppString(mqttBaseTopic)}";
void _applyTagValue(String varName, String varVal);
void _appendJsonStr(String &out, const String &s);
void _mqttPublishConfig();
void _mqttPublishState(bool force);
String _mqttExtractJsonField(const String &json, const String &key);
void _mqttCallback(char* topic, byte* payload, unsigned int length);
void _mqttLoop();
`
    : '';
  const mqttSetup = mqttEnabled
    ? `  _mqttClient.setServer(_MQTT_HOST, _MQTT_PORT);
  _mqttClient.setBufferSize(512);
  _mqttClient.setCallback(_mqttCallback);
`
    : '';
  const mqttLoopCall = mqttEnabled ? '  _mqttLoop();\n' : '';
  const mqttHelpers = mqttEnabled
    ? `
void _applyTagValue(String varName, String varVal) {
  if (false) {
  }
${setHandlers}
}

void _appendJsonStr(String &out, const String &s) {
  out += '"';
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\\\') { out += '\\\\'; out += c; }
    else if (c == '\\n') { out += "\\\\n"; }
    else if (c == '\\r') { out += "\\\\r"; }
    else if (c == '\\t') { out += "\\\\t"; }
    else if ((unsigned char)c >= 0x20) { out += c; }
  }
  out += '"';
}

void _mqttPublishConfig() {
  String topic = String(_MQTT_BASE) + "/config";
  const size_t len = sizeof(config_json) - 1;
  if (!_mqttClient.beginPublish(topic.c_str(), len, true)) return;
  uint8_t buf[256];
  for (size_t i = 0; i < len; i += sizeof(buf)) {
    size_t chunk = len - i;
    if (chunk > sizeof(buf)) chunk = sizeof(buf);
    memcpy_P(buf, config_json + i, chunk);
    _mqttClient.write(buf, chunk);
    delay(1);
  }
  _mqttClient.endPublish();
}

void _mqttPublishState(bool force) {
  if (!_mqttClient.connected()) return;
  String _st;
  _st.reserve(256);
${mqttStateEntries}
  _st += "}";
  if (!force && _st == _mqttLastStateJson) return;
  _mqttLastStateJson = _st;
  String topic = String(_MQTT_BASE) + "/state";
  if (_mqttClient.beginPublish(topic.c_str(), _st.length(), false)) {
    _mqttClient.write((const uint8_t*)_st.c_str(), _st.length());
    _mqttClient.endPublish();
  }
}

String _mqttExtractJsonField(const String &json, const String &key) {
  String pat = "\\"" + key + "\\"";
  int k = json.indexOf(pat);
  if (k < 0) return "";
  int colon = json.indexOf(':', k + pat.length());
  if (colon < 0) return "";
  int p = colon + 1;
  while (p < (int)json.length() && (json[p] == ' ' || json[p] == '\\t')) p++;
  if (p >= (int)json.length()) return "";
  if (json[p] == '"') {
    p++;
    String res;
    while (p < (int)json.length()) {
      char c = json[p++];
      if (c == '\\\\' && p < (int)json.length()) { res += json[p++]; continue; }
      if (c == '"') break;
      res += c;
    }
    return res;
  }
  int end = p;
  while (end < (int)json.length() && json[end] != ',' && json[end] != '}' && json[end] != ' ') end++;
  return json.substring(p, end);
}

void _mqttCallback(char* topic, byte* payload, unsigned int length) {
  String msg;
  msg.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];
  msg.trim();
  if (String(topic).endsWith("/sync")) {
    if (msg == "off") {
      _mqttClientActive = false;
    } else if (msg == "keep") {
      _mqttClientActive = true;
      _mqttActiveSince = millis();
    } else {
      _mqttClientActive = true;
      _mqttActiveSince = millis();
      _mqttPublishConfig();
      _mqttPublishState(true);
    }
    return;
  }
  String varName;
  String varVal;
  if (msg.startsWith("{")) {
    varName = _mqttExtractJsonField(msg, "var");
    varVal = _mqttExtractJsonField(msg, "value");
  } else {
    int eq = msg.indexOf('=');
    if (eq > 0) {
      varName = msg.substring(0, eq);
      varVal = msg.substring(eq + 1);
    }
  }
  if (varName.length() > 0) {
    _applyTagValue(varName, varVal);
    _mqttClientActive = true;
    _mqttActiveSince = millis();
    _mqttPublishState(true);
  }
}

void _mqttLoop() {
  if (!_mqttClient.connected()) {
    unsigned long now = millis();
    if (now - _mqttLastReconnect >= 5000) {
      _mqttLastReconnect = now;
      String statusTopic = String(_MQTT_BASE) + "/status";
      bool ok = (_MQTT_USER[0] != '\\0')
        ? _mqttClient.connect(_MQTT_ID, _MQTT_USER, _MQTT_PASS, statusTopic.c_str(), 0, true, "offline")
        : _mqttClient.connect(_MQTT_ID, statusTopic.c_str(), 0, true, "offline");
      if (ok) {
        _mqttClient.publish(statusTopic.c_str(), "online", true);
        _mqttClient.subscribe((String(_MQTT_BASE) + "/set").c_str());
        _mqttClient.subscribe((String(_MQTT_BASE) + "/sync").c_str());
      }
    }
    return;
  }
  _mqttClient.loop();
  if (_mqttClientActive) {
    unsigned long now = millis();
    if (now - _mqttActiveSince >= 15000) {
      _mqttClientActive = false;
    } else if (now - _mqttLastState >= 500) {
      _mqttLastState = now;
      _mqttPublishState(false);
    }
  }
}
`
    : '';

  const manual = usb === 'only' && options?.usbManualPanel === true;
  const usbHelpers = usbEnabled ? usbCode(vars, stateEntries, signature, !manual) : '';
  if (usb === 'only') return `/* @once */
#include <Arduino.h>
#include <errno.h>
#include <limits.h>
${manual ? '' : `const char config_json[] PROGMEM = R"rawliteral(\n${configJson}\n)rawliteral";`}
${globalVars}
${soundVar ? '' : 'bool sound_enabled; // in\n'}${notifyVar ? '' : 'String ui_message; // in\n'}
void _usbLoop();
void setup() {
  Serial.begin(115200);
}
void loop() {
${loopSound}  _usbLoop();
}
${usbHelpers}`;
  return `/* @once */
#include "flprogWebServer.h"
${mqttInclude}${usbEnabled ? '#include <errno.h>\n#include <limits.h>\n' : ''}
int port=80; //par
FLProgWebServer WebServer(&FLPROG_WIFI_INTERFACE1, port);

void handleRoot(FLProgWebServer *server);
void handleConfig(FLProgWebServer *server);
void handleSetVar(FLProgWebServer *server);
void printJsonStr(FLProgWebServer *server, String s);
void handleState(FLProgWebServer *server);
void handlePing(FLProgWebServer *server);
void handle404(FLProgWebServer *server);
${mqttDecls}
${usbEnabled ? 'void _usbLoop();' : ''}

const char config_json[] PROGMEM =
R"rawliteral(
${configJson}
)rawliteral";

const char index_html_gz[] PROGMEM = "${WEBUI_HTML_GZ}";

${globalVars}
${soundVar ? '' : 'bool sound_enabled; // in\n'}${notifyVar ? '' : 'String ui_message; // in\n'}

void setup() {
  Serial.begin(115200);

  WebServer.addHandler("", handleRoot);
  WebServer.addHandler("/", handleRoot);
  WebServer.addHandler("/config", handleConfig);
  WebServer.addHandler("/set", handleSetVar);
  WebServer.addHandler("/state", handleState);
  WebServer.addHandler("/ping", handlePing);
  WebServer.add404Page(handle404);
${mqttSetup}}

void loop() {
  WebServer.pool();
  for (uint8_t _wsLoop = 0; _wsLoop < 48 && WebServer.getStatus() != FLPROG_READY_STATUS; _wsLoop++) {
    WebServer.pool();
  }

${loopSound}${mqttLoopCall}${usbEnabled ? '  _usbLoop();\n' : ''}}

void handleRoot(FLProgWebServer *server) {
  const size_t len = ${WEBUI_HTML_GZ_LEN};
  server->print(
    "HTTP/1.1 200 OK\\r\\n"
    "Content-Type: text/html; charset=utf-8\\r\\n"
    "Content-Encoding: gzip\\r\\n"
    "Content-Length: "
  );
  server->print(len);
  server->print("\\r\\nConnection: close\\r\\n\\r\\n");
  uint8_t buf[1024];
  for (size_t i = 0; i < len; i += sizeof(buf)) {
    size_t chunk = len - i;
    if (chunk > sizeof(buf)) chunk = sizeof(buf);
    memcpy_P(buf, index_html_gz + i, chunk);
    server->write(buf, chunk);
    delay(1);
  }
  delay(10);
}

void handleConfig(FLProgWebServer *server) {
  const size_t len = sizeof(config_json) - 1;
  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json; charset=utf-8\\r\\n");
  server->print("Content-Length: ");
  server->print(len);
  server->print("\\r\\nConnection: close\\r\\n\\r\\n");
  uint8_t buf[1024];
  for (size_t i = 0; i < len; i += sizeof(buf)) {
    size_t chunk = len - i;
    if (chunk > sizeof(buf)) chunk = sizeof(buf);
    memcpy_P(buf, config_json + i, chunk);
    server->write(buf, chunk);
    delay(1);
  }
  delay(10);
}

void handleSetVar(FLProgWebServer *server) {
  String varName = server->argumentValueAtKey("var");
  String varVal  = server->argumentValueAtKey("value");

  if (varName.length() == 0) {
    server->send403Page("Missing 'var' parameter");
    return;
  }

${mqttEnabled ? '  _applyTagValue(varName, varVal);' : `  if (false) {\n  }\n${setHandlers}`}

  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json\\r\\n");
  server->print("Connection: close\\r\\n\\r\\n");
  server->print("{\\"ok\\":true}");
}

void printJsonStr(FLProgWebServer *server, String s) {
  String out;
  out.reserve(s.length() + 4);
  out += '"';
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\\\') { out += '\\\\'; out += c; }
    else if (c == '\\n') { out += "\\\\n"; }
    else if (c == '\\r') { out += "\\\\r"; }
    else if (c == '\\t') { out += "\\\\t"; }
    else if ((unsigned char)c >= 0x20) { out += c; }
  }
  out += '"';
  server->print(out);
}

void handleState(FLProgWebServer *server) {
  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json\\r\\n");
  server->print("Connection: close\\r\\n\\r\\n");
${stateEntries}
  server->print("}");
}

void handlePing(FLProgWebServer *server) {
  server->print(
    "HTTP/1.1 200 OK\\r\\n"
    "Access-Control-Allow-Origin: *\\r\\n"
    "Content-Type: text/plain\\r\\n"
    "Connection: close\\r\\n"
    "\\r\\n"
    "ESP32-WEBUI"
  );
}

void handle404(FLProgWebServer *server) {
  server->print(
    "HTTP/1.1 404 Not Found\\r\\n"
    "Content-Type: text/html\\r\\n"
    "Connection: close\\r\\n"
    "\\r\\n"
    "<!DOCTYPE HTML><html><body>"
    "<h1>404 Not Found</h1>"
    "<a href='/'>Home</a>"
    "</body></html>"
  );
}
${mqttHelpers}${usbHelpers}`;
};

export function generateClientPanel(panel: Panel | null | undefined): string {
  const vars = tagVars(panel);
  return JSON.stringify({ ...(panel ?? {version:1,tags:[],widgets:[]}), __tagMap: Object.fromEntries(vars.map(v => [v.ident,v.tag.name])), __usbSignature: usbSignature(vars) }, null, 2);
}

const findWidgetLabel = (panel: Panel | null | undefined, tagName: string): string => {
  const widgets = Array.isArray(panel?.widgets) ? panel!.widgets : [];
  const labels: string[] = [];
  for (const w of widgets) {
    const bind = (w && w.bind) || {};
    if (!Object.values(bind).includes(tagName)) continue;
    const raw = w?.props?.label ?? w?.props?.text;
    const txt = typeof raw === 'string' ? raw.trim() : '';
    if (txt && !labels.includes(txt)) labels.push(txt);
  }
  return labels.join(', ');
};

/** Формирует описание блока .ubi со списком тегов, их типом, пинами и подписью виджета. */
export const generateUbiDescription = (panel: Panel | null | undefined, options?: GenerateOptions): string => {
  const vars = tagVars(panel);
  const title = panel?.title ? `Панель: ${panel.title}` : 'Панель: WebUI';
  const mqtt = normalizeMqtt(options?.mqtt);
  const mqttLine =
    options?.usb !== 'only' && mqtt.enabled && mqtt.host.length > 0
      ? `\nMQTT: ${mqtt.host}:${mqtt.port} (${mqtt.prefix}/${mqtt.deviceId})`
      : '';
  const usbLine = options?.usb && options.usb !== 'off' ? '\nUSB: 115200 бод' : '';
  if (!vars.length) return `${title}${mqttLine}${usbLine}\nТеги: нет`;
  const lines = vars.map((v) => {
    const label = findWidgetLabel(panel, v.tag.name);
    return `- ${v.tag.name} (${v.ctype})${label ? ` -> ${label}` : ''}`;
  });
  return `${title}${mqttLine}${usbLine}\nТеги:\n${lines.join('\n')}`;
};

/** Кодирует строку в UTF-16LE с BOM (0xFF 0xFE), как ожидает FLProg для файлов .ubi. */
export const encodeUtf16LeWithBom = (text: string): Uint8Array => {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[2 + i * 2] = code & 0xff;
    bytes[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return bytes;
};
