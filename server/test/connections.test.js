import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coherenceError } from '../src/routes/diagram.js';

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
