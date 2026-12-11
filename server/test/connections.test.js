import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coherenceError } from '../src/routes/diagram.js';
import { planEndpointPatch } from '../src/routes/cables.js';

test('coherenceError: reglas de conexión', () => {
  assert.equal(
    coherenceError('fiber', 1, 0, 'fiber', 1, 0),
    'No se puede conectar un extremo consigo mismo',
  );
  assert.equal(
    coherenceError('splitter_out', 1, 1, 'splitter_out', 2, 1),
    'No se pueden unir dos salidas de splitter',
  );
  assert.equal(
    coherenceError('splitter_in', 1, 0, 'splitter_in', 2, 0),
    'No se pueden unir dos entradas de splitter',
  );
  assert.equal(
    coherenceError('equipment', 1, 1, 'equipment', 1, 2),
    'No se puede conectar un equipo consigo mismo',
  );
  assert.equal(coherenceError('fiber', 1, 0, 'splitter_in', 2, 0), null);
});

test('planEndpointPatch: asociar punta suelta a CTO ajusta coordenada sin limpiar cajas previas', () => {
  const coords = new Map([[20, { lng: -64.707, lat: 10.1376 }]]);
  const res = planEndpointPatch({
    current: { from_element_id: 1, to_element_id: null, coordinates: [[-64.709, 10.138], [-64.7072, 10.1377]] },
    body: { to_element_id: 20, snap_endpoints: true },
    elementCoords: coords,
  });
  assert.equal(res.error, null);
  assert.equal(res.nextFrom, 1);
  assert.equal(res.nextTo, 20);
  assert.deepEqual(res.removedElementIds, []);
  assert.equal(res.geomChanged, true);
  assert.deepEqual(res.nextCoordinates, [[-64.709, 10.138], [-64.707, 10.1376]]);
});

test('planEndpointPatch: mover extremo desde CEO hacia CTO marca CEO para limpieza y ajusta coordenada', () => {
  const coords = new Map([[20, { lng: -64.707, lat: 10.1376 }]]);
  const res = planEndpointPatch({
    current: { from_element_id: 1, to_element_id: 2, coordinates: [[-64.709, 10.138], [-64.7082, 10.1384]] },
    body: { to_element_id: 20 },
    elementCoords: coords,
  });
  assert.equal(res.error, null);
  assert.equal(res.nextTo, 20);
  assert.deepEqual(res.removedElementIds, [2]);
  assert.equal(res.geomChanged, true);
  assert.deepEqual(res.nextCoordinates[1], [-64.707, 10.1376]);
});

test('planEndpointPatch: desasociar punta devuelve caja anterior y conserva geometría', () => {
  const res = planEndpointPatch({
    current: { from_element_id: 1, to_element_id: 20, coordinates: [[-64.709, 10.138], [-64.707, 10.1376]] },
    body: { to_element_id: null },
    elementCoords: new Map(),
  });
  assert.equal(res.error, null);
  assert.equal(res.nextTo, null);
  assert.deepEqual(res.removedElementIds, [20]);
  assert.equal(res.geomChanged, false);
  assert.deepEqual(res.nextCoordinates, [[-64.709, 10.138], [-64.707, 10.1376]]);
});

test('planEndpointPatch: rechaza asignar mismo elemento en origen y destino', () => {
  const res = planEndpointPatch({
    current: { from_element_id: 1, to_element_id: null, coordinates: [[-64.709, 10.138], [-64.707, 10.1376]] },
    body: { to_element_id: 1 },
    elementCoords: new Map([[1, { lng: -64.709, lat: 10.138 }]]),
  });
  assert.match(res.error || '', /mismo elemento/i);
});
