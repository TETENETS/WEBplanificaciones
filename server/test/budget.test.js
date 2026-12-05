import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkBudget } from '../src/budget.js';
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
});
