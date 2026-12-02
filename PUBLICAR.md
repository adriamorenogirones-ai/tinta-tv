# Publicar Tinta TV en GitHub Pages

Esta guía es para quien nunca ha usado GitHub. Al terminar, Tinta TV estará en una dirección como `https://TU-USUARIO.github.io/tinta-tv/`, gratis y con candado (https). Sustituye `TU-USUARIO` por tu nombre de usuario de GitHub en todo lo que sigue.

Lo que ya está hecho en esta carpeta: el repositorio local, un primer commit y el archivo que publica la web solo (`.github/workflows/pages.yml`). Tú solo creas el repositorio en GitHub y subes la carpeta.

## 1. Cuenta de GitHub

1. Entra en https://github.com y pulsa **Sign up**. Usa tu correo y elige un nombre de usuario (será parte de la dirección de la web).
2. Activa la verificación en dos pasos (2FA): **Settings → Password and authentication → Two-factor authentication**. Es obligatoria en la práctica para subir código, y protege tu cuenta. Guarda los códigos de recuperación en un sitio seguro.

## 2. Crear el repositorio

1. Pulsa el **+** de arriba a la derecha y **New repository**.
2. Nombre: `tinta-tv` (si usas otro, cámbialo en todas partes).
3. Elige **Public**. En una cuenta gratuita, GitHub Pages solo funciona con repositorios públicos (con repositorio privado hace falta un plan de pago).
4. No marques "Add a README", ni `.gitignore`, ni licencia: el repositorio debe estar vacío.
5. Pulsa **Create repository**.

**Qué implica que sea público:** cualquiera puede ver el código de la app. No contiene contraseñas ni listas tuyas: se revisó antes del primer commit y solo hay datos de ejemplo y la lista pública de demostración de iptv-org. Tus listas y credenciales viven en tus aparatos, no en el repositorio. No subas nunca archivos con tus listas ni copias de seguridad `.json`.

## 3. Subir el código

### Opción A: con comandos (Terminal)

Dentro de la carpeta del proyecto (la del primer commit):

```bash
git remote add origin https://github.com/TU-USUARIO/tinta-tv.git
git push -u origin main
```

Git te pedirá iniciar sesión. La contraseña normal ya no vale: usa un **token de acceso personal** (GitHub → Settings → Developer settings → Personal access tokens, con permiso de escritura en el contenido del repositorio) o el inicio de sesión por navegador si tu Git lo ofrece. Si no quieres lidiar con eso, usa la opción B.

El primer commit está firmado con un autor genérico (`Tinta TV <tinta-tv@users.noreply.github.com>`). Si prefieres otro nombre, antes de subir ejecuta:

```bash
git commit --amend --reset-author --no-edit
```

(después de configurar tu nombre y correo con `git config user.name "..."` y `git config user.email "..."`). GitHub ofrece un correo privado del tipo `ID+usuario@users.noreply.github.com` en Settings → Emails.

### Opción B: con GitHub Desktop (sin comandos)

1. Instala GitHub Desktop (https://desktop.github.com) e inicia sesión.
2. **File → Add Local Repository** y elige la carpeta del proyecto.
3. Pulsa **Publish repository**, pon el nombre `tinta-tv`, desmarca "Keep this code private" y confirma.

## 4. Activar Pages

1. En el repositorio, ve a **Settings → Pages**.
2. En **Source** elige **GitHub Actions**. No hay que guardar nada más.
3. Si la primera publicación ya falló por no estar esto activado, ve a la pestaña **Actions**, abre la ejecución fallida y pulsa **Re-run all jobs**.

## 5. Esperar al check verde

1. Pestaña **Actions**: verás la ejecución "Publicar en GitHub Pages". Tarda uno o dos minutos: instala, pasa las pruebas, compila y publica.
2. Cuando salga el tick verde, la web está en `https://TU-USUARIO.github.io/tinta-tv/`. La dirección exacta también aparece en el paso "deploy" y en Settings → Pages.
3. Ábrela en el navegador y en el iPhone (Compartir → Añadir a pantalla de inicio). El QR de traspaso ya apunta a esa dirección.

Si sale una cruz roja, abre la ejecución y mira qué paso falló; el texto del error suele bastar para buscarlo.

## 6. Actualizar la web

Edita lo que quieras, y luego:

```bash
git add -A
git commit -m "Describe el cambio"
git push
```

(O **Commit** y **Push** en GitHub Desktop.) En uno o dos minutos se publica sola. Los aparatos recogen la versión nueva al abrir la app. También puedes lanzar la publicación a mano desde **Actions → Publicar en GitHub Pages → Run workflow**.

## 7. Compilar el APK con esa dirección

El APK de Fire TV puede cargar la web publicada y así recibir las mejoras sin reinstalar. Hace falta JDK 17 y Android SDK (ver README). Con la dirección final, sin barra de más ni redirecciones:

```bash
TINTA_WEB_URL=https://TU-USUARIO.github.io/tinta-tv npm run apk
```

La dirección va dentro del APK: si algún día cambias de usuario o de nombre de repositorio, hay que recompilarlo e instalarlo otra vez. El APK queda en `android/app/build/outputs/apk/debug/app-debug.apk`. Para volver a la configuración "todo dentro" ejecuta `npm run cap:config` sin la variable.

## Dudas frecuentes

- **Sale un 404 al abrir la dirección:** espera un par de minutos tras el check verde, y comprueba que escribiste bien usuario y nombre del repositorio (distingue entre mayúsculas y minúsculas en algunos casos).
- **"Source" no ofrece GitHub Actions:** el repositorio es privado en una cuenta gratuita. Hazlo público en Settings → General → Danger Zone → Change visibility.
- **¿Se publican mis listas?** No. Solo se publica la aplicación. Tus listas se quedan en el aparato donde las añadiste.
