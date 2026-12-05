'use strict';

/**
 * Emisión BEZ en OPERANT: BeZhasCoreConnector.emissionStatus (solo lectura) y los avisos que
 * OnChainMonitorAgent eleva. Sin red: el fetch se inyecta.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const BeZhasCoreConnector = require('../src/connectors/BeZhasCoreConnector');
const { hasSideEffect } = require('../src/cognition/toolCatalog');
const { emissionAlerts } = require('../src/agents/blockchain/OnChainMonitorAgent');

const respuesta = (body) => async (url) => {
  assert.match(String(url), /\/api\/emission\/status$/);
  return { ok: true, json: async () => body };
};

test('emissionStatus: lee /api/emission/status y es de solo lectura', async () => {
  const c = new BeZhasCoreConnector({ config: { baseUrl: 'http://api', fetch: respuesta({ estado: { desplegado: true }, avisos: [] }) } });
  const r = await c.execute('emissionStatus');
  assert.equal(r.simulated, false);
  assert.deepEqual(r.avisos, []);
  assert.equal(hasSideEffect('bezhas-core', 'emissionStatus'), false);
});

test('fallo: con la API caída devuelve simulado y ningún aviso inventado', async () => {
  const c = new BeZhasCoreConnector({ config: { baseUrl: 'http://api', fetch: async () => { throw new Error('ECONNREFUSED'); } } });
  const r = await c.execute('emissionStatus');
  assert.equal(r.simulated, true);
  assert.deepEqual(emissionAlerts(r), []);
});

test('ataque: una emisión o migración anunciada llega como aviso con dónde actuar; lo informativo no', () => {
  const alerts = emissionAlerts({
    simulated: false,
    avisos: [
      { severidad: 'alta', codigo: 'EMISION_ANUNCIADA', detalle: 'operación 3: 1000000 BEZ' },
      { severidad: 'critica', codigo: 'MIGRACION_ANUNCIADA', detalle: 'operación 4' },
      { severidad: 'media', codigo: 'CUPO_VENTANA_ALTO', detalle: '85 %' },
      { severidad: 'info', codigo: 'CONTROLADOR_SIN_DESPLEGAR', detalle: '—' },
    ],
  });
  assert.equal(alerts.length, 2);
  assert.match(alerts[0], /EMISION_ANUNCIADA/);
  assert.match(alerts[1], /MIGRACION_ANUNCIADA.*Emisión BEZ/);
});
