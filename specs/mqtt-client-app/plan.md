# План реализации: `mqtt-client-app`

## Протокол MQTT (симметричный HTTP)
Базовый префикс: `<prefix>/<deviceId>` (по умолчанию `flprog/webui/<deviceId>`):
- `<base>/status` (retained): `"online"` при подключении, LWT `"offline"`.
- `<base>/config` (retained): JSON панели (тот же `config_json` из `PROGMEM`, публикация чанками через `beginPublish` + `memcpy_P` + `endPublish`).
- `<base>/state`: JSON значений тегов (тот же формат, что `/state`), публикация каждые 500 мс (или при изменении) без блокировки `loop()`.
- `<base>/set`: входящие команды записи — JSON `{"var":"<ident>","value":<val>}` (или строка `var=val`), вызывающие ту же логику присваивания `<ident>_out` / `<ident>`.

## Затронутые файлы
1. **Генератор и редактор (`FlprogWebUI`):**
   - `src/generator.ts` — интерфейс `MqttConfig`, `GenerateOptions`, опциональная генерация `PubSubClient` в `generateArduinoCode` и заметка о топике в `generateUbiDescription`.
   - `src/generator.test.ts` — тесты для `generateArduinoCode` с `mqtt.enabled = true` и `false`.
   - `src/App.tsx`, `src/App.css` — компактная секция настроек MQTT в модальном окне `Код (.ino / .ubi)` с сохранением в `localStorage`.
2. **Клиентское приложение (`client-app/`):**
   - `client-app/package.json`, `client-app/vite.config.ts`, `client-app/tsconfig.json`, `client-app/index.html` — лёгкий Vite + TypeScript фронтенд, копирующий/подключающий `core.css`, `core.js`, `widgets.js` из `../public/crablogic/src/`.
   - `client-app/src/main.ts`, `client-app/src/style.css`, `client-app/src/transport.ts`, `client-app/src/storage.ts` — список устройств (хранение в `localStorage`), экран панели в мобильной ширине (`<= 430px`), транспорты HTTP и MQTT (через Tauri IPC, а в режиме браузера — прямой HTTP `fetch` для удобства отладки).
   - `client-app/src-tauri/Cargo.toml`, `client-app/src-tauri/tauri.conf.json`, `client-app/src-tauri/capabilities/default.json`, `client-app/src-tauri/src/main.rs`, `client-app/src-tauri/src/lib.rs` — Tauri v2 (общий `lib.rs` с `#[cfg_attr(mobile, tauri::mobile_entry_point)]` для Windows и Android), HTTP-клиент (`ureq` — минимальный синхронный клиент без лишних зависимостей) и MQTT-клиент (`rumqttc`).
3. **Документация и сборка:**
   - `README.md` — раздел про опциональный MQTT и клиентское приложение `client-app/`.

## Риски и ограничения
- **Android SDK/NDK на текущем ПК:** на этой машине не установлены `ANDROID_HOME` и `NDK_HOME`, поэтому локально проверяем `cargo check` для Windows-таргета и фронтенд-сборку, а `.apk` собирается там, где настроен Android SDK/NDK (или в CI).
- **Память ESP8266:** `config_json` может превышать 256 байт стандартного буфера `PubSubClient`. Использование `beginPublish(topic, len, true)` + чанковая запись из `PROGMEM` исключает выделение большого буфера в RAM для исходящего `config`; для входящего `/set` достаточно буфера 512 байт (`setBufferSize(512)`).
- **Размер `state` по MQTT:** `PubSubClient::beginPublish` требует точную длину payload заранее, поэтому строку состояния собираем в `String stateJson` перед публикацией.
