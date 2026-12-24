import { describe, expect, it } from 'vitest';
import {
  AUTOPLAY_MESSAGE,
  BACKOFF_MS,
  candidateUrls,
  canHideBars,
  chooseEngine,
  failureMessage,
  fallbackTimeoutMs,
  firstAttemptTimeoutMs,
  isHlsUrl,
  isMixedContent,
  isRetryable,
  isStalled,
  nativeAttemptTimeoutMs,
  kindFromHls,
  kindFromMediaError,
  nextStep,
  progressText,
  shouldEnableWorker,
  shouldFallbackToHlsjs,
  preferHlsjsFirst,
  shouldFallbackToNative,
  shouldSoftRecover,
  shouldKickLoader,
  liveLoadTimeouts,
  LOADER_STALL_MS,
  MAX_SOFT_RECOVERIES,
  totalBudgetMs,
} from '../src/playerLogic';

const DEF = { retries: 3, timeoutSec: 10 };

/** Simula el ciclo completo: cada intento tarda `attemptMs` (o su timeout si se cuelga) en fallar. */
function simulate(settings: { retries: number; timeoutSec: number }, failAfterMs: number | 'hang'): number {
  let elapsed = 0;
  let timeout = firstAttemptTimeoutMs(settings);
  for (let attempt = 0; ; attempt++) {
    elapsed += failAfterMs === 'hang' ? timeout : Math.min(failAfterMs, timeout);
    const step = nextStep({ attempt, elapsed, settings });
    if (step.action === 'fail') return elapsed;
    elapsed += step.delayMs;
    timeout = step.timeoutMs;
  }
}

describe('presupuesto y reintentos', () => {
  it('backoff 1/3/8/8/8', () => {
    expect(BACKOFF_MS).toEqual([1000, 3000, 8000, 8000, 8000]);
  });

  it('presupuesto por defecto = 14 000 ms', () => {
    expect(totalBudgetMs(DEF)).toBe(14000);
  });

  it('error instantáneo: 3 reintentos = 12 s', () => {
    expect(simulate(DEF, 0)).toBe(12000);
  });

  it('cuelgue sin error: el error sale a los 14 s exactos como máximo', () => {
    expect(simulate(DEF, 'hang')).toBe(14000);
  });

  it('fallos de red reales de ~0,45 s: aun así los 3 reintentos y error <= 14 s', () => {
    const e = simulate(DEF, 450);
    expect(e).toBeGreaterThan(12000);
    expect(e).toBeLessThanOrEqual(14000);
  });

  it('cualquier tiempo de fallo con valores por defecto queda <= 14 s', () => {
    for (let t = 0; t <= 12000; t += 250) {
      expect(simulate(DEF, t)).toBeLessThanOrEqual(14000);
    }
  });

  it('nextStep recorta el timeout del reintento que no cabe entero', () => {
    const s = nextStep({ attempt: 0, elapsed: 10000, settings: DEF });
    expect(s).toEqual({ action: 'retry', delayMs: 1000, timeoutMs: 3000 });
  });

  it('nextStep descarta reintentos sin tiempo útil', () => {
    expect(nextStep({ attempt: 1, elapsed: 11000 + 3000, settings: DEF })).toEqual({ action: 'fail' });
    // con fallos de red reales (~0,4 s cada uno) el tercer reintento aún cabe
    expect(nextStep({ attempt: 2, elapsed: 4700, settings: DEF })).toEqual({ action: 'retry', delayMs: 8000, timeoutMs: 1300 });
  });

  it('nextStep falla al agotar reintentos', () => {
    expect(nextStep({ attempt: 3, elapsed: 0, settings: DEF })).toEqual({ action: 'fail' });
    expect(nextStep({ attempt: 0, elapsed: 0, settings: { retries: 1, timeoutSec: 5 } }).action).toBe('retry');
    expect(nextStep({ attempt: 1, elapsed: 0, settings: { retries: 1, timeoutSec: 5 } }).action).toBe('fail');
  });

  it('el presupuesto crece de forma documentada con timeout y reintentos', () => {
    expect(totalBudgetMs({ retries: 3, timeoutSec: 30 })).toBe(34000);
    expect(totalBudgetMs({ retries: 5, timeoutSec: 10 })).toBe(28300);
    expect(totalBudgetMs({ retries: 1, timeoutSec: 5 })).toBe(9000);
    expect(simulate({ retries: 5, timeoutSec: 10 }, 0)).toBe(28000);
    expect(simulate({ retries: 3, timeoutSec: 30 }, 'hang')).toBe(34000);
  });

  it('el primer intento no supera el presupuesto', () => {
    expect(firstAttemptTimeoutMs(DEF)).toBe(10000);
    expect(firstAttemptTimeoutMs({ retries: 3, timeoutSec: 30 })).toBe(30000);
  });

  it('fallbackTimeoutMs respeta el presupuesto', () => {
    expect(fallbackTimeoutMs({ elapsed: 0, settings: DEF })).toBe(10000);
    expect(fallbackTimeoutMs({ elapsed: 10000, settings: DEF })).toBe(4000);
    expect(fallbackTimeoutMs({ elapsed: 13000, settings: DEF })).toBe(1000);
    expect(fallbackTimeoutMs({ elapsed: 13800, settings: DEF })).toBeNull();
  });

  it('isStalled', () => {
    expect(isStalled({ now: 10000, lastProgressAt: 0, timeoutMs: 10000 })).toBe(true);
    expect(isStalled({ now: 9999, lastProgressAt: 0, timeoutMs: 10000 })).toBe(false);
  });
});

describe('candidateUrls', () => {
  it('Xtream .ts → /live/.../id.m3u8 y nada más', () => {
    expect(candidateUrls('http://h.tv:8080/user/pass/123.ts')).toEqual(['http://h.tv:8080/live/user/pass/123.m3u8']);
    expect(candidateUrls('http://h.tv/live/user/pass/123.ts')).toEqual(['http://h.tv/live/user/pass/123.m3u8']);
  });
  it('Xtream sin extensión', () => {
    expect(candidateUrls('https://h.tv/user/pass/42')).toEqual(['https://h.tv/live/user/pass/42.m3u8']);
    expect(candidateUrls('https://h.tv/live/user/pass/42')).toEqual(['https://h.tv/live/user/pass/42.m3u8']);
  });
  it('m3u8 tal cual', () => {
    expect(candidateUrls('http://h.tv/live/u/p/9.m3u8')).toEqual(['http://h.tv/live/u/p/9.m3u8']);
    expect(candidateUrls('https://a.b/c/index.m3u8?x=1')).toEqual(['https://a.b/c/index.m3u8?x=1']);
    expect(candidateUrls('http://h.tv/u/p/9.m3u8')).toEqual(['http://h.tv/u/p/9.m3u8']);
  });
  it('otras URLs tal cual y vacías', () => {
    expect(candidateUrls('https://a.b/video.mp4')).toEqual(['https://a.b/video.mp4']);
    expect(candidateUrls('  ')).toEqual([]);
  });
});

describe('motor', () => {
  it('isHlsUrl', () => {
    expect(isHlsUrl('https://a.b/x.m3u8?t=1')).toBe(true);
    expect(isHlsUrl('https://a.b/stream')).toBe(true);
    expect(isHlsUrl('https://a.b/x.mp4')).toBe(false);
    expect(isHlsUrl('https://a.b/x.MP3?x=.m3u8')).toBe(false);
    expect(isHlsUrl('https://a.b/radio.aac')).toBe(false);
  });
  it('chooseEngine', () => {
    expect(chooseEngine({ nativeHls: true, hlsSupported: true, isHlsUrl: true })).toBe('native');
    expect(chooseEngine({ nativeHls: false, hlsSupported: true, isHlsUrl: true })).toBe('hlsjs');
    expect(chooseEngine({ nativeHls: false, hlsSupported: false, isHlsUrl: true })).toBe('none');
    expect(chooseEngine({ nativeHls: false, hlsSupported: true, isHlsUrl: false })).toBe('native');
  });
  it('fallback a hls.js solo una vez y solo desde nativo HLS', () => {
    const base = { engine: 'native' as const, isHlsUrl: true, hlsSupported: true, triedHlsjs: false };
    expect(shouldFallbackToHlsjs(base)).toBe(true);
    expect(shouldFallbackToHlsjs({ ...base, triedHlsjs: true })).toBe(false);
    expect(shouldFallbackToHlsjs({ ...base, hlsSupported: false })).toBe(false);
    expect(shouldFallbackToHlsjs({ ...base, isHlsUrl: false })).toBe(false);
    expect(shouldFallbackToHlsjs({ ...base, engine: 'hlsjs' })).toBe(false);
  });
  it('worker solo en Chromium >= 70', () => {
    expect(shouldEnableWorker('Mozilla/5.0 Chrome/120.0 Safari', true)).toBe(true);
    expect(shouldEnableWorker('Mozilla/5.0 (Linux; Android 5.1; AFTM) Chrome/49.0 Safari', true)).toBe(false);
    expect(shouldEnableWorker('Mozilla/5.0 Chrome/120.0', false)).toBe(false);
  });
  it('hls.js primero solo en la app Android', () => {
    const fire = 'Mozilla/5.0 (Linux; Android 7.1.2; AFTMM Build/NS6297; wv) AppleWebKit/537.36 Chrome/118.0.0.0 Mobile Safari/537.36';
    expect(preferHlsjsFirst({ nativeApp: true, ua: fire, hlsSupported: true })).toBe(true);
    expect(preferHlsjsFirst({ nativeApp: false, ua: fire, hlsSupported: true })).toBe(false);
    expect(preferHlsjsFirst({ nativeApp: true, ua: fire, hlsSupported: false })).toBe(false);
    expect(preferHlsjsFirst({ nativeApp: true, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari', hlsSupported: true })).toBe(false);
  });
  it('alternativa nativa una sola vez tras hls.js preferido', () => {
    const base = { engine: 'hlsjs' as const, isHlsUrl: true, nativeHls: true, preferHls: true, triedNative: false };
    expect(shouldFallbackToNative(base)).toBe(true);
    expect(shouldFallbackToNative({ ...base, triedNative: true })).toBe(false);
    expect(shouldFallbackToNative({ ...base, nativeHls: false })).toBe(false);
    expect(shouldFallbackToNative({ ...base, preferHls: false })).toBe(false);
    expect(shouldFallbackToNative({ ...base, engine: 'native' })).toBe(false);
  });
  it('recuperación suave solo en errores de red con la emisión en marcha', () => {
    expect(shouldSoftRecover({ fatalType: 'networkError', playing: true, recoveries: 0 })).toBe(true);
    expect(shouldSoftRecover({ fatalType: 'networkError', playing: true, recoveries: MAX_SOFT_RECOVERIES })).toBe(false);
    expect(shouldSoftRecover({ fatalType: 'networkError', playing: false, recoveries: 0 })).toBe(false);
    expect(shouldSoftRecover({ fatalType: 'mediaError', playing: true, recoveries: 0 })).toBe(false);
  });
  it('vigilante de descargas colgadas', () => {
    const base = { aheadSec: 10, sinceFragMs: LOADER_STALL_MS, sinceKickMs: LOADER_STALL_MS };
    expect(shouldKickLoader(base)).toBe(true);
    expect(shouldKickLoader({ ...base, aheadSec: 30 })).toBe(false);
    expect(shouldKickLoader({ ...base, sinceFragMs: 5000 })).toBe(false);
    expect(shouldKickLoader({ ...base, sinceKickMs: 3000 })).toBe(false);
  });
  it('esperas de descarga en directo acotadas', () => {
    expect(liveLoadTimeouts(30000)).toEqual({ ttfbMs: 10000, fragLoadMs: 30000, playlistLoadMs: 15000 });
    expect(liveLoadTimeouts(5000)).toEqual({ ttfbMs: 5000, fragLoadMs: 10000, playlistLoadMs: 5000 });
  });
});

describe('errores', () => {
  it('contenido mixto', () => {
    expect(isMixedContent('https:', 'http://a.b/x.m3u8')).toBe(true);
    expect(isMixedContent('https:', 'https://a.b/x.m3u8')).toBe(false);
    expect(isMixedContent('http:', 'http://a.b/x.m3u8')).toBe(false);
  });
  it('mensajes en español por causa', () => {
    expect(failureMessage('unsupported')).toBe('Este dispositivo no puede reproducir este stream');
    expect(failureMessage('http', 404)).toContain('404');
    expect(failureMessage('mixed')).toContain('https');
    expect(failureMessage('format')).toContain('Formato no soportado');
    expect(failureMessage('network')).toContain('conectar');
    expect(AUTOPLAY_MESSAGE).toContain('Reproducir');
  });
  it('reintentable', () => {
    expect(isRetryable('network')).toBe(true);
    expect(isRetryable('mixed')).toBe(false);
    expect(isRetryable('unsupported')).toBe(false);
  });
  it('clasifica errores del <video> y de hls.js', () => {
    expect(kindFromMediaError(2)).toBe('network');
    expect(kindFromMediaError(3)).toBe('decode');
    expect(kindFromMediaError(4)).toBe('format');
    expect(kindFromHls('networkError', 'manifestLoadError', 404)).toEqual({ kind: 'http', status: 404 });
    expect(kindFromHls('networkError', 'manifestLoadTimeOut')).toEqual({ kind: 'timeout' });
    expect(kindFromHls('networkError', 'manifestLoadError', 0)).toEqual({ kind: 'network' });
    expect(kindFromHls('networkError', 'manifestParsingError')).toEqual({ kind: 'format' });
    expect(kindFromHls('mediaError', 'bufferAppendError')).toEqual({ kind: 'decode' });
  });
});

describe('timeout del intento nativo con alternativa hls.js', () => {
  it('por defecto 5 s y a hls.js le quedan >= 9 s', () => {
    const n = nativeAttemptTimeoutMs({ timeoutMs: firstAttemptTimeoutMs(DEF), settings: DEF });
    expect(n).toBe(5000);
    expect(totalBudgetMs(DEF) - n).toBeGreaterThanOrEqual(totalBudgetMs(DEF) / 2);
  });
  it('escala con el timeout del usuario y deja siempre >= la mitad del presupuesto', () => {
    for (const timeoutSec of [5, 8, 10, 15, 20, 30]) {
      for (const retries of [1, 3, 5]) {
        const s = { retries, timeoutSec };
        const n = nativeAttemptTimeoutMs({ timeoutMs: firstAttemptTimeoutMs(s), settings: s });
        expect(n).toBeLessThanOrEqual(timeoutSec * 1000);
        expect(totalBudgetMs(s) - n).toBeGreaterThanOrEqual(totalBudgetMs(s) / 2);
      }
    }
    expect(nativeAttemptTimeoutMs({ timeoutMs: 30000, settings: { retries: 3, timeoutSec: 30 } })).toBe(15000);
    expect(nativeAttemptTimeoutMs({ timeoutMs: 5000, settings: { retries: 3, timeoutSec: 5 } })).toBe(5000);
  });
  it('nunca supera el timeout recibido', () => {
    expect(nativeAttemptTimeoutMs({ timeoutMs: 3000, settings: DEF })).toBe(3000);
  });
  it('con nativo colgado 5 s + hls.js colgado queda dentro de 14 s', () => {
    const n = nativeAttemptTimeoutMs({ timeoutMs: 10000, settings: DEF });
    expect(fallbackTimeoutMs({ elapsed: n, settings: DEF })).toBe(9000 > 10000 ? 10000 : 9000);
  });
});

describe('F5 · texto de progreso coherente durante los reintentos', () => {
  it('un único formato "Reintentando k de N…" en espera, en carga de reintento y en el último', () => {
    expect(progressText('loading', 0, 3)).toBe('Cargando…');
    for (let k = 1; k <= 3; k++) {
      const expected = 'Reintentando ' + k + ' de 3…';
      expect(progressText('retrying', k, 3)).toBe(expected);
      expect(progressText('loading', k, 3)).toBe(expected);
    }
    expect(progressText('loading', 5, 5)).toBe('Reintentando 5 de 5…');
  });
  it('N es el número de reintentos del ajuste, nunca N+1', () => {
    expect(progressText('loading', 3, 3)).not.toContain('4');
    expect(progressText('loading', 1, 1)).toBe('Reintentando 1 de 1…');
  });
  it('otros estados no tienen texto de progreso', () => {
    expect(progressText('playing', 2, 3)).toBe('');
    expect(progressText('error', 3, 3)).toBe('');
  });
});

describe('esconder las barras', () => {
  it('emitiendo o recuperándose de un corte, sí; en pausa, con error o arrancando, no', () => {
    expect(canHideBars('playing', false, true)).toBe(true);
    expect(canHideBars('loading', true, true)).toBe(true);
    expect(canHideBars('retrying', true, true)).toBe(true);
    expect(canHideBars('playing', true, true)).toBe(false);
    expect(canHideBars('paused', true, true)).toBe(false);
    expect(canHideBars('error', false, true)).toBe(false);
    expect(canHideBars('loading', false, false)).toBe(false);
  });
});
