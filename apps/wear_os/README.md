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
| Anti-disparos accidentales | Mantener 2 s + cuenta regresiva de 3 s con "Cancelar" + vibración + cooldown de 30 s validado también en el servidor. |
| Límites de intento de sesión | Servidor: límites por IP/dispositivo y bloqueo tras 15 credenciales inválidas en 15 min. Reloj: reintentos con espera creciente. |
| Eliminación segura al desvincular | Al desvincular o ser revocado (comprobación al abrir, al recuperar red y cada 15 min con WorkManager) se borran credenciales, IDs y la clave del Keystore. |

## Notificaciones en el reloj

El reloj solo recibe avisos (no puede registrarse ni responder):

- **Alerta validada cerca de ti**: cuando un reporte llega a 3 validaciones, los relojes a ≤ 1500 m reciben "Ten cuidado · {tipo de alerta}". La cercanía usa la última posición del reloj o la del teléfono del mismo usuario.
- **Nuevo evento de campus**: aviso informativo a todos los relojes vinculados.

Cómo funciona: el reloj registra su token FCM en `POST /api/watch/push-token`; el servidor lo envía como mensaje de datos y el reloj arma la notificación (`push/`).

Configuración (una sola vez, nada de esto se versiona):

1. Ejecuta `supabase/migrations/014_watch_push.sql` en el SQL Editor de Supabase.
2. En Firebase Console › proyecto HERMES › agregar app Android con el paquete `mx.edu.uteq.hermes.wear` y descarga `google-services.json` a `apps/wear_os/app/google-services.json` (está en `.gitignore`). Sin ese archivo la app compila pero no recibe avisos.
3. Compila e instala el APK; acepta el permiso de notificaciones en el reloj.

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
