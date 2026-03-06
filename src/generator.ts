import { Widget } from './store';

export const generateArduinoCode = (widgets: Widget[], canvasConfig: any) => {
  // Округляем все числовые значения перед сериализацией в JSON
  const sanitizedWidgets = widgets.filter(w => w.varType !== 'none').map(w => ({
    ...w,
    x: Math.round(w.x),
    y: Math.round(w.y),
    width: Math.round(w.width),
    height: Math.round(w.height)
  }));
  const configJson = JSON.stringify(sanitizedWidgets);

  const widgetsWithVars = widgets.filter(w => w.varType !== 'none');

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
  if (SYSMSG_send && SYSMSG_text.length() > 0 && SYSMSG_send != last_SYSMSG_send) {
    last_SYSMSG_send = SYSMSG_send;
    ws.textAll("SYSMSG:" + SYSMSG_text);
  }`;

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
*/

#include <WiFi.h>
#include <ESPAsyncWebServer.h>
#include <AsyncTCP.h>

// WiFi Credentials
const char* ssid = "Your_SSID";
const char* password = "Your_Password";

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

// Function to show message in status bar (with beep on client)
void showStatusMessage(String text) {
  SYSMSG_text = text;
  SYSMSG_send = true;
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
  
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(1000);
    Serial.println("Connecting to WiFi...");
  }
  Serial.println("Connected! IP: " + WiFi.localIP().toString());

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
