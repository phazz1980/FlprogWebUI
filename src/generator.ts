import { Panel, TagVar, tagVars } from './crab';

const escapeCppString = (value: string): string =>
  (value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');

/**
 * Прошивка отдаёт внешнему приложению (CrabDashbord):
 *   /config  - JSON панели (теги и виджеты),
 *   /state   - значения тегов: ключ = имя переменной (ident), для записываемых тегов значение берётся из <ident>_in,
 *   /set     - запись: var=<ident>&value=..., пишет в <ident>_out,
 *   /ping    - ESP32-WEBUI.
 */
export const generateArduinoCode = (panel: Panel | null | undefined): string => {
  const vars: TagVar[] = tagVars(panel);
  const configJson = JSON.stringify(panel ?? { version: 1, tags: [], widgets: [] });

  const soundVar = vars.find((v) => v.ident === 'sound_enabled');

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
    if (v.ctype === 'bool') return `${target} = (varVal == "1" || varVal == "true");`;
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
    } else if (v.ctype === 'int' || v.ctype === 'float') {
      addState(v.ident, `server->print(${src});`);
    } else {
      addState(v.ident, `server->print("\\""); server->print(${src}); server->print("\\"");`);
    }
  });
  if (!soundVar) {
    addState('sound_enabled', `server->print(sound_enabled ? "true" : "false");`);
  }
  addState('ui_message', `server->print("\\""); server->print(ui_message); server->print("\\"");`);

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

const char config_json[] =
R"rawliteral(
${configJson}
)rawliteral";

${globalVars}
${soundVar ? '' : 'bool sound_enabled; // in\n'}
String ui_message; // in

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
    "Content-Type: text/html\\r\\n"
    "Connection: close\\r\\n"
    "\\r\\n"
    "<!DOCTYPE HTML><html><head><meta charset=\\"utf-8\\">"
    "<title>ESP32 Web UI</title></head><body>"
    "<h1>ESP32 Web UI (Flprog_Ethernet)</h1>"
    "<p>Use external Web app to work with this device.</p>"
    "</body></html>"
  );
}

void handleConfig(FLProgWebServer *server) {
  server->print("HTTP/1.1 200 OK\\r\\n");
  server->print("Access-Control-Allow-Origin: *\\r\\n");
  server->print("Content-Type: application/json\\r\\n");
  server->print("Connection: close\\r\\n\\r\\n");
  server->print(config_json);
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
