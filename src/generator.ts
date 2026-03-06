import { Widget } from './store';

export const generateArduinoCode = (widgets: Widget[], canvasConfig: any) => {
  // Табы выделяем в отдельный массив, а у виджетов храним индекс таба и код типа
  // Формат config_json: [tabs[], widgets[]]
  // tabs: [tabId1, tabId2, ...]
  // widgets: [id, typeCode, x, y, width, height, color, text, tabIndex(, varNameIfDifferent)?]
  // typeCode:
  //   0 = button, 1 = slider, 2 = input, 3 = led, 4 = label, 5 = rect, 6 = switch
  const usedWidgets = widgets.filter(w => w.varType !== 'none');
  const tabIds = Array.from(
    new Set(
      usedWidgets.map(w => (w.tabId ?? 'tab_1'))
    )
  );

  const compactWidgets = usedWidgets.map(w => {
    const tabId = w.tabId ?? 'tab_1';
    const tabIndex = Math.max(0, tabIds.indexOf(tabId));
    const typeCode =
      w.type === 'button'
        ? 0
        : w.type === 'slider'
        ? 1
        : w.type === 'input'
        ? 2
        : w.type === 'led'
        ? 3
        : w.type === 'label'
        ? 4
        : w.type === 'rect'
        ? 5
        : w.type === 'switch'
        ? 6
        : 0;
    const base: any[] = [
      w.id,
      typeCode,
      Math.round(w.x),
      Math.round(w.y),
      Math.round(w.width),
      Math.round(w.height),
      w.color,
      w.text ?? '',
      tabIndex,
    ];
    if (w.varName && w.varName !== w.id) {
      base.push(w.varName);
    }
    return base;
  });

  const configJson = JSON.stringify([tabIds, compactWidgets]);

  const widgetsWithVars = usedWidgets;

  const globalVars = widgetsWithVars.map(w => {
    const isDuplex = w.type === 'input' || w.type === 'slider' || w.type === 'switch';
    if (isDuplex) {
      // Для двунаправленных виджетов создаём две переменные:
      // *_out - значения, пришедшие с WebUI
      // *_in  - значения, которые вы отправляете обратно в WebUI
      return `${w.varType} ${w.varName}_out; //out\n${w.varType} ${w.varName}_in; //in`;
    }

    if (w.type === 'button') {
      // Кнопка только принимает значение из WebUI
      return `${w.varType} ${w.varName}; //out`;
    }

    if (w.type === 'led' || w.type === 'label') {
      // LED и Label только отправляют значения в WebUI
      return `${w.varType} ${w.varName}; //in`;
    }

    return `${w.varType} ${w.varName};`;
  }).join('\n');

  const extraGlobals = `
bool controller_connected; //out
bool SYSMSG_send; //in
String SYSMSG_text; //in`;

  const handleAssignments = widgetsWithVars.map(w => {
    const targetName = (w.type === 'input' || w.type === 'slider' || w.type === 'switch')
      ? `${w.varName}_out`
      : w.varName;

    const assign =
      w.varType === 'int'
        ? `${targetName} = varVal.toInt();`
        : w.varType === 'float'
        ? `${targetName} = varVal.toFloat();`
        : w.varType === 'bool'
        ? `${targetName} = (varVal == "1");`
        : `${targetName} = varVal;`;

    return `
      if (varName == "${w.varName}") {
        ${assign}
      }`;
  }).join('\n      ');

  const ledExamples = widgets
    .filter(w => w.type === 'led')
    .map(w => {
      return `  static bool last_${w.varName} = false;
  if (${w.varName} != last_${w.varName}) {
    last_${w.varName} = ${w.varName};
    updateLED("${w.varName}", ${w.varName} ? 1 : 0);
  }`;
    });

  const labelExamples = widgets
    .filter(w => w.type === 'label')
    .map(w => {
      const cppType = w.varType;
      return `  static ${cppType} last_${w.varName};
  if (${w.varName} != last_${w.varName}) {
    last_${w.varName} = ${w.varName};
    updateLabel("${w.varName}", ${w.varName});
  }`;
    });

  const duplexExamples = widgets
    .filter(w => w.type === 'input' || w.type === 'slider' || w.type === 'switch')
    .map(w => {
      const cppType = w.varType;
      const outName = `${w.varName}_in`;
      const lastName = `last_${w.varName}_in`;
      const sendExpr =
        w.type === 'slider'
          ? `updateSlider("${w.varName}", ${outName});`
          : w.type === 'switch'
          ? `updateSwitch("${w.varName}", ${outName});`
          : `ws.textAll("${w.varName}:" + String(${outName}));`;

      return `  static ${cppType} ${lastName};
  if (${outName} != ${lastName}) {
    ${lastName} = ${outName};
    ${sendExpr}
  }`;
    });
  const systemMessageExample = `
  static bool last_SYSMSG_send = false;
  if (SYSMSG_send){
    if( !last_SYSMSG_send) {
      last_SYSMSG_send = true;
      ws.textAll("SYSMSG:" + SYSMSG_text);
    }
  }
  else last_SYSMSG_send=false;`;

  const allExamples = [...ledExamples, ...labelExamples, ...duplexExamples, systemMessageExample].join('\n\n');

  const examplesBlock = allExamples
    ? `  if (isConnected) {
${allExamples}
  }`
    : '';

  return `
/*
   Universal ESP32 Web UI (WebSocket Mode)
   This code makes ESP32 a "Self-Describing" device.
   It sends its UI configuration to any connected client.
   NOTE: WiFi connection must be configured separately.
*/
 
#include <ESPAsyncWebServer.h>
#include <AsyncTCP.h>

AsyncWebServer server(80);
AsyncWebSocket ws("/ws");

// UI Configuration in JSON format
const char config_json[] PROGMEM = R"rawliteral(
${configJson}
)rawliteral";

// Global variables for widgets
${globalVars}
${extraGlobals}
uint8_t isConnected = 0;
// Function to update LED state on the UI
void updateLED(String varName, int state) {
  ws.textAll(varName + ":" + String(state));
}

// Function to update Label text on the UI
void updateLabel(String varName, String text) {
  ws.textAll(varName + ":" + text);
}

// Function to update Switch state on the UI
void updateSwitch(String switchId, bool state) {
  ws.textAll(switchId + ":" + String(state ? 1 : 0));
}

// Function to update Slider value on the UI
void updateSlider(String sliderId, int value) {
  ws.textAll(sliderId + ":" + String(value));
}

void handleWebSocketMessage(void *arg, uint8_t *data, size_t len) {  AwsFrameInfo *info = (AwsFrameInfo*)arg;  if (info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT) {    data[len] = 0;
    String message = (char*)data;
    
    if (message == "GET_CONFIG") {
      ws.textAll("CONFIG:" + String(config_json));
      return;
    }

    // Format: "varName:value"
    int colonIndex = message.indexOf(':');
    if (colonIndex != -1) {
      String varName = message.substring(0, colonIndex);
      String varVal = message.substring(colonIndex + 1);
      
      Serial.print("Update "); Serial.print(varName); Serial.print(" to "); Serial.println(varVal);

      ${handleAssignments}
    }  }
}

void onEvent(AsyncWebSocket *server, AsyncWebSocketClient *client, AwsEventType type,
             void *arg, uint8_t *data, size_t len) {
  switch (type) {
    case WS_EVT_CONNECT:
      Serial.printf("WebSocket client #%u connected from %s\\n", client->id(), client->remoteIP().toString().c_str());
      isConnected = 1;
      // Отправляем конфиг с небольшой задержкой, чтобы не перегрузить стек при подключении
      client->text("CONFIG:" + String(config_json));
      break;
    case WS_EVT_DISCONNECT:
      Serial.printf("WebSocket client #%u disconnected\\n", client->id());
      if (ws.count() == 0) isConnected = 0;
      break;    case WS_EVT_DATA:
      handleWebSocketMessage(arg, data, len);
      break;
    case WS_EVT_ERROR:
      break;
  }
}

void setup() {
  Serial.begin(115200);
  
  ws.onEvent(onEvent);
  server.addHandler(&ws);

  // Minimal web server (optional, if you want to host the app on ESP32 too)
  server.on("/", HTTP_GET, [](AsyncWebServerRequest *request){
    request->send(200, "text/plain", "ESP32 UI Server is running. Use the Web App to connect.");
  });

  // Ping endpoint for network scanner
  server.on("/ping", HTTP_GET, [](AsyncWebServerRequest *request){
    AsyncWebServerResponse *response = request->beginResponse(200, "text/plain", "ESP32-WEBUI");
    response->addHeader("Access-Control-Allow-Origin", "*");
    request->send(response);
  });

  server.begin();
}

void loop() {
  ws.cleanupClients();
  
${examplesBlock}
}
`;
};
