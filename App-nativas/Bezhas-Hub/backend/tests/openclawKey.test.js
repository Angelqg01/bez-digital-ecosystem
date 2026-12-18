/**
 * Autenticación de /api/openclaw (middleware/openclawKey.js). Sin base de datos.
 *
 * Antes, `NODE_ENV !== 'production'` saltaba la comprobación entera: un staging (o cualquier despliegue sin NODE_ENV) dejaba abiertas
 * la provisión, revocación y rotación de credenciales de clientes. Estos tests fallan con ese código.
 */
// En development el logger real abre un worker (pino-pretty) que deja a Jest con un handle abierto.
jest.mock('../utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const express = require('express');
const request = require('supertest');

const CLAVE = 'oc_clave_de_servicio_para_el_test_0123456789';

function montar() {
    jest.resetModules();
    const { requireOpenClawKey } = require('../middleware/openclawKey');
    const app = express();
    app.post('/x', requireOpenClawKey, (_req, res) => res.json({ ok: true }));
    return app;
}

describe('requireOpenClawKey', () => {
    const entorno = { ...process.env };
    afterEach(() => { process.env = { ...entorno }; });

    it.each(['production', 'staging', undefined, ''])('con NODE_ENV=%p exige la clave (antes sólo en production)', async (nodeEnv) => {
        process.env.OPENCLAW_API_KEY = CLAVE;
        if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
        const app = montar();
        await request(app).post('/x').expect(401);
        await request(app).post('/x').set('x-api-key', 'otra').expect(401);
        await request(app).post('/x').set('x-api-key', `${CLAVE}x`).expect(401);
        await request(app).post('/x').set('x-api-key', CLAVE).expect(200);
        await request(app).post('/x').set('x-openclaw-key', CLAVE).expect(200);
    });

    it.each(['production', 'staging', undefined])('con NODE_ENV=%p y SIN clave configurada falla cerrado (503), no abre', async (nodeEnv) => {
        delete process.env.OPENCLAW_API_KEY;
        if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
        const app = montar();
        await request(app).post('/x').expect(503);
        await request(app).post('/x').set('x-api-key', 'cualquiera').expect(503);
        await request(app).post('/x').set('x-api-key', 'undefined').expect(503);
    });

    it('en development sin clave configurada deja pasar (y lo avisa); con clave configurada, la exige', async () => {
        process.env.NODE_ENV = 'development';
        delete process.env.OPENCLAW_API_KEY;
        await request(montar()).post('/x').expect(200);
        process.env.OPENCLAW_API_KEY = CLAVE;
        await request(montar()).post('/x').expect(401);
    });

    it('en test se omite', async () => {
        process.env.NODE_ENV = 'test';
        process.env.OPENCLAW_API_KEY = CLAVE;
        await request(montar()).post('/x').expect(200);
    });

    it('compara en tiempo constante, con claves de cualquier longitud', () => {
        const { iguales } = require('../middleware/openclawKey');
        expect(iguales(CLAVE, CLAVE)).toBe(true);
        expect(iguales('a', CLAVE)).toBe(false);
        expect(iguales(CLAVE + 'b', CLAVE)).toBe(false);
        expect(iguales('', CLAVE)).toBe(false);
    });
});
