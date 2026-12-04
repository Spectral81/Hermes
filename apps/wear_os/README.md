# HERMES · App de reloj (Wear OS)

App independiente para Wear OS 3+ (probada como objetivo en Galaxy Watch 7, Wear OS 5). Reemplaza a la pulsera ESP32.

## Qué hace

| Requisito | Dónde está |
|---|---|
| Autenticación del reloj | Credencial por dispositivo `device_id.secreto` (Bearer). El reloj genera el secreto y solo envía su SHA-256; se guarda cifrado con AES-GCM en el Android Keystore (`data/SecureStore.kt`). |
| Pantalla de vinculación | `PairingScreen`: muestra `HMS-XXXX` (10 min) y espera a que lo confirmes en la web o la app móvil (Perfil › Vincular reloj). |
| Pantalla de desvinculación | `OptionsScreen` / `ConfirmUnlinkScreen` en el reloj, o botón "Desvincular" en la web/app móvil. |
| Pantalla principal | `MainScreen`: botón SOS, conexión, batería, nombre del usuario. Estados: sin conexión, batería baja, cooldown. |
| Envío de ubicación | `device/Platform.kt` (GPS del reloj, máx. 5 s). Sin GPS/permiso el servidor usa la ubicación aproximada del campus. |
| Anti-disparos accidentales | El SOS solo sale si mantienes presionado el botón 3 s seguidos (anillo de progreso + vibración cada segundo); si sueltas antes, se cancela. Cooldown de 30 s validado también en el servidor. |
| Alertas cercanas | `alerts/AlertsService.kt` consulta `GET /api/watch/alerts` cada 45 s y notifica "Ten cuidado: pasó un accidente/robo cerca" para reportes nuevos a ≤ 1.5 km del reloj (SOS e infraestructura incluidos). |
| Alertas confirmadas | Misma consulta: avisa cuando un reporte cercano llega a 3 validaciones, y siempre al autor cuando su reporte se confirma. |
| Eventos abiertos | Misma consulta: notifica cuando un evento del campus se crea o se reabre. |
| Límites de intento de sesión | Servidor: límites por IP/dispositivo y bloqueo tras 15 credenciales inválidas en 15 min. Reloj: reintentos con espera creciente. |
| Eliminación segura al desvincular | Al desvincular o ser revocado (comprobación al abrir, al recuperar red y cada 15 min con WorkManager) se borran credenciales, IDs y la clave del Keystore. |

## Notificaciones

El reloj no usa FCM: un servicio en primer plano (`AlertsService`, notificación discreta "HERMES activo") consulta al servidor cada 45 s con la credencial del reloj y su ubicación reciente. Si no hay ubicación se usa el campus como referencia. El servicio arranca al abrir la app, al vincular y al reiniciar el reloj, y se detiene al desvincular. Se piden los permisos de ubicación y notificaciones en la pantalla "Permisos". Para entrega inmediata con el reloj en reposo profundo (Doze) habría que migrar a FCM.

## Compilar

Requisitos: Android SDK (platform 36), JDK 17+ (el JBR de Android Studio sirve).

```powershell
cd apps\wear_os
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
.\gradlew.bat assembleDebug
```

APK: `app\build\outputs\apk\debug\app-debug.apk`

### Servidor al que se conecta

Por defecto `https://web-production-10a1.up.railway.app`. Para probar contra tu PC (misma red Wi-Fi) en vez de Railway:

```powershell
.\gradlew.bat assembleDebug -PhermesApiUrl=http://192.168.1.64:3000
```

El build debug permite HTTP; el build release solo HTTPS.

## Instalar en el Galaxy Watch 7 (ADB por Wi-Fi)

1. En el reloj: **Ajustes › Acerca del reloj › Información del software** y toca **Versión de software** 7 veces para activar las opciones de desarrollador.
2. **Ajustes › Opciones de desarrollador**: activa **Depuración ADB** y **Depuración por Wi-Fi**.
3. El reloj y la PC deben estar en la **misma red Wi-Fi** (no la red de invitados).
4. En **Depuración por Wi-Fi** toca **Vincular nuevo dispositivo**: aparece un código de 6 dígitos y una IP:puerto.
5. En la PC:

```powershell
$adb = "C:\Users\edgar\AppData\Local\Android\sdk\platform-tools\adb.exe"
& $adb pair IP_DEL_RELOJ:PUERTO_DE_VINCULACION      # escribe el código de 6 dígitos
& $adb connect IP_DEL_RELOJ:PUERTO_DE_DEPURACION    # el puerto que muestra la pantalla principal de Depuración por Wi-Fi
& $adb devices
& $adb install -r apps\wear_os\app\build\outputs\apk\debug\app-debug.apk
```

6. Abre **HERMES** en la lista de apps del reloj. Acepta el permiso de ubicación.

Ver registros: `adb logcat | findstr hermes`.
