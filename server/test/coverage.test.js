import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCoverageCache,
  computeOsrmIsochrone,
  computePointCoverageArea,
  evaluateViability,
  marchingSquaresPolygons,
  normalizeOsrmUrl,
  probeOsrmStatus,
} from '../src/coverage.js';

const M_PER_DEG_LAT = 111320;
const mPerDegLng = lat => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

beforeEach(() => clearCoverageCache());

test('prefiere NAP en la misma calle (125 m) frente a NAP trasera (50 m recta / 250 m por calle)', async () => {
  const origin = { lat: -34.600, lng: -58.380 };
  const behind = { id: 1, name: 'NAP-Trasera', lat: origin.lat + 50 / M_PER_DEG_LAT, lng: origin.lng, capacity: 8, used: 0 };
  const sameStreet = { id: 2, name: 'NAP-MismaCalle', lat: origin.lat, lng: origin.lng + 120 / mPerDegLng(origin.lat), capacity: 8, used: 2 };

  const mockFetch = async (url) => {
    if (url.includes('/table/v1/foot/')) {
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          distances: [[0, 250, 125]],
          sources: [{ location: [origin.lng, origin.lat] }],
          destinations: [
            { location: [origin.lng, origin.lat] },
            { location: [behind.lng, behind.lat] },
            { location: [sameStreet.lng, sameStreet.lat] },
          ],
        }),
      };
    }
    if (url.includes('/route/v1/foot/')) {
      const isBehind = url.includes(String(behind.lat));
      const dest = isBehind ? behind : sameStreet;
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          routes: [{
            distance: isBehind ? 250 : 125,
            geometry: { type: 'LineString', coordinates: [[origin.lng, origin.lat], [dest.lng, dest.lat]] },
          }],
        }),
      };
    }
    return { ok: false };
  };

  const res = await evaluateViability({
    origin,
    candidates: [behind, sameStreet],
    settings: { maxDropDistanceM: 150, dropMarginM: 20, streetCorridorWidthM: 18, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.mock:5000',
    fetchImpl: mockFetch,
    includePolygon: false,
  });

  assert.equal(res.methodUsed, 'osrm');
  assert.equal(res.viable, true);
  assert.equal(res.best.id, sameStreet.id);
  assert.equal(res.best.distance_m, 145);
  assert.equal(res.candidates[1].id, behind.id);
  assert.equal(res.candidates[1].reachable, false);
  assert.equal(res.candidates[1].viable, false);
  assert.ok(res.candidates[1].detour_ratio > 4);
});

test('margen de acometida cambia viabilidad en el límite de 150 m', async () => {
  const origin = { lat: -34.600, lng: -58.380 };
  const nap = { id: 10, name: 'NAP-10', lat: origin.lat, lng: origin.lng + 135 / mPerDegLng(origin.lat), capacity: 8, used: 0 };

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      code: 'Ok',
      distances: [[0, 135]],
      sources: [{ location: [origin.lng, origin.lat] }],
      destinations: [{ location: [origin.lng, origin.lat] }, { location: [nap.lng, nap.lat] }],
    }),
  });

  const with20 = await evaluateViability({
    origin,
    candidates: [nap],
    settings: { maxDropDistanceM: 150, dropMarginM: 20, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.mock:5000',
    fetchImpl: mockFetch,
    includePolygon: false,
  });
  assert.equal(with20.viable, false);
  assert.equal(with20.candidates[0].distance_m, 155);

  const with10 = await evaluateViability({
    origin,
    candidates: [nap],
    settings: { maxDropDistanceM: 150, dropMarginM: 10, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.mock:5000',
    fetchImpl: mockFetch,
    includePolygon: false,
  });
  assert.equal(with10.viable, true);
  assert.equal(with10.candidates[0].distance_m, 145);
});

test('marchingSquaresPolygons genera MultiPolygon válido con esquina L y hueco interno de manzana', () => {
  const lats = [0, 1, 2, 3, 4, 5, 6];
  const lngs = [0, 1, 2, 3, 4, 5, 6];
  // Forma en L: columna x=1..2 y fila y=1..2 dentro de <= 1.0
  const lGrid = Array.from({ length: 7 }, (_, r) =>
    Array.from({ length: 7 }, (_, c) => {
      if (r === 0 || c === 0 || r === 6 || c === 6) return 3.0;
      return (c <= 2 && r >= 1 && r <= 5) || (r === 1 && c >= 1 && c <= 5) ? 0.5 : 2.5;
    }),
  );
  const lPoly = marchingSquaresPolygons(lGrid, lats, lngs, 1.0);
  assert.equal(lPoly.type, 'MultiPolygon');
  assert.equal(lPoly.coordinates.length, 1);
  const lRing = lPoly.coordinates[0][0];
  assert.deepEqual(lRing[0], lRing[lRing.length - 1]);
  assert.ok(lRing.length >= 6);

  // Anillo cuadrado con manzana interior cerrada (> 1.0 en (3,3)) -> genera anillo exterior + hueco
  const holeGrid = Array.from({ length: 7 }, (_, r) =>
    Array.from({ length: 7 }, (_, c) => {
      if (r === 0 || c === 0 || r === 6 || c === 6) return 3.0;
      if (r === 3 && c === 3) return 2.5;
      return 0.5;
    }),
  );
  const holePoly = marchingSquaresPolygons(holeGrid, lats, lngs, 1.0);
  assert.equal(holePoly.coordinates.length, 1);
  assert.equal(holePoly.coordinates[0].length, 2); // 1 outer + 1 hole
  assert.deepEqual(holePoly.coordinates[0][1][0], holePoly.coordinates[0][1][holePoly.coordinates[0][1].length - 1]);
});

test('computeOsrmIsochrone excluye calles paralelas detrás de muro aunque estén cerca en línea recta', async () => {
  const origin = { lat: -34.601, lng: -58.379 };
  const wallLat = origin.lat + 28 / M_PER_DEG_LAT; // Calle paralela detrás de la manzana a ~28 m en recta, 260 m dando la vuelta

  const mockFetch = async (url) => {
    const coordStr = url.split('/table/v1/foot/')[1].split('?')[0];
    const pts = coordStr.split(';').map(pair => {
      const [lng, lat] = pair.split(',').map(Number);
      return { lat, lng };
    });
    const distances = [0];
    const destinations = [{ location: [origin.lng, origin.lat] }];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      const dx = (p.lng - origin.lng) * mPerDegLng(origin.lat);
      const dy = (p.lat - origin.lat) * M_PER_DEG_LAT;
      if (p.lat > wallLat) {
        // Muro: para llegar a la calle detrás de la casa hay que rodear la manzana (~240 m)
        distances.push(240 + Math.abs(dx));
        destinations.push({ location: [p.lng, wallLat + 15 / M_PER_DEG_LAT] });
      } else {
        // Misma calle horizontal: snap sobre origin.lat
        distances.push(Math.abs(dx));
        destinations.push({ location: [p.lng, origin.lat] });
      }
    }
    return {
      ok: true,
      json: async () => ({
        code: 'Ok',
        distances: [distances],
        sources: [{ location: [origin.lng, origin.lat] }],
        destinations,
      }),
    };
  };

  const iso = await computeOsrmIsochrone(origin, 130, 18, {
    osrmUrl: 'http://osrm.mock:5000',
    fetchImpl: mockFetch,
  });

  assert.equal(iso.ok, true);
  assert.ok(iso.polygon.coordinates.length >= 1);
  // Todos los vértices del polígono deben quedar por debajo de la pared (excluyendo la calle paralela a 240 m)
  const maxPolyLat = Math.max(...iso.polygon.coordinates[0][0].map(c => c[1]));
  assert.ok(maxPolyLat < wallLat + 5 / M_PER_DEG_LAT, `maxPolyLat ${maxPolyLat} superó wallLat ${wallLat}`);
});

test('modo poles rutea únicamente siguiendo postes conectados y genera polígono corredor', async () => {
  const origin = { lat: -34.600, lng: -58.380 };
  const stepLng = 50 / mPerDegLng(origin.lat);
  const poles = [
    { id: 1, name: 'P-1', lat: origin.lat, lng: origin.lng + stepLng * 0.6 },
    { id: 2, name: 'P-2', lat: origin.lat, lng: origin.lng + stepLng * 1.4 },
    { id: 3, name: 'P-3', lat: origin.lat + 35 / M_PER_DEG_LAT, lng: origin.lng + stepLng * 1.4 },
  ];
  const reachableNap = {
    id: 21, name: 'NAP-Poste',
    lat: origin.lat + 35 / M_PER_DEG_LAT,
    lng: origin.lng + stepLng * 1.8,
    capacity: 8, used: 0,
  };
  const isolatedNap = {
    id: 22, name: 'NAP-Aislada',
    lat: origin.lat - 75 / M_PER_DEG_LAT,
    lng: origin.lng,
    capacity: 8, used: 0,
  };

  const res = await evaluateViability({
    origin,
    candidates: [isolatedNap, reachableNap],
    poles,
    settings: { maxDropDistanceM: 180, dropMarginM: 20, streetCorridorWidthM: 18, coverageMode: 'poles', poleMaxSpanM: 60 },
    includePolygon: true,
  });

  assert.equal(res.methodUsed, 'poles');
  assert.equal(res.viable, true);
  assert.equal(res.best.id, reachableNap.id);
  assert.ok(res.best.route_coordinates.length >= 4);
  const isoRes = res.candidates.find(c => c.id === isolatedNap.id);
  assert.equal(isoRes.reachable, false);
  assert.ok(res.polygon.coordinates.length >= 1);
});

test('cuando OSRM no está configurado o falla, cae limpio a distancia en línea recta con fallbackReason', async () => {
  const origin = { lat: -34.600, lng: -58.380 };
  const nap = { id: 31, name: 'NAP-FB', lat: origin.lat, lng: origin.lng + 90 / mPerDegLng(origin.lat), capacity: 8, used: 0 };

  const resNoUrl = await evaluateViability({
    origin,
    candidates: [nap],
    settings: { maxDropDistanceM: 150, dropMarginM: 20, coverageMode: 'streets' },
    osrmUrl: '',
    includePolygon: true,
  });
  assert.equal(resNoUrl.methodUsed, 'straight');
  assert.match(resNoUrl.fallbackReason, /OSRM_URL no configurado/i);
  assert.equal(resNoUrl.viable, true);
  assert.ok(Math.abs(resNoUrl.best.distance_m - 110) < 0.25);

  clearCoverageCache();
  const resErr = await evaluateViability({
    origin,
    candidates: [nap],
    settings: { maxDropDistanceM: 150, dropMarginM: 20, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.down:5000',
    fetchImpl: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); },
    includePolygon: true,
  });
  assert.equal(resErr.methodUsed, 'straight');
  assert.match(resErr.fallbackReason, /OSRM no respondió.*ECONNREFUSED/i);
  assert.ok(resErr.polygon.coordinates.length >= 1);
});

test('normalizeOsrmUrl limpia espacios, comillas, protocolo ausente y rutas accidentales', () => {
  assert.equal(normalizeOsrmUrl(''), null);
  assert.equal(normalizeOsrmUrl('   '), null);
  assert.equal(normalizeOsrmUrl(' "osrm:5000/" '), 'http://osrm:5000');
  assert.equal(normalizeOsrmUrl("'http://tetenet_osrm:5000///'"), 'http://tetenet_osrm:5000');
  assert.equal(normalizeOsrmUrl('https://osrm.miempresa.net/route/v1/foot/'), 'https://osrm.miempresa.net');
  assert.equal(normalizeOsrmUrl('http://osrm:5000/table/v1/foot'), 'http://osrm:5000');
});

test('computeOsrmIsochrone divide /table en lotes <= 81 coordenadas y sigue excluyendo manzanas detrás de muro', async () => {
  const origin = { lat: -34.601, lng: -58.379 };
  const wallLat = origin.lat + 28 / M_PER_DEG_LAT;
  const batchSizes = [];

  const mockFetch = async (url) => {
    const coordStr = url.split('/table/v1/foot/')[1].split('?')[0];
    const pts = coordStr.split(';').map(pair => {
      const [lng, lat] = pair.split(',').map(Number);
      return { lat, lng };
    });
    batchSizes.push(pts.length);
    const distances = [0];
    const destinations = [{ location: [origin.lng, origin.lat] }];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      const dx = (p.lng - origin.lng) * mPerDegLng(origin.lat);
      if (p.lat > wallLat) {
        distances.push(240 + Math.abs(dx));
        destinations.push({ location: [p.lng, wallLat + 15 / M_PER_DEG_LAT] });
      } else {
        distances.push(Math.abs(dx));
        destinations.push({ location: [p.lng, origin.lat] });
      }
    }
    return {
      ok: true,
      json: async () => ({
        code: 'Ok',
        distances: [distances],
        sources: [{ location: [origin.lng, origin.lat] }],
        destinations,
      }),
    };
  };

  const iso = await computeOsrmIsochrone(origin, 130, 18, {
    osrmUrl: 'http://osrm.mock:5000',
    fetchImpl: mockFetch,
  });

  assert.equal(iso.ok, true);
  assert.ok(batchSizes.length > 1, 'se esperaba múltiples lotes para 529 puntos');
  assert.ok(batchSizes.every(n => n <= 81), `tamaño máximo de lote superado: ${Math.max(...batchSizes)}`);
  const maxPolyLat = Math.max(...iso.polygon.coordinates[0][0].map(c => c[1]));
  assert.ok(maxPolyLat < wallLat + 5 / M_PER_DEG_LAT);
});

test('computePointCoverageArea no cachea fallbacks transitorios de OSRM y se recupera al volver OSRM', async () => {
  const origin = { lat: 10.1381, lng: -64.7079 };
  const failArea = await computePointCoverageArea({
    origin,
    settings: { maxDropDistanceM: 150, dropMarginM: 20, streetCorridorWidthM: 18, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.down:5000',
    fetchImpl: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); },
  });
  assert.equal(failArea.methodUsed, 'straight');
  assert.match(failArea.fallbackReason, /ECONNREFUSED/);

  const okArea = await computePointCoverageArea({
    origin,
    settings: { maxDropDistanceM: 150, dropMarginM: 20, streetCorridorWidthM: 18, coverageMode: 'streets' },
    osrmUrl: 'http://osrm.down:5000',
    fetchImpl: async (url) => {
      const coordStr = url.split('/table/v1/foot/')[1].split('?')[0];
      const pts = coordStr.split(';').map(pair => pair.split(',').map(Number));
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          distances: [pts.map((_, i) => (i === 0 ? 0 : 40))],
          sources: [{ location: [origin.lng, origin.lat] }],
          destinations: pts.map(() => ({ location: [origin.lng, origin.lat] })),
        }),
      };
    },
  });
  assert.equal(okArea.methodUsed, 'osrm');
  assert.equal(okArea.fallbackReason, null);
});

test('probeOsrmStatus detecta conectividad real y genera pista ante ENOTFOUND', async () => {
  const okProbe = await probeOsrmStatus({
    osrmUrl: 'osrm:5000',
    origin: { lat: 10.1381, lng: -64.7079 },
    fetchImpl: async (url) => {
      if (url.includes('/route/v1/foot/')) {
        return { ok: true, json: async () => ({ code: 'Ok', routes: [{ distance: 78.4 }] }) };
      }
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          distances: [[0, 78.4]],
          sources: [{ location: [-64.7079, 10.1381] }],
          destinations: [{ location: [-64.7079, 10.1381] }, { location: [-64.7074, 10.1386] }],
        }),
      };
    },
  });
  assert.equal(okProbe.configured, true);
  assert.equal(okProbe.normalizedHost, 'http://osrm:5000');
  assert.equal(okProbe.reachable, true);
  assert.equal(okProbe.routeOk, true);
  assert.equal(okProbe.tableOk, true);
  assert.equal(okProbe.sampleDistanceM, 78.4);

  const dnsErrProbe = await probeOsrmStatus({
    osrmUrl: 'http://mal-nombre:5000',
    fetchImpl: async () => {
      const err = new Error('fetch failed');
      err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND mal-nombre'), { code: 'ENOTFOUND', hostname: 'mal-nombre' });
      throw err;
    },
  });
  assert.equal(dnsErrProbe.configured, true);
  assert.equal(dnsErrProbe.reachable, false);
  assert.match(dnsErrProbe.error, /ENOTFOUND/);
  assert.match(dnsErrProbe.hint, /Easypanel|PROYECTO_SERVICIO/i);
});
