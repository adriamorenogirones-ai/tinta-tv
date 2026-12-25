# Guía de Tinta TV para quien lo usa

Tinta TV es un reproductor de listas de canales (M3U y Xtream). **No trae canales de pago ni los vende**: tú pones tus listas. No tiene cuentas, anuncios ni seguimiento, y lo que guardas se queda en tu aparato.

Esta guía explica, sin tecnicismos:

1. [Instalar en un Fire TV Stick](#1-instalar-en-un-fire-tv-stick)
2. [Instalar en el iPhone](#2-instalar-en-el-iphone)
3. [Tener varias listas en un mismo aparato](#3-varias-listas-en-un-mismo-aparato)
4. [Añadir, cambiar o borrar listas a distancia](#4-listas-a-distancia-sin-tocar-el-aparato)
5. [Copias de seguridad](#5-copias-de-seguridad)
6. [Enviar la imagen a la tele con AirPlay](#6-airplay-del-iphone-a-la-tele)
7. [Problemas frecuentes](#7-problemas-frecuentes)
8. [Privacidad y riesgos](#8-privacidad-y-riesgos)

Los nombres entre «comillas» o en **negrita** son los que verás escritos en los botones y pantallas de la app.

---

## 1. Instalar en un Fire TV Stick

### Qué Fire TV valen

- **Valen** los Fire TV con **Fire OS** (el sistema de siempre de Amazon), a partir de Fire OS 5. Eso incluye casi todos los Fire TV Stick y Fire TV Cube vendidos hasta hace poco. El APK está preparado para Android 5.1 o más nuevo (`minSdk 22`).
- **No vale para instalar el APK** un Fire TV con **Vega OS**, el sistema nuevo de Amazon en algunos modelos recientes (por ejemplo, el Fire TV Stick 4K Select). Ahí no se pueden instalar archivos APK. Usa el navegador **Silk** (ver más abajo).
- Cómo saber cuál tienes: **Ajustes > Mi Fire TV > Acerca de** muestra la versión del sistema.

> El APK se ha probado en un Fire TV Stick con Fire OS 6 (Android 7.1). En otros modelos debería ir igual, pero no está comprobado.

### Opción A: instalar el APK con Downloader (recomendada)

Necesitas la dirección web del archivo APK de Tinta TV (te la da quien lo haya preparado) y el mando del Fire TV.

**Paso 1. Instala Downloader.** En la pantalla de inicio busca **Downloader** (icono naranja) y pulsa **Obtener**.

**Paso 2. Activa «Opciones para desarrolladores».** En muchos Fire TV está oculta:

1. Ve a **Ajustes > Mi Fire TV > Acerca de**.
2. Sitúate sobre el nombre del aparato (por ejemplo «Fire TV Stick») y pulsa el botón central del mando **siete veces seguidas**. Aparece un aviso de que ya eres desarrollador.
3. Vuelve atrás: en **Ajustes > Mi Fire TV** ya aparece **Opciones para desarrolladores**.

**Paso 3. Permite instalar apps de fuera de la tienda.**

- **Fire OS 7 y 8** (los más nuevos): en **Opciones para desarrolladores** entra en **Instalar apps desconocidas**, busca **Downloader** y ponlo en **Activado**.
- **Fire OS 5 y 6** (los antiguos): en **Opciones para desarrolladores** activa **Apps de orígenes desconocidos** (para todas) y confirma el aviso.
- Si no lo encuentras, no pasa nada: la primera vez que Downloader intente instalar, Fire OS te llevará a esa pantalla.

**Paso 4. Descarga e instala.**

1. Abre **Downloader**. En el campo **URL** escribe la dirección del APK de Tinta TV con el teclado en pantalla y pulsa **Ir**.
2. Cuando termine de descargar, pulsa **Instalar**.
3. Al acabar, elige **Hecho** (no «Abrir» todavía) y, si te lo ofrece, **Eliminar** el archivo para liberar espacio.
4. Tinta TV aparece en tus aplicaciones. Si no lo ves enseguida, mira al final de la lista **Tus aplicaciones y canales**.

**Paso 5 (recomendado).** Vuelve a **Opciones para desarrolladores** y desactiva el permiso de Downloader. Así nada más puede instalarse sin que lo notes.

Con el mando: **Atrás** sube un nivel dentro de Tinta TV (cierra el canal, vuelve a la lista). En la pantalla principal hay que pulsarlo **dos veces** para salir.

#### Si tu APK abre la web de Tinta TV (actualizaciones sin reinstalar)

Quien prepara el APK puede conectarlo a la dirección web donde publica Tinta TV. Entonces **no hace falta reinstalar el APK para tener las mejoras**: se publica la versión nueva en la web y el APK la usa la próxima vez que abras la app (si dejas la app abierta en segundo plano, se actualiza al volver pasados 30 minutos). Solo hay que reinstalar el APK si cambia algo del propio APK (por ejemplo permisos o funciones nativas) o la dirección de la web.

- **Sin conexión con esa web** (sin internet o web caída), la app **no muestra una página de error**: abre la versión instalada y avisa un momento: «Sin conexión con la web de Tinta TV: usando la versión instalada». El botón **Reintentar** del aviso vuelve a probar la web.
- **El código de aparato no cambia**, abra la app la web o la versión instalada: es el mismo que anotaste en tu Gist.
- **Las listas sí son distintas** en cada una: tus listas viven en la web; la versión instalada (solo de reserva) empieza vacía, con la lista demo. Si tienes la **configuración remota** activa, vuelve a bajarse tus listas sola cuando haya internet. Cuando la web vuelva, vuelves a ver las tuyas.

### Opción B: sin APK, con el navegador Silk

Vale también para los Fire TV con Vega OS.

1. Abre **Silk** (el navegador de Amazon) y escribe la dirección web (https) donde esté publicado Tinta TV.
2. Guárdala como favorito para volver más rápido.

Funciona igual, con las limitaciones de un navegador (ver [problemas frecuentes](#7-problemas-frecuentes): descargas bloqueadas y canales `http://`). Los datos de Silk y los del APK **no se comparten**: son dos Tinta TV distintos, cada uno con su propio código de aparato.

---

## 2. Instalar en el iPhone

### Opción A: la app (recomendada)

Reproduce los canales `http` de los proveedores, que Safari bloquea. Se instala desde un Mac con **Xcode** y una cuenta de Apple normal, gratis:

1. En Xcode, **Settings > Apple Accounts**: entra con tu cuenta de Apple.
2. Conecta el iPhone con el cable, desbloquéalo y pulsa **Confiar**.
3. En el iPhone, **Ajustes > Privacidad y seguridad > Modo de desarrollador**: actívalo y reinicia.
4. Instálala con `scripts/iphone.sh preparar` y `~/Library/TintaBuild/iphone/iphone.sh instalar`.
5. La primera vez, en **Ajustes > General > VPN y gestión de dispositivos**, confía en tu cuenta.

Con una cuenta gratuita, Apple la hace caducar a los **7 días**: se repite el paso 4 y las listas siguen ahí. También puede renovarla el Mac solo: `iphone.sh renovar`, lanzado varias veces al día por una tarea de macOS, la renueva cuando quedan menos de 3 días, si el Mac está encendido y ve el iPhone. Al abrir un canal, una película o una serie la pantalla se pone sola en horizontal. Las películas MKV no se ven en el iPhone.

### Opción B: aplicación web

Se instala desde Safari. Solo sirve para listas que den los canales por `https`.

1. Hace falta que Tinta TV esté publicado en una dirección que empiece por **https://** (con candado). Si empieza por `http://`, no se puede instalar.
2. Abre esa dirección en **Safari** (no en otro navegador).
3. Pulsa **Compartir** (el cuadrado con la flecha hacia arriba).
4. Elige **Añadir a pantalla de inicio** y pulsa **Añadir**.
5. Abre Tinta TV desde el nuevo icono de tu pantalla de inicio.

**Dato que sorprende: Safari y el icono instalado tienen datos separados.** Lo que importes en Safari no aparece en la app del icono, ni al revés. Tampoco comparten el código de aparato. Para pasar listas de uno a otro:

- En el que tiene las listas: **Añadir lista > Traspaso QR > Mostrar QR** y **Copiar enlace**.
- En la app del icono: **Añadir lista > Traspaso QR > Pegar enlace de traspaso** y pega el enlace.

Esto es porque al escanear un QR con la cámara se abre Safari, no el icono.

---

## 3. Varias listas en un mismo aparato

Cada aparato puede guardar **hasta 10 listas** (por ejemplo, «Casa», «Deportes», «Prueba»). Solo una está **Activa** a la vez: es la que ves en los canales.

| Quiero… | Dónde |
| --- | --- |
| Ver mis listas | Tele: barra izquierda **Listas**. Móvil: toca el nombre de la lista arriba (cuadro **Tus listas**) y elige **Gestionar** |
| Añadir otra | **Añadir lista** (pestañas **URL**, **Pegar texto**, **Xtream**, **Archivo**, **Demo**, **Traspaso QR**) |
| Cambiar la activa | En la tarjeta de la lista, botón **Usar esta lista**. En el móvil, basta tocarla en el cuadro **Tus listas** |
| Renombrarla | **Renombrar** (hasta 60 caracteres) |
| Actualizarla | **Actualizar** (vuelve a descargarla; si hay una descarga en marcha el botón pasa a **Cancelar actualización**) |
| Borrarla | **Borrar**, confirma en **Borrar lista**. Durante **6 segundos** aparece **Deshacer** y la recupera tal cual (canales, favoritos y recientes) |

Con 10 listas ya no deja añadir más: borra alguna primero.

### Ocultar o borrar grupos

Una lista grande puede traer cientos de grupos que no quieres. Quitarlos hace que la app vaya más ligera.

- **Gestionar grupos** (en **Listas**, en la tarjeta de la lista activa): marca los grupos que quieres ver y pulsa **Aplicar**. Hay atajos **Mostrar todos**, **Ocultar todos menos…** y **Borrar grupos…**
- Sobre un grupo concreto: **Ocultar grupo** o **Mostrar grupo**, y **Borrar grupo…**
- **Ocultar** es reversible: los grupos ocultos se recuperan en **Grupos ocultos**. Un grupo oculto no sale en Todos, ni en la búsqueda, ni en el reproductor.
- **Borrar** quita los canales de verdad y **no vuelven al actualizar la lista**. Pide confirmación y deja 6 segundos para **Deshacer**.

---


### Qué se ve al abrir y el último canal

Al abrir Tinta TV **siempre** ves la pantalla de inicio, sin que empiece ningún vídeo. En la tele, si activas en **Ajustes > Reproducción** «Al entrar en TV en directo, poner el último canal en la vista previa», al entrar en **TV en directo** la **vista previa** (la columna de la derecha) empieza con el último canal que viste y el foco queda en su fila; pulsa **OK** para verlo a pantalla completa. En el móvil no hay vista previa: ese ajuste no aparece y no se reproduce nada al abrir.

### La pantalla de canales en la tele

- **Izquierda:** Todos, Favoritos, Recientes, Buscar y los grupos de tu lista.
- **Centro:** los canales, con número, logo y una estrella en los favoritos.
- **Derecha:** el vídeo, qué dan ahora y la programación. Debajo están los días de guía (ayer, hoy y mañana): desde un programa, pulsa → para llegar a ellos.
- **OK** pone el canal en pequeño; **OK** otra vez, a pantalla completa. **Mantén pulsado OK** sobre un canal para marcarlo o quitarlo de favoritos (la tecla ☰, la de las tres rayas, hace lo mismo). Arriba a la derecha siempre pone qué hace cada tecla.
- El orden de los canales se cambia en **Ajustes > Pantalla**.

### Si un canal no funciona

Muchos canales vienen repetidos en varias versiones (SD, HD, FHD…). Tinta TV reintenta primero la que has puesto. Si no da imagen, o se para 3 veces en 5 minutos, pasa a **otra versión del mismo canal**, nunca a un canal distinto. Prueba cada una una sola vez; si ninguna va, se para y te lo dice. Se apaga en **Ajustes > Reproducción**.

Con el botón **Versiones** (en el reproductor o debajo de Favoritos) puedes pulsar **Comprobar versiones**: las prueba de una en una, unos 10 segundos cada una, y las ordena de mejor a peor.

### Actualización automática de las listas

Las listas por URL y Xtream se actualizan solas una vez al día, al abrir la app o mientras está abierta. Los favoritos y los recientes se conservan. Si la suscripción caduca en 15 días o menos, el inicio te avisa.


### Películas y series

Si tu lista es de tipo **Xtream** y tu proveedor las incluye, en el inicio aparecen **Películas** y **Series**.

- A la izquierda están las categorías; a la derecha, los carteles. Arriba puedes buscar por título. La categoría de adultos sale la última y no aparece en las búsquedas.
- En la ficha pulsa **Ver**. En las series, al acabar un episodio empieza el siguiente.
- Mientras la ves: **izquierda** retrocede 10 segundos, **derecha** avanza 30, y **OK** muestra los controles (pausa, saltos, subtítulos y audio). Con los controles a la vista, **arriba** entra en la barra de avance para moverte más deprisa y **abajo** vuelve a los botones.
- Si la dejas a medias, la encuentras abajo en el inicio y en **Seguir viendo**, y sigue donde estaba.
- En la tele hace falta la versión **1.1.0** o posterior de la app (APK). En un navegador solo se ven los títulos cuyo formato admita ese navegador.

### Guía y deportes

En **Guía** ves qué dan ahora y más tarde: flechas para moverte, **OK** para verlo. Arriba puedes buscar un programa o un equipo. En **Elegir deportes** marcas tus competiciones y solo esas salen en el inicio.

### Deportes en el inicio

El inicio enseña **solo lo que se juega hoy** de las competiciones que marques, desde las 00:00 hasta las 24:00: primero lo que está en juego, luego lo que falta y al final lo que ya ha terminado, con la etiqueta «Terminado». No salen repeticiones ni nada de otro día; lo de los próximos días está en **Ver deportes**. La guía no trae marcadores, así que no se ve el resultado.

### Tema

En **Ajustes > Pantalla > Tema**, **Sistema** cambia solo entre «Tinta y papel» y «Alto contraste»:

- **En el iPhone**, cuando pasa a modo oscuro. Para que sea al ponerse el sol: **Ajustes > Pantalla y brillo > Automático** y, en Opciones, **De la puesta de sol al amanecer**. Es el mismo horario que puede llevar Night Shift, que ninguna app puede leer.
- **En la tele**, al ponerse y al salir el sol. Lo calcula con la fecha y la zona horaria del aparato.

### Temporizador

En el reproductor, **Temporizador** para la emisión al cabo del tiempo que elijas o al acabar el programa. Avisa un minuto antes.

## 4. Listas a distancia, sin tocar el aparato

Escribir direcciones y contraseñas con el mando es un suplicio. Tinta TV ofrece **tres caminos** (más un panel para el ordenador, al final) para añadir, cambiar o borrar listas desde otro sitio. Todos están en la pantalla **Gestión a distancia**:

- Tele o móvil: **Listas > Gestión a distancia**, o **Ajustes > Abrir gestión a distancia**.

### Primero: el código del aparato (por qué no se usa la dirección MAC)

Cada aparato con Tinta TV tiene un **código corto**, por ejemplo **K7QD-M2XP**. Lo ves en **Gestión a distancia**, en el panel **Este aparato** (también tiene **Copiar identificador** y **Guardar nombre**, para poner un nombre como «Fire TV salón»).

- Sirve para decir **a qué aparato** va un cambio. Un enlace hecho para K7QD-M2XP no hace nada en ningún otro aparato (muestra «Enlace para otro aparato» y no cambia nada).
- No es una contraseña: es solo una dirección. Aun así, no hace falta repartirlo.
- Es fácil de dictar: 8 caracteres sin letras confusas (no hay 0, O, 1, I ni L).
- Cada instalación tiene el suyo: **el APK, Silk, Safari y el icono del iPhone son aparatos distintos**.
- «Borrar todos los datos» **no** lo cambia. Solo **Regenerar identificador…** lo cambia (los enlaces y archivos que usaban el anterior dejan de valer).

**¿Y la dirección MAC?** Otras aplicaciones de IPTV identifican tu aparato por la MAC porque dependen de un **servidor del proveedor** que apunta «la MAC tal tiene esta lista». Tinta TV **no tiene servidor**: no hay nadie que guarde esa relación. Además, una app no puede leer la MAC de un iPhone, ni en muchos Android recientes. Por eso Tinta TV usa su propio código.

### Camino a) Enlace o QR dirigido a un aparato

**Cuándo usarlo:** un cambio puntual (añadir una lista, corregir una contraseña, quitar una lista) en un aparato concreto, sobre todo si el destino es un móvil. Si el destino es un Fire TV con APK, mira antes los caminos b y c: teclear un enlace largo con el mando es incómodo.

**Cómo hacerlo:**

1. **Apunta el código** del aparato destino (en su **Gestión a distancia > Este aparato**). Otra forma: en el destino pulsa **Mostrar QR de este aparato** y escanéalo desde el móvil con Tinta TV; te ofrece **Preparar un enlace para él**. Ese QR solo lleva el código, nunca contraseñas.
2. En un aparato con Tinta TV, abre **Gestión a distancia** y baja a **Enlaces y QR dirigidos a otro aparato**.
3. En **Aparato destino** escribe el código (o `*` para «cualquier aparato», que sigue pidiendo confirmación).
4. Elige la **Acción**:
   - **Añadir**: elige **URL de lista** o **Xtream** y rellena los datos (con **Xtream**: servidor, usuario y contraseña). El nombre es opcional.
   - **Modificar**: indica qué lista (ver más abajo) y rellena **solo lo que cambia**. Si cambias la dirección o las credenciales, escribe **todos** los datos del origen.
   - **Borrar**: indica qué lista.
5. Para poder modificar o borrar luego, **ponle una «Referencia»** al añadirla: un nombre corto sin espacios (letras, números, punto, guion o guion bajo, hasta 40), por ejemplo `casa-1`. Si no, puedes localizar la lista por su **URL actual**, o por **Servidor actual (Xtream)** y **Usuario actual (Xtream)**.
6. Pulsa **Crear enlace y QR**. Sale el QR y el enlace, con **Copiar enlace** y **Ocultar**.
7. Para crear enlaces, la app necesita saber su propia dirección web. Si lo pide, escríbela en **Ajustes > Mostrar opciones avanzadas > Dirección pública de la app** (no hace falta si usas Tinta TV desde su web https).

**Abrirlo en el aparato destino** (tiene que ser **allí**; en otro no hace nada):

- **iPhone o móvil con Tinta TV en el navegador:** escanea el QR con la cámara. Se abre la web de Tinta TV.
- **iPhone con el icono instalado:** el QR abre Safari, no el icono. Copia el enlace y pégalo en el icono: **Añadir lista > Traspaso QR > Pegar enlace de traspaso**.
- **Fire TV con Silk:** escribe el enlace en Silk. Es largo, así que ayúdate de la app **Fire TV** de Amazon en el móvil, que permite escribir en la tele con el teclado del móvil.
- **Fire TV con APK:** el APK no se abre desde un enlace; hay que pegarlo en **Añadir lista > Traspaso QR > Pegar enlace de traspaso**. Si no puedes escribirlo o pegarlo cómodamente, usa el camino b o c.
- **No uses acortadores de enlaces públicos** con enlaces que llevan contraseña: el servicio vería la contraseña.

Al abrirlo, el aparato **te enseña qué va a cambiar** (sin mostrar la contraseña) y solo lo hace si confirmas con **Añadir lista**, **Aplicar cambios** o **Borrar lista** (este último **no se puede deshacer**; **Cancelar** viene marcado de partida).

**Límites:** el enlace entero no puede pasar de **1.500 caracteres**. Si se pasa, la app dice «Lista grande: usa archivo o pegar» o te sugiere usar la configuración remota. Dentro del enlace: nombre hasta 60 caracteres, dirección hasta 1.200, servidor hasta 260, usuario y contraseña hasta 200 cada uno.

### Camino b) Archivo de configuración remota (Gist secreto de GitHub)

**Cuándo usarlo:** quieres **mantener varias listas al día** en uno o varios aparatos desde el móvil, sin repetir enlaces. Editas un archivo y los aparatos lo aplican solos. Es el camino más cómodo para el Fire TV.

La idea: un archivo de texto (JSON) en la nube, que **tú** controlas, dice qué listas tiene cada aparato. Cada aparato lo consulta y se pone igual. **Sin servidor de Tinta TV.**

**Paso 1. Crea el archivo (Gist).** Necesitas una cuenta gratuita de GitHub.

1. Entra en <https://gist.github.com> desde el móvil o el ordenador.
2. En **Filename** escribe `tinta-tv.json`.
3. Pega el contenido (ejemplo abajo). En Tinta TV puedes empezar de una plantilla: **Gestión a distancia > Plantilla del archivo JSON > Copiar plantilla**; ya lleva el código de ese aparato.
4. Pulsa el botón verde, y elige **Create secret gist** (secreto), **no** el público.

**Paso 2. Copia la dirección «raw».**

1. Abre el Gist y pulsa **Raw** (arriba a la derecha del archivo).
2. Copia la dirección de la barra del navegador. Se parece a `https://gist.githubusercontent.com/usuario/…/raw/…/tinta-tv.json`.
3. **Quita el trozo largo de letras y números** que va entre `/raw/` y `/tinta-tv.json` (es una versión fija; si lo dejas, la app seguirá leyendo la versión antigua). Debe quedar `https://gist.githubusercontent.com/usuario/…/raw/tinta-tv.json`.
   Alternativa: pega la dirección normal del Gist (`https://gist.github.com/usuario/…`); Tinta TV la convierte sola si el Gist tiene un único archivo.

**Paso 3. Pégala en el aparato.**

1. En el aparato: **Gestión a distancia > Configuración remota**. Pega la dirección en **Dirección https del archivo** y pulsa **Guardar y comprobar**.
2. Debe empezar por `https://`.
3. En el Fire TV con APK puedes ahorrarte teclear: **Gestionar desde el móvil** (camino c) para pegar la dirección, o usa la app **Fire TV** del móvil.

**Paso 4. Mira que ha funcionado.** El cuadro de estado indica **Última comprobación**, **Resultado** y **Próximo intento**. Si todo va bien: «Aplicado» y un resumen del tipo «Añadidas 2 · Actualizadas 0 · Borradas 0». Si falla, dice por qué («No es un JSON de Tinta TV», «Falta "canal": 1»…).

**Ejemplo de archivo.** Es un archivo real: lo comprueba una prueba automática del proyecto.

```json
{
  "canal": 1,
  "devices": {
    "K7QD-M2XP": {
      "lists": [
        { "ref": "casa", "name": "Casa", "type": "url", "url": "https://example.com/lista.m3u" },
        {
          "ref": "deportes",
          "name": "Deportes",
          "type": "xtream",
          "host": "servidor.example.com:8080",
          "username": "mi_usuario",
          "password": "mi_contraseña",
          "groupsHidden": ["Adultos", "Radio"]
        }
      ]
    },
    "P4RT-8NWB": {
      "lists": [
        { "ref": "casa", "name": "Casa (dormitorio)", "type": "url", "url": "https://example.com/lista.m3u" }
      ]
    },
    "*": {
      "lists": [
        { "ref": "publica", "name": "Públicas", "type": "url", "url": "https://example.com/publicas.m3u" }
      ]
    }
  }
}
```

Cómo leerlo:

- `"canal": 1` es obligatorio (versión del formato).
- Cada aparato tiene su bloque, identificado por su código. El bloque `"*"` vale para **todos** los aparatos; si la misma `ref` está en los dos, gana la del aparato.
- Cada lista lleva: `ref` (nombre interno estable), `name` (cómo la verás), `type` (`"url"` o `"xtream"`) y sus datos (`url`, o `host` + `username` + `password`). Opcional: `groupsHidden`, la lista de grupos a ocultar (hasta 200).
- Aquí el aparato **K7QD-M2XP** quedaría con 3 listas: «Casa», «Deportes» y «Públicas».

**Añadir, cambiar y borrar editando el Gist** (en el Gist, pulsa **Edit**, cambia y guarda con **Update secret gist**; vale desde el móvil):

- **Añadir:** copia un bloque de lista con una `ref` nueva.
- **Cambiar:** modifica `name`, `url`, o las credenciales, manteniendo la **misma `ref`**. Si cambias la dirección o las credenciales, Tinta TV vuelve a descargar la lista; **si falla, no toca nada**.
- **Borrar:** **quita la lista del archivo** (su `ref`). En el aparato se borra, **sin posibilidad de deshacer**. Un bloque con `"lists": []` borra todas las que vienen del archivo.

Reglas que protegen tus cosas:

- Solo se tocan las listas que **vienen del archivo**. Las que añadiste a mano o con un enlace o QR no se borran nunca ni se modifican desde el archivo: si una `ref` del archivo coincide con la de una de ellas, esa entrada se **ignora** y el estado lo avisa (usa otra `ref`).
- Las direcciones del archivo no pueden llevar `usuario:clave@` delante del servidor ni la barra invertida `\`: se rechazan. Si tu lista necesita usuario y contraseña, usa el tipo `xtream` o los parámetros de la propia dirección.
- Para el archivo JSON, `http://` solo vale en tu red local o en `localhost`; en Internet hace falta `https://`.
- Si el código del aparato no aparece en el archivo (por ejemplo, un error al escribirlo) **y no hay bloque `"*"`**, **no se cambia nada** y el estado dice «Sin sección para este aparato».
- Máximo **10 listas** por aparato. Si no caben, avisa y se salta las que sobran.
- El archivo no puede pasar de **256 KB**, y cada `ref` lleva de 1 a 40 caracteres (letras, números, punto, guion, guion bajo).
- GitHub puede tardar unos minutos en servir un cambio recién guardado.

**¿Cada cuánto se aplica?**

- Al abrir Tinta TV (a los pocos segundos) y **cada cierto tiempo mientras esté abierto**. Por defecto cada **60 minutos**; en **Comprobar cada** puedes poner **entre 15 minutos y 6 horas**.
- Si pulsas **Comprobar ahora** se hace al instante.
- Si no hay cambios en el archivo, no hace nada. Si Tinta TV está cerrado, no consulta: lo hará al abrirlo.
- Por defecto **pide confirmación**: sale el cuadro **Cambios en tus listas** con lo que va a pasar y los botones **Rechazar** y **Aplicar cambios**. Si lo rechazas, no te vuelve a preguntar por ese mismo cambio hasta que pulses **Comprobar ahora**. Si estás viendo un canal, no te interrumpe: avisa con un mensaje y el botón **Revisar**.
- Si prefieres que se aplique solo, apaga **Pedir confirmación antes de aplicar**. Con la confirmación apagada, **cualquiera con acceso al archivo cambia tus listas sin que lo notes**: úsalo solo si el archivo está bien protegido.
- Debajo hay un registro con los **Últimos 10 sucesos**. **Quitar** desactiva la configuración remota.

### Camino c) Desde el móvil, en la misma wifi (solo APK)

**Cuándo usarlo:** estás en casa con el móvil y la tele y quieres añadir o corregir una lista **sin teclear con el mando**. Solo existe en el **APK de Android o Fire TV**. En Silk, Safari o el iPhone no está (una web no puede abrir un servidor), y ahí la pantalla lo explica.

1. Conecta el móvil a la **misma wifi** que la tele.
2. En la tele: **Gestión a distancia > Gestionar listas desde el móvil > Gestionar desde el móvil (misma wifi)**.
3. La tele muestra una **dirección** (del tipo `http://192.168.1.20:8090`, con puerto entre 8090 y 8099), un **QR** y un **PIN de 6 dígitos**.
4. En el móvil, escanea el QR (o escribe la dirección en el navegador) y escribe el PIN.
5. Verás tus listas (nombre, tipo y número de canales; **nunca** contraseñas) y podrás **Renombrar**, **Cambiar credenciales** (en las Xtream), **Borrar** o **Añadir** una lista por URL o Xtream.
6. **Cada cambio se confirma en la tele** («El móvil … quiere añadir …. ¿Aceptar?») con **Rechazar**, **Aceptar** o **Aceptar y confiar en este móvil durante esta sesión**.

Se apaga con **Detener**, al salir de la pantalla o de la app y, en cualquier caso, a los **10 minutos**. Nunca arranca solo. Si un móvil falla 5 veces el PIN, **ese móvil** queda bloqueado 60 segundos (los demás pueden seguir entrando). Si entre todos los equipos de la red fallan 30 veces en 10 minutos, la tele genera un PIN nuevo, cierra las sesiones y te avisa en pantalla.

**Aviso:** esta conexión **no va cifrada** (es `http`). Cualquiera que esté en tu wifi podría ver el PIN y lo que escribas. Úsala solo en tu wifi de casa y detenla al terminar.

### Gestionar las listas desde el ordenador

**Cuándo usarlo:** tienes varios aparatos y quieres **editar sus listas en una pantalla grande**, con formularios, sin escribir JSON a mano. Es el camino b) con un panel encima: no hay servidor propio, el panel lee y escribe **tu Gist secreto** con la API de GitHub y los aparatos siguen ese archivo como siempre.

1. **Crea el Gist** una vez (ver «Paso 1» del camino b); el archivo se llama `tinta-tv.json`.
2. **Crea un token clásico de GitHub**: abre <https://github.com/settings/tokens/new>, ponle un nombre («Tinta TV panel»), elige la caducidad que prefieras y marca **solo** el permiso `gist`. Pulsa **Generate token** y copia el texto (empieza por `ghp_`; GitHub solo lo enseña una vez).
3. **Abre el panel** en el ordenador: `https://TU-USUARIO.github.io/tinta-tv/#panel` (la dirección de tu web publicada seguida de `#panel`). En el móvil también funciona.
4. Pega **el token** y **el id o el enlace del Gist**, y escribe la **Contraseña del archivo**. Si es la primera vez (el archivo aún está en claro), **escríbela dos veces** (mínimo 8 caracteres) para crearla: al guardar, el panel **cifra** el archivo con ella. Si el archivo ya está cifrado, basta con escribirla una vez. Pulsa **Conectar**. El token y el id se guardan **solo en ese navegador**; la contraseña **solo si marcas «Recordar la contraseña en este ordenador»** (si no, te la pide cada vez). **Olvidar este ordenador** lo borra todo.
5. Añade un **aparato** con su código (el de **Gestión a distancia > Este aparato**) y, si quieres, un nombre. Hay una entrada especial, **Todos los aparatos**, con listas que reciben todos.
6. Dentro de cada aparato: **Añadir lista M3U** (URL) o **Añadir lista Xtream** (servidor con `http://` o `https://` y puerto opcional, usuario y contraseña con botón **Mostrar**). Puedes renombrar y quitar listas. En **Opciones avanzadas** están los grupos ocultos y la referencia estable (se genera sola; no la cambies si la lista ya está en un aparato).
7. Pulsa **Guardar cambios**. Antes de escribir, el panel vuelve a leer el archivo: si alguien lo cambió desde que lo cargaste, **no guarda** y te ofrece recargar. Tras guardar, **los aparatos lo aplicarán al abrir la app o en su próxima comprobación (hasta 1 h; el enlace tarda hasta 5 min en actualizarse)**.

**Contraseña del archivo.** El archivo del Gist se guarda **cifrado** (AES-256, con la contraseña que elegiste): sin ella, quien tenga la dirección solo ve un bloque ilegible. En el panel, la tarjeta **Contraseña del archivo** permite **cambiarla** (escríbela dos veces y pulsa **Guardar cambios**: se vuelve a cifrar). Si la cambias o la olvidas, **cada aparato necesita la nueva**: tendrás que escribirla otra vez en su pantalla **Gestión a distancia**. **Si olvidas la contraseña no se puede recuperar**: crea otra: en GitHub, edita el Gist y deja el archivo con `{"canal":1,"devices":{}}`, conéctalo desde el panel (te pedirá crear una contraseña nueva), vuelve a añadir tus listas y escribe la contraseña nueva en cada aparato.

**Conectar un aparato nuevo.** En el panel, elige el aparato y mira **Conectar este aparato**: hay un **QR** y un enlace. Ábrelos en ese aparato (o escanea el QR con él): te pedirá confirmación y dejará puesta la dirección del archivo en su **Configuración remota**. Si el archivo está cifrado, el aparato necesita además la contraseña: o la escribes allí (ver más abajo), o marcas en el panel **Incluir la contraseña del archivo en el enlace y el QR** (viene **desmarcada**; con ella, quien vea el enlace o el QR puede leer el archivo, así que no lo compartas y úsalo solo para configurar). Si el aparato es una tele sin teclado, el panel muestra la **dirección grande** para escribirla a mano en **Ajustes > Gestión a distancia > Configuración remota**.

**Poner la contraseña en la tele (o en el móvil).** En el aparato: **Ajustes > Gestión a distancia > Configuración remota**, campo **Contraseña del archivo** (en la tele se escribe con el teclado en pantalla; **Mostrar** enseña lo escrito). Pulsa **Guardar contraseña y comprobar**. Queda guardada **solo en ese aparato** y no entra en las copias de seguridad; **Quitar contraseña** la borra. Si el archivo está cifrado y falta la contraseña, o es incorrecta, el aparato lo dice (**El archivo está protegido: escribe la contraseña en Gestión a distancia**) y **no toca tus listas**. Los archivos antiguos en claro siguen funcionando sin contraseña.

**Si algo falla**, el panel lo dice en castellano: contraseña incorrecta, token incorrecto o caducado, token sin el permiso `gist`, Gist no encontrado, sin conexión con GitHub, o límite de peticiones (espera unos minutos).

**Aviso honesto:** un Gist «secreto» no está listado, pero **quien tenga su enlace (incluido el «raw» que siguen los aparatos) puede descargarlo**. Si lo has cifrado con el panel, solo verá datos ilegibles (la seguridad depende de que la contraseña sea larga y no se use en otro sitio); si sigue en claro, verá las **contraseñas** de tus listas Xtream. No compartas ese enlace. El token da acceso a tus Gists: no lo pegues en ningún otro sitio y usa una caducidad corta si el ordenador no es solo tuyo.

### ¿Cuál elijo?

| Quiero… | Camino |
| --- | --- |
| Un cambio suelto y ya, en un móvil | a) enlace o QR |
| Mantener las listas de varios aparatos al día | b) archivo (Gist), o el panel del ordenador |
| Editar las listas de todos los aparatos desde el ordenador, con formularios | panel de control (`#panel`) |
| Corregir algo en el Fire TV, estando en casa | c) desde el móvil, o b) |
| Cambiar un aparato que está en otra casa | b) archivo (Gist) |

---

## 5. Copias de seguridad

En **Ajustes > Mostrar opciones avanzadas > Copia de seguridad**:

- **Exportar copia**: guarda un archivo `.json` con listas, canales, favoritos, recientes y ajustes.
- **Importar copia** o **Pegar copia**: lo recupera. **Reemplaza todo lo que tienes.**
- **Exportar lista activa (.m3u)**: una lista limpia que otras apps también entienden.

**Con o sin contraseñas.** Si tienes listas Xtream, al exportar aparece **La copia incluye datos privados** con tres opciones:

- **Exportar sin contraseñas** (la recomendada): omite por completo las listas Xtream (cada canal Xtream lleva usuario y contraseña dentro) y limpia las claves de las direcciones de las demás. Es la que puedes guardar o enviar con tranquilidad. Al restaurarla, tendrás que volver a añadir las listas Xtream.
- **Exportar con contraseñas**: lo guarda todo, **con las contraseñas escritas legibles**. Guárdala en un sitio privado.
- **Cancelar**.

Dónde queda el archivo: en el **iPhone**, en **Archivos > Descargas** (o en la hoja **Compartir** si usas el icono); en **Silk**, en la carpeta **Download**; en el **APK**, se abre la hoja de compartir del sistema o se copia al portapapeles.

---

## 6. AirPlay: del iPhone a la tele

Si tu tele o aparato admite **AirPlay** (un Apple TV, o muchas teles recientes), puedes ver el canal en la tele desde el iPhone.

1. Abre un canal en el iPhone (con Safari o el icono instalado).
2. En el reproductor pulsa el botón **AirPlay** y elige la tele. El botón solo aparece si el iPhone detecta un destino.
3. Mientras dura, la pantalla indica «Reproduciendo en otra pantalla (AirPlay)».

**Limitación:** funciona solo cuando el canal se reproduce con el **HLS nativo** de Safari. Si Tinta TV ha tenido que usar su reproductor de reserva (hls.js), el iPhone no puede enviarlo y la app avisa: «AirPlay solo funciona con HLS nativo: este canal usa hls.js y no se podrá enviar.» No existe en el Fire TV ni en el APK.

---

## 7. Problemas frecuentes

| Qué ves | Qué pasa y qué hacer |
| --- | --- |
| «Tu proveedor bloquea la descarga desde navegador: importa el archivo o pega el texto» | El navegador (Silk, Safari) no deja descargar esa lista (CORS). Importa el archivo o pega el texto. El **APK** no tiene este problema. |
| «Sin conexión con la web de Tinta TV: usando la versión instalada» (solo APK conectado a la web) | La app no pudo abrir su web (sin internet, o la web está caída) y abrió la copia que lleva dentro. Tus listas de la web no se ven ahí, pero el **código de aparato** es el mismo. Pulsa **Reintentar** o ábrela más tarde. |
| «Este canal usa http:// y la página está en https://…» | Una web https no puede reproducir canales `http://`. Prueba un canal https, o usa el **APK**, que sí lo permite. |
| «Ese enlace de Drive no es de descarga directa» | Google Drive te devolvió una página en vez del archivo. En Drive: **Compartir > Cualquier persona con el enlace**, o descarga el archivo e impórtalo. Dropbox (con `dl=1`) y GitHub raw valen. |
| En el Fire TV no encuentro mi memoria USB | El selector de archivos puede no verla. Usa **URL**, **Pegar texto**, o un enlace/QR. |
| La lista Xtream tarda o falla al añadirla | Tinta TV usa la API del servidor (cuenta, categorías, canales) y muestra el progreso; con listas de decenas de miles de canales puede tardar un minuto o más (límite 120 s, con botón **Cancelar**). Los mensajes distinguen: servidor que no responde, usuario o contraseña incorrectos, cuenta caducada o desactivada, API bloqueada y respuesta demasiado grande. Si el servidor no tiene API, se usa la lista M3U clásica (primero HLS `.m3u8`, luego `.ts`) y se avisa. |
| Un canal Xtream no arranca | Tinta TV importa los canales en HLS (`…/live/usuario/clave/12345.m3u8`). Si tu servidor solo ofrece `.ts`, se importa así y se avisa; al reproducir una dirección `.ts` prueba antes la `.m3u8`. Si tu servidor no la ofrece, sale «Formato no soportado o stream no disponible en este dispositivo.» |
| Faltan logos | Los logos vienen de la lista. En el Fire TV hace falta la versión **1.2.0** o posterior de la app (APK) para ver los que van por `http://`, que son la mayoría. En un navegador puede que no salgan. Si el enlace ya no existe, se ven las iniciales del canal. No afecta a la reproducción |
| Mi proveedor exige VPN | Tinta TV **no incluye VPN**. Instala la **app oficial de tu VPN en el propio aparato** (en el Fire TV, desde la tienda de Amazon si existe; en el iPhone, desde el App Store) y conéctala antes de abrir Tinta TV. |
| El enlace dirigido dice «Este enlace es para el aparato…» | El código no es el de este aparato. No se ha cambiado nada. Mira el código en **Gestión a distancia > Este aparato** y crea otro enlace. |
| «Lista grande: usa archivo o pegar» | El enlace de traspaso pasaría de 1.500 caracteres. Usa el archivo (camino b) o importa por archivo o pegando. |
| La configuración remota no cambia nada | Mira el estado: ¿«Sin sección para este aparato»? Revisa el código. ¿Sigue leyendo una versión vieja? Quita el trozo largo de la dirección raw (paso 2) y pulsa **Comprobar ahora**. |

---

## 8. Privacidad y riesgos

- **Qué sale del aparato:** solo lo que tú pides: descargar tu lista o guía y reproducir los canales, directamente desde tu proveedor. No hay cuentas, anuncios ni análisis de uso.
- **Guía automática.** Para saber qué echan ahora y después, la app descarga unas dos veces al día (unos 5 MB) una guía pública de televisión española del proyecto dobleM, alojada en GitHub. No envía nada de tus listas: descarga la guía entera y busca tus canales en el propio aparato. Se apaga en **Guía > Guía automática**.
- **Contraseñas en el QR y en los enlaces.** Un QR o enlace de una lista **Xtream** lleva la **contraseña legible**. Quien lo vea, lo fotografíe o lo reciba por un chat puede usarla. Se muestra solo al pulsar **Mostrar QR** (con aviso); pulsa **Ocultar** al terminar y no lo publiques. Lo que se pega en un chat queda en el chat.
- **Contraseñas en el Gist.** Un Gist «secreto» **no es privado**: nadie lo lista, pero **cualquiera que tenga la dirección puede descargarlo**. Por eso el panel lo guarda **cifrado con la contraseña del archivo**; si aún lo tienes en claro, ábrelo con el panel y guarda para cifrarlo. No compartas la dirección ni la contraseña. Si se filtra: borra el Gist y cambia la contraseña de tus listas en tu proveedor.
- **Contraseñas en el aparato.** Las credenciales Xtream se guardan en el propio aparato, sin cifrar. Quien use tu móvil o tu tele puede acabar viéndolas. **Ajustes > Borrar todos los datos…** las elimina (pide dos confirmaciones).
- **Listas y canales `http`.** La mayoría de servicios IPTV solo ofrecen `http://`: viajan sin cifrar, y quien esté en medio (tu wifi, tu operador) puede ver la dirección y la contraseña. Si tu proveedor ofrece `https://`, úsalo.
- **La gestión desde el móvil (camino c) no va cifrada.** El PIN y lo que escribas viajan en claro por la wifi. Solo en tu wifi de casa, solo unos minutos, y nunca abras esos puertos (8090 a 8099) en el router.
- **APK conectado a la web.** Si el APK abre la web de Tinta TV, esa web puede usar las funciones de la app (descargas, gestión desde el móvil). Quien controle el alojamiento de esa web controla lo que ejecuta tu app: protege esa cuenta con **verificación en dos pasos (2FA)**.
- **Copias.** La copia **con contraseñas** las lleva en claro. Para compartir, usa **Exportar sin contraseñas**.
- **Sin servidor no hay «recuperar»:** si alguien consigue tus credenciales, solo se arregla cambiándolas en tu proveedor.

Para el detalle técnico de seguridad, mira `SECURITY.md`.
