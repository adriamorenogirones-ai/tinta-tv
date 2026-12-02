import { describe, expect, it } from 'vitest';
import {
  detectIOS,
  detectMode,
  isArrowKey,
  isKeyboardActive,
  rootClassNames,
  setKeyboardActive,
} from '../src/platform';
import { initialsOf } from '../src/ui/logo';

const FIRE_TV =
  'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/88.0 Mobile Safari/537.36';
const SILK = 'Mozilla/5.0 (Linux; Android 5.1; AFTT) AppleWebKit/537.36 (KHTML, like Gecko) Silk/60.1 like Chrome/60 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';

describe('detectMode', () => {
  it('respeta el ajuste manual por encima de todo', () => {
    expect(detectMode(IPHONE, 390, false, 'tv')).toBe('tv');
    expect(detectMode(FIRE_TV, 1920, true, 'mobile')).toBe('mobile');
  });
  it('detecta Fire TV y Silk por userAgent', () => {
    expect(detectMode(FIRE_TV, 1280, false, 'auto')).toBe('tv');
    expect(detectMode(SILK, 1280, false)).toBe('tv');
    expect(detectMode('Foo Fire TV Bar', 800, false)).toBe('tv');
  });
  it('viewport ancho solo cuenta con teclado activo', () => {
    expect(detectMode(DESKTOP, 1440, false, 'auto')).toBe('mobile');
    expect(detectMode(DESKTOP, 1440, true, 'auto')).toBe('tv');
    expect(detectMode(DESKTOP, 959, true, 'auto')).toBe('mobile');
    expect(detectMode(DESKTOP, 960, true, 'auto')).toBe('tv');
  });
  it('iPhone es móvil', () => {
    expect(detectMode(IPHONE, 390, false)).toBe('mobile');
    expect(detectMode(IPHONE, 390, true)).toBe('mobile');
  });
  it('ajuste por defecto es auto', () => {
    expect(detectMode(DESKTOP, 1440, true)).toBe('tv');
  });
});

describe('detectIOS', () => {
  it('reconoce iPhone, iPad y iPadOS como Mac táctil', () => {
    expect(detectIOS(IPHONE, 'iPhone', 5)).toBe(true);
    expect(detectIOS(DESKTOP, 'MacIntel', 5)).toBe(true);
    expect(detectIOS(DESKTOP, 'MacIntel', 0)).toBe(false);
    expect(detectIOS(FIRE_TV, 'Linux armv8l', 5)).toBe(false);
  });
});

describe('teclado', () => {
  it('isArrowKey acepta flechas y keyCode 37-40, no otras teclas', () => {
    expect(isArrowKey('ArrowDown')).toBe(true);
    expect(isArrowKey('Down')).toBe(true);
    expect(isArrowKey('Unidentified', 39)).toBe(true);
    expect(isArrowKey('Enter', 13)).toBe(false);
    expect(isArrowKey('a')).toBe(false);
  });
  it('setKeyboardActive cambia el estado', () => {
    expect(isKeyboardActive()).toBe(false);
    setKeyboardActive(true);
    expect(isKeyboardActive()).toBe(true);
    setKeyboardActive(false);
  });
});

describe('rootClassNames', () => {
  it('combina modo, tema y fuente', () => {
    expect(rootClassNames('tv', 'dark', 'normal')).toEqual(['mode-tv']);
    expect(rootClassNames('mobile', 'contrast', 'large')).toEqual(['mode-mobile', 'theme-contrast', 'font-large']);
  });
});

describe('initialsOf', () => {
  it('saca hasta dos iniciales y tolera nombres raros', () => {
    expect(initialsOf('La 1 HD')).toBe('L1');
    expect(initialsOf('Antena 3')).toBe('A3');
    expect(initialsOf('  tve  ')).toBe('TV');
    expect(initialsOf('Ñandú Canal')).toBe('ÑC');
    expect(initialsOf('')).toBe('?');
    expect(initialsOf('***')).toBe('?');
  });
});
