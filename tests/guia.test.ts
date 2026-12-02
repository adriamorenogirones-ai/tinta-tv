import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_ENCODED_LENGTH } from '../src/qrPayload';
import { MAX_REMOTE_BYTES, MAX_REMOTE_LISTS, parseRemoteConfig } from '../src/remoteConfig';
import { formatDeviceId, isDeviceId } from '../src/device';
import { MAX_LISTS } from '../src/types';
import { sanitizeSettings } from '../src/settings';

const GUIA = readFileSync('GUIA.md', 'utf8');
const SRC_FILES = ['src/ui/settingsView.ts', 'src/ui/remoteView.ts', 'src/ui/listsView.ts', 'src/ui/importView.ts', 'src/ui/groupsView.ts', 'src/ui/mobile.ts', 'src/ui/playerView.ts', 'src/lanManager.ts', 'src/backup.ts', 'src/qr.ts', 'src/importers.ts', 'src/playerLogic.ts', 'src/airplay.ts', 'src/qrPayload.ts'];
const SRC = SRC_FILES.map((f) => readFileSync(f, 'utf8')).join('\n');

function jsonBlocks(): string[] {
  const out: string[] = [];
  const re = /```json\n([\s\S]*?)\n```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(GUIA)) !== null) out.push(m[1]);
  return out;
}

describe('GUIA.md: ejemplo de configuración remota', () => {
  it('trae al menos un bloque json', () => {
    expect(jsonBlocks().length).toBeGreaterThanOrEqual(1);
  });

  it('cada ejemplo valida contra parseRemoteConfig para todos los aparatos que nombra', () => {
    for (const block of jsonBlocks()) {
      const data = JSON.parse(block) as { devices: { [k: string]: { lists: unknown[] } } };
      const ids = Object.keys(data.devices).filter((k) => k !== '*');
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        expect(isDeviceId(id)).toBe(true);
        expect(formatDeviceId(id)).toBe(id);
        const r = parseRemoteConfig(block, id);
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(r.hasSection).toBe(true);
          const own = data.devices[id].lists.length;
          const shared = data.devices['*'] ? data.devices['*'].lists.length : 0;
          expect(r.lists.length).toBeLessThanOrEqual(own + shared);
          expect(r.lists.length).toBeGreaterThanOrEqual(1);
        }
      }
    }
  });

  it('el primer ejemplo: K7QD-M2XP recibe 3 listas (2 propias + "*"), P4RT-8NWB 2 (la ref compartida del aparato gana)', () => {
    const block = jsonBlocks()[0];
    const a = parseRemoteConfig(block, 'K7QD-M2XP');
    const b = parseRemoteConfig(block, 'P4RT-8NWB');
    expect(a.ok && a.lists.map((l) => l.ref)).toEqual(['publica', 'casa', 'deportes']);
    expect(b.ok && b.lists.map((l) => l.name)).toEqual(['Públicas', 'Casa (dormitorio)']);
    const xt = a.ok ? a.lists.find((l) => l.ref === 'deportes') : undefined;
    expect(xt && xt.groupsHidden).toEqual(['Adultos', 'Radio']);
  });

  it('un aparato que no aparece solo recibe la sección "*"', () => {
    const r = parseRemoteConfig(jsonBlocks()[0], 'ZZZZ-ZZZZ');
    expect(r.ok && r.lists.map((l) => l.ref)).toEqual(['publica']);
  });
});

describe('GUIA.md: límites y cifras coinciden con el código', () => {
  it('constantes del código', () => {
    expect(MAX_LISTS).toBe(10);
    expect(MAX_REMOTE_LISTS).toBe(10);
    expect(MAX_ENCODED_LENGTH).toBe(1500);
    expect(MAX_REMOTE_BYTES).toBe(256 * 1024);
  });

  it('la guía cita esos límites', () => {
    expect(GUIA).toContain('hasta 10 listas');
    expect(GUIA).toContain('1.500 caracteres');
    expect(GUIA).toContain('256 KB');
    expect(GUIA).toContain('entre 15 minutos y 6 horas');
    expect(GUIA).toContain('PIN de 6 dígitos');
    expect(GUIA).toContain('10 minutos');
    expect(GUIA).toContain('8090 y 8099');
    expect(GUIA).toContain('6 segundos');
  });

  it('el intervalo de comprobación real es 15-360 min, por defecto 60', () => {
    expect(sanitizeSettings({ remoteIntervalMin: 1 }).remoteIntervalMin).toBe(15);
    expect(sanitizeSettings({ remoteIntervalMin: 99999 }).remoteIntervalMin).toBe(360);
    expect(sanitizeSettings({}).remoteIntervalMin).toBe(60);
    expect(GUIA).toContain('**60 minutos**');
  });
});

describe('GUIA.md: los nombres de botones y pantallas existen en la app', () => {
  const labels = [
    'Gestión a distancia',
    'Contraseña del archivo',
    'Guardar contraseña y comprobar',
    'Quitar contraseña',
    'Abrir gestión a distancia',
    'Este aparato',
    'Copiar identificador',
    'Guardar nombre',
    'Regenerar identificador…',
    'Mostrar QR de este aparato',
    'Preparar un enlace para él',
    'Enlaces y QR dirigidos a otro aparato',
    'Aparato destino',
    'Crear enlace y QR',
    'Copiar enlace',
    'Configuración remota',
    'Dirección https del archivo',
    'Guardar y comprobar',
    'Comprobar ahora',
    'Comprobar cada',
    'Pedir confirmación antes de aplicar',
    'Cambios en tus listas',
    'Aplicar cambios',
    'Rechazar',
    'Últimos 10 sucesos',
    'Plantilla del archivo JSON',
    'Copiar plantilla',
    'Gestionar listas desde el móvil',
    'Gestionar desde el móvil (misma wifi)',
    'Aceptar y confiar en este móvil durante esta sesión',
    'Traspaso QR',
    'Pegar enlace de traspaso',
    'Mostrar QR',
    'Añadir lista',
    'Usar esta lista',
    'Renombrar',
    'Cancelar actualización',
    'Gestionar grupos',
    'Ocultar todos menos…',
    'Mostrar todos',
    'Borrar grupos…',
    'Ocultar grupo',
    'Mostrar grupo',
    'Borrar grupo…',
    'Grupos ocultos',
    'Exportar copia',
    'Importar copia',
    'Pegar copia',
    'Exportar lista activa (.m3u)',
    'La copia incluye datos privados',
    'Exportar sin contraseñas',
    'Exportar con contraseñas',
    'Borrar todos los datos…',
    'Dirección pública de la app',
    'Tus listas',
    'AirPlay',
    'Reproduciendo en otra pantalla (AirPlay)',
    'AirPlay solo funciona con HLS nativo: este canal usa hls.js y no se podrá enviar.',
    'Tu proveedor bloquea la descarga desde navegador: importa el archivo o pega el texto',
    'Ese enlace de Drive no es de descarga directa',
    'Formato no soportado o stream no disponible en este dispositivo.',
    'Lista grande: usa archivo o pegar',
    'Revisar',
    'Deshacer',
  ];
  for (const l of labels) {
    it('«' + l + '» está en la guía y en el código', () => {
      expect(GUIA).toContain(l);
      expect(SRC).toContain(l);
    });
  }
});
