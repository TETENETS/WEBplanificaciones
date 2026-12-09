import { haversine } from './routes/poles.js';

export const DEFAULT_PROJECT_SETTINGS = {
  maxDropDistanceM: 150,
  dropMarginM: 20,
  streetCorridorWidthM: 18,
  coverageMode: 'streets',
  poleMaxSpanM: 80,
};

const VALID_MODES = new Set(['streets', 'poles', 'straight']);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const round1 = n => Math.round(n * 10) / 10;
const round2 = n => Math.round(n * 100) / 100;

export function normalizeOsrmUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  s = s.replace(/\/+(route|table|nearest)\/v1(?:\/.*)?$/i, '').replace(/\/+$/, '');
  return s || null;
}

export function normalizeProjectSettings(raw = {}) {
  const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  const maxDropDistanceM = Math.round(clamp(num(raw.maxDropDistanceM, DEFAULT_PROJECT_SETTINGS.maxDropDistanceM), 20, 2000));
  const dropMarginM = Math.round(clamp(num(raw.dropMarginM, DEFAULT_PROJECT_SETTINGS.dropMarginM), 0, 200));
  const streetCorridorWidthM = Math.round(clamp(num(raw.streetCorridorWidthM, DEFAULT_PROJECT_SETTINGS.streetCorridorWidthM), 5, 60));
  const poleMaxSpanM = Math.round(clamp(num(raw.poleMaxSpanM, DEFAULT_PROJECT_SETTINGS.poleMaxSpanM), 10, 500));
  const coverageMode = VALID_MODES.has(raw.coverageMode) ? raw.coverageMode : DEFAULT_PROJECT_SETTINGS.coverageMode;
  return { maxDropDistanceM, dropMarginM, streetCorridorWidthM, coverageMode, poleMaxSpanM };
}

// ==================== Caché LRU/TTL de polígonos de cobertura ====================
const CACHE_MAX = 250;
const CACHE_TTL_MS = 10 * 60 * 1000;
const coverageCache = new Map();

export function clearCoverageCache() {
  coverageCache.clear();
}

function cacheGet(key) {
  const hit = coverageCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    coverageCache.delete(key);
    return null;
  }
  coverageCache.delete(key);
  coverageCache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value) {
  if (coverageCache.has(key)) coverageCache.delete(key);
  coverageCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (coverageCache.size > CACHE_MAX) {
    const oldest = coverageCache.keys().next().value;
    coverageCache.delete(oldest);
  }
}

// ==================== Geometría & Marching Squares ====================
const M_PER_DEG_LAT = 111320;
const metersPerDegLng = lat => M_PER_DEG_LAT * Math.max(0.1, Math.cos((lat * Math.PI) / 180));

export function computeCirclePolygon(lat, lng, radiusM, steps = 48) {
  const r = Math.max(2, Number(radiusM) || 2);
  const dLat = r / M_PER_DEG_LAT;
  const dLng = r / metersPerDegLng(lat);
  const ring = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([Number((lng + dLng * Math.cos(a)).toFixed(6)), Number((lat + dLat * Math.sin(a)).toFixed(6))]);
  }
  ring.push([...ring[0]]);
  return { type: 'MultiPolygon', coordinates: [[ring]] };
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return a / 2;
}

function pointInRing(pt, ring) {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function perpDistSq(p, a, b) {
  let x = a[0], y = a[1];
  const dx = b[0] - x, dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy)));
    x += dx * t;
    y += dy * t;
  }
  const ex = p[0] - x, ey = p[1] - y;
  return ex * ex + ey * ey;
}

function dpSimplify(pts, tolSq) {
  if (pts.length <= 2) return pts;
  let maxD = 0, idx = 0;
  const first = pts[0], last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistSq(pts[i], first, last);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > tolSq) {
    const left = dpSimplify(pts.slice(0, idx + 1), tolSq);
    const right = dpSimplify(pts.slice(idx), tolSq);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function simplifyClosedRing(ring, tolDeg = 0.000014) {
  if (ring.length <= 5) return ring;
  const open = ring.slice(0, -1);
  const mid = Math.floor(open.length / 2);
  const s1 = dpSimplify(open.slice(0, mid + 1), tolDeg * tolDeg);
  const s2 = dpSimplify([...open.slice(mid), open[0]], tolDeg * tolDeg);
  const merged = [...s1.slice(0, -1), ...s2];
  if (merged.length < 4) return ring;
  const last = merged[merged.length - 1];
  if (last[0] !== merged[0][0] || last[1] !== merged[0][1]) merged.push([...merged[0]]);
  return merged;
}

const MS_TABLE = {
  1: [[3, 0]],
  2: [[0, 1]],
  3: [[3, 1]],
  4: [[1, 2]],
  6: [[0, 2]],
  7: [[3, 2]],
  8: [[2, 3]],
  9: [[2, 0]],
  11: [[2, 1]],
  12: [[1, 3]],
  13: [[1, 0]],
  14: [[0, 3]],
};

/**
 * Marching Squares puro en JS. Convierte una matriz escalar (donde valores <= threshold son "dentro")
 * en un GeoJSON MultiPolygon con anillos exteriores y huecos por manzanas/muros cerrados.
 */
export function marchingSquaresPolygons(grid, lats, lngs, threshold = 1.0) {
  const H = lats.length;
  const W = lngs.length;
  if (H < 2 || W < 2) return { type: 'MultiPolygon', coordinates: [] };

  const ptKey = ([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`;
  const interp = (v1, v2) => {
    if (Math.abs(v2 - v1) < 1e-9) return 0.5;
    return clamp((threshold - v1) / (v2 - v1), 0.05, 0.95);
  };

  const segments = [];
  for (let r = 0; r < H - 1; r++) {
    for (let c = 0; c < W - 1; c++) {
      const bl = Math.min(grid[r][c], 3.0);
      const br = Math.min(grid[r][c + 1], 3.0);
      const tr = Math.min(grid[r + 1][c + 1], 3.0);
      const tl = Math.min(grid[r + 1][c], 3.0);
      const mask = (bl <= threshold ? 1 : 0) | (br <= threshold ? 2 : 0) | (tr <= threshold ? 4 : 0) | (tl <= threshold ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      let pairs;
      if (mask === 5) {
        const center = (bl + br + tr + tl) / 4;
        pairs = center <= threshold ? [[3, 2], [1, 0]] : [[3, 0], [1, 2]];
      } else if (mask === 10) {
        const center = (bl + br + tr + tl) / 4;
        pairs = center <= threshold ? [[0, 3], [2, 1]] : [[0, 1], [2, 3]];
      } else {
        pairs = MS_TABLE[mask];
      }

      const edgePt = e => {
        if (e === 0) { const t = interp(bl, br); return [Number((lngs[c] + t * (lngs[c + 1] - lngs[c])).toFixed(6)), Number(lats[r].toFixed(6))]; }
        if (e === 1) { const t = interp(br, tr); return [Number(lngs[c + 1].toFixed(6)), Number((lats[r] + t * (lats[r + 1] - lats[r])).toFixed(6))]; }
        if (e === 2) { const t = interp(tl, tr); return [Number((lngs[c] + t * (lngs[c + 1] - lngs[c])).toFixed(6)), Number(lats[r + 1].toFixed(6))]; }
        const t = interp(bl, tl);
        return [Number(lngs[c].toFixed(6)), Number((lats[r] + t * (lats[r + 1] - lats[r])).toFixed(6))];
      };

      for (const [e1, e2] of pairs) {
        const p1 = edgePt(e1);
        const p2 = edgePt(e2);
        if (p1[0] !== p2[0] || p1[1] !== p2[1]) segments.push([p1, p2]);
      }
    }
  }

  const byStart = new Map();
  segments.forEach((seg, idx) => {
    const k = ptKey(seg[0]);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(idx);
  });

  const used = new Array(segments.length).fill(false);
  const rawRings = [];
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const ring = [segments[i][0], segments[i][1]];
    const startKey = ptKey(segments[i][0]);
    let curKey = ptKey(segments[i][1]);
    let guard = 0;
    while (curKey !== startKey && guard++ < segments.length + 2) {
      const nextList = byStart.get(curKey);
      const nextIdx = nextList?.find(idx => !used[idx]);
      if (nextIdx == null) break;
      used[nextIdx] = true;
      ring.push(segments[nextIdx][1]);
      curKey = ptKey(segments[nextIdx][1]);
    }
    if (ring.length >= 4 && ptKey(ring[0]) === ptKey(ring[ring.length - 1])) {
      ring[ring.length - 1] = [...ring[0]];
      const simp = simplifyClosedRing(ring);
      if (simp.length >= 4 && Math.abs(signedArea(simp)) > 1e-12) {
        rawRings.push(simp);
      }
    }
  }

  const outers = [];
  const holes = [];
  for (const r of rawRings) {
    const area = signedArea(r);
    if (area < 0) outers.push({ ring: r, absArea: -area, bbox: ringBbox(r), holes: [] });
    else if (area > 0) holes.push({ ring: r, pt: r[0] });
  }
  outers.sort((a, b) => b.absArea - a.absArea);

  for (const h of holes) {
    let bestOuter = null;
    for (const o of outers) {
      if (h.pt[0] < o.bbox[0] || h.pt[0] > o.bbox[2] || h.pt[1] < o.bbox[1] || h.pt[1] > o.bbox[3]) continue;
      if (pointInRing(h.pt, o.ring)) {
        if (!bestOuter || o.absArea < bestOuter.absArea) bestOuter = o;
      }
    }
    if (bestOuter) bestOuter.holes.push(h.ring);
  }

  return {
    type: 'MultiPolygon',
    coordinates: outers.map(o => [o.ring, ...o.holes]),
  };
}

function ringBbox(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

// ==================== Helpers OSRM ====================
function safeOsrmDisplay(urlStr) {
  if (!urlStr) return null;
  try {
    const u = new URL(urlStr);
    return `${u.protocol}//${u.host}`;
  } catch {
    return String(urlStr).slice(0, 120);
  }
}

function describeFetchError(err, timeoutMs) {
  const name = err?.name || '';
  const code = err?.cause?.code || err?.code || '';
  if (name === 'AbortError' || name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') {
    return `Timeout (${timeoutMs} ms)`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    const host = err?.cause?.hostname || err?.hostname || '';
    return host ? `DNS ${code} ${host}` : `DNS ${code}`;
  }
  if (code === 'ECONNREFUSED') {
    return 'Conexión rechazada (ECONNREFUSED)';
  }
  const msg = code ? `${code}: ${err?.cause?.message || err?.message || ''}` : (err?.message || 'Error de red');
  return String(msg).slice(0, 120);
}

export async function osrmTableDistances(
  origin,
  targets,
  { osrmUrl = process.env.OSRM_URL, fetchImpl = fetch, timeoutMs = 8000, batchSize = 80, concurrency = 4, logger = null } = {},
) {
  const base = normalizeOsrmUrl(osrmUrl);
  if (!base) return { ok: false, error: 'OSRM_URL no configurado' };
  if (!targets.length) return { ok: true, distances: [], sourceSnapM: 0, destSnapsM: [], destLocations: [] };

  try {
    new URL(base);
  } catch {
    return { ok: false, error: 'OSRM_URL inválida' };
  }

  const effBatch = Math.max(1, Math.min(Number(batchSize) || 80, 500));
  const effConc = Math.max(1, Math.min(Number(concurrency) || 4, 8));
  const chunks = [];
  for (let start = 0; start < targets.length; start += effBatch) {
    chunks.push({ start, items: targets.slice(start, start + effBatch) });
  }

  const distances = new Array(targets.length).fill(Infinity);
  const destSnapsM = new Array(targets.length).fill(Infinity);
  const destLocations = new Array(targets.length).fill(null);
  let sourceSnapM = 0;
  let hasSourceSnap = false;
  let firstFailure = null;
  let nextChunkIdx = 0;

  const worker = async () => {
    for (;;) {
      if (firstFailure) return;
      const idx = nextChunkIdx++;
      if (idx >= chunks.length) return;
      const { start, items } = chunks[idx];
      const all = [origin, ...items];
      const coords = all.map(p => `${p.lng},${p.lat}`).join(';');
      try {
        const res = await fetchImpl(`${base}/table/v1/foot/${coords}?sources=0&annotations=distance`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          let parsed = null;
          try { parsed = txt ? JSON.parse(txt) : null; } catch { /* ignore */ }
          let errStr = `HTTP ${res.status}`;
          if (parsed?.code) errStr += ` (${parsed.code})`;
          else if (parsed?.message) errStr += `: ${String(parsed.message).slice(0, 80)}`;
          logger?.warn?.({ osrmHost: safeOsrmDisplay(base), status: res.status, code: parsed?.code, detail: txt.slice(0, 160) }, 'OSRM /table error HTTP');
          if (!firstFailure) firstFailure = { ok: false, error: errStr, status: res.status };
          return;
        }
        const data = await res.json();
        if (data?.code !== 'Ok' || !Array.isArray(data.distances?.[0])) {
          const errStr = `OSRM ${data?.code || 'respuesta inválida'}${data?.message ? `: ${String(data.message).slice(0, 80)}` : ''}`;
          logger?.warn?.({ osrmHost: safeOsrmDisplay(base), code: data?.code, message: data?.message }, 'OSRM /table código inesperado');
          if (!firstFailure) firstFailure = { ok: false, error: errStr };
          return;
        }
        const rawRow = data.distances[0];
        const srcLoc = data.sources?.[0]?.location;
        if (!hasSourceSnap && srcLoc) {
          sourceSnapM = haversine(origin, { lat: srcLoc[1], lng: srcLoc[0] });
          hasSourceSnap = true;
        }
        for (let i = 0; i < items.length; i++) {
          const d = rawRow[i + 1];
          distances[start + i] = d == null || !Number.isFinite(d) ? Infinity : d;
          const loc = data.destinations?.[i + 1]?.location ?? null;
          destLocations[start + i] = loc;
          destSnapsM[start + i] = loc ? haversine(items[i], { lat: loc[1], lng: loc[0] }) : Infinity;
        }
      } catch (err) {
        const errStr = describeFetchError(err, timeoutMs);
        logger?.warn?.({ osrmHost: safeOsrmDisplay(base), error: errStr }, 'OSRM /table fallo de conexión');
        if (!firstFailure) firstFailure = { ok: false, error: errStr };
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(effConc, chunks.length) }, worker));
  if (firstFailure) return firstFailure;
  return { ok: true, distances, sourceSnapM, destSnapsM, destLocations };
}

export async function osrmStreetRoute(from, to, { osrmUrl = process.env.OSRM_URL, fetchImpl = fetch, timeoutMs = 5000, logger = null } = {}) {
  const base = normalizeOsrmUrl(osrmUrl);
  if (!base) return null;
  try {
    const res = await fetchImpl(
      `${base}/route/v1/foot/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!res.ok) {
      logger?.warn?.({ osrmHost: safeOsrmDisplay(base), status: res.status }, 'OSRM /route error HTTP');
      return null;
    }
    const data = await res.json();
    const r = data.routes?.[0];
    if (data.code !== 'Ok' || !r) {
      logger?.warn?.({ osrmHost: safeOsrmDisplay(base), code: data?.code }, 'OSRM /route código inesperado');
      return null;
    }
    return { distance_m: r.distance, coordinates: r.geometry.coordinates };
  } catch (err) {
    logger?.warn?.({ osrmHost: safeOsrmDisplay(base), error: describeFetchError(err, timeoutMs) }, 'OSRM /route fallo de conexión');
    return null;
  }
}

function buildPaddedGridCoords(origin, extentM, n = 23) {
  const half = Math.max(10, extentM);
  const dLatStep = (2 * half) / Math.max(n - 1, 1) / M_PER_DEG_LAT;
  const dLngStep = (2 * half) / Math.max(n - 1, 1) / metersPerDegLng(origin.lat);
  const minLat = origin.lat - ((n - 1) / 2) * dLatStep;
  const minLng = origin.lng - ((n - 1) / 2) * dLngStep;

  const lats = [];
  const lngs = [];
  for (let i = -1; i <= n; i++) {
    lats.push(minLat + i * dLatStep);
    lngs.push(minLng + i * dLngStep);
  }
  const interiorPoints = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      interiorPoints.push({ lat: lats[r + 1], lng: lngs[c + 1], r: r + 1, c: c + 1 });
    }
  }
  const grid = Array.from({ length: n + 2 }, () => new Array(n + 2).fill(3.0));
  return { n, lats, lngs, grid, interiorPoints };
}

export async function computeOsrmIsochrone(origin, maxStreetM, corridorWidthM, opts = {}) {
  if (maxStreetM <= 0) {
    return { ok: true, polygon: computeCirclePolygon(origin.lat, origin.lng, Math.min(corridorWidthM, 10), 24) };
  }
  const extentM = maxStreetM + corridorWidthM + 10;
  const { lats, lngs, grid, interiorPoints } = buildPaddedGridCoords(origin, extentM, 23);
  const tbl = await osrmTableDistances(origin, interiorPoints, opts);
  if (!tbl?.ok) return { ok: false, error: tbl?.error || 'sin respuesta' };

  const effStreetMax = Math.max(maxStreetM, 1);
  const effCorridor = Math.max(corridorWidthM, 1);
  const effTotal = Math.max(maxStreetM + corridorWidthM, 1);

  for (let i = 0; i < interiorPoints.length; i++) {
    const pt = interiorPoints[i];
    const dStreet = tbl.distances[i];
    const dSnap = tbl.destSnapsM[i];
    const effStreet = Number.isFinite(dStreet) ? dStreet + tbl.sourceSnapM : Infinity;
    const ratio = !Number.isFinite(effStreet) || !Number.isFinite(dSnap)
      ? 3.0
      : Math.min(3.0, Math.max(effStreet / effStreetMax, dSnap / effCorridor, (effStreet + dSnap) / effTotal));
    grid[pt.r][pt.c] = ratio;
  }

  let polygon = marchingSquaresPolygons(grid, lats, lngs, 1.0);
  if (!polygon.coordinates.length) {
    polygon = computeCirclePolygon(origin.lat, origin.lng, Math.min(corridorWidthM, maxStreetM || 10), 24);
  }
  return { ok: true, polygon };
}

// ==================== Cobertura por red de postes ====================
function pointToSegmentDistM(pt, a, b) {
  const mLng = metersPerDegLng(pt.lat);
  const ax = (a.lng - pt.lng) * mLng;
  const ay = (a.lat - pt.lat) * M_PER_DEG_LAT;
  const bx = (b.lng - pt.lng) * mLng;
  const by = (b.lat - pt.lat) * M_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-6 ? clamp(-(ax * dx + ay * dy) / lenSq, 0, 1) : 0;
  const px = ax + t * dx;
  const py = ay + t * dy;
  const segLen = Math.sqrt(lenSq);
  return {
    snapM: Math.hypot(px, py),
    distFromA: t * segLen,
    distFromB: (1 - t) * segLen,
  };
}

export function computePoleNetwork(origin, poles, maxSpanM) {
  const nodes = [origin, ...poles];
  const n = nodes.length;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const done = new Array(n).fill(false);
  const edges = [];
  dist[0] = 0;

  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) {
      if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    }
    if (u < 0) break;
    done[u] = true;
    for (let v = 1; v < n; v++) {
      if (v === u) continue;
      const d = haversine(nodes[u], nodes[v]);
      if (d > maxSpanM) continue;
      if (u < v) edges.push([u, v]);
      if (!done[v] && dist[u] + d < dist[v]) {
        dist[v] = dist[u] + d;
        prev[v] = u;
      }
    }
  }

  const routeToTarget = target => {
    const direct = haversine(origin, target);
    let bestDist = direct <= Math.min(25, maxSpanM) ? direct : Infinity;
    let bestNode = bestDist < Infinity ? 0 : -1;
    for (let i = 1; i < n; i++) {
      if (!Number.isFinite(dist[i])) continue;
      const tail = haversine(nodes[i], target);
      if (tail <= maxSpanM && dist[i] + tail < bestDist) {
        bestDist = dist[i] + tail;
        bestNode = i;
      }
    }
    if (bestNode < 0) return null;
    const coords = [[target.lng, target.lat]];
    for (let cur = bestNode; cur >= 0; cur = prev[cur]) {
      coords.unshift([nodes[cur].lng, nodes[cur].lat]);
      if (cur === 0) break;
    }
    return { distance_m: bestDist, coordinates: coords };
  };

  const buildPolygon = (maxStreetM, corridorWidthM) => {
    if (maxStreetM <= 0) {
      return computeCirclePolygon(origin.lat, origin.lng, Math.min(corridorWidthM, 10), 24);
    }
    const activeEdges = edges.filter(([u, v]) => dist[u] <= maxStreetM || dist[v] <= maxStreetM);
    if (!activeEdges.length) {
      return computeCirclePolygon(origin.lat, origin.lng, Math.min(corridorWidthM, maxStreetM), 24);
    }
    const extentM = maxStreetM + corridorWidthM + 10;
    const { lats, lngs, grid, interiorPoints } = buildPaddedGridCoords(origin, extentM, 25);
    const effStreetMax = Math.max(maxStreetM, 1);
    const effCorridor = Math.max(corridorWidthM, 1);
    const effTotal = Math.max(maxStreetM + corridorWidthM, 1);

    for (const pt of interiorPoints) {
      let bestRatio = 3.0;
      for (const [u, v] of activeEdges) {
        const s = pointToSegmentDistM(pt, nodes[u], nodes[v]);
        const along = Math.min(dist[u] + s.distFromA, dist[v] + s.distFromB);
        const ratio = Math.max(along / effStreetMax, s.snapM / effCorridor, (along + s.snapM) / effTotal);
        if (ratio < bestRatio) bestRatio = ratio;
      }
      grid[pt.r][pt.c] = bestRatio;
    }

    const poly = marchingSquaresPolygons(grid, lats, lngs, 1.0);
    return poly.coordinates.length
      ? poly
      : computeCirclePolygon(origin.lat, origin.lng, Math.min(corridorWidthM, maxStreetM), 24);
  };

  return { routeToTarget, buildPolygon, reachablePolesCount: dist.filter((d, i) => i > 0 && Number.isFinite(d)).length };
}

// ==================== Orquestación de área y viabilidad ====================
function poleSignature(poles) {
  if (!poles?.length) return '0';
  let sum = 0;
  for (let i = 0; i < poles.length; i++) sum += poles[i].id || i;
  return `${poles.length}:${sum}`;
}

export async function computePointCoverageArea({ origin, poles = [], settings: rawSettings, osrmUrl = process.env.OSRM_URL, fetchImpl = fetch, logger = null }) {
  const settings = normalizeProjectSettings(rawSettings);
  const effectiveStreetM = Math.max(0, settings.maxDropDistanceM - settings.dropMarginM);
  const normUrl = normalizeOsrmUrl(osrmUrl);
  const poleSig = settings.coverageMode === 'poles' ? poleSignature(poles) : 'none';
  const cacheKey = [
    origin.lat.toFixed(5),
    origin.lng.toFixed(5),
    settings.maxDropDistanceM,
    settings.dropMarginM,
    settings.streetCorridorWidthM,
    settings.coverageMode,
    settings.poleMaxSpanM,
    poleSig,
    normUrl ? '1' : '0',
  ].join(':');

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  let methodUsed = 'straight';
  let fallbackReason = null;
  let polygon = null;

  if (settings.coverageMode === 'streets') {
    const iso = await computeOsrmIsochrone(origin, effectiveStreetM, settings.streetCorridorWidthM, { osrmUrl: normUrl, fetchImpl, logger });
    if (iso?.ok) {
      methodUsed = 'osrm';
      polygon = iso.polygon;
    } else {
      methodUsed = 'straight';
      fallbackReason = normUrl
        ? `OSRM no respondió (${iso?.error || 'sin detalle'}); usando radio en línea recta`
        : 'OSRM_URL no configurado; usando radio en línea recta';
      polygon = computeCirclePolygon(origin.lat, origin.lng, Math.max(effectiveStreetM, 10));
    }
  } else if (settings.coverageMode === 'poles') {
    methodUsed = 'poles';
    const pn = computePoleNetwork(origin, poles, settings.poleMaxSpanM);
    if (!pn.reachablePolesCount) {
      fallbackReason = `Sin postes conectados dentro de ${settings.poleMaxSpanM} m desde el origen`;
    }
    polygon = pn.buildPolygon(effectiveStreetM, settings.streetCorridorWidthM);
  } else {
    methodUsed = 'straight';
    polygon = computeCirclePolygon(origin.lat, origin.lng, Math.max(effectiveStreetM, 10));
  }

  const result = {
    radius: settings.maxDropDistanceM,
    dropMarginM: settings.dropMarginM,
    effectiveStreetM,
    streetCorridorWidthM: settings.streetCorridorWidthM,
    modeRequested: settings.coverageMode,
    methodUsed,
    fallbackReason,
    polygon,
  };
  // No cachear fallbacks transitorios cuando OSRM está configurado pero no respondió
  if (!(settings.coverageMode === 'streets' && normUrl && methodUsed !== 'osrm')) {
    cacheSet(cacheKey, result);
  }
  return result;
}

export async function evaluateViability({
  origin,
  candidates = [],
  poles = [],
  settings: rawSettings,
  osrmUrl = process.env.OSRM_URL,
  fetchImpl = fetch,
  includePolygon = true,
  logger = null,
}) {
  const settings = normalizeProjectSettings(rawSettings);
  const effectiveStreetM = Math.max(0, settings.maxDropDistanceM - settings.dropMarginM);
  const normUrl = normalizeOsrmUrl(osrmUrl);

  let methodUsed = 'straight';
  let fallbackReason = null;
  let poleNet = null;
  let tableRes = null;

  if (settings.coverageMode === 'streets') {
    if (candidates.length) {
      tableRes = await osrmTableDistances(origin, candidates, { osrmUrl: normUrl, fetchImpl, logger });
      if (tableRes?.ok) {
        methodUsed = 'osrm';
      } else {
        methodUsed = 'straight';
        fallbackReason = normUrl
          ? `OSRM no respondió (${tableRes?.error || 'sin detalle'}); usando distancia en línea recta`
          : 'OSRM_URL no configurado; usando distancia en línea recta';
      }
    }
  } else if (settings.coverageMode === 'poles') {
    methodUsed = 'poles';
    poleNet = computePoleNetwork(origin, poles, settings.poleMaxSpanM);
    if (!poleNet.reachablePolesCount) {
      fallbackReason = `Sin postes conectados dentro de ${settings.poleMaxSpanM} m desde el prospecto`;
    }
  } else {
    methodUsed = 'straight';
  }

  const evaluated = candidates.map((cand, idx) => {
    const free = Math.max((cand.capacity ?? 0) - (cand.used ?? 0), 0);
    const straightM = round1(haversine(origin, cand));
    let streetM = null;
    let routeCoords = null;

    if (methodUsed === 'osrm' && tableRes) {
      const d = tableRes.distances[idx];
      if (Number.isFinite(d)) streetM = round1(d + tableRes.sourceSnapM);
    } else if (methodUsed === 'poles' && poleNet) {
      const pr = poleNet.routeToTarget(cand);
      if (pr) {
        streetM = round1(pr.distance_m);
        routeCoords = pr.coordinates;
      }
    } else {
      streetM = straightM;
      routeCoords = [[origin.lng, origin.lat], [cand.lng, cand.lat]];
    }

    const totalM = streetM != null ? round1(streetM + settings.dropMarginM) : null;
    const reachable = totalM != null && totalM <= settings.maxDropDistanceM;
    const viable = reachable && free > 0;
    const detourRatio = streetM != null && straightM > 1 ? round2(streetM / straightM) : 1;

    let reason = null;
    if (!viable) {
      if (reachable && free === 0) reason = 'Sin puertos libres';
      else if (streetM == null) reason = methodUsed === 'poles' ? 'Sin ruta continua por postes' : 'Sin ruta vial';
      else reason = `Excede ${settings.maxDropDistanceM} m (${totalM} m con margen)`;
    }

    return {
      ...cand,
      free,
      straight_m: straightM,
      street_m: streetM,
      drop_margin_m: settings.dropMarginM,
      distance_m: totalM,
      reachable,
      viable,
      detour_ratio: detourRatio,
      reason,
      route_coordinates: routeCoords,
    };
  });

  evaluated.sort((a, b) => {
    if (a.viable !== b.viable) return a.viable ? -1 : 1;
    if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
    const da = a.distance_m ?? Infinity;
    const db = b.distance_m ?? Infinity;
    if (da !== db) return da - db;
    return a.straight_m - b.straight_m;
  });

  const best = evaluated.find(n => n.viable) || null;

  // Obtener geometría real de calles para los primeros candidatos (incluyendo la mejor opción)
  if (methodUsed === 'osrm') {
    const toFetch = evaluated.filter(c => c.street_m != null).slice(0, 3);
    if (best && !toFetch.includes(best)) toFetch.unshift(best);
    const snapAdd = tableRes?.sourceSnapM || 0;
    await Promise.all(toFetch.map(async c => {
      const r = await osrmStreetRoute(origin, c, { osrmUrl: normUrl, fetchImpl, logger });
      if (r?.coordinates?.length) {
        const coords = r.coordinates.slice();
        const first = coords[0];
        const last = coords[coords.length - 1];
        if (!first || haversine(origin, { lng: first[0], lat: first[1] }) > 1) coords.unshift([origin.lng, origin.lat]);
        if (!last || haversine(c, { lng: last[0], lat: last[1] }) > 1) coords.push([c.lng, c.lat]);
        c.route_coordinates = coords;
        if (Number.isFinite(r.distance_m)) {
          c.street_m = round1(r.distance_m + snapAdd);
          c.distance_m = round1(c.street_m + settings.dropMarginM);
          c.reachable = c.distance_m <= settings.maxDropDistanceM;
          c.viable = c.reachable && c.free > 0;
          c.detour_ratio = c.straight_m > 1 ? round2(c.street_m / c.straight_m) : 1;
          c.reason = c.viable ? null : c.reachable ? 'Sin puertos libres' : `Excede ${settings.maxDropDistanceM} m (${c.distance_m} m con margen)`;
        }
      } else {
        c.route_coordinates = [[origin.lng, origin.lat], [c.lng, c.lat]];
      }
    }));
    evaluated.sort((a, b) => {
      if (a.viable !== b.viable) return a.viable ? -1 : 1;
      if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
      const da = a.distance_m ?? Infinity;
      const db = b.distance_m ?? Infinity;
      if (da !== db) return da - db;
      return a.straight_m - b.straight_m;
    });
  }

  const finalBest = evaluated.find(n => n.viable) || null;

  let area = null;
  if (includePolygon) {
    area = await computePointCoverageArea({ origin, poles, settings, osrmUrl: normUrl, fetchImpl, logger });
    if (!candidates.length) {
      methodUsed = area.methodUsed;
      fallbackReason = area.fallbackReason;
    } else if (!fallbackReason && area.fallbackReason) {
      fallbackReason = area.fallbackReason;
    }
  }

  return {
    viable: !!finalBest,
    best: finalBest,
    candidates: evaluated,
    radius: settings.maxDropDistanceM,
    dropMarginM: settings.dropMarginM,
    effectiveStreetM,
    streetCorridorWidthM: settings.streetCorridorWidthM,
    modeRequested: settings.coverageMode,
    methodUsed,
    fallbackReason,
    polygon: area?.polygon ?? null,
  };
}

function buildOsrmHint(err) {
  if (!err) return 'OSRM operativo en /route y /table (perfil foot).';
  if (/DNS|ENOTFOUND|EAI_AGAIN/i.test(err)) {
    return 'No se pudo resolver el host interno de OSRM. En Easypanel suele ser http://PROYECTO_SERVICIO:5000 (mismo proyecto, sin dominio HTTPS).';
  }
  if (/ECONNREFUSED/i.test(err)) {
    return 'El host respondió pero rechazó la conexión. Verifica que el contenedor OSRM esté corriendo (Running) en el puerto 5000.';
  }
  if (/Timeout/i.test(err)) {
    return 'OSRM tardó demasiado en responder. Verifica que el contenedor tenga RAM suficiente o haya terminado de iniciar.';
  }
  if (/NoSegment|NoRoute/i.test(err)) {
    return 'OSRM respondió, pero las coordenadas caen fuera del mapa (.osm.pbf) cargado en el servicio OSRM.';
  }
  if (/HTTP (404|502|503)/i.test(err)) {
    return 'Error HTTP del servidor/proxy. Apunta OSRM_URL directo al puerto interno :5000 (http://PROYECTO_SERVICIO:5000).';
  }
  return 'Revisa los logs del contenedor OSRM y que OSRM_URL apunte a http://PROYECTO_SERVICIO:5000.';
}

export async function probeOsrmStatus({
  osrmUrl = process.env.OSRM_URL,
  origin = { lat: 10.1381, lng: -64.7079 },
  fetchImpl = fetch,
  timeoutMs = 5000,
} = {}) {
  const base = normalizeOsrmUrl(osrmUrl);
  if (!base) {
    return {
      configured: false,
      normalizedHost: null,
      reachable: false,
      latencyMs: null,
      routeOk: false,
      tableOk: false,
      sampleDistanceM: null,
      error: 'OSRM_URL no configurado',
      hint: 'Define OSRM_URL en las variables de entorno (p. ej. http://PROYECTO_SERVICIO:5000).',
    };
  }

  let parsedOk = true;
  try {
    new URL(base);
  } catch {
    parsedOk = false;
  }
  if (!parsedOk) {
    return {
      configured: true,
      normalizedHost: safeOsrmDisplay(base),
      reachable: false,
      latencyMs: 0,
      routeOk: false,
      tableOk: false,
      sampleDistanceM: null,
      error: 'OSRM_URL inválida',
      hint: 'Revisa el formato de OSRM_URL (usa http://HOST:5000 sin espacios ni comillas).',
    };
  }

  const a = {
    lat: Number.isFinite(Number(origin?.lat)) ? Number(origin.lat) : 10.1381,
    lng: Number.isFinite(Number(origin?.lng)) ? Number(origin.lng) : -64.7079,
  };
  const b = { lat: a.lat + 0.0005, lng: a.lng + 0.0005 };

  const t0 = Date.now();
  let routeOk = false;
  let routeErr = null;
  let sampleDistanceM = null;
  try {
    const res = await fetchImpl(
      `${base}/route/v1/foot/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      let body = null;
      try { body = txt ? JSON.parse(txt) : null; } catch { /* ignore */ }
      routeErr = `HTTP ${res.status}${body?.code ? ` (${body.code})` : ''}`;
    } else {
      const data = await res.json();
      if (data?.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0) {
        routeOk = true;
        if (Number.isFinite(data.routes[0].distance)) {
          sampleDistanceM = round1(data.routes[0].distance);
        }
      } else {
        routeErr = `OSRM ${data?.code || 'respuesta inválida'}${data?.message ? `: ${String(data.message).slice(0, 100)}` : ''}`;
      }
    }
  } catch (err) {
    routeErr = describeFetchError(err, timeoutMs);
  }

  const tbl = await osrmTableDistances(a, [b], { osrmUrl: base, fetchImpl, timeoutMs, batchSize: 80 });
  const tableOk = Boolean(tbl?.ok);
  const tableErr = tbl?.ok ? null : (tbl?.error || 'sin respuesta');

  const latencyMs = Math.max(0, Date.now() - t0);
  const reachable = routeOk && tableOk;
  const error = reachable ? null : (routeErr || tableErr || 'OSRM no respondió');
  return {
    configured: true,
    normalizedHost: safeOsrmDisplay(base),
    reachable,
    latencyMs,
    routeOk,
    tableOk,
    sampleDistanceM,
    error,
    hint: buildOsrmHint(error),
  };
}
