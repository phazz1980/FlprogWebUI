# Задачи: `mqtt-client-app`

- [x] 1. Добавить `MqttConfig` и `GenerateOptions` в `src/generator.ts` (строго опционально, при `enabled: false` вывод не меняется) + юнит-тесты в `src/generator.test.ts`. Проверка: `npm test -- --watchAll=false`.
- [x] 2. Добавить переключатель и поля MQTT в модалку `Код (.ino / .ubi)` в `src/App.tsx` и `src/App.css`. Проверка: `npm run build`.
- [x] 3. Создать фронтенд `client-app/` (список устройств, настройки IP/MQTT, мобильный рендер панели `CL.Panel`, транспорты HTTP + MQTT). Проверка: `npm --prefix client-app run build`.
- [x] 4. Создать Tauri v2 бэкенд `client-app/src-tauri/` (`lib.rs` для Windows + Android, команды `http_get`, `mqtt_connect`, `mqtt_publish`, `mqtt_disconnect` на `ureq` + `rumqttc`). Проверка: `cargo check` в `client-app/src-tauri`.
- [x] 5. Обновить `README.md` и сверить все критерии `spec.md`. Проверка: `npm test -- --watchAll=false` и `npm run build`.
