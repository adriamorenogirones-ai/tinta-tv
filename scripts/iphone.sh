#!/bin/zsh
# Firma Tinta TV con la cuenta gratuita de Apple que haya en Xcode y la instala en el iPhone (por cable o por la misma wifi).
# Trabaja en una copia fuera del Escritorio, para que también pueda usarla una tarea automática de macOS.
# Uso: scripts/iphone.sh preparar | instalar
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
[[ "${1:-}" == instalar ]] || { echo "Uso: $0 preparar | instalar"; exit 2; }
cd "$W"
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
xcrun devicectl device install app --device "$MOVIL" dd/Build/Products/Release-iphoneos/App.app >/dev/null
echo "Instalada $(date '+%d-%m-%Y %H:%M')"
