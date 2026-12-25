#!/bin/zsh
# Firma Tinta TV con la cuenta gratuita de Apple que haya en Xcode y la instala en el iPhone (por cable o por la misma wifi).
# Trabaja en una copia fuera del Escritorio, para que también pueda usarla una tarea automática de macOS.
# Uso: scripts/iphone.sh preparar | instalar | comprobar (firma sin instalar) | renovar
# «renovar» es lo que ejecuta launchd varias veces al día: solo actúa cuando quedan menos de 3 días.
set -euo pipefail
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
W="$HOME/Library/TintaBuild/iphone"
if [[ "${1:-}" == preparar ]]; then
  cd "${0:A:h}/.."
  VITE_PUBLIC_URL=https://adriamorenogirones-ai.github.io/tinta-tv/ npm run iphone:sync
  git checkout -- capacitor.config.json
  mkdir -p "$W/node_modules/@capacitor"
  rsync -a --delete ios "$W/"
  rsync -a --delete node_modules/@capacitor/ios "$W/node_modules/@capacitor/"
  cp scripts/iphone.sh "$W/iphone.sh"
  echo "Copia lista en $W"
  exit 0
fi
case "${1:-}" in instalar|comprobar|renovar) ;; *) echo "Uso: $0 preparar | instalar | comprobar | renovar"; exit 2;; esac
cd "$W"
if [[ "$1" == renovar ]]; then
  CADUCA=$(cat caduca 2>/dev/null || echo 0)
  QUEDAN=$(( (CADUCA - $(date +%s)) / 3600 ))
  (( QUEDAN < 72 )) || exit 0
  echo "--- $(date '+%d-%m-%Y %H:%M') quedan $QUEDAN h"
  # Instalar cierra la app: de día se espera a que no esté abierta, salvo que quede menos de un día.
  if (( QUEDAN >= 24 && $(date +%-H) >= 7 )); then
    xcrun devicectl list devices --json-output procesos.json >/dev/null 2>&1 || true
    UDID=$(sed -nE 's/.*"udid" : "([0-9A-F]{8}-[0-9A-F]{16})".*/\1/p' procesos.json | head -1 || true)
    rm -f procesos.json
    if [[ -n "$UDID" ]] && [[ "$(xcrun devicectl device info processes --device "$UDID" --timeout 30 2>/dev/null || true)" == */App.app/App* ]]; then
      echo "La app está abierta: lo dejo para luego"; exit 0
    fi
  fi
  if zsh "$W/iphone.sh" instalar; then exit 0; fi
  # Avisa solo el último día, una vez.
  if (( QUEDAN < 24 )) && [[ "$(cat avisado 2>/dev/null || true)" != "$CADUCA" ]]; then
    osascript -e 'display notification "Conecta el iPhone al Mac con el cable y desbloquéalo." with title "Tinta TV caduca pronto en el iPhone"' || true
    echo "$CADUCA" > avisado
  fi
  exit 1
fi
# Xcode guarda el equipo en una clave u otra según la versión.
EQUIPO=$({ defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier || defaults read com.apple.dt.Xcode IDEProvisioningTeams; } 2>/dev/null | sed -nE 's/.*teamID = "?([A-Z0-9]{10})"?;.*/\1/p' | head -1 || true)
[[ -n "$EQUIPO" ]] || { echo "Falta entrar con el Apple ID en Xcode > Settings > Apple Accounts"; exit 3; }
xcrun devicectl list devices --json-output dispositivos.json >/dev/null
MOVIL=$(python3 -c 'import json; print(next((d["hardwareProperties"]["udid"] for d in json.load(open("dispositivos.json"))["result"]["devices"] if d["hardwareProperties"].get("deviceType")=="iPhone" and d["hardwareProperties"].get("reality")=="physical" and d["connectionProperties"].get("pairingState")=="paired"),""))')
rm -f dispositivos.json
[[ -n "$MOVIL" ]] || { echo "No veo el iPhone: conéctalo y pulsa Confiar"; exit 4; }
# Sin el perfil anterior Xcode pide uno nuevo, que vuelve a durar 7 días.
ID="app.tintatv.player.${EQUIPO:l}"
for p in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"/*.mobileprovision(N); do
  if security cms -D -i "$p" 2>/dev/null | grep -q "$EQUIPO.$ID<"; then rm -f "$p"; fi
done
xcodebuild -quiet -project ios/App/App.xcodeproj -scheme App -configuration Release -destination "id=$MOVIL" -derivedDataPath dd \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration DEVELOPMENT_TEAM="$EQUIPO" PRODUCT_BUNDLE_IDENTIFIER="$ID" build
if [[ "$1" == comprobar ]]; then echo "Firma correcta, sin instalar"; exit 0; fi
xcrun devicectl device install app --device "$MOVIL" dd/Build/Products/Release-iphoneos/App.app >/dev/null
FECHA=$(security cms -D -i dd/Build/Products/Release-iphoneos/App.app/embedded.mobileprovision 2>/dev/null | plutil -extract ExpirationDate raw -o - -)
date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$FECHA" +%s > caduca
echo "Instalada $(date '+%d-%m-%Y %H:%M')"
