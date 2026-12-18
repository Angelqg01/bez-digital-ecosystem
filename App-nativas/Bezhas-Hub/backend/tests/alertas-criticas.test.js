/** Regresión de las alertas críticas de CodeQL del PR 146. */
jest.mock('child_process', () => ({ exec: jest.fn(), execFile: jest.fn() }));

const express = require('express');
const request = require('supertest');
const childProcess = require('child_process');
const { evaluarCondicion } = require('../utils/condicion');
const { opcionesSeguras, lookupPublico, esInterna } = require('../utils/peticionSegura');

describe('condición de un paso', () => {
    it('compara campos sin ejecutar código', () => {
        expect(evaluarCondicion('previous.total > 100', {}, { total: 150 })).toBe(true);
        expect(evaluarCondicion("input.estado === 'ok'", { estado: 'no' }, {})).toBe(false);
        expect(evaluarCondicion('previous.success', {}, { success: true })).toBe(true);
    });

    it.each(['process.exit(1)', 'true; process.env', 'input.constructor("x")()', 'previous.a > process.pid'])('rechaza %s', (mala) => {
        expect(() => evaluarCondicion(mala, {}, {})).toThrow('no admitida');
    });

    it('no recorre el prototipo', () => {
        expect(evaluarCondicion('input.constructor', {}, {})).toBe(false);
    });
});

describe('peticiones a URLs de usuario', () => {
    it.each(['http://bezhas.com', 'https://127.0.0.1/', 'https://169.254.169.254/', 'https://localhost/'])('rechaza %s', (url) => {
        expect(() => opcionesSeguras(url)).toThrow();
    });

    it('rechaza un nombre que resuelve a una IP interna', (done) => {
        lookupPublico('localhost', {}, (err) => { expect(err.message).toMatch('interna'); done(); });
    });

    it('distingue IPs internas de públicas', () => {
        expect(esInterna('::ffff:10.0.0.1')).toBe(true);
        expect(esInterna('1.1.1.1')).toBe(false);
    });
});

describe('actualizar dependencias', () => {
    const app = express();
    app.use(express.json());
    app.use('/d', require('../routes/admin.dependencies.routes'));

    it.each([
        [{ workspace: 'backend', package: 'axios; id' }],
        [{ workspace: 'backend', package: 'axios', version: '1 && id' }],
        [{ workspace: '../../..', package: 'axios' }],
        [{ workspace: 'backend', package: '--config.x=1' }],
    ])('rechaza %j sin ejecutar nada', async (cuerpo) => {
        const res = await request(app).post('/d/update').send(cuerpo);
        expect(res.status).toBe(400);
        expect(childProcess.execFile).not.toHaveBeenCalled();
    });
});

describe('montaje de /api/automation', () => {
    it('exige administrador y no se monta dos veces', () => {
        const server = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
        const montajes = server.split('\n').filter((l) => l.startsWith("app.use('/api/automation'"));
        expect(montajes).toEqual(["app.use('/api/automation', verifyCoreAdminToken, automationRoutes);"]);
    });
});
