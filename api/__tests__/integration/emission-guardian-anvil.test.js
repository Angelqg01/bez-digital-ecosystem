/**
 * Guardián de BEZEmissionController contra una cadena de verdad (Anvil), con el contrato compilado
 * y una réplica del BEZ de Polygon. La «KMS» es una clave de desarrollo de Anvil que firma digests:
 * todo lo demás (firmante, comprobaciones, contrato) es el código real. Se salta sin Anvil.
 */
const { execSync, spawn } = require('child_process');
const { ethers } = require('ethers');
const fx = require('../fixtures/emision-controlador.json');
const { TOPES } = require('../../config/emission');
const { leerEstado, evaluar } = require('../../services/emission/state');
const guardian = require('../../services/emission/guardian');
const { GuardianSigner } = require('../../services/emission/guardianSigner');

let anvilDisponible = true;
try { execSync('anvil --version', { stdio: 'ignore' }); } catch { anvilDisponible = false; }
const describeSi = anvilDisponible ? describe : describe.skip;

// Claves públicas y conocidas de desarrollo de Anvil (cuentas 0, 1 y 2).
const K = [
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdf173b0',
];

/** BD en memoria con la misma forma de consultas que emission/guardian. */
function dbFalsa() {
    const filas = [];
    return {
        filas,
        async query(sql, p) {
            if (sql.startsWith('INSERT')) {
                const f = { id: `a${filas.length + 1}`, accion: p[0], operacion_id: p[1], detalle: JSON.parse(p[2]), motivo: p[3], actor: p[4], controlador: p[5], estado: p[6] };
                filas.push(f);
                return { rows: [{ id: f.id }] };
            }
            if (sql.startsWith('UPDATE')) {
                const f = filas.find((x) => x.id === p[0]);
                Object.assign(f, { estado: p[1], tx_hash: p[2] || f.tx_hash, error: p[3] });
                return { rows: [] };
            }
            return { rows: [...filas].reverse() };
        },
    };
}

describeSi('guardián de emisión en Anvil', () => {
    const puerto = 19545 + Math.floor(Math.random() * 1000);
    let anvil; let provider; let safe; let guardKey; let otro; let bez; let ctl; let cfg; let kms;

    beforeAll(async () => {
        anvil = spawn('anvil', ['--port', String(puerto), '--silent'], { stdio: 'ignore' });
        provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${puerto}`, undefined, { pollingInterval: 50, cacheTimeout: -1 });
        for (let i = 0; i < 50; i += 1) {
            try { await provider.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
        }
        safe = new ethers.NonceManager(new ethers.Wallet(K[0], provider));
        guardKey = new ethers.Wallet(K[1]);
        otro = new ethers.Wallet(K[2], provider);
        kms = { getAddress: async () => guardKey.address, signDigest: async (d) => guardKey.signingKey.sign(d) };

        bez = await new ethers.ContractFactory(fx.replica.abi, fx.replica.bytecode, safe).deploy(await safe.getAddress());
        await bez.waitForDeployment();
        ctl = await new ethers.ContractFactory(fx.controlador.abi, fx.controlador.bytecode, safe).deploy(
            await bez.getAddress(), await safe.getAddress(), guardKey.address,
            TOPES.windowCapWei, TOPES.lifetimeCapWei, TOPES.mintDelayS, TOPES.migrationDelayS);
        await ctl.waitForDeployment();
        await (await bez.transferOwnership(await ctl.getAddress())).wait();
        cfg = {
            chainId: 31337, token: await bez.getAddress(), admin: await safe.getAddress(), controller: await ctl.getAddress(),
            guardian: guardKey.address, kmsKey: 'kms-de-prueba', topes: TOPES,
        };
    }, 30000);

    afterAll(() => { provider?.destroy(); anvil?.kill(); });

    test('estado: controlador activo, topes aprobados y sin avisos', async () => {
        const e = await leerEstado({ provider, cfg });
        expect(e.controlador.activo).toBe(true);
        expect(e.controlador.guardian).toBe(guardKey.address);
        expect(evaluar(e, cfg)).toEqual([]);
    });

    test('fallo: sin POL el guardián no envía nada y no deja registro', async () => {
        await provider.send('anvil_setBalance', [guardKey.address, '0x0']);
        const db = dbFalsa();
        await expect(guardian.pausar({ motivo: 'prueba sin gas del guardián', actor: 't' }, { cfg, provider, db, kms }))
            .rejects.toMatchObject({ code: 'GUARDIAN_SIN_GAS' });
        expect(db.filas).toHaveLength(0);
    });

    test('ataque: una emisión anunciada se ve como aviso y el guardián la veta', async () => {
        await provider.send('anvil_setBalance', [guardKey.address, ethers.toQuantity(ethers.parseEther('1'))]);
        await (await ctl.scheduleMint(otro.address, ethers.parseEther('1000000'))).wait();
        const e = await leerEstado({ provider, cfg });
        expect(e.controlador.pendientes).toEqual([expect.objectContaining({ id: 1, tipo: 'emision', estado: 'esperando' })]);
        expect(evaluar(e, cfg).map((a) => a.codigo)).toEqual(['EMISION_ANUNCIADA']);

        const db = dbFalsa();
        const r = await guardian.cancelar({ id: 1, motivo: 'emisión no aprobada por dirección', actor: 'superadmin' }, { cfg, provider, db, kms });
        expect(r.estado).toBe('confirmada');
        expect(db.filas[0]).toMatchObject({ accion: 'cancelar', operacion_id: 1, estado: 'confirmada', actor: 'superadmin' });
        expect((await leerEstado({ provider, cfg })).controlador.pendientes).toEqual([]);
    });

    test('ataque: un cambio de guardián anunciado no lo puede vetar el propio guardián', async () => {
        await (await ctl.scheduleGuardian(otro.address)).wait();
        const e = await leerEstado({ provider, cfg });
        expect(evaluar(e, cfg).map((a) => a.codigo)).toEqual(['CAMBIO_GUARDIAN_ANUNCIADO']);
        await expect(guardian.cancelar({ id: 2, motivo: 'intento de veto del guardián', actor: 't' }, { cfg, provider, db: dbFalsa(), kms }))
            .rejects.toMatchObject({ code: 'NO_VETABLE' });
        await (await ctl.cancel(2)).wait();
    });

    test('pausa: el guardián pausa el token; reanudar solo se prepara para el Safe', async () => {
        const db = dbFalsa();
        const r = await guardian.pausar({ motivo: 'incidente: clave del Safe en duda', actor: 'superadmin' }, { cfg, provider, db, kms });
        expect(r.estado).toBe('confirmada');
        expect(await bez.paused()).toBe(true);
        await expect(guardian.pausar({ motivo: 'segunda pausa por error', actor: 't' }, { cfg, provider, db, kms }))
            .rejects.toMatchObject({ code: 'YA_EN_PAUSA' });

        const c = await guardian.calldataSafe({ accion: 'reanudar', motivo: 'incidente resuelto y revisado', actor: 'superadmin' }, { cfg, provider, db, kms });
        expect(c.transaccion).toEqual({ to: cfg.controller, value: '0', data: ctl.interface.encodeFunctionData('unpause') });
        expect(await bez.paused()).toBe(true); // preparar no envía nada
        await (await safe.sendTransaction(c.transaccion)).wait();
        expect(await bez.paused()).toBe(false);
    });

    test('calldata del Safe: valida topes y guardianes prohibidos antes de preparar', async () => {
        const d = { cfg, provider, db: dbFalsa(), kms };
        await expect(guardian.calldataSafe({ accion: 'anunciar_emision', destino: otro.address, cantidadBez: '30000001', motivo: 'emisión por encima del tope', actor: 't' }, d))
            .rejects.toMatchObject({ code: 'TOPE_VENTANA' });
        await expect(guardian.calldataSafe({ accion: 'anunciar_guardian', destino: '0x52Df82920CBAE522880dD7657e43d1A754eD044E', motivo: 'guardián en la Hot Wallet', actor: 't' }, d))
            .rejects.toMatchObject({ code: 'GUARDIAN_PROHIBIDO' });
        const ok = await guardian.calldataSafe({ accion: 'anunciar_emision', destino: otro.address, cantidadBez: '1000', motivo: 'emisión aprobada en acta 12', actor: 't' }, d);
        expect(ok.descripcion).toMatch(/1000 BEZ/);
        expect(d.db.filas[0]).toMatchObject({ accion: 'calldata_safe', estado: 'preparada' });
    });

    test('ataque: el firmante del guardián no firma nada que no sea pause() o cancel(id)', async () => {
        const s = new GuardianSigner({ kms, controller: cfg.controller }, provider);
        const base = { chainId: 31337, nonce: 0, gasLimit: 100000, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, type: 2 };
        const ok = await s.signTransaction({ ...base, to: cfg.controller, data: ctl.interface.encodeFunctionData('pause') });
        expect(ethers.Transaction.from(ok).from).toBe(guardKey.address);
        for (const tx of [
            { to: cfg.controller, data: ctl.interface.encodeFunctionData('unpause') },
            { to: cfg.controller, data: ctl.interface.encodeFunctionData('scheduleMint', [otro.address, 1n]) },
            { to: cfg.token, data: bez.interface.encodeFunctionData('transfer', [otro.address, 1n]) },
            { to: otro.address, data: '0x' , value: 1n },
            { to: cfg.controller, data: ctl.interface.encodeFunctionData('pause'), value: 1n },
        ]) {
            await expect(s.signTransaction({ ...base, ...tx })).rejects.toMatchObject({ code: 'GUARDIAN_TX_NO_PERMITIDA' });
        }
        await expect(s.signMessage('hola')).rejects.toMatchObject({ code: 'GUARDIAN_TX_NO_PERMITIDA' });
    });
});
