import { describe, expect, it } from 'vitest';
import { formatReport, normalizeText, parseM3U, serializeM3U, toChannels } from '../src/parser';
import type { ParsedChannel } from '../src/types';

function elapsed(fn: () => void): number {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

describe('parseM3U: lista válida', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="La1.es" tvg-logo="https://img.example.com/la1.png" group-title="Nacionales",La 1',
    'http://example.com/live/la1.m3u8',
    '#EXTINF:-1 tvg-id="La2.es" tvg-logo="https://img.example.com/la2.png" group-title="Nacionales",La 2',
    'https://example.com/live/la2.m3u8',
    '',
    '#EXTINF:-1 group-title="Deportes",Canal Deporte',
    '#KODIPROP:inputstream.adaptive.license_type=clearkey',
    '#EXTVLCOPT:http-user-agent=Foo',
    'http://example.com/live/dep.m3u8',
    '',
  ].join('\n');

  it('importa los canales con todos sus campos', () => {
    const r = parseM3U(text);
    expect(r.channels).toHaveLength(3);
    expect(r.channels[0]).toEqual({
      name: 'La 1',
      url: 'http://example.com/live/la1.m3u8',
      tvgId: 'La1.es',
      logo: 'https://img.example.com/la1.png',
      group: 'Nacionales',
    });
    expect(r.channels[2].group).toBe('Deportes');
    expect(r.channels[2].tvgId).toBe('');
    expect(r.channels[2].logo).toBe('');
  });

  it('no cuenta como ignoradas las directivas conocidas ni las líneas vacías', () => {
    const r = parseM3U(text);
    expect(r.report).toEqual({ imported: 3, ignored: 0, duplicates: 0, issues: [] });
  });
});

describe('parseM3U: lista corrupta parcial', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="a",Bueno 1',
    'http://example.com/1.m3u8',
    'esto es basura sin sentido',
    '#EXTINF:-1,Relativo',
    'carpeta/video.m3u8',
    '#EXTINF:-1,Sin URL',
    '#EXTINF:-1,Bueno 2',
    'http://example.com/2.m3u8',
    '#EXTINF:-1,Peligroso',
    'javascript:alert(1)',
    '#EXTINF:-1,Bueno 3',
    'https://example.com/3.m3u8',
  ].join('\n');

  it('importa lo válido, ignora lo roto y lo explica con número de línea', () => {
    const r = parseM3U(text);
    expect(r.channels.map((c) => c.name)).toEqual(['Bueno 1', 'Bueno 2', 'Bueno 3']);
    expect(r.report.imported).toBe(3);
    expect(r.report.ignored).toBe(4);
    const lines = r.report.issues.map((i) => i.line);
    expect(lines).toEqual([4, 6, 7, 11]);
    expect(r.report.issues[0].reason).toMatch(/no reconocida/i);
    expect(r.report.issues[1].reason).toMatch(/relativa/i);
    expect(r.report.issues[2].reason).toMatch(/sin url/i);
    expect(r.report.issues[3].reason).toMatch(/javascript/i);
  });
});

describe('parseM3U: Xtream get.php de ejemplo', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="" tvg-name="ES: La 1 HD" tvg-logo="http://logo.example.com/la1.png" group-title="ES | Nacionales",ES: La 1 HD',
    'http://panel.example.com:8080/live/usuario/clave/1001.ts',
    '#EXTINF:-1 tvg-id="CNN.us" tvg-name="US: CNN" tvg-logo="" group-title="US | News, Business",US: CNN',
    'http://panel.example.com:8080/live/usuario/clave/1002.ts',
    '#EXTINF:-1 tvg-id="" tvg-name="" tvg-logo="" group-title="",',
    'http://panel.example.com:8080/live/usuario/clave/1003.ts',
  ].join('\r\n');

  it('parsea atributos con comas y pipes, y nombres derivados', () => {
    const r = parseM3U(text);
    expect(r.channels).toHaveLength(3);
    expect(r.channels[0].group).toBe('ES | Nacionales');
    expect(r.channels[1].group).toBe('US | News, Business');
    expect(r.channels[1].name).toBe('US: CNN');
    expect(r.channels[1].tvgId).toBe('CNN.us');
    expect(r.channels[2].name.length).toBeGreaterThan(0);
    expect(r.channels[2].name).toContain('panel.example.com');
    expect(r.report.ignored).toBe(0);
  });
});

describe('parseM3U: rendimiento', () => {
  function bigList(n: number): string {
    const parts: string[] = ['#EXTM3U'];
    for (let i = 0; i < n; i++) {
      parts.push(
        '#EXTINF:-1 tvg-id="ch' + i + '.es" tvg-logo="http://logos.example.com/' + i + '.png" group-title="Grupo ' + (i % 40) + '",Canal número ' + i,
        'http://stream.example.com/live/' + i + '/index.m3u8',
      );
    }
    return parts.join('\n');
  }

  it('5.000 entradas en menos de 300 ms (medido)', () => {
    const text = bigList(5000);
    let result = parseM3U('#EXTM3U');
    const cold = elapsed(() => {
      result = parseM3U(text);
    });
    const runs = [cold];
    for (let k = 0; k < 4; k++) runs.push(elapsed(() => parseM3U(text)));
    // eslint-disable-next-line no-console
    console.log('parseM3U 5000 entradas (ms): fría=' + cold.toFixed(1) + ' todas=' + runs.map((x) => x.toFixed(1)).join(', '));
    expect(result.channels).toHaveLength(5000);
    expect(result.report.ignored).toBe(0);
    expect(cold).toBeLessThan(300);
  });

  it('50.000 entradas siguen siendo lineales (<2 s)', () => {
    const text = bigList(50000);
    const ms = elapsed(() => {
      expect(parseM3U(text).channels).toHaveLength(50000);
    });
    expect(ms).toBeLessThan(2000);
  });
});

describe('parseM3U: patológicos (sin backtracking catastrófico)', () => {
  const LIMIT = 500;

  it('línea de 200 KB de comillas dentro de un EXTINF', () => {
    const text = '#EXTM3U\n#EXTINF:-1 tvg-id=' + '"'.repeat(200000) + ',Nombre\nhttp://example.com/a.m3u8\n';
    let r = parseM3U('');
    const ms = elapsed(() => {
      r = parseM3U(text);
    });
    expect(ms).toBeLessThan(LIMIT);
    expect(r.channels).toHaveLength(1);
    expect(r.channels[0].tvgId.length).toBeLessThanOrEqual(200);
  });

  it('línea de 200 KB de comillas sueltas', () => {
    const text = '"'.repeat(200000) + '\nhttp://example.com/a.m3u8\n';
    const ms = elapsed(() => {
      expect(parseM3U(text).channels).toHaveLength(1);
    });
    expect(ms).toBeLessThan(LIMIT);
  });

  it('comillas alternadas con espacios y "=" (peor caso del cierre de comillas)', () => {
    const text = '#EXTINF:-1 a=' + '" x=" '.repeat(40000) + '\nhttp://example.com/a.m3u8\n';
    const ms = elapsed(() => {
      expect(parseM3U(text).channels).toHaveLength(1);
    });
    expect(ms).toBeLessThan(LIMIT);
  });

  it('comilla sin cerrar seguida de 200 KB', () => {
    const text = '#EXTINF:-1 tvg-id="' + 'a '.repeat(100000) + '\nhttp://example.com/a.m3u8\n';
    const ms = elapsed(() => {
      expect(parseM3U(text).channels).toHaveLength(1);
    });
    expect(ms).toBeLessThan(LIMIT);
  });

  it('URL de 200 KB se ignora con aviso', () => {
    const text = '#EXTM3U\nhttp://example.com/' + 'a'.repeat(200000) + '\nhttp://example.com/ok\n';
    let r = parseM3U('');
    const ms = elapsed(() => {
      r = parseM3U(text);
    });
    expect(ms).toBeLessThan(LIMIT);
    expect(r.channels).toHaveLength(1);
    expect(r.report.ignored).toBe(1);
    expect(r.report.issues[0].text.length).toBeLessThanOrEqual(130);
  });
});

describe('parseM3U: comillas, comas y atributos', () => {
  it('las comas dentro de atributos entre comillas no cortan el nombre', () => {
    const r = parseM3U('#EXTINF:-1 tvg-name="Uno, Dos" group-title="A, B, C",Nombre Real, con coma\nhttp://x.com/1');
    expect(r.channels[0].name).toBe('Nombre Real, con coma');
    expect(r.channels[0].group).toBe('A, B, C');
  });

  it('comillas simples', () => {
    const r = parseM3U("#EXTINF:-1 tvg-id='id1' group-title='Noticias, hoy',Canal\nhttp://x.com/1");
    expect(r.channels[0].tvgId).toBe('id1');
    expect(r.channels[0].group).toBe('Noticias, hoy');
    expect(r.channels[0].name).toBe('Canal');
  });

  it('apóstrofos dentro de valores con comillas dobles y en el nombre', () => {
    const r = parseM3U('#EXTINF:-1 tvg-name="Rock\'n, Roll" group-title="L\'Equipe",L\'Équipe 1\nhttp://x.com/1');
    expect(r.channels[0].group).toBe("L'Equipe");
    expect(r.channels[0].name).toBe("L'Équipe 1");
  });

  it('apóstrofo dentro de un valor con comillas simples', () => {
    const r = parseM3U("#EXTINF:-1 group-title='Children's, TV',Peques\nhttp://x.com/1");
    expect(r.channels[0].group).toBe("Children's, TV");
    expect(r.channels[0].name).toBe('Peques');
  });

  it('atributos sin comillas', () => {
    const r = parseM3U('#EXTINF:-1 tvg-id=abc.es tvg-logo=http://l.example.com/a.png group-title=News,Canal Uno\nhttp://x.com/1');
    expect(r.channels[0]).toMatchObject({ tvgId: 'abc.es', logo: 'http://l.example.com/a.png', group: 'News', name: 'Canal Uno' });
  });

  it('claves en mayúsculas y duración decimal', () => {
    const r = parseM3U('#EXTINF:10.5 TVG-ID="X" Group-Title="G",N\nhttp://x.com/1');
    expect(r.channels[0]).toMatchObject({ tvgId: 'X', group: 'G', name: 'N' });
  });

  it('comilla sin cerrar: el valor llega a la primera coma y el nombre sigue', () => {
    const r = parseM3U('#EXTINF:-1 tvg-id="abc,Canal Uno\nhttp://x.com/1');
    expect(r.channels[0].tvgId).toBe('abc');
    expect(r.channels[0].name).toBe('Canal Uno');
  });

  it('comilla sin cerrar y sin coma: importa y el nombre cae a tvg-id', () => {
    const r = parseM3U('#EXTINF:-1 tvg-id="abc\nhttp://x.com/live/canal.m3u8');
    expect(r.channels).toHaveLength(1);
    expect(r.channels[0].name).toBe('abc'); // sin nombre: cae a tvg-id
  });

  it('EXTINF sin atributos ni coma: nombre derivado', () => {
    const r = parseM3U('#EXTINF:-1\nhttp://x.com/live/canal.m3u8');
    expect(r.channels[0].name).toBe('canal');
  });

  it('el nombre se sanea (caracteres de control) y se recorta a 200', () => {
    const r = parseM3U('#EXTINF:-1,\t Canal\u0007Raro  \nhttp://x.com/1\n#EXTINF:-1,' + 'n'.repeat(500) + '\nhttp://x.com/2');
    expect(r.channels[0].name).toBe('Canal Raro');
    expect(r.channels[1].name).toHaveLength(200);
  });
});

describe('parseM3U: #EXTGRP', () => {
  it('después de EXTINF', () => {
    const r = parseM3U('#EXTINF:-1,Uno\n#EXTGRP:Cine\nhttp://x.com/1');
    expect(r.channels[0].group).toBe('Cine');
  });

  it('antes de EXTINF', () => {
    const r = parseM3U('#EXTGRP:Cine\n#EXTINF:-1,Uno\nhttp://x.com/1');
    expect(r.channels[0].group).toBe('Cine');
  });

  it('group-title manda sobre EXTGRP', () => {
    const r = parseM3U('#EXTGRP:Cine\n#EXTINF:-1 group-title="Series",Uno\nhttp://x.com/1\n#EXTINF:-1 group-title="Series",Dos\n#EXTGRP:Cine\nhttp://x.com/2');
    expect(r.channels[0].group).toBe('Series');
    expect(r.channels[1].group).toBe('Series');
  });

  it('EXTGRP afecta solo a la entrada siguiente', () => {
    const r = parseM3U('#EXTGRP:Cine\n#EXTINF:-1,Uno\nhttp://x.com/1\n#EXTINF:-1,Dos\nhttp://x.com/2');
    expect(r.channels[0].group).toBe('Cine');
    expect(r.channels[1].group).toBe('');
  });

  it('EXTGRP con una URL sin EXTINF', () => {
    const r = parseM3U('#EXTGRP:Radio\nhttp://x.com/live/radio1.mp3');
    expect(r.channels[0].group).toBe('Radio');
  });
});

describe('parseM3U: URLs y esquemas', () => {
  it('URLs relativas se ignoran con aviso', () => {
    const r = parseM3U('#EXTINF:-1,Rel\n../live/a.m3u8\n#EXTINF:-1,Rel2\n/live/b.m3u8\n#EXTINF:-1,Rel3\n//cdn.example.com/c.m3u8');
    expect(r.channels).toHaveLength(0);
    expect(r.report.ignored).toBe(3);
    r.report.issues.slice(1, 4).forEach((i) => expect(i.reason).toMatch(/relativa/i));
  });

  it('javascript:, data: y file: siempre se ignoran, con motivo de seguridad', () => {
    const r = parseM3U(
      ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,PGgxPg==', 'file:///etc/passwd', 'http://ok.example.com/a'].join('\n'),
    );
    expect(r.channels.map((c) => c.url)).toEqual(['http://ok.example.com/a']);
    expect(r.report.ignored).toBe(4);
    r.report.issues.forEach((i) => expect(i.reason).toMatch(/seguridad/i));
  });

  it('rtmp, rtsp, udp y similares se ignoran: solo http/https son reproducibles', () => {
    const r = parseM3U(
      ['rtmp://x.com/live/a', 'rtsp://x.com/a', 'udp://@239.1.1.1:1234', 'mms://x.com/a', 'https://ok.example.com/a'].join('\n'),
    );
    expect(r.channels).toHaveLength(1);
    expect(r.report.ignored).toBe(4);
    expect(r.report.issues[0].reason).toMatch(/rtmp/);
    expect(r.report.issues[0].reason).toMatch(/http\/https/);
  });

  it('esquema http en mayúsculas se acepta; rutas de Windows y URLs incompletas se ignoran', () => {
    const r = parseM3U(['HTTP://X.com/a', 'C:\\musica\\a.mp3', 'http://', 'http:///a'].join('\n'));
    expect(r.channels).toHaveLength(1);
    expect(r.report.ignored).toBe(3);
  });

  it('URL sin EXTINF: se importa con nombre derivado de la URL', () => {
    const r = parseM3U('#EXTM3U\nhttp://example.com/live/telecinco_hd.m3u8?token=1\nhttp://example.com:8080/12345\nhttp://example.com/\nhttps://user:pw@cdn.example.com/hls/index.m3u8');
    expect(r.channels.map((c) => c.name)).toEqual(['telecinco_hd', 'example.com 12345', 'example.com', 'cdn.example.com index']);
    expect(r.report.ignored).toBe(0);
  });

  it('EXTINF sin URL: aviso (en medio y al final)', () => {
    const r = parseM3U('#EXTINF:-1,Huérfano\n#EXTINF:-1,Bueno\nhttp://x.com/1\n#EXTINF:-1,Final');
    expect(r.channels.map((c) => c.name)).toEqual(['Bueno']);
    expect(r.report.ignored).toBe(2);
    expect(r.report.issues.map((i) => i.line)).toEqual([1, 4]);
    expect(r.report.issues[0].reason).toMatch(/sin url/i);
  });

  it('sufijo Kodi |User-Agent=... se recorta', () => {
    const r = parseM3U('#EXTINF:-1,K\nhttp://x.com/a.m3u8?x=1|User-Agent=Mozilla/5.0&Referer=http://y.com/');
    expect(r.channels[0].url).toBe('http://x.com/a.m3u8?x=1');
  });

  it('logo solo http(s) o vacío', () => {
    const r = parseM3U(
      [
        '#EXTINF:-1 tvg-logo="data:image/png;base64,AAAA",A',
        'http://x.com/1',
        '#EXTINF:-1 tvg-logo="javascript:alert(1)",B',
        'http://x.com/2',
        '#EXTINF:-1 tvg-logo="//cdn.example.com/l.png",C',
        'http://x.com/3',
        '#EXTINF:-1 tvg-logo="HTTPS://cdn.example.com/l.png",D',
        'http://x.com/4',
        '#EXTINF:-1 tvg-logo="logo.png",E',
        'http://x.com/5',
      ].join('\n'),
    );
    expect(r.channels.map((c) => c.logo)).toEqual(['', '', '', 'HTTPS://cdn.example.com/l.png', '']);
  });
});

describe('parseM3U: nombre vacío', () => {
  it('usa tvg-name, luego tvg-id, luego nombre derivado', () => {
    const r = parseM3U(
      [
        '#EXTINF:-1 tvg-name="Nombre TVG" tvg-id="id1",',
        'http://x.com/1',
        '#EXTINF:-1 tvg-id="id2",   ',
        'http://x.com/2',
        '#EXTINF:-1,',
        'http://x.com/live/tercero.m3u8',
      ].join('\n'),
    );
    expect(r.channels.map((c) => c.name)).toEqual(['Nombre TVG', 'id2', 'tercero']);
  });
});

describe('parseM3U: duplicados', () => {
  it('dedupe por URL; cuenta en duplicates y como issue', () => {
    const r = parseM3U('#EXTINF:-1,Uno\nhttp://x.com/1\n#EXTINF:-1,Uno bis\nhttp://x.com/1\n#EXTINF:-1,Dos\nhttp://x.com/2');
    expect(r.channels.map((c) => c.name)).toEqual(['Uno', 'Dos']);
    expect(r.report.duplicates).toBe(1);
    expect(r.report.imported).toBe(2);
    expect(r.report.issues).toHaveLength(1);
    expect(r.report.issues[0]).toMatchObject({ line: 4, reason: expect.stringMatching(/duplicad/i) });
  });

  it('el sufijo Kodi no evita detectar el duplicado', () => {
    const r = parseM3U('http://x.com/1\nhttp://x.com/1|User-Agent=X');
    expect(r.channels).toHaveLength(1);
    expect(r.report.duplicates).toBe(1);
  });
});

describe('parseM3U: formato del fichero', () => {
  const body = ['#EXTM3U', '#EXTINF:-1 group-title="G",Uno', 'http://x.com/1', '#EXTINF:-1,Dos', 'http://x.com/2'];

  it('BOM', () => {
    const r = parseM3U('\uFEFF' + body.join('\n'));
    expect(r.channels).toHaveLength(2);
    expect(r.report.ignored).toBe(0);
  });

  it('CRLF, CR antiguo y mezcla', () => {
    expect(parseM3U(body.join('\r\n')).channels).toHaveLength(2);
    expect(parseM3U(body.join('\r')).channels).toHaveLength(2);
    const mixed = parseM3U(body[0] + '\r\n' + body[1] + '\r' + body[2] + '\n' + body[3] + '\r\n\r\n' + body[4]);
    expect(mixed.channels).toHaveLength(2);
    expect(mixed.report.ignored).toBe(0);
  });

  it('los números de línea cuentan CRLF como un solo salto', () => {
    const r = parseM3U('#EXTM3U\r\n\r\nbasura\r\nhttp://x.com/1');
    expect(r.report.issues[0].line).toBe(3);
  });

  it('sin #EXTM3U se tolera si hay entradas', () => {
    const r = parseM3U(body.slice(1).join('\n'));
    expect(r.channels).toHaveLength(2);
    expect(r.report.issues).toHaveLength(0);
  });

  it('solo URLs, sin ninguna directiva', () => {
    const r = parseM3U('http://x.com/a\nhttp://x.com/b\n');
    expect(r.channels).toHaveLength(2);
  });

  it('espacios alrededor de líneas y directivas', () => {
    const r = parseM3U('  #EXTM3U  \n   #EXTINF:-1,Uno   \n   http://x.com/1   \n');
    expect(r.channels[0]).toMatchObject({ name: 'Uno', url: 'http://x.com/1' });
  });

  it('directivas en minúsculas', () => {
    const r = parseM3U('#extm3u\n#extinf:-1 group-title="G",Uno\nhttp://x.com/1');
    expect(r.channels[0]).toMatchObject({ name: 'Uno', group: 'G' });
  });
});

describe('parseM3U: entradas no M3U', () => {
  it('HTML (p. ej. login de Drive) devuelve 0 canales con issue explicativo', () => {
    const html = '<!DOCTYPE html>\n<html><head><title>Sign in</title></head>\n<body><a href="http://accounts.example.com/x">Sign in</a></body></html>';
    const r = parseM3U(html);
    expect(r.channels).toHaveLength(0);
    expect(r.report.imported).toBe(0);
    expect(r.report.issues.length).toBeGreaterThan(0);
    expect(r.report.issues[0].reason).toMatch(/html/i);
  });

  it('HTML con BOM y espacios iniciales', () => {
    const r = parseM3U('\uFEFF\n  <html><body>hola</body></html>');
    expect(r.channels).toHaveLength(0);
    expect(r.report.issues[0].reason).toMatch(/html/i);
  });

  it('basura devuelve 0 canales con issues', () => {
    const r = parseM3U('lorem ipsum\nxxxx\n\u0000\u0001\u0002 \nasdf');
    expect(r.channels).toHaveLength(0);
    expect(r.report.issues.length).toBeGreaterThan(0);
    expect(r.report.issues.length).toBeLessThanOrEqual(10);
    expect(r.report.issues[0].reason).toMatch(/no parece una lista m3u/i);
  });

  it('texto vacío', () => {
    const r = parseM3U('   \n\n');
    expect(r.channels).toHaveLength(0);
    expect(r.report.issues[0].reason).toMatch(/vac/i);
    expect(parseM3U('').channels).toHaveLength(0);
  });

  it('solo cabecera #EXTM3U: sin canales y lo dice', () => {
    const r = parseM3U('#EXTM3U\n');
    expect(r.channels).toHaveLength(0);
    expect(r.report.issues[0].reason).toMatch(/no contiene canales/i);
  });

  it('manifiesto HLS de un stream (media playlist) no se importa como segmentos', () => {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-MEDIA-SEQUENCE:0'];
    for (let i = 0; i < 300; i++) lines.push('#EXTINF:9.9,', 'http://cdn.example.com/seg' + i + '.ts');
    lines.push('#EXT-X-ENDLIST');
    const r = parseM3U(lines.join('\n'));
    expect(r.channels).toHaveLength(0);
    expect(r.report.imported).toBe(0);
    expect(r.report.ignored).toBe(1);
    expect(r.report.issues).toHaveLength(1);
    expect(r.report.issues[0].reason).toMatch(/HLS/);
  });

  it('manifiesto HLS maestro (STREAM-INF) tampoco', () => {
    const r = parseM3U('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nhttp://cdn.example.com/low.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nhttp://cdn.example.com/hi.m3u8');
    expect(r.channels).toHaveLength(0);
    expect(r.report.issues[0].reason).toMatch(/HLS/);
  });

  it('una lista IPTV con #EXT-X-VERSION suelto no se confunde con HLS', () => {
    const r = parseM3U('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:-1,Uno\nhttp://x.com/1');
    expect(r.channels).toHaveLength(1);
  });
});

describe('informe', () => {
  it('guarda como máximo las 10 primeras líneas problemáticas, pero cuenta todas', () => {
    const lines: string[] = [];
    for (let i = 0; i < 25; i++) lines.push('basura ' + i);
    lines.push('http://x.com/1');
    const r = parseM3U(lines.join('\n'));
    expect(r.report.ignored).toBe(25);
    expect(r.report.issues).toHaveLength(10);
    expect(r.report.issues[0].line).toBe(1);
    expect(r.report.issues[9].line).toBe(10);
  });

  it('el texto del issue se recorta', () => {
    const r = parseM3U('x'.repeat(5000));
    expect(r.report.issues.some((i) => i.text.length > 130)).toBe(false);
  });

  it('formatReport con singulares y plurales', () => {
    expect(formatReport({ imported: 1, ignored: 1, duplicates: 0, issues: [] })).toBe('1 canal importado, 1 línea ignorada');
    expect(formatReport({ imported: 0, ignored: 0, duplicates: 0, issues: [] })).toBe('0 canales importados, 0 líneas ignoradas');
    expect(formatReport({ imported: 5000, ignored: 2, duplicates: 0, issues: [] })).toBe('5000 canales importados, 2 líneas ignoradas');
    expect(formatReport({ imported: 2, ignored: 1, duplicates: 1, issues: [] })).toBe('2 canales importados, 1 línea ignorada');
  });
});

describe('normalizeText y toChannels', () => {
  it('normalizeText: minúsculas y sin diacríticos', () => {
    expect(normalizeText('Canal ÑANDÚ Información')).toBe('canal nandu informacion');
    expect(normalizeText('Ça va? Ünï')).toBe('ca va? uni');
    expect(normalizeText('')).toBe('');
  });

  it('toChannels asigna listId, id, order y key (nombre + grupo normalizados)', () => {
    const parsed: ParsedChannel[] = [
      { name: 'Información 24h', url: 'http://x.com/1', tvgId: 'a', logo: '', group: 'Noticias' },
      { name: 'Cine', url: 'http://x.com/2', tvgId: '', logo: 'http://l/x.png', group: '' },
    ];
    const ch = toChannels('L1', parsed);
    expect(ch).toHaveLength(2);
    expect(ch[0]).toEqual({
      id: 'L1:0',
      listId: 'L1',
      name: 'Información 24h',
      url: 'http://x.com/1',
      tvgId: 'a',
      logo: '',
      group: 'Noticias',
      order: 0,
      key: 'informacion 24h noticias',
    });
    expect(ch[1].id).toBe('L1:1');
    expect(ch[1].order).toBe(1);
    expect(ch[1].key).toBe('cine');
    expect(toChannels('L1', [])).toEqual([]);
  });
});

describe('serializeM3U', () => {
  const sample = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="a.es" tvg-logo="http://l.example.com/a.png" group-title="Cine, Series",Película "Uno", parte 2',
    'http://x.com/1',
    "#EXTINF:-1 group-title=\"L'Equipe\",L'Équipe",
    'http://x.com/2',
    '#EXTINF:-1,Solo nombre',
    'https://x.com/3',
  ].join('\n');

  it('ida y vuelta: parse -> serialize -> parse da lo mismo', () => {
    const first = parseM3U(sample);
    expect(first.channels).toHaveLength(3);
    const out = serializeM3U(toChannels('L', first.channels));
    const second = parseM3U(out);
    expect(second.channels).toEqual(first.channels);
    expect(second.report).toEqual({ imported: 3, ignored: 0, duplicates: 0, issues: [] });
  });

  it('la salida es limpia: cabecera, atributos vacíos omitidos, \\n final', () => {
    const out = serializeM3U(toChannels('L', parseM3U(sample).channels));
    const lines = out.split('\n');
    expect(lines[0]).toBe('#EXTM3U');
    expect(out.endsWith('\n')).toBe(true);
    expect(out).not.toContain('\r');
    expect(out).toContain('#EXTINF:-1,Solo nombre\n');
    expect(out).toContain('tvg-id="a.es" tvg-logo="http://l.example.com/a.png" group-title="Cine, Series",Película "Uno", parte 2\n');
  });

  it('sanea comillas y saltos de línea en atributos y nombre; es estable al reparsear', () => {
    const dirty = toChannels('L', [
      { name: 'Linea1\nLinea2\r\n#EXTINF:-1,Inyectado', url: 'http://x.com/1', tvgId: 'i"d', logo: 'http://l.example.com/a"b.png', group: 'Gru"po\nX' },
      { name: '', url: 'http://x.com/live/sin_nombre.m3u8', tvgId: '', logo: 'javascript:alert(1)', group: '' },
    ]);
    const out = serializeM3U(dirty);
    const r = parseM3U(out);
    expect(r.report.ignored).toBe(0);
    expect(r.channels).toHaveLength(2);
    expect(r.channels[0].group).toBe("Gru'po X");
    expect(r.channels[0].tvgId).toBe("i'd");
    expect(r.channels[0].name).toBe('Linea1 Linea2 #EXTINF:-1,Inyectado');
    expect(r.channels[1].name).toBe('sin_nombre');
    expect(r.channels[1].logo).toBe('');
    // idempotencia
    expect(serializeM3U(toChannels('L', r.channels))).toBe(out);
    // ninguna línea extra inyectada: 1 cabecera + 2 por canal + 1 vacía final
    expect(out.split('\n')).toHaveLength(1 + 4 + 1);
  });

  it('lista vacía y canales sin URL', () => {
    expect(serializeM3U([])).toBe('#EXTM3U\n');
    const ch = toChannels('L', [{ name: 'X', url: '', tvgId: '', logo: '', group: '' }]);
    expect(serializeM3U(ch)).toBe('#EXTM3U\n');
  });

  it('ida y vuelta de 5.000 canales', () => {
    const parsed: ParsedChannel[] = [];
    for (let i = 0; i < 5000; i++) {
      parsed.push({ name: 'Canal ' + i, url: 'http://x.com/' + i, tvgId: 'id' + i, logo: i % 2 ? 'http://l.example.com/' + i + '.png' : '', group: 'G' + (i % 7) });
    }
    const back = parseM3U(serializeM3U(toChannels('L', parsed)));
    expect(back.channels).toEqual(parsed);
  });
});
