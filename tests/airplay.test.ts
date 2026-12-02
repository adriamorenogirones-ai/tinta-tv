import { describe, expect, it } from 'vitest';
import { AIRPLAY_HLSJS_MESSAGE, airPlayNotice, createAirPlay, isAirPlaySupported } from '../src/airplay';
import type { AirPlayState, AirPlayVideo } from '../src/airplay';

function fakeVideo() {
  const ls: { [t: string]: Array<(ev: Event) => void> } = {};
  const attrs: { [k: string]: string } = {};
  const v: AirPlayVideo & { picks: number; fire(t: string, ev?: object): void; count(): number; attrs: { [k: string]: string } } = {
    picks: 0,
    attrs,
    addEventListener(t, fn) {
      (ls[t] = ls[t] || []).push(fn);
    },
    removeEventListener(t, fn) {
      ls[t] = (ls[t] || []).filter((f) => f !== fn);
    },
    setAttribute(n, val) {
      attrs[n] = val;
    },
    webkitShowPlaybackTargetPicker() {
      v.picks++;
    },
    fire(t, ev) {
      (ls[t] || []).slice().forEach((f) => f((ev || {}) as Event));
    },
    count() {
      return Object.keys(ls).reduce((n, k) => n + ls[k].length, 0);
    },
  };
  return v;
}

describe('airplay', () => {
  it('detecta soporte solo con WebKitPlaybackTargetAvailabilityEvent', () => {
    expect(isAirPlaySupported({})).toBe(false);
    expect(isAirPlaySupported(null)).toBe(false);
    expect(isAirPlaySupported({ WebKitPlaybackTargetAvailabilityEvent: function () {} })).toBe(true);
  });

  it('sin soporte no engancha nada', () => {
    const v = fakeVideo();
    expect(createAirPlay({}, v, () => {})).toBeNull();
    expect(v.count()).toBe(0);
    expect(v.attrs['x-webkit-airplay']).toBeUndefined();
  });

  it('disponibilidad, estado inalámbrico y atributos', () => {
    const v = fakeVideo();
    const seen: AirPlayState[] = [];
    const c = createAirPlay({ WebKitPlaybackTargetAvailabilityEvent: 1 }, v, (s) => seen.push(s));
    expect(c).not.toBeNull();
    if (!c) return;
    expect(v.attrs['x-webkit-airplay']).toBe('allow');
    expect(v.disableRemotePlayback).toBe(false);
    v.fire('webkitplaybacktargetavailabilitychanged', { availability: 'available' });
    v.fire('webkitplaybacktargetavailabilitychanged', { availability: 'available' });
    expect(seen).toEqual([{ available: true, wireless: false }]);
    v.webkitCurrentPlaybackTargetIsWireless = true;
    v.fire('webkitcurrentplaybacktargetiswirelesschanged');
    expect(c.getState()).toEqual({ available: true, wireless: true });
    v.webkitCurrentPlaybackTargetIsWireless = false;
    v.fire('webkitcurrentplaybacktargetiswirelesschanged');
    v.fire('webkitplaybacktargetavailabilitychanged', { availability: 'not-available' });
    expect(c.getState()).toEqual({ available: false, wireless: false });
    expect(seen.length).toBe(4);
  });

  it('showPicker llama al selector y destroy limpia listeners', () => {
    const v = fakeVideo();
    const seen: AirPlayState[] = [];
    const c = createAirPlay({ WebKitPlaybackTargetAvailabilityEvent: 1 }, v, (s) => seen.push(s));
    if (!c) throw new Error('sin controlador');
    expect(c.showPicker()).toBe(true);
    expect(v.picks).toBe(1);
    expect(v.count()).toBe(2);
    c.destroy();
    expect(v.count()).toBe(0);
    expect(c.showPicker()).toBe(false);
    v.fire('webkitplaybacktargetavailabilitychanged', { availability: 'available' });
    expect(seen.length).toBe(0);
  });

  it('showPicker devuelve false sin API o si lanza', () => {
    const v = fakeVideo();
    const c = createAirPlay({ WebKitPlaybackTargetAvailabilityEvent: 1 }, v, () => {});
    if (!c) throw new Error('sin controlador');
    v.webkitShowPlaybackTargetPicker = () => {
      throw new Error('x');
    };
    expect(c.showPicker()).toBe(false);
    v.webkitShowPlaybackTargetPicker = undefined;
    expect(c.showPicker()).toBe(false);
  });

  it('aviso solo con hls.js', () => {
    expect(airPlayNotice('hlsjs')).toBe(AIRPLAY_HLSJS_MESSAGE);
    expect(airPlayNotice('native')).toBeNull();
  });
});
