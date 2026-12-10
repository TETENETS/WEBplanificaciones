import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInventory,
  inventoryToCsv,
  isImplantedStatus,
  normalizeInventoryScope,
  normalizeStockMap,
} from '../src/inventory.js';

const SAMPLE_NET = {
  elements: [
    { id: 1, type: 'NODO', name: 'NODO-01', status: 'implantado' },
    { id: 2, type: 'CEO', name: 'CEO-01', status: 'implantado' },
    { id: 3, type: 'CTO', name: 'NAP-01', status: 'implantado' },
    { id: 4, type: 'CTO', name: 'NAP-02', status: 'no_implantado' },
    { id: 5, type: 'CTO', name: 'NAP-03', status: 'no_implantado' },
    { id: 6, type: 'CTO', name: 'NAP-04', status: 'proyecto' },
    { id: 7, type: 'POSTE', name: 'P-01', status: 'implantado' },
    { id: 8, type: 'POSTE', name: 'P-02', status: 'no_implantado' },
    { id: 9, type: 'CLIENTE', name: 'CLI-01', status: 'no_implantado' },
  ],
  cables: [
    { id: 10, name: 'TRONCAL-12', fiber_count: 12, length_m: 180, slack_m: 20, status: 'implantado', from_element_id: 1, to_element_id: 2 },
    { id: 11, name: 'DIST-12', fiber_count: 12, length_m: 140, slack_m: 10, status: 'no_implantado', from_element_id: 2, to_element_id: 4 },
    { id: 12, name: 'DROP-1', fiber_count: 1, length_m: 85, slack_m: 0, status: 'no_implantado', from_element_id: 4, to_element_id: 9 },
  ],
  splitters: [
    { id: 101, element_id: 2, name: 'SP-CEO', ratio: 4, connectorized: false },
    { id: 102, element_id: 3, name: 'SP-NAP1', ratio: 8, connectorized: true },
    { id: 103, element_id: 4, name: 'SP-NAP2', ratio: 8, connectorized: false },
    { id: 104, element_id: 5, name: 'SP-NAP3', ratio: 16, connectorized: false },
  ],
  connections: [
    { id: 201, element_id: 2, kind: 'fusion' },
    { id: 202, element_id: 2, kind: 'fusion' },
    { id: 203, element_id: 3, kind: 'conector' },
    { id: 204, element_id: 4, kind: 'fusion' },
    { id: 205, element_id: 4, kind: 'conector' },
    { id: 206, element_id: 5, kind: 'conector' },
  ],
  equipment: [
    { id: 301, element_id: 1, kind: 'OLT', name: 'OLT-01' },
    { id: 302, element_id: 9, kind: 'ONU', name: 'ONU-01' },
  ],
};

test('isImplantedStatus y normalizadores validan entradas', () => {
  assert.equal(isImplantedStatus('implantado'), true);
  assert.equal(isImplantedStatus('certificado'), true);
  assert.equal(isImplantedStatus('no_implantado'), false);
  assert.equal(isImplantedStatus('proyecto'), false);
  assert.equal(normalizeInventoryScope('no_implantado'), 'no_implantado');
  assert.equal(normalizeInventoryScope('implantado'), 'implantado');
  assert.equal(normalizeInventoryScope('cualquiera'), 'all');
  assert.deepEqual(normalizeStockMap({ 'el:CTO': 5, bad: -2, zero: 0, nan: 'abc', 'cable:12': 25.44 }), {
    'el:CTO': 5,
    zero: 0,
    'cable:12': 25.4,
  });
});

test('buildInventory cuenta NAPs vacías por separado de splitters y agrupa fibra con reserva', () => {
  const inv = buildInventory(SAMPLE_NET, { scope: 'all' });

  assert.equal(inv.scope, 'all');
  assert.equal(inv.summary.naps.gross, 4);
  assert.equal(inv.summary.splitters.gross, 4);
  assert.equal(inv.summary.fiberMeters.gross, 435); // (180+20) + (140+10) + 85
  assert.equal(inv.summary.fusions.gross, 3);
  assert.equal(inv.summary.connectors.gross, 3);
  assert.equal(inv.summary.ceos.gross, 1);
  assert.equal(inv.summary.poles.gross, 2);

  const napRow = inv.items.find(r => r.key === 'el:CTO');
  assert.equal(napRow.implanted, 1);
  assert.equal(napRow.planned, 3);
  assert.match(napRow.spec, /vacía/i);

  const sp8 = inv.items.find(r => r.key === 'splitter:1:8');
  assert.equal(sp8.quantity, 2);
  assert.equal(sp8.implanted, 1);
  assert.equal(sp8.planned, 1);

  const cab12 = inv.items.find(r => r.key === 'cable:12');
  assert.equal(cab12.unit, 'm');
  assert.equal(cab12.totalNetwork, 350);
  assert.equal(cab12.implanted, 200);
  assert.equal(cab12.planned, 150);
});

test('buildInventory filtra correctamente por no_implantado e implantado', () => {
  const planned = buildInventory(SAMPLE_NET, { scope: 'no_implantado' });
  assert.equal(planned.summary.naps.gross, 3); // NAP-02, NAP-03, NAP-04
  assert.equal(planned.summary.splitters.gross, 2); // SP-NAP2 (1:8), SP-NAP3 (1:16)
  assert.equal(planned.summary.fiberMeters.gross, 235); // DIST-12 (150) + DROP-1 (85)
  assert.equal(planned.summary.fusions.gross, 1); // id 204
  assert.equal(planned.summary.connectors.gross, 2); // ids 205, 206
  assert.equal(planned.summary.poles.gross, 1); // P-02
  assert.equal(planned.elements.every(e => !e.implanted), true);
  assert.equal(planned.cables.every(c => !c.implanted), true);

  const imp = buildInventory(SAMPLE_NET, { scope: 'implantado' });
  assert.equal(imp.summary.naps.gross, 1);
  assert.equal(imp.summary.splitters.gross, 2); // SP-CEO (1:4), SP-NAP1 (1:8)
  assert.equal(imp.summary.fiberMeters.gross, 200);
  assert.equal(imp.summary.fusions.gross, 2);
  assert.equal(imp.summary.connectors.gross, 1);
  assert.equal(imp.elements.every(e => e.implanted), true);
  assert.equal(imp.cables.every(c => c.implanted), true);
});

test('buildInventory resta descuentos de almacén sin bajar de 0 y exporta CSV BOM válido', () => {
  const stock = {
    'el:CTO': 2,
    'splitter:1:8': 1,
    'splitter:1:16': 5, // exceso en almacén -> neto 0 (no negativo)
    'cable:12': 100,
  };
  const inv = buildInventory(SAMPLE_NET, { scope: 'no_implantado', stock });

  assert.equal(inv.summary.naps.gross, 3);
  assert.equal(inv.summary.naps.deducted, 2);
  assert.equal(inv.summary.naps.net, 1);

  assert.equal(inv.summary.splitters.gross, 2);
  assert.equal(inv.summary.splitters.net, 0); // 1:8 queda 1-1=0 y 1:16 queda max(0, 1-5)=0

  assert.equal(inv.summary.fiberMeters.gross, 235);
  assert.equal(inv.summary.fiberMeters.deducted, 100);
  assert.equal(inv.summary.fiberMeters.net, 135);

  const csv = inventoryToCsv(inv);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Solo no implantados/);
  assert.match(csv, /Cajas NAP \(CTO\)/);
  assert.match(csv, /Splitter óptico 1:8/);
  assert.match(csv, /Cable fibra óptica 12 FO/);
  assert.match(csv, /Total unidades \(und\)/);
  assert.match(csv, /Total fibra \(m\)/);
});
