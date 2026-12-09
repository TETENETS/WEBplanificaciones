import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkBudget, resolvePonClass } from '../src/budget.js';
import { autoNetworkBudget, buildUnifilar, endKey } from '../src/light.js';
import { fiberColor } from '../src/fiber-colors.js';

test('presupuesto GPON típico 1:8 + 1:8 a 5 km', () => {
  const r = linkBudget({ lengthKm: 5, fusions: 6, connectors: 4, splitters: [8, 8] });
  assert.equal(r.breakdown.splitters, 21);
  assert.equal(r.totalLossDb, 28.35);
  assert.equal(r.ok, true);
});

test('colores TIA-598 por tubo', () => {
  assert.deepEqual(fiberColor(13, 12).tube, 2);
  assert.equal(fiberColor(1).color, '#1f3f99'); // azul (carta TIA-598)
});

test('carta TIA-598: los 12 colores canónicos', () => {
  const expected = ['#1f3f99', '#f47b20', '#00834a', '#6b3a0a', '#6f6f6f', '#ffffff',
    '#b5121b', '#000000', '#fff200', '#5f3f97', '#f6c3c8', '#00b4d0'];
  for (let i = 1; i <= 12; i++) assert.equal(fiberColor(i).color, expected[i - 1]);
});

test('clases PON: EPON y alias XGS-PON N1', () => {
  assert.equal(linkBudget({ lengthKm: 0, splitters: [8], ponClass: 'EPON' }).ok, true);
  assert.equal(
    linkBudget({ lengthKm: 0, splitters: [8], ponClass: 'XGS-PON N1' }).availableBudgetDb,
    linkBudget({ lengthKm: 0, splitters: [8], ponClass: 'XGS-PON' }).availableBudgetDb,
  );
  assert.throws(() => resolvePonClass('DESCONOCIDA'), /Clase PON desconocida/);
});

function buildMockNet(feederLengthM = 1000) {
  const elements = new Map([
    [1, { id: 1, type: 'NODO', name: 'Nodo Central', lat: -34.6037, lng: -58.3816 }],
    [2, { id: 2, type: 'CEO', name: 'CEO-01', lat: -34.6019, lng: -58.3775 }],
    [3, { id: 3, type: 'CTO', name: 'NAP-01', lat: -34.6006, lng: -58.3754 }],
    [4, { id: 4, type: 'CLIENTE', name: 'Cliente 1', lat: -34.6002, lng: -58.3749 }],
  ]);
  const cables = new Map([
    [1, { id: 1, name: 'Troncal', fiber_count: 12, from_element_id: 1, to_element_id: 2, att: 0.35, length_m: feederLengthM }],
    [2, { id: 2, name: 'Dist', fiber_count: 4, from_element_id: 2, to_element_id: 3, att: 0.35, length_m: 500 }],
    [3, { id: 3, name: 'Drop', fiber_count: 1, from_element_id: 3, to_element_id: 4, att: 0.35, length_m: 100 }],
  ]);
  const fibers = new Map([
    [1, { id: 1, cable_id: 1, number: 1, color: '#1f3f99' }],
    [2, { id: 2, cable_id: 2, number: 1, color: '#1f3f99' }],
    [3, { id: 3, cable_id: 3, number: 1, color: '#1f3f99' }],
  ]);
  const splitters = new Map([
    [1, { id: 1, element_id: 2, name: 'SPL-N1', ratio: 8, level: 1 }],
    [2, { id: 2, element_id: 3, name: 'SPL-N2', ratio: 8, level: 2 }],
  ]);
  const equipment = new Map([
    [1, { id: 1, element_id: 1, kind: 'OLT', name: 'OLT-01', slots: 1, ports: 8, properties: { potencia_dbm: 5 } }],
    [2, { id: 2, element_id: 1, kind: 'ODF', name: 'ODF-01', slots: 1, ports: 12, properties: {} }],
    [3, { id: 3, element_id: 4, kind: 'ONU', name: 'ONU-01', slots: 1, ports: 1, properties: {} }],
  ]);
  const connections = [
    { id: 1, element_id: 1, a_kind: 'equipment', a_id: 1, a_port: 1, b_kind: 'equipment', b_id: 2, b_port: 1, kind: 'conector' },
    { id: 2, element_id: 1, a_kind: 'equipment', a_id: 2, a_port: 1001, b_kind: 'fiber', b_id: 1, b_port: 0, kind: 'conector' },
    { id: 3, element_id: 2, a_kind: 'fiber', a_id: 1, a_port: 0, b_kind: 'splitter_in', b_id: 1, b_port: 0, kind: 'fusion' },
    { id: 4, element_id: 2, a_kind: 'splitter_out', a_id: 1, a_port: 1, b_kind: 'fiber', b_id: 2, b_port: 0, kind: 'fusion' },
    { id: 5, element_id: 3, a_kind: 'fiber', a_id: 2, a_port: 0, b_kind: 'splitter_in', b_id: 2, b_port: 0, kind: 'fusion' },
    { id: 6, element_id: 3, a_kind: 'splitter_out', a_id: 2, a_port: 1, b_kind: 'fiber', b_id: 3, b_port: 0, kind: 'conector' },
    { id: 7, element_id: 4, a_kind: 'fiber', a_id: 3, a_port: 0, b_kind: 'equipment', b_id: 3, b_port: 1, kind: 'conector' },
  ];
  const adj = new Map();
  const add = (a, b, conn) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push({ to: b, conn });
  };
  for (const c of connections) {
    const a = endKey(c.a_kind, c.a_id, c.a_port);
    const b = endKey(c.b_kind, c.b_id, c.b_port);
    add(a, b, c);
    add(b, a, c);
  }
  return { fibers, splitters, equipment, cables, elements, connections, adj };
}

test('autoNetworkBudget: red vacía', () => {
  const empty = {
    fibers: new Map(), splitters: new Map(), equipment: new Map(),
    cables: new Map(), elements: new Map(), connections: [], adj: new Map(),
  };
  const r = autoNetworkBudget(empty);
  assert.deepEqual(r.paths, []);
  assert.equal(r.summary.total, 0);
  assert.equal(r.availableBudgetDb, 29.5);
});

test('autoNetworkBudget: calcula enlace OLT→ONU válido y excedido', () => {
  const okNet = buildMockNet(1000);
  const resOk = autoNetworkBudget(okNet, { ponClass: 'GPON B+', marginDb: 3 });
  assert.equal(resOk.summary.total, 3);
  assert.equal(resOk.summary.failCount, 0);
  const onuPath = resOk.paths.find(p => p.targetType === 'receptor');
  assert.ok(onuPath);
  assert.equal(onuPath.ok, true);
  assert.equal(onuPath.elementName, 'Cliente 1');
  assert.equal(onuPath.opticalLossDb, 24.35);
  assert.equal(onuPath.totalLossDb, 27.35);
  assert.equal(onuPath.rxDbm, -19.35);

  const badNet = buildMockNet(25000);
  const resBad = autoNetworkBudget(badNet, { ponClass: 'GPON B+', marginDb: 3 });
  assert.ok(resBad.summary.failCount > 0);
  assert.equal(resBad.paths[0].ok, false);
});

test('buildUnifilar: genera capas jerárquicas, estadísticas de cable/splitter y rutas OLT', () => {
  const net = buildMockNet(1000);
  const u = buildUnifilar(net, { ponClass: 'GPON B+', marginDb: 3 });
  assert.equal(u.summary.elements, 4);
  assert.equal(u.summary.cables, 3);
  assert.equal(u.summary.totalLengthM, 1600);
  assert.equal(u.summary.totalFibers, 17);
  assert.equal(u.summary.usedFibers, 3);
  assert.equal(u.summary.litFibers, 3);
  assert.equal(u.summary.splitters, 2);
  assert.equal(u.summary.fusions, 3);
  assert.equal(u.summary.connectors, 4);

  const byId = new Map(u.nodes.map(n => [n.id, n]));
  assert.equal(byId.get(1).layer, 0);
  assert.equal(byId.get(2).layer, 1);
  assert.equal(byId.get(3).layer, 2);
  assert.equal(byId.get(4).layer, 3);
  assert.equal(byId.get(4).rxDbm, -19.35);
  assert.equal(byId.get(4).budgetOk, true);
  assert.equal(byId.get(2).splitters[0].usedOutputs, 1);

  assert.equal(u.edges[0].fiberCount, 12);
  assert.equal(u.edges[0].usedFibers, 1);
  assert.equal(u.edges[0].litFibers, 1);
  assert.equal(u.oltPorts.length, 1);
  assert.ok(u.oltPorts[0].litCableIds.includes(1));
  assert.ok(u.oltPorts[0].litElementIds.includes(4));
});

test('buildUnifilar: maneja ciclos y nodos aislados/desconectados sin bucles', () => {
  const net = buildMockNet(1000);
  net.elements.set(5, { id: 5, type: 'POSTE', name: 'P-001', lat: -34.602, lng: -58.379 });
  net.elements.set(6, { id: 6, type: 'CTO', name: 'NAP-Aislada', lat: -34.605, lng: -58.378 });
  // Ciclo CEO -> NAP -> CEO y cable entre componentes sin nodo raíz OLT
  net.cables.set(4, { id: 4, name: 'Retorno', fiber_count: 2, from_element_id: 3, to_element_id: 2, att: 0.35, length_m: 300 });
  const u = buildUnifilar(net);
  const byId = new Map(u.nodes.map(n => [n.id, n]));
  assert.equal(byId.has(5), false); // poste sin cable directo no entra en el unifilar
  assert.equal(byId.get(6).isolated, true);
  assert.equal(u.edges.length, 4);
});

test('buildUnifilar: expone hilos detallados TIA-598 y clasifica fusiones directas de continuidad', () => {
  const net = buildMockNet(1000);
  // Cable adicional y fibras libres + fusión directa de continuidad en CEO-01 (Troncal F2 ↔ Dist F2)
  net.fibers.set(11, { id: 11, cable_id: 1, number: 2, tube: 1, color: '#f47b20', tube_color: '#1f3f99' });
  net.fibers.set(12, { id: 12, cable_id: 1, number: 3, tube: 1, color: '#00834a', tube_color: '#1f3f99' });
  net.fibers.set(21, { id: 21, cable_id: 2, number: 2, tube: 1, color: '#f47b20', tube_color: '#1f3f99' });
  const cOlt = { id: 10, element_id: 1, a_kind: 'equipment', a_id: 1, a_port: 2, b_kind: 'equipment', b_id: 2, b_port: 2, kind: 'conector' };
  const cOdf = { id: 11, element_id: 1, a_kind: 'equipment', a_id: 2, a_port: 1002, b_kind: 'fiber', b_id: 11, b_port: 0, kind: 'conector' };
  const cCont = { id: 12, element_id: 2, a_kind: 'fiber', a_id: 11, a_port: 0, b_kind: 'fiber', b_id: 21, b_port: 0, kind: 'fusion' };
  net.connections.push(cOlt, cOdf, cCont);
  for (const c of [cOlt, cOdf, cCont]) {
    const a = endKey(c.a_kind, c.a_id, c.a_port);
    const b = endKey(c.b_kind, c.b_id, c.b_port);
    if (!net.adj.has(a)) net.adj.set(a, []);
    if (!net.adj.has(b)) net.adj.set(b, []);
    net.adj.get(a).push({ to: b, conn: c });
    net.adj.get(b).push({ to: a, conn: c });
  }

  const u = buildUnifilar(net);
  const edge1 = u.edges.find(e => e.id === 1);
  assert.ok(edge1);
  assert.equal(edge1.fibersPerTube, 12);
  assert.equal(edge1.fibers.length, 3);
  assert.equal(edge1.fibers[0].used, true);
  assert.equal(edge1.fibers[1].color, '#f47b20');
  assert.equal(edge1.fibers[1].lit, true);
  assert.equal(edge1.fibers[2].used, false);
  assert.equal(edge1.fibers[2].lit, false);

  const byId = new Map(u.nodes.map(n => [n.id, n]));
  const ceo = byId.get(2);
  assert.equal(ceo.continuities, 1);
  assert.equal(u.summary.continuities, 1);
  const contConn = ceo.connections.find(c => c.id === 12);
  assert.ok(contConn);
  assert.equal(contConn.isContinuity, true);
  assert.equal(contConn.role, 'continuity');
  assert.match(contConn.aLabel, /Troncal/);
  assert.match(contConn.bLabel, /Dist/);

  const pon2 = u.oltPorts.find(p => p.port === 2);
  assert.ok(pon2);
  assert.ok(pon2.litFiberIds.includes(11));
  assert.ok(pon2.litFiberIds.includes(21));
  assert.ok(pon2.litConnectionIds.includes(12));
  assert.ok(pon2.litElementIds.includes(3));
});
