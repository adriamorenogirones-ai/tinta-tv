# Tinta TV

Reproductor de listas M3U/IPTV, local y sin cuentas, pensado para dos destinos:

- **Fire TV** (Fire OS antiguo, no Vega OS): como APK instalado con Downloader, o, de reserva, como PWA en el navegador Silk.
- **iPhone**: app propia instalada con Xcode (ver «iPhone») o PWA desde Safari, sin App Store.

Tinta TV es solo un reproductor. No incluye, vende ni enlaza contenido de pago. La demostración usa únicamente la lista pública de [iptv-org](https://github.com/iptv-org/iptv) (`https://iptv-org.github.io/iptv/countries/es.m3u`) y, sin red, un M3U embebido de unos pocos canales públicos, de modo que la app nunca arranca vacía.

## Documentación

- **[GUIA.md](GUIA.md)**: guía para quien usa Tinta TV, en castellano llano: instalar en Fire TV Stick y en iPhone, varias listas por aparato, añadir/cambiar/borrar listas a distancia (enlace o QR dirigido, archivo de configuración remota en un Gist, gestión desde el móvil), copias de seguridad, AirPlay, problemas frecuentes y riesgos. El JSON de ejemplo de esa guía lo valida una prueba (`tests/guia.test.ts`).
- **[SECURITY.md](SECURITY.md)**: auditoría de seguridad, CSP, riesgos aceptados y recomendaciones.
- Este README: desarrollo, compilación y estado real del proyecto.

## Funciones

- Importar listas por **archivo** (.m3u/.m3u8/.txt), **URL**, **texto pegado** o **Xtream Codes**, más una **demo** pública de iptv-org (con copia embebida sin red).
- **Hasta 10 listas** por aparato: lista activa, renombrar, actualizar, borrar con **Deshacer** (6 s).
- **Grupos**: ocultar (reversible, en «Grupos ocultos») o borrar de verdad, y ambas cosas aligeran memoria y renders.
- Favoritos, recientes, búsqueda sin acentos, ordenación, "Continuar viendo", guía automática (emparejada por nombre de canal, `src/epgAuto.ts`) o XMLTV propia.
- Reproductor con HLS nativo primero y hls.js de reserva, reintentos con presupuesto de 14 s y error claro con «Reintentar» y «Siguiente canal».
- **Versiones de un mismo canal** (`src/versions.ts`): si la actual está rota, pasa a otra del mismo canal (nunca a otro canal); «Comprobar versiones» las prueba de una en una y las ordena.
- **Listas que se actualizan solas** una vez al día conservando favoritos y recientes (`src/listAuto.ts`, `src/relink.ts`), con aviso de caducidad de la suscripción.
- **Guía en parrilla** con búsqueda de programas, y **deportes** elegidos por el usuario (`src/sports.ts`).
- Subtítulos (si la emisión los trae en un formato que el navegador lee) y temporizador de apagado.
- **AirPlay** desde Safari (solo con HLS nativo).
- **Identificador de aparato** (por ejemplo `K7QD-M2XP`) y **gestión a distancia sin servidor propio**:
  1. enlaces y QR dirigidos a un aparato (añadir, modificar o borrar una lista);
  2. **configuración remota**: el aparato sigue un JSON https tuyo (Gist, GitHub raw, Dropbox...) y aplica altas, cambios y borrados;
  3. en el APK, **gestión desde el móvil** en la misma wifi (PIN de 6 dígitos, QR, 10 minutos);
  4. **panel de control** (`https://USUARIO.github.io/tinta-tv/#panel`): edita desde el ordenador, con formularios, el Gist secreto que siguen los aparatos (API de GitHub con tu token clásico `gist`; sin servidor propio). El archivo se guarda **cifrado con una contraseña** (AES-256-GCM + PBKDF2, `src/cryptoBox.ts`); cada aparato la guarda en Gestión a distancia.
- Copia de seguridad `.json` (con o sin contraseñas) y exportación `.m3u`.
- Modo TV (mando/D-pad, foco siempre visible): pantalla de inicio con TV en directo, Películas, Series, Guía, los próximos partidos elegidos y «seguir viendo», «TV en directo» en tres columnas con vista previa de vídeo (OK reproduce en la vista previa, OK otra vez amplía reutilizando el mismo vídeo) y reproductor con barra fina de una sola fila, panel de canales y teclado numérico; y modo móvil (táctil, safe-areas), tema claro «Tinta y papel» y alto contraste, a mano o solo («Sistema»: modo oscuro en el móvil, puesta de sol en la tele).
- Escudos de Primera, Segunda y Primera Federación 2026/27 y logos de las dos ligas y de la Fórmula 1 (`src/crests.ts`, `src/img/escudos`). Son marcas de sus clubes y de LaLiga; se usan solo para identificar los partidos. Cada verano hay que revisar ascensos y descensos.
- Películas y series de listas Xtream (`src/vod.ts`, `src/vodPlay.ts`, `src/ui/vodView.ts`): categorías, buscador, ficha, episodios y «seguir viendo». En el APK las abre un reproductor nativo con Media3/ExoPlayer (`VodActivity.java`, `TintaVodPlugin.java`), porque el WebView de Fire TV no abre MKV ni sonido AC3/E-AC3.
- PWA instalable con modo sin conexión para la interfaz, y APK de Android/Fire TV (Capacitor).

## Privacidad

- Sin backend propio, cuentas, anuncios, analítica ni telemetría. Sin fuentes ni CDN externos en ejecución.
- Listas, canales, favoritos y guía (EPG) se guardan en IndexedDB del dispositivo; los ajustes ligeros, en localStorage.
- Las credenciales Xtream que introduces quedan guardadas en el propio dispositivo (la app lo avisa al añadirlas).
- El QR de traspaso contiene la URL de la lista o las credenciales en claro. Solo se muestra al pulsar "Mostrar QR", con aviso.
- Lo único que sale del dispositivo son las peticiones que tú pides: descargar tu lista/guía, reproducir los streams (directamente a tu proveedor), la guía automática (se puede apagar: XMLTV público de [dobleM](https://github.com/davidmuma/EPG_dobleM) en GitHub, sin enviar datos de las listas) y, si activas la configuración remota, descargar el archivo JSON que tú indiques.
- Los enlaces/QR dirigidos y el archivo de configuración remota pueden llevar contraseñas Xtream legibles: quien tenga el enlace o la dirección del archivo las ve (un Gist "secreto" no es privado). Detalle en `GUIA.md` (sección 8) y `SECURITY.md`.
- La gestión desde el móvil (solo APK) usa `http` sin cifrar en la red local: úsala solo en una wifi de confianza.

## Requisitos

| Para | Necesitas |
| --- | --- |
| Desarrollar, probar y generar la web (`dist/`) | Node.js ≥ 22.12 (lo exige Vitest 5; Vite 8 acepta ≥ 20.19) y npm |
| Generar el APK | Lo anterior, **JDK 17** y el **Android SDK** (plataforma 34 y build-tools) o Android Studio reciente |

> **Estado del APK: NO se ha compilado en este equipo.** No hay Java ni Android SDK instalados aquí. El proyecto `android/` está generado y configurado (`npx cap add android`, `npx cap sync android` funciona), pero `./gradlew assembleDebug` no se ha ejecutado, así que no hay APK verificado. Los pasos de abajo son los que hay que seguir en una máquina con JDK 17 y SDK.
>
> Tampoco se ha podido probar el service worker en un navegador real en este equipo (el navegador integrado de la herramienta de desarrollo rechaza cualquier registro de service worker). Se comprobó su lógica ejecutándolo en Node con `caches`/`fetch` simulados, y se comprobó la carga de la app y del manifest bajo subcarpeta; falta una prueba de instalación y modo sin red en Safari/Chrome reales.

## Estado real: qué está probado y qué no

**Comprobado en este equipo**

- `npm run build` (tsc estricto + vite) pasa y `npm run test` (vitest) pasa con 25 archivos y 549 pruebas; cubren lógica pura (parser, importadores, nav, EPG, QR y enlaces, grupos, identificador de aparato, configuración remota, lógica de la gestión LAN, AirPlay, ajustes, seguridad) y que `GUIA.md` coincide con el código (JSON de ejemplo, límites, nombres de botones).
- La interfaz (modo TV con teclado y modo móvil) se ha revisado en el navegador integrado de la herramienta de desarrollo, con la CSP activa (ver `SECURITY.md`).

**NO comprobado**

- **El APK no se ha compilado** (no hay JDK ni Android SDK aquí): `./gradlew assembleDebug` no se ha ejecutado y no hay APK verificado.
- **El código Java de la gestión desde el móvil** (`LanManagerPlugin.java`, `LanServer.java`) y el endurecimiento de `MainActivity.java` están escritos y revisados a mano, **sin compilar ni ejecutar** en un dispositivo.
- **El service worker no se ha probado en un navegador real** (el navegador integrado rechaza cualquier registro): solo en Node con `caches`/`fetch` simulados. Falta la prueba de instalación y modo sin red en Safari/Chrome reales.
- **El Java de la web publicada con respaldo** (`MainActivity.java`, `ShellProbe.java`, `TintaShellPlugin.java`, `TintaWebViewClient.java`) está escrito y revisado a mano, sin compilar. La lógica de arranque solo se ha comprobado en un modelo JavaScript (ver "APK con la web publicada").
- **Ningún dispositivo real**: ni Fire TV (Fire OS 5 con WebView antiguo incluido), ni iPhone, ni AirPlay con una tele real.
- La **configuración remota** no se ha probado contra un Gist real (sí su lectura y validación con JSON y descargas simuladas).
- Instalación en Fire OS: los pasos de `GUIA.md` (Opciones para desarrolladores, Downloader) son los habituales del sistema, pero no se han ejecutado aquí.

## Comandos

```bash
npm install          # dependencias
npm run dev          # servidor de desarrollo (no registra el service worker)
npm run build        # tsc --noEmit + vite build -> dist/
npm run test         # vitest run (lógica pura: parser, nav, importadores, EPG, QR...)
npm run preview      # sirve dist/ para probarlo
npm run icons        # regenera iconos PNG/SVG y recursos Android (scripts/gen-icons.mjs, sin dependencias)
npm run cap:config   # genera capacitor.config.json (y la copia de respaldo del APK) desde la plantilla y TINTA_WEB_URL
npm run cap:sync     # cap:config + build + npx cap sync android (copia dist/ al proyecto Android)
npm run apk          # cap:sync + ./gradlew assembleRelease (necesita JDK 17 y Android SDK)

# APK que carga la web publicada (ver "APK con la web publicada"):
TINTA_WEB_URL=https://midominio.com/tinta/ npm run apk
```

Nota técnica: la configuración de Capacitor es `capacitor.config.json` y no `.ts`, porque el CLI de Capacitor 6.2.4 no puede cargar un `capacitor.config.ts` con TypeScript 7 (falla al leer `ts.ModuleKind`). Ese archivo está **generado** por `scripts/cap-config.mjs` a partir de `scripts/capacitor.config.template.json` (no lo edites a mano: edita la plantilla). Usa siempre `npm run cap:sync` o `npm run apk`; un `npx cap sync android` suelto usaría el `capacitor.config.json` de la última generación.

## Fire TV, paso a paso

### Opción A: APK con Downloader (recomendada)

1. En un ordenador con JDK 17 y Android SDK: `npm install && npm run apk`
   (equivale a `npm run cap:sync` y luego `./gradlew assembleRelease` dentro de `android/`; también puedes abrir `android/` en Android Studio y compilar desde allí). Si ya publicaste `dist/` y quieres que las mejoras lleguen sin reinstalar: `TINTA_WEB_URL=https://tu-dominio/ruta/ npm run apk` (ver [APK con la web publicada](#apk-con-la-web-publicada-actualizaciones-sin-reinstalar)).
2. El APK queda en `android/app/build/outputs/apk/release/app-release.apk`. No es depurable; va firmado con la clave de este ordenador (`~/.android/debug.keystore`), que hay que conservar para poder actualizar sin perder datos.
3. Súbelo a un hosting que tengas y acórtale la URL para poder teclearla con el mando.
4. En el Fire TV, si no ves «Opciones para desarrolladores»: Ajustes → Mi Fire TV → Acerca de, sobre el nombre del aparato pulsa 7 veces el botón central. Después, Ajustes → Mi Fire TV → Opciones para desarrolladores → **Instalar apps desconocidas** (Fire OS 7 y 8: actívalo para Downloader; en Fire OS 5 y 6 se llama «Apps de orígenes desconocidos»).
5. Abre **Downloader** (se instala desde la tienda de Amazon), escribe la URL corta en el campo URL, descarga e instala.
6. Tinta TV aparece en la fila de aplicaciones con su banner. Atrás sube por la app (cerrar reproductor, volver a la lista); en la pantalla raíz hay que pulsarlo dos veces para salir.

Compatible con Fire TV con Fire OS 5 o superior. **No** se puede instalar el APK en los Fire TV con Vega OS (modelos nuevos de Amazon): ahí solo vale Silk. El APK está configurado para `minSdkVersion 22` (Fire OS 5), sin Google Play Services, con `LEANBACK_LAUNCHER` y banner de Leanback, pantalla táctil y Leanback no obligatorios, orientación no forzada, aceleración por hardware y tráfico http permitido (cleartext y contenido mixto). Sin `TINTA_WEB_URL`, la app se sirve desde `http://localhost` dentro del WebView (todo dentro del APK) y puede pedir streams `http://` sin bloqueo de contenido mixto; las descargas de listas usan el cliente HTTP nativo (sin CORS).

### Opción B: sin APK, navegador Silk

Abre en Silk la URL https donde publiques la PWA (ver "Publicar"). Funciona igual, con las limitaciones de navegador (CORS al descargar listas por URL, sin streams `http://`). Es la única vía en Fire TV con Vega OS. Silk y el APK guardan datos separados.

## iPhone

- **App propia** (`ios/`): se instala con Xcode y una cuenta de Apple gratuita; caduca a los 7 días y hay que renovarla. `npm run iphone:sync` copia la web dentro del proyecto. `.github/workflows/iphone.yml` la compila y la prueba en un iPhone simulado. Reproduce canales HLS y películas MP4; MKV no.
- La alternativa es la aplicación web:
- La PWA exige **HTTPS** (salvo `localhost`). Publica `dist/` en un hosting HTTPS.
- En Safari abre la URL → botón **Compartir** → **Añadir a pantalla de inicio**.
- Safari y la PWA instalada tienen **almacenamiento separado**: lo que importaste en Safari no aparece en la PWA. Para pasarlo, en Safari exporta una copia o usa, en la PWA, **Añadir lista → "Pegar enlace de traspaso"** con el enlace del QR/URL de traspaso (el QR abre Safari, no la PWA).

## Publicar `dist/`

`npm run build` produce un sitio estático en `dist/` (rutas relativas, funciona en la raíz o en una subcarpeta). Sube su contenido a cualquier hosting estático con HTTPS (Netlify, GitHub Pages, un servidor propio...). `index.html` y `sw.js` conviene servirlos sin caché larga.

Para que el QR de traspaso lleve tu URL pública exacta, construye con la variable `VITE_PUBLIC_URL`:

```bash
VITE_PUBLIC_URL=https://mi-dominio.example/tinta-tv/ npm run build
```

Si no la defines, se usa la URL actual (`location.origin + pathname`) cuando es http(s) real y no es la app nativa; también se puede escribir en Ajustes.

### Publicar en GitHub Pages

El repositorio ya trae todo lo necesario: `.github/workflows/pages.yml` compila y publica `dist/` en cada subida a `main` (o a mano desde Actions), y `public/.nojekyll` evita que Pages procese el sitio con Jekyll. La guía paso a paso para no técnicos está en **[PUBLICAR.md](PUBLICAR.md)**. Resumen:

1. Crea en GitHub un repositorio **público** vacío llamado `tinta-tv` (en cuentas gratuitas Pages exige repositorio público; el código no contiene contraseñas ni listas).
2. Súbelo: `git remote add origin https://github.com/USUARIO/tinta-tv.git` y `git push -u origin main`.
3. **Settings → Pages → Source: GitHub Actions**. Espera al check verde en Actions.
4. La web queda en `https://USUARIO.github.io/tinta-tv/`. Actualizar = editar, commit y push.
5. APK con esa web: `TINTA_WEB_URL=https://USUARIO.github.io/tinta-tv npm run apk`.

Detalles del workflow: Node 22 (Vitest 5 exige ≥ 22.12), permisos mínimos (`contents: read`, `pages: write`, `id-token: write`), ejecuta `npm ci`, `npm run test` y `npm run build`, y fija `VITE_PUBLIC_URL` con la URL de Pages (`base_url` de `actions/configure-pages` más `/`) para que el QR apunte a la web publicada. Pages se sirve en una subcarpeta (`/NOMBRE-REPO/`) y no admite cabeceras propias: la app usa rutas relativas (`base: './'`, manifest, iconos, `sw.js` y `version.json` relativos) y la CSP va por `<meta>`. Se comprobó sirviendo `dist/` bajo `/tinta-tv/` con un servidor local.

### PWA y modo sin conexión

- `public/manifest.webmanifest` (nombre Tinta TV, `lang: es`, `display: standalone`, `start_url` y `scope` relativos, iconos 192, 512 y maskable 512) e iconos en `public/icons/` (incluido `apple-touch-icon.png`) y `public/favicon.svg`. La marca (pantalla de trazo hueso con una gota de tinta ocre) es propia: la dibuja `scripts/gen-icons.mjs` para los iconos y `src/ui/brand.ts` (SVG por DOM) para el nombre en la cabecera y la bienvenida.
- **Nombre e identificadores:** la app se llama Tinta TV (antes Canal); el identificador de Android es `app.tintatv.player`. Los identificadores internos de almacenamiento y de formato conservan el prefijo `canal` a propósito, para no romper copias de seguridad, enlaces y archivos remotos ya existentes: base IndexedDB `canal`, claves `canal.*` de localStorage/sessionStorage, cachés `canal-shell-*`, cookie `canal_lan`, cabecera `X-Canal`, campo `"canal": 1` del JSON remoto y `"app": "canal"` de las copias.
- `public/sw.js` es el service worker, escrito a mano. El build (plugin `canal-sw` en `vite.config.ts`) escribe en `dist/sw.js` la lista real de ficheros con hash y una versión derivada de su contenido. Cachea solo el shell de la propia app (HTML, JS, CSS, manifest e iconos) del mismo origen y scope: con la app ya cargada una vez, abre sin red y muestra los datos locales.
- **Nunca** cachea streams, listas, XMLTV, nada de otro origen, peticiones con `Range` ni métodos distintos de GET.
- Una versión nueva se instala en segundo plano y no recarga la página: solo toma el control con la pestaña oculta, sin vídeo en reproducción y sin enlace de traspaso `#cfg` pendiente. La versión nueva se ve en la siguiente apertura.
- El service worker no se registra en desarrollo, ni dentro del APK (ni con la copia instalada ni con la web publicada; tampoco en ningún Android WebView aunque el puente nativo no cargue), ni en `file:`.

## APK con la web publicada (actualizaciones sin reinstalar)

Flujo final:

1. Publica `dist/` en tu hosting https (`npm run build`, ver "Publicar").
2. Compila **una vez** el APK apuntando a esa web: `TINTA_WEB_URL=https://midominio.com/tinta/ npm run apk`. Sin la variable, el APK lleva todo dentro, como siempre.
3. Instálalo con Downloader (ver Fire TV, paso a paso).
4. Desde entonces, cada mejora = `npm run build` y subir el `dist/` nuevo. El APK la recoge al abrir la app, sin reinstalar.

**Cuándo SÍ hay que recompilar y reinstalar**: cambios en Java (`android/`), en permisos o en `AndroidManifest.xml`, en los plugins nativos o en las dependencias de Capacitor, **y cambiar la URL** (va dentro del APK). También si quieres que la copia de respaldo del APK se actualice (solo se usa sin conexión con la web).

`TINTA_WEB_URL` se valida (`scripts/cap-config.mjs`): https obligatorio, sin usuario/contraseña, sin `?` ni `#`, nombre de dominio (ni IP ni localhost) y la carpeta donde está `index.html` (no el archivo). Si no es válida, el comando falla antes de compilar. Usa la URL **final**: una redirección (`http`→`https`, apex→`www`) haría que Capacitor abriese el navegador externo. La URL de tu usuario no se guarda en el repositorio: el `capacitor.config.json` que se queda en la raíz es el de "todo dentro" salvo mientras compilas con la variable (para volver, ejecuta `npm run cap:config` sin variable).

### Cómo funciona (código de Capacitor 6.2.4 leído)

- `server.url` hace que `Bridge` cargue esa URL en vez de la copia empaquetada (`Bridge.java` 620-641, `webView.loadUrl(appUrl)` en 305). El script pone en `server.url` solo el **origen** y la ruta en `plugins.TintaShell.startPath`: Capacitor usa `server.url` tal cual como regla de origen del puente (`Bridge.java` 235-237 → `WebViewCompat.addWebMessageListener`, `MessageHandler.java` 36) y esa API solo admite `https://host[:puerto]`; con una ruta lanza una excepción que Capacitor captura y sustituye por `addJavascriptInterface` (`MessageHandler.java` 37-38), que expone el puente a cualquier origen y marco. El código de Capacitor que hace esto está leído; que `addWebMessageListener` (librería androidx.webkit, no incluida en el proyecto) rechace una ruta es lo que documenta esa API y no se ha podido ejecutar aquí. `MainActivity.java` une origen + `startPath` al cargar.
- **Los plugins siguen funcionando en la web remota.** En WebViews modernos (`DOCUMENT_START_SCRIPT`) Capacitor inyecta su JS con `addDocumentStartJavaScript` restringido al origen de `server.url` (`Bridge.java` 261-264); en los antiguos (Fire OS 5) `WebViewLocalServer.handleProxyRequest` lo inserta en el HTML que descarga del host de `server.url` (líneas 203-207 y 569-). Ambos casos cubren `CapacitorHttp`, `LanManager`, `TintaShell` y `window.canalBack` (el Atrás evalúa JS en la página actual: da igual su origen). `isNativeApp()` (`platform.ts`) no depende de `http://localhost`: Capacitor decide la plataforma por `window.androidBridge` (`core/dist/index.js`, `getPlatformId`).
- **Por qué el respaldo se decide en Java y no en la página**: con `server.url`, `WebViewLocalServer.isMainUrl` exige `server.url == null` (línea 279), así que Capacitor nunca sirve los `assets/public` empaquetados; una vez cargada la web remota no se puede "volver" a la copia local desde JS. `server.errorPath` solo serviría una página HTML suelta (sus `.js` irían por el camino de proxy y no se encontrarían). Por eso `MainActivity.chooseShell()` decide **antes** de crear el puente: consulta `https://host/ruta/version.json` (lo genera `npm run build`; debe contener `"app":"tinta-tv"`) con tope duro de 4 s (`ShellProbe.java`, sin redirecciones). Si responde, arranca con la configuración normal (web publicada); si no, con `assets/local/capacitor.config.json` (la misma configuración sin `server.url`, generada por el script): la copia instalada, con el puente de Capacitor completo, y el aviso «Sin conexión con la web de Tinta TV: usando la versión instalada» (con botón «Reintentar»).
- **Sin bucles**: la decisión se toma una vez por arranque. Si la web pasa la comprobación pero la carga de la página falla (error de red o HTTP ≥ 400 en el documento principal), `TintaWebViewClient` marca `forceLocal` y recrea la Activity **una sola vez**; en modo respaldo ese cliente no se instala. En respaldo se vuelve a probar la web al regresar a la app tras más de 60 s o con «Reintentar»; un arranque nuevo siempre prueba primero la web. No se vigila una web que se queda colgada a mitad de carga (no hay temporizador de página).
- **Mejoras al abrir**: no hay service worker en el APK. `MainActivity` carga la página principal con `Cache-Control: no-cache` (revalida `index.html`; los `.js`/`.css` llevan hash en el nombre) y, si la app vuelve de segundo plano tras más de 30 minutos, la recarga. Conviene que tu hosting sirva `index.html` y `version.json` con `Cache-Control: no-cache` (o `max-age` corto).

### Datos: listas y código de aparato

La web publicada (`https://tu-dominio`) y la copia instalada (`http://localhost`) son **orígenes distintos**: cada uno con su IndexedDB y su localStorage. Por eso:

- **El código de aparato es estable.** `src/device.ts` guarda el registro (id y nombre) también en el almacenamiento nativo del APK (`SharedPreferences`, plugin `TintaShell`), que es el mismo se cargue la web publicada o la copia instalada, y ese almacén manda. El código que anotes en tu Gist vale siempre. Si el APK anterior (todo dentro) ya tenía un código y es la primera vez que arranca la versión nueva, se conserva si el origen que arranque lo tiene guardado; si arrancó antes el otro origen, comprueba el código en Ajustes y actualiza tu Gist si cambió. Una vez fijado no cambia (salvo «Regenerar»).
- **Las listas y favoritos NO se comparten.** Con la web publicada, tus listas viven en el origen de la web; la copia instalada, que solo se usa sin conexión con esa web, empieza vacía (con la lista demo embebida) y lo indica con el aviso. Tus listas de la web vuelven en cuanto se recupere. Con la **configuración remota** (Gist) activa en ambos, las listas dirigidas a tu código se vuelven a aplicar en la copia instalada si hay internet pero la web está caída; el ajuste de la URL del Gist y los demás ajustes sí son por origen, así que hay que introducirlos en cada uno.
- Al pasar un APK antiguo (todo dentro) al modo web publicada, las listas guardadas en `http://localhost` no se ven en la web: reimpórtalas (copia `.json` o configuración remota).

### Contenido mixto y streams `http://`

La web publicada es `https`, pero los streams IPTV suelen ser `http://`. `android.allowMixedContent: true` hace que Capacitor ponga `MIXED_CONTENT_ALWAYS_ALLOW` en el WebView (`Bridge.java` 588-589), que vale para toda la vista y cualquier origen: permite `<video src="http://…">`, XHR (hls.js) y `fetch` desde la página https. La CSP de la app (`media-src *; connect-src *; img-src *`) lo permite. CORS sigue aplicando a hls.js (igual que antes con `http://localhost`) y las listas se descargan con `CapacitorHttp` (sin CORS). **No verificado en dispositivo**: no se puede descartar que un WebView reciente actualice automáticamente a https algún subrecurso http o aplique restricciones a peticiones a IP de la red local desde una página https pública (Private/Local Network Access); si un stream `http://` o de la red local no arranca solo con la web publicada, la alternativa es compilar sin `TINTA_WEB_URL` (la copia instalada en `http://localhost` no tiene esa limitación). `network_security_config.xml` sigue permitiendo http en claro.

### Seguridad

La web remota tiene acceso a los plugins nativos (HTTP nativo, servidor de gestión en la red local, almacén de aparato): **quien controle el hosting controla lo que ejecuta la app**. Protege la cuenta del hosting con **2FA** y una contraseña única, publica solo desde tu equipo y no uses un hosting compartido con terceros. Solo ese origen recibe el puente: cualquier otro host se abre en el navegador externo (`Bridge.launchIntent`, `Bridge.java` 388-420) y `server.allowNavigation` no se usa. Detalle en `SECURITY.md`.

Requisitos del hosting con Fire OS 5 (WebView antiguo): Capacitor inserta su puente como `<script>` inline tras `<head>`; si el hosting añade una cabecera `Content-Security-Policy` con `script-src 'self'`, bloqueará esa inyección y el APK funcionará como una web normal (sin HTTP nativo, ni Atrás, ni LAN). Usa la CSP del `<meta>` de `index.html` (que va después) y no añadas otra por cabecera salvo `frame-ancestors 'none'`.

### Estado de esta función

Comprobado aquí: validación y generación de la configuración (`tests/capConfig.test.ts`, incluida la ejecución real del script), `cap sync android` con y sin `TINTA_WEB_URL` (el `capacitor.config.json` que acaba en `assets/` es el esperado), `version.json` en `dist/`, y en el navegador un **modelo en JavaScript** del arranque (lanzador que consulta `version.json` con tope de 4 s y puente simulado con el plugin `TintaShell` y el core real de Capacitor): con la web viva abre la web; sin ella abre la copia, muestra el aviso, conserva el mismo código de aparato y no entra en bucle. **No comprobado**: el Java (`MainActivity.java`, `ShellProbe.java`, `TintaShellPlugin.java`, `TintaWebViewClient.java`) está escrito y revisado a mano, **sin compilar ni ejecutar**; el comportamiento real de Capacitor/WebView en un Fire TV (inyección del puente en la web remota, `recreate()`, contenido mixto) está razonado desde el código leído, no probado.

## Limitaciones (tal cual)

- **CORS**: descargar una lista o guía por URL puede fallar en navegador/PWA si el proveedor no lo permite. La app ofrece entonces importar el archivo o pegar el texto. `<video>` nativo normalmente no sufre CORS; hls.js sí. En el APK las descargas usan HTTP nativo y no tienen este problema.
- **USB en Fire TV**: el selector de archivos puede no ver unidades USB. En TV conviene usar URL/nube, pegar texto o QR.
- **http dentro de https**: una PWA servida por HTTPS no puede reproducir streams `http://` (contenido mixto); la app lo detecta y lo explica. El APK sí los permite (con la web publicada dentro del APK, ver la sección anterior).
- **Xtream**: se importa por la API JSON del servidor (`player_api.php`: cuenta, categorías y canales en directo) y cada canal usa HLS: `http(s)://host/live/usuario/clave/ID.m3u8` (solo `.ts` si el servidor no ofrece m3u8, y se avisa). Tiempos: 20 s para conectar y hasta 120 s para descargar los canales (respuesta de hasta 40 MB), con progreso y botón Cancelar. Si el servidor no tiene API o la bloquea, se usa `get.php` con `output=m3u8` y, como último recurso, `output=ts`. Actualizar una lista Xtream sigue el mismo orden. Al reproducir una URL de forma Xtream `.ts` se prueba la `.m3u8` equivalente.
- **DRM**: no soportado. Los formatos dependen del dispositivo (HLS nativo primero; hls.js solo si hay MSE).
- Nube: enlaces directos de Dropbox (`dl=1`), GitHub raw o Google Drive de descarga directa; una página de login de Drive se detecta y se avisa.
- En el APK no se descomprimen guías `.gz`: descomprímelas antes.

## Dónde caen las descargas (copias `.json` y listas `.m3u`)

- **iPhone**: en Safari, descarga estándar, carpeta **Archivos → Descargas**. En la PWA instalada se abre la hoja **Compartir**.
- **Fire TV con Silk**: carpeta **Download** del dispositivo.
- **APK**: hoja de compartir del sistema o copia al portapapeles (el WebView no descarga `<a download>`).

## Licencias de dependencias

| Paquete | Uso | Licencia |
| --- | --- | --- |
| hls.js 1.7.4 | runtime | Apache-2.0 |
| qrcode-generator 2.0.4 | runtime | MIT |
| @fontsource/figtree (letra Figtree) | runtime | OFL-1.1 |
| @capacitor/core 6.2.4 | runtime | MIT |
| @capacitor/android 6.2.4 | runtime (APK) | MIT |
| @capacitor/cli 6.2.4 | desarrollo | MIT |
| vite 8.4.0 | desarrollo | MIT |
| vitest 5.1.2 | desarrollo | MIT |
| typescript 7.0.2 | desarrollo | Apache-2.0 |

No hay más dependencias. El proyecto Android usa AndroidX (Apache-2.0) y no incluye Google Play Services.

## Estructura del proyecto

```
index.html                 Entrada de Vite (manifest, iconos, meta de iPhone, CSP)
capacitor.config.json      Config del envoltorio Android
vite.config.ts             Build (bundle clásico para WebViews antiguos) + plugin del service worker + config de vitest
package.json, tsconfig.json
README.md, GUIA.md, SECURITY.md
public/
  manifest.webmanifest     Manifest PWA
  sw.js                    Service worker (el build rellena lista y versión en dist/)
  icons/                   icon-192/512, icon-maskable-512, apple-touch-icon (PNG) y SVG (favicon.svg al lado)
scripts/gen-icons.mjs      Generador de iconos sin dependencias
scripts/cap-config.mjs     Genera capacitor.config.json (y la copia de respaldo del APK) desde la plantilla y TINTA_WEB_URL
scripts/capacitor.config.template.json   Plantilla (sin URL de usuario)
src/
  main.ts                  Arranque, router de pantallas, historial
  sw-register.ts           Registro del service worker (solo producción, web)
  nativeBack.ts, nativeHttp.ts   Botón Atrás de Android y HTTP nativo en el APK
  nav.ts, platform.ts      Navegación por teclado/D-pad y detección de plataforma
  parser.ts, importers.ts  Parser M3U e importación (archivo, URL, texto, Xtream)
  db.ts, state.ts, library.ts, backup.ts   Almacén (IndexedDB), estado, copia de seguridad y exportación
  settings.ts, settingsLogic.ts, types.ts, security.ts
  groups.ts                Ocultar/borrar grupos (lógica pura)
  player.ts, playerLogic.ts, airplay.ts   Motor de reproducción (HLS nativo, hls.js) y AirPlay
  epg.ts, epgLogic.ts, epgAuto.ts   Guía XMLTV y guía automática
  qr.ts, qrPayload.ts      QR y enlaces de traspaso (v1) y dirigidos (v2)
  device.ts                Identificador de aparato
  shell.ts                 APK con web publicada: modo de arranque, aviso de respaldo y almacén nativo del identificador
  remoteConfig.ts          Configuración remota (JSON) y planes de cambios de enlaces dirigidos
  lanManager.ts, lanLogic.ts   Gestión desde el móvil en la red local (puente al plugin y lógica pura)
  demo.ts, styles.css, vite-env.d.ts
  ui/                      Vistas: tv, mobile, playerView, mobilePlayer, importView, listsView, groupsView,
                           remoteView, settingsView, epgView, sortBar, dialog, toast, virtualList, logo, dom, shared
tests/                     Pruebas de vitest (lógica pura, y guia.test.ts que cruza GUIA.md con el código)
android/                   Proyecto Android generado por Capacitor y configurado
  app/src/main/AndroidManifest.xml, java/app/tintatv/player/MainActivity.java, res/
  app/src/main/java/app/tintatv/player/LanManagerPlugin.java, LanServer.java   Gestión desde el móvil
  app/src/main/java/app/tintatv/player/ShellProbe.java, TintaShellPlugin.java, TintaWebViewClient.java   Web publicada con respaldo
  app/src/main/assets/local/ Configuración de Capacitor sin web remota (la genera cap-config.mjs; MainActivity la usa de respaldo)
  app/src/main/assets/lan/   Página que sirve la tele al móvil (index.html, app.js, app.css)
```

### Gestión a distancia (resumen técnico)

- `src/device.ts`: id de 8 caracteres (`K7QD-M2XP`, alfabeto sin 0/O/1/I/L), guardado en localStorage e IndexedDB, que sobrevive a «Borrar todos los datos».
- `src/qrPayload.ts`: enlaces `#cfg=` (v1: traspaso; v2: dirigidos, `add | update | remove | device`), tope de 1.500 caracteres codificados.
- `src/remoteConfig.ts`: formato JSON `{"canal":1,"devices":{"ID":{"lists":[…]},"*":{…}}}` (máx. 256 KB, 10 listas por sección, `ref` de 1 a 40 caracteres), plan de cambios idempotente (solo se borran listas con `remoteRef` y origen `config`), comprobación al abrir y cada 15 a 360 min (60 por defecto), confirmación activable.
- `src/ui/remoteView.ts`: pantalla **Gestión a distancia** (id `remote`), a la que se llega desde **Listas** o **Ajustes**.

### Panel de control (`#panel`)

- Misma app, otra pantalla: si la dirección lleva `#panel` (o `?panel`), `src/main.ts` monta `src/ui/panelView.ts` en vez de la app (sin listas, reproductor ni sincronización) y sigue siendo un único bundle IIFE.
- `src/gistPanel.ts` (lógica pura, con tests): id/URL de Gist, borrador editable <-> JSON, validación con los mismos validadores que usan los aparatos (`parseRemoteConfig`), detección de cambios ajenos, cliente de la API con transporte inyectable y errores en castellano. Cada sección admite una clave informativa `label` (nombre del aparato) que los aparatos ignoran.
- Conexión: token clásico con permiso `gist` + id o URL del Gist, guardados solo en `localStorage` de ese navegador (`canal.panel.creds.v1`; **Olvidar este ordenador** los borra). El token solo se envía a `https://api.github.com` (`GET` y `PATCH /gists/{id}`).
- Guardar relee el archivo antes de escribir; si cambió desde la carga, avisa y ofrece recargar.
- Conectar un aparato: enlace/QR `#cfg=` v2 con acción `remote` (solo `https`; el aparato pide confirmación y deja la URL raw en su configuración remota) o escribir la URL raw a mano.
- Qué no se ha probado: la API real de GitHub (las pruebas y la comprobación en navegador usan un transporte simulado).

### Gestionar listas desde el móvil (solo APK de Android / Fire TV)

En **Gestión a distancia** hay un botón «Gestionar desde el móvil (misma wifi)». Al pulsarlo, la tele abre una página temporal en tu red local y muestra la dirección (`http://IP:PUERTO`, puertos 8090 a 8099), un QR con esa dirección y un **PIN de 6 dígitos**. Desde el navegador del móvil (misma wifi) escribes el PIN y puedes ver tus listas (nombre, tipo y número de canales; nunca contraseñas), añadir una por URL o Xtream, renombrarla, cambiar las credenciales de una lista Xtream o borrarla. **Cada cambio se confirma en la tele con un toque** («El móvil 192.168.1.23 quiere añadir «X». ¿Aceptar?»), salvo que elijas «Aceptar y confiar en este móvil durante esta sesión».

- PIN: 5 fallos desde un mismo móvil bloquean solo a ese móvil 60 s; 30 fallos entre todos en 10 min rotan el PIN y avisan en la tele. Las lecturas esperan 10 s a la app; los cambios, hasta 2 min (confirmación en la tele).
- Nunca arranca solo. Se apaga con «Detener», al salir de la página, al pasar la app a segundo plano o a los 10 minutos.
- En el navegador y en la PWA no existe: una página web no puede abrir un servidor. La pantalla lo explica y no ofrece botón.
- **Sin HTTPS**: el PIN y las credenciales Xtream que escribas en el móvil viajan sin cifrar por la wifi. Úsalo solo en una wifi doméstica de confianza y no abras esos puertos en el router. Detalle en `SECURITY.md`.
- Implementación: plugin Capacitor local en Java (`LanManagerPlugin.java`, `LanServer.java`; sin dependencias nuevas) y página del móvil en `android/app/src/main/assets/lan/`. Parte web: `src/lanManager.ts`, `src/lanLogic.ts` (lógica pura con tests). Está escrita y revisada pero **no compilada ni probada en un dispositivo** (no hay JDK ni SDK en este equipo).

### Botón Atrás en Android

Capacitor 6 no incluye el plugin App, así que `MainActivity.java` registra un `OnBackPressedCallback` que evalúa `window.canalBack()` en la página (definida en `src/nativeBack.ts`, que llama a `handleSystemBack()`). Si devuelve `true`, la app lo consume; si devuelve `false`, o la página no responde, se cierra la Activity. Esta parte está implementada pero no se ha podido ejecutar en un dispositivo.
