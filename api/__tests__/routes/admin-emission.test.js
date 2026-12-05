/**
 * Emisión BEZ en /admin/profile: solo SuperAdmin; las acciones del guardián exigen motivo y controlador.
 */
const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
require('../helpers');
const { JWT_SECRET } = require('../../config/secrets');

const mockGuardian = { pausar: jest.fn(), cancelar: jest.fn(), calldataSafe: jest.fn(), historial: jest.fn() };
jest.mock('../../services/emission/guardian', () => {
    const real = jest.requireActual('../../services/emission/guardian');
    return { ...mockGuardian, GuardianError: real.GuardianError };
});

const { GuardianError } = require('../../services/emission/guardian');
const app = express();
app.use(express.json());
app.use('/api/admin-emission', require('../../routes/admin-emission'));
const token = () => jwt.sign({ role: 'SUPER_ADMIN', sub: 'yoel' }, JWT_SECRET, { expiresIn: '1h', issuer: 'bezhas-admin-auth' });
const admin = (r) => r.set('Authorization', `Bearer ${token()}`);

describe('admin-emission', () => {
    beforeEach(() => Object.values(mockGuardian).forEach((f) => f.mockReset()));

    test('ataque: sin sesión SuperAdmin no se pausa ni se veta', async () => {
        expect((await request(app).post('/api/admin-emission/pausar').send({ motivo: 'x'.repeat(20) })).status).toBe(401);
        const usuario = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '1h' });
        expect((await request(app).post('/api/admin-emission/cancelar').set('Authorization', `Bearer ${usuario}`).send({ id: 1 })).status).toBe(401);
        expect(mockGuardian.pausar).not.toHaveBeenCalled();
        expect(mockGuardian.cancelar).not.toHaveBeenCalled();
    });

    test('pausar: pasa el motivo y el SuperAdmin como actor', async () => {
        mockGuardian.pausar.mockResolvedValue({ id: 'a1', txHash: '0x' + '1'.repeat(64), estado: 'confirmada' });
        const r = await admin(request(app).post('/api/admin-emission/pausar').send({ motivo: 'incidente con una clave' }));
        expect(r.status).toBe(202);
        expect(mockGuardian.pausar).toHaveBeenCalledWith({ motivo: 'incidente con una clave', actor: 'yoel' });
    });

    test('los errores del guardián salen con su código y estado', async () => {
        mockGuardian.cancelar.mockRejectedValue(new GuardianError('NO_VETABLE', 409, 'Un cambio de guardián solo lo cancela el Safe'));
        const r = await admin(request(app).post('/api/admin-emission/cancelar').send({ id: 2, motivo: 'intento de veto' }));
        expect(r.status).toBe(409);
        expect(r.body.code).toBe('NO_VETABLE');
    });

    test('un error inesperado no filtra detalles', async () => {
        mockGuardian.historial.mockRejectedValue(new Error('detalle interno del RPC'));
        const r = await admin(request(app).get('/api/admin-emission/acciones'));
        expect(r.status).toBe(502);
        expect(JSON.stringify(r.body)).not.toMatch(/detalle interno/);
    });
});

describe('emission/guardian · validaciones sin cadena', () => {
    const real = jest.requireActual('../../services/emission/guardian');
    const d = { cfg: { controller: null }, provider: {}, db: { query: jest.fn() } };
    test('fallo: sin motivo, o sin controlador desplegado, no se hace nada', async () => {
        await expect(real.pausar({ motivo: 'corto', actor: 't' }, d)).rejects.toMatchObject({ code: 'MOTIVO_OBLIGATORIO' });
        await expect(real.pausar({ motivo: 'motivo suficientemente largo', actor: 't' }, d)).rejects.toMatchObject({ code: 'CONTROLADOR_SIN_DESPLEGAR' });
        await expect(real.calldataSafe({ accion: 'reanudar', motivo: 'motivo suficientemente largo', actor: 't' }, d)).rejects.toMatchObject({ code: 'CONTROLADOR_SIN_DESPLEGAR' });
        expect(d.db.query).not.toHaveBeenCalled();
    });
});
