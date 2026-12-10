import { Panel, TagVar, tagVars } from './crab';
import { WEBUI_HTML } from './webuiHtml';

const escapeCppString = (value: string): string =>
  (value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');

const escapeJsonNonAscii = (json: string): string =>
  json.replace(/[\u007f-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));

/**
 * Прошивка отдаёт внешнему приложению (CrabDashbord):
 *   /config  - JSON панели (теги и виджеты),
 *   /state   - значения тегов: ключ = имя переменной (ident), для записываемых тегов значение берётся из <ident>_in,
 *   /set     - запись: var=<ident>&value=..., пишет в <ident>_out,
 *   /ping    - ESP32-WEBUI.
 */
export const generateArduinoCode = (panel: Panel | null | undefined): string => {
  const vars: TagVar[] = tagVars(panel);
  const rawConfigJson = escapeJsonNonAscii(JSON.stringify(panel ?? { version: 1, tags: [], widgets: [] }));
  const configJson = rawConfigJson.includes(')rawliteral')
    ? rawConfigJson.replace(/\)rawliteral/g, '\\u0029rawliteral')
    : rawConfigJson;
  const tagMap: Record<string, string> = {};
  vars.forEach((v) => {
    tagMap[v.ident] = v.tag.name;
  });
  const tagMapJson = escapeJsonNonAscii(JSON.stringify(tagMap));

  const soundVar =
    (panel?.soundTag ? vars.find((v) => v.tag.name === panel.soundTag) : undefined) ??
    vars.find((v) => v.ident === 'sound_enabled');
  const notifyVar =
    (panel?.notifyTag ? vars.find((v) => v.tag.name === panel.notifyTag) : undefined) ??
    vars.find((v) => v.ident === 'ui_message');

  const globalVars = vars
    .map((v) =>
      v.writable
        ? `${v.ctype} ${v.ident}_out; // out\n${v.ctype} ${v.ident}_in; // in`
        : `${v.ctype} ${v.ident}; // in`,
    )
    .join('\n');

  const assignFor = (v: TagVar): string => {
    const target = v.writable ? `${v.ident}_out` : v.ident;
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
    const src = v.writable ? `${v.ident}_in` : v.ident;
    if (v.ctype === 'bool') {
      addState(v.ident, `server->print(${src} ? "true" : "false");`);
    } else if (v.ctype === 'int') {
      addState(v.ident, `server->print(${src});`);
    } else if (v.ctype === 'float') {
      addState(v.ident, `if (isnan(${src}) || isinf(${src})) server->print("null"); else server->print(${src});`);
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

  const loopSound = soundVar && soundVar.writable ? '  sound_enabled_in = sound_enabled_out;\n' : '';

  return `/* @once */
#include "flprogWebServer.h"

int port=80; //par
FLProgWebServer WebServer(&FLPROG_WIFI_INTERFACE1, port);

void handleRoot(FLProgWebServer *server);
void handleConfig(FLProgWebServer *server);
void handleSetVar(FLProgWebServer *server);
void printJsonStr(FLProgWebServer *server, String s);
void handleState(FLProgWebServer *server);
void handlePing(FLProgWebServer *server);
void handle404(FLProgWebServer *server);

const char config_json[] PROGMEM =
R"rawliteral(
${configJson}
)rawliteral";

const char index_html[] PROGMEM =
R"rawliteral(
${WEBUI_HTML}
)rawliteral";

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
}

void loop() {
  WebServer.pool();

${loopSound}
}

void handleRoot(FLProgWebServer *server) {
  server->print(
    "HTTP/1.1 200 OK\\r\\n"
    "Content-Type: text/html; charset=utf-8\\r\\n"
    "Connection: close\\r\\n"
    "\\r\\n"
  );
  const size_t len = sizeof(index_html) - 1;
  uint8_t buf[512];
  for (size_t i = 0; i < len; i += sizeof(buf)) {
    size_t chunk = len - i;
    if (chunk > sizeof(buf)) chunk = sizeof(buf);
    memcpy_P(buf, index_html + i, chunk);
    server->write(buf, chunk);
    delay(2);
  }
  server->print("<script>window.__TAG_MAP__=");
  server->print("${escapeCppString(tagMapJson)}");
  server->print(";</script>");
  delay(10);
}

void handleConfig(FLProgWebServer *server) {
  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json; charset=utf-8\\r\\n");
  server->print("Connection: close\\r\\n\\r\\n");
  const size_t len = sizeof(config_json) - 1;
  uint8_t buf[512];
  for (size_t i = 0; i < len; i += sizeof(buf)) {
    size_t chunk = len - i;
    if (chunk > sizeof(buf)) chunk = sizeof(buf);
    memcpy_P(buf, config_json + i, chunk);
    server->write(buf, chunk);
    delay(2);
  }
}

void handleSetVar(FLProgWebServer *server) {
  String varName = server->argumentValueAtKey("var");
  String varVal  = server->argumentValueAtKey("value");

  if (varName.length() == 0) {
    server->send403Page("Missing 'var' parameter");
    return;
  }

  if (false) {
  }
${setHandlers}

  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json\\r\\n");
  server->print("Connection: close\\r\\n\\r\\n");
  server->print("{\\"ok\\":true}");
}

void printJsonStr(FLProgWebServer *server, String s) {
  server->print("\\"");
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\\\') { server->print('\\\\'); server->print(c); }
    else if (c == '\\n') { server->print("\\\\n"); }
    else if (c == '\\r') { server->print("\\\\r"); }
    else if (c == '\\t') { server->print("\\\\t"); }
    else if ((unsigned char)c >= 0x20) { server->print(c); }
  }
  server->print("\\"");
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
`;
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
