import { describe, expect, it } from 'vitest';
import { cleanCategory, cleanTitle, episodeTitle, isDone, nextUp, parseVodCategories, parseVodDetail, parseVodItems, posterUrl, resumeAt, searchVod } from '../src/vod';
import type { Watched } from '../src/vod';
import { crestText, teamsOf } from '../src/ui/sportsCard';

describe('películas y series: lectura de la API', () => {
  it('limpia títulos y categorías', () => {
    expect(cleanTitle('ES - Ven a volar conmigo (2026)')).toEqual({ title: 'Ven a volar conmigo', year: '2026' });
    expect(cleanTitle('1917 (2019)')).toEqual({ title: '1917', year: '2019' });
    expect(cleanTitle('Spider-Man')).toEqual({ title: 'Spider-Man', year: '' });
    expect(cleanCategory('VOD - NETFLIX')).toBe('Netflix');
    expect(cleanCategory('SRS - HBO')).toBe('HBO');
    expect(cleanCategory('VOD - NUEVO 2024/2026 [ES]')).toBe('Nuevo 2024/2026');
    expect(cleanCategory('VOD - NIÑOS y FAMILIA')).toBe('Niños y Familia');
  });
  it('marca las categorías de adultos y descarta lo que no vale', () => {
    const c = parseVodCategories([{ category_id: '1', category_name: 'VOD - SPAIN' }, { category_id: 2, category_name: 'VOD - ADULT +18' }, { category_id: '../x', category_name: 'mala' }, null]);
    expect(c.map((x) => [x.id, x.adult])).toEqual([['1', false], ['2', true]]);
  });
  it('películas: sin repetidos, ids seguros y extensión comprobada', () => {
    const v = parseVodItems(
      [
        { stream_id: 7, name: 'ES - Uno (2020)', stream_icon: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/a.jpg', container_extension: 'mkv', category_id: '1', rating: '7.5' },
        { stream_id: 7, name: 'repetida' },
        { stream_id: 8, name: 'Dos', stream_icon: 'javascript:alert(1)', container_extension: '../../x' },
        { stream_id: '9/../..', name: 'mala' },
      ],
      'movie',
    );
    expect(v.map((x) => [x.id, x.title, x.year, x.ext, x.poster !== ''])).toEqual([['7', 'Uno', '2020', 'mkv', true], ['8', 'Dos', '', 'mp4', false]]);
    expect(posterUrl(v[0].poster, 'w342')).toBe('https://image.tmdb.org/t/p/w342/a.jpg');
    expect(posterUrl('http://otro/x.jpg', 'w342')).toBe('http://otro/x.jpg');
  });
  it('series: episodios en orden, especiales al final y también como lista de listas', () => {
    const e = (id: number, season: number, n: number): object => ({ id, season, episode_num: n, title: 'ES - S - S0' + season + 'E0' + n + ' - Nombre ' + n, container_extension: 'mkv' });
    const d = parseVodDetail({ info: { plot: 'x' }, episodes: { '0': [e(9, 0, 1)], '2': [e(3, 2, 1)], '1': [e(2, 1, 2), e(1, 1, 1)] } }, 'series');
    expect(d.episodes.map((x) => x.id)).toEqual(['1', '2', '3', '9']);
    expect(d.episodes[0].title).toBe('Nombre 1');
    expect(parseVodDetail({ episodes: [[e(1, 1, 1)]] }, 'series').episodes.length).toBe(1);
    expect(parseVodDetail(null, 'series').episodes).toEqual([]);
    expect(episodeTitle('ES - Serie - S01E03 - Épisode 3', 3)).toBe('Episodio 3');
  });
  it('busca sin acentos y en cualquier orden', () => {
    const v = parseVodItems([{ stream_id: 1, name: 'El camión' }, { stream_id: 2, name: 'Camión rojo' }], 'movie');
    expect(searchVod(v, 'camion', 9).map((x) => x.id)).toEqual(['2', '1']);
    expect(searchVod(v, 'rojo cam', 9).map((x) => x.id)).toEqual(['2']);
    expect(searchVod(v, '  ', 9)).toEqual([]);
  });
});

describe('seguir viendo', () => {
  it('se reanuda salvo recién empezada o acabada', () => {
    expect(resumeAt([10, 6000])).toBe(0);
    expect(resumeAt([600, 6000])).toBe(600);
    expect(resumeAt([5900, 6000])).toBe(0);
    expect(isDone([5900, 6000])).toBe(true);
  });
  it('tras acabar un episodio toca el siguiente', () => {
    const eps = parseVodDetail({ episodes: { '1': [{ id: 1, season: 1, episode_num: 1 }, { id: 2, season: 1, episode_num: 2 }] } }, 'series').episodes;
    const w = (pos: Watched['pos'], last: string): Watched => ({ listId: 'l', kind: 'series', id: 's', title: '', year: '', poster: '', ext: '', at: 0, pos, last, lastLabel: '' });
    expect(nextUp(eps, null)).toBe(0);
    expect(nextUp(eps, w({ '1': [100, 1000] }, '1'))).toBe(0);
    expect(nextUp(eps, w({ '1': [990, 1000] }, '1'))).toBe(1);
    expect(nextUp(eps, w({ '2': [990, 1000] }, '2'))).toBe(1);
  });
});

describe('tarjeta de partido', () => {
  it('separa los equipos y saca las iniciales', () => {
    expect(teamsOf('Real Madrid - Girona')).toEqual(['Real Madrid', 'Girona']);
    expect(teamsOf('Saint-Étienne vs. Lyon')).toEqual(['Saint-Étienne', 'Lyon']);
    expect(teamsOf('GP de Qatar - Carrera - Moto2')).toBeNull();
    expect(crestText('FC Barcelona')).toBe('BAR');
    expect(crestText('Real Madrid')).toBe('RM');
  });
});
