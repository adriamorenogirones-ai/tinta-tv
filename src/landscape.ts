/** En la app de iPhone, pantalla en horizontal mientras hay un canal o una película abiertos (plugin TintaScreen). */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isIOS, isNativeApp } from './platform';

interface ScreenPlugin {
  landscape(o: { on: boolean }): Promise<void>;
}

let plugin: ScreenPlugin | null = null;

export function setLandscape(on: boolean): void {
  if (!isNativeApp() || !isIOS() || !Capacitor.isPluginAvailable('TintaScreen')) return;
  if (!plugin) plugin = registerPlugin<ScreenPlugin>('TintaScreen');
  plugin.landscape({ on }).catch(() => undefined);
}
