import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_FILE_FORMAT,
  PROJECT_FILE_VERSION,
  slugifyProjectName,
  buildProjectSnapshot,
  validateProjectSnapshot,
  remapConnectionEndpoint,
  remapConnections,
} from '../src/projects.js';

test('slugifyProjectName: normaliza tildes, espacios, símbolos y fallback vacío', () => {
  assert.equal(slugifyProjectName('Fibra Lechería 2026'), 'fibra-lecheria-2026');
  assert.equal(slugifyProjectName('  Puerto La Cruz / Sector #2!! '), 'puerto-la-cruz-sector-2');
  assert.equal(slugifyProjectName('---'), 'proyecto-fttx');
  assert.equal(slugifyProjectName(''), 'proyecto-fttx');
});

test('buildProjectSnapshot & validateProjectSnapshot: round-trip completo válido y proyecto vacío', () => {
  const snap = buildProjectSnapshot({
    project: { name: 'Fibra Lechería', description: 'Casco Central' },
    elements: [
      { id: 10, type: 'NODO', name: 'NODO-01', status: 'implantado', properties: { zona: 'A' }, lat: 10.19, lng: -64.69 },
      { id: 20, type: 'CTO', name: 'NAP-01', status: 'no_implantado', properties: {}, lat: 10.191, lng: -64.691 },
    ],
    cables: [
      {
        id: 100,
        name: 'TRONCAL-12',
        fiber_count: 2,
        fibers_per_tube: 12,
        from_element_id: 10,
        to_element_id: 20,
        attenuation_db_km: 0.35,
        slack_m: 15,
        status: 'no_implantado',
        properties: {},
        coordinates: [[-64.69, 10.19], [-64.691, 10.191]],
      },
    ],
    fibers: [
      { id: 501, cable_id: 100, number: 2, tube: 1, color: '#f47b20', tube_color: '#1f3f99', status: 'libre' },
      { id: 500, cable_id: 100, number: 1, tube: 1, color: '#1f3f99', tube_color: '#1f3f99', status: 'ocupado' },
    ],
    splitters: [
      { id: 70, element_id: 20, name: 'SPL-8', ratio: 8, level: 1, connectorized: true, allows_client: true, diagram_x: 320, diagram_y: 80 },
    ],
    equipment: [
      { id: 80, element_id: 10, kind: 'OLT', name: 'OLT-01', slots: 1, ports: 8, properties: { potencia_dbm: 5 }, diagram_x: 100, diagram_y: 50 },
    ],
    connections: [
      { id: 90, element_id: 20, a_kind: 'fiber', a_id: 500, a_port: 0, b_kind: 'splitter_in', b_id: 70, b_port: 0, kind: 'fusion', tray: 1, loss_db: 0.1 },
    ],
    clients: [
      { id: 30, name: 'CLI-1', address: 'Av. Principal', external_id: 'C1', element_id: 20, splitter_id: 70, port: 1, status: 'activo', lat: 10.1912, lng: -64.6912 },
    ],
    settings: {
      project: { maxDropDistanceM: 150, coverageMode: 'streets' },
      inventory_stock: { 'nap:empty': 5 },
    },
  });

  assert.equal(snap.format, PROJECT_FILE_FORMAT);
  assert.equal(snap.version, PROJECT_FILE_VERSION);
  assert.equal(snap.cables[0].fibers.map(f => f.number).join(','), '1,2');

  const check = validateProjectSnapshot(snap);
  assert.equal(check.ok, true);
  assert.equal(check.data.elements.length, 2);
  assert.equal(check.data.cables[0].fibers.length, 2);
  assert.equal(check.data.settings.inventory_stock['nap:empty'], 5);

  const emptyCheck = validateProjectSnapshot(buildProjectSnapshot({ project: { name: 'Vacío' } }));
  assert.equal(emptyCheck.ok, true);
  assert.deepEqual(emptyCheck.data.elements, []);
  assert.deepEqual(emptyCheck.data.cables, []);
});

test('validateProjectSnapshot: rechaza formato, versión, coordenadas o cables inválidos', () => {
  assert.equal(validateProjectSnapshot(null).ok, false);
  assert.equal(validateProjectSnapshot({ format: 'otro', version: 1, elements: [], cables: [] }).ok, false);
  assert.equal(validateProjectSnapshot({ format: PROJECT_FILE_FORMAT, version: 99, elements: [], cables: [] }).ok, false);
  assert.equal(validateProjectSnapshot({
    format: PROJECT_FILE_FORMAT,
    version: 1,
    elements: [{ type: 'DESCONOCIDO', name: 'X', lat: 10, lng: -64 }],
    cables: [],
  }).ok, false);
  assert.equal(validateProjectSnapshot({
    format: PROJECT_FILE_FORMAT,
    version: 1,
    elements: [{ type: 'CTO', name: 'NAP-1', lat: 200, lng: -64 }],
    cables: [],
  }).ok, false);
  assert.equal(validateProjectSnapshot({
    format: PROJECT_FILE_FORMAT,
    version: 1,
    elements: [],
    cables: [{ name: 'C1', fiber_count: 12, coordinates: [[-64, 10]] }],
  }).ok, false);
  assert.equal(validateProjectSnapshot({
    format: PROJECT_FILE_FORMAT,
    version: 1,
    elements: [],
    cables: [{ name: 'C1', fiber_count: 0, coordinates: [[-64, 10], [-64.1, 10.1]] }],
  }).ok, false);
});

test('remapConnectionEndpoint & remapConnections: remapea IDs y descarta referencias colgadas', () => {
  const maps = {
    elementId: new Map([[10, 101], [20, 202]]),
    fiberId: new Map([[500, 5001], [501, 5002]]),
    splitterId: new Map([[70, 701]]),
    equipmentId: new Map([[80, 801]]),
  };

  assert.equal(remapConnectionEndpoint('fiber', 500, maps), 5001);
  assert.equal(remapConnectionEndpoint('splitter_in', 70, maps), 701);
  assert.equal(remapConnectionEndpoint('splitter_out', 70, maps), 701);
  assert.equal(remapConnectionEndpoint('equipment', 80, maps), 801);
  assert.equal(remapConnectionEndpoint('fiber', 999, maps), null);

  const remapped = remapConnections([
    { element_id: 10, a_kind: 'equipment', a_id: 80, a_port: 1, b_kind: 'fiber', b_id: 500, b_port: 0, kind: 'conector', loss_db: 0.5 },
    { element_id: 20, a_kind: 'fiber', a_id: 501, a_port: 0, b_kind: 'splitter_in', b_id: 70, b_port: 0, kind: 'fusion' },
    { element_id: 20, a_kind: 'splitter_out', a_id: 70, a_port: 1, b_kind: 'fiber', b_id: 999, b_port: 0, kind: 'fusion' },
    { element_id: 999, a_kind: 'fiber', a_id: 500, a_port: 0, b_kind: 'splitter_in', b_id: 70, b_port: 0, kind: 'fusion' },
  ], maps);

  assert.equal(remapped.length, 2);
  assert.deepEqual(remapped[0], {
    element_id: 101,
    a_kind: 'equipment',
    a_id: 801,
    a_port: 1,
    b_kind: 'fiber',
    b_id: 5001,
    b_port: 0,
    kind: 'conector',
    tray: null,
    loss_db: 0.5,
  });
  assert.deepEqual(remapped[1], {
    element_id: 202,
    a_kind: 'fiber',
    a_id: 5002,
    a_port: 0,
    b_kind: 'splitter_in',
    b_id: 701,
    b_port: 0,
    kind: 'fusion',
    tray: null,
    loss_db: null,
  });
});
