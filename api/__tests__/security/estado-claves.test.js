/**
 * scripts/dev/estado-claves.py (estado de las claves de los .env, SIN mostrar valores) y las sondas que comparte con rotar-clave.py.
 * Se prueba sobre una raíz de mentira y con SONDAS_SIMULAR (nunca sale a la red).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = path.resolve(__dirname, '..', '..', '..', 'scripts', 'dev');
const ESTADO = path.join(DIR, 'estado-claves.py');
const ROTAR = path.join(DIR, 'rotar-clave.py');
let raiz; let casa;

// Valores inventados y fáciles de buscar en la salida.
const TG1 = 'TGTOKEN-uno-1234567890abcdefghij';
const TG2 = 'TGTOKEN-dos-1234567890abcdefghij';
const SCAN = 'SCANKEY-1234567890abcdefghijklmnop';
const SMTP = 'SMTPCLAVE-1234567890abcdef';

const escribir = (rel, txt) => { const f = path.join(raiz, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
const leer = (rel) => fs.readFileSync(path.join(raiz, rel), 'utf8');
const estado = (args = [], env = {}) => spawnSync('python3', [ESTADO, ...args], { encoding: 'utf8', env: { ...process.env, HOME: casa, ESTADO_RAIZ: raiz, ...env } });
const rotar = (variable, nueva, env = {}) => spawnSync('python3', [ROTAR, variable], { encoding: 'utf8', env: { ...process.env, HOME: casa, ROTAR_RAIZ: raiz, ROTAR_NUEVA: nueva, ...env } });

beforeEach(() => {
    raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'est-')); casa = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
    escribir('.env', `TELEGRAM_BOT_TOKEN=${TG1}\nTELEGRAM_TOKEN_VENTAS=${TG2}\nGOOGLE_CLIENT_SECRET=your_google_client_secret\nGITHUB_CLIENT_SECRET=\nSMTP_PASS=${SMTP}\nETHERSCAN_API_KEY=${SCAN}\n`);
    escribir('api/.env', `TELEGRAM_BOT_TOKEN=${TG1}\nETHERSCAN_API_KEY=${SCAN}\n`);
    escribir('.env.example', 'TELEGRAM_BOT_TOKEN=NOMBRE-DE-EJEMPLO-no-debe-aparecer\n');
});
afterEach(() => { fs.rmSync(raiz, { recursive: true, force: true }); fs.rmSync(casa, { recursive: true, force: true }); });

describe('estado-claves.py', () => {
    test('NUNCA muestra un valor, en ninguna de las salidas', () => {
        for (const env of [{}, { SONDAS_SIMULAR: 'activa' }, { SONDAS_SIMULAR: 'rechazada' }]) {
            const r = estado([], env);
            expect(r.status).toBe(0);
            for (const secreto of [TG1, TG2, SCAN, SMTP, 'your_google_client_secret']) expect(r.stdout + r.stderr).not.toContain(secreto);
        }
    });

    test('cuenta ficheros y valores distintos por variable y reconoce la plantilla y la variable vacía', () => {
        const r = estado(['--sin-red']);
        const fila = (n) => r.stdout.split('\n').find((l) => l.startsWith(n));
        expect(fila('TELEGRAM_BOT_TOKEN')).toMatch(/TELEGRAM_BOT_TOKEN\s+2\s+1\s/);       // en 2 ficheros, 1 valor: el mismo
        expect(fila('TELEGRAM_BOT_TOKEN')).toMatch(/en 2 fichero\(s\)/);
        expect(fila('TELEGRAM_TOKEN_VENTAS')).toMatch(/TELEGRAM_TOKEN_VENTAS\s+1\s+1\s/);
        expect(fila('GOOGLE_CLIENT_SECRET')).toMatch(/plantilla/);
        expect(fila('GITHUB_CLIENT_SECRET')).toMatch(/vacía/);
        expect(r.stdout).toMatch(/Resumen: 0 activas, 0 muertas, 4 sin comprobar, 2 vacías\/plantilla/);
    });

    test('ignora los ficheros de ejemplo', () => {
        expect(estado(['--sin-red']).stdout).not.toContain('NOMBRE-DE-EJEMPLO');
    });

    test('con sonda: ACTIVA si el proveedor la acepta, muerta si la rechaza; sin sonda (SMTP) lo dice', () => {
        const activa = estado([], { SONDAS_SIMULAR: 'activa' }).stdout;
        expect(activa).toMatch(/TELEGRAM_BOT_TOKEN.*ACTIVA: revocar y reemplazar/);
        expect(activa).toMatch(/ETHERSCAN_API_KEY.*ACTIVA/);
        expect(activa).toMatch(/SMTP_PASS.*sin sonda/);
        const muerta = estado([], { SONDAS_SIMULAR: 'rechazada' }).stdout;
        expect(muerta).toMatch(/TELEGRAM_TOKEN_VENTAS.*muerta: quitar de los \.env/);
        expect(muerta).toMatch(/Resumen: 0 activas, 3 muertas/);
    });

    test('dos valores distintos de la misma variable salen en líneas separadas, con huellas distintas', () => {
        escribir('otro/.env', `TELEGRAM_BOT_TOKEN=${TG2}\n`);
        const lineas = estado(['--sin-red']).stdout.split('\n').filter((l) => /#[0-9a-f]{4} en/.test(l));
        const huellas = lineas.filter((l) => /TELEGRAM_BOT_TOKEN|^\s{40,}/.test(l)).map((l) => l.match(/#([0-9a-f]{4})/)[1]);
        expect(new Set(huellas).size).toBeGreaterThanOrEqual(2);
        expect(estado(['--sin-red']).stdout).toMatch(/TELEGRAM_BOT_TOKEN\s+3\s+2\s/);
    });

    test('--variables mira sólo las pedidas; si no hay ninguna lo dice', () => {
        expect(estado(['--variables', 'SMTP_PASS', '--sin-red']).stdout).toMatch(/SMTP_PASS/);
        expect(estado(['--variables', 'SMTP_PASS', '--sin-red']).stdout).not.toContain('TELEGRAM_BOT_TOKEN');
        expect(estado(['--variables', 'NO_EXISTE_NUNCA', '--sin-red']).stdout).toMatch(/Ninguna de esas variables/);
    });

    test('un nombre con comillas, valores entre comillas y espacios alrededor del = se leen bien', () => {
        escribir('x/.env', `export HUBSPOT_ACCESS_TOKEN = "HSTOKEN-1234567890abcdefghijk"\n`);
        const r = estado(['--variables', 'HUBSPOT_ACCESS_TOKEN', '--sin-red']);
        expect(r.stdout).toMatch(/HUBSPOT_ACCESS_TOKEN\s+1\s+1\s/);
        expect(r.stdout).not.toContain('HSTOKEN-1234567890');
    });
});

describe('rotar-clave.py con las sondas nuevas', () => {
    test('si el proveedor rechaza la clave nueva no cambia nada', () => {
        const antes = leer('.env');
        const r = rotar('TELEGRAM_BOT_TOKEN', 'TGNUEVO-1234567890abcdefghijk', { SONDAS_SIMULAR: 'rechazada' });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/rechaza la clave nueva/);
        expect(leer('.env')).toBe(antes);
    });

    test('si el proveedor la acepta se sustituye en todos los ficheros y no queda la antigua', () => {
        const r = rotar('TELEGRAM_BOT_TOKEN', 'TGNUEVO-1234567890abcdefghijk', { SONDAS_SIMULAR: 'activa' });
        expect(r.status).toBe(0);
        expect(leer('.env')).toContain('TELEGRAM_BOT_TOKEN=TGNUEVO-1234567890abcdefghijk');
        expect(leer('api/.env')).toContain('TELEGRAM_BOT_TOKEN=TGNUEVO-1234567890abcdefghijk');
        expect(leer('.env') + leer('api/.env')).not.toContain(TG1);
        expect(leer('.env')).toContain(`TELEGRAM_TOKEN_VENTAS=${TG2}`);          // otra variable de Telegram: intacta
    });
});

describe('estado-claves.py --vaciar-muertas', () => {
    const copias = () => { const d = path.join(casa, 'secretos-bezhas'); return fs.existsSync(d) ? fs.readdirSync(d).flatMap((c) => fs.readdirSync(path.join(d, c)).map((f) => path.join(d, c, f))) : []; };

    test('vacía sólo las que el proveedor rechaza, conserva el resto de líneas y hace copia de los originales', () => {
        const r = estado(['--vaciar-muertas'], { SONDAS_SIMULAR: 'rechazada' });
        expect(r.status).toBe(0);
        expect(leer('.env')).toBe('TELEGRAM_BOT_TOKEN=\nTELEGRAM_TOKEN_VENTAS=\nGOOGLE_CLIENT_SECRET=your_google_client_secret\nGITHUB_CLIENT_SECRET=\n'
            + `SMTP_PASS=${SMTP}\nETHERSCAN_API_KEY=\n`);              // SMTP no tiene sonda: se queda; la plantilla, también
        expect(leer('api/.env')).toBe('TELEGRAM_BOT_TOKEN=\nETHERSCAN_API_KEY=\n');
        expect(r.stdout).toMatch(/Vaciada TELEGRAM_BOT_TOKEN .* en 2 fichero/);
        for (const secreto of [TG1, TG2, SCAN, SMTP]) expect(r.stdout + r.stderr).not.toContain(secreto);
        const originales = copias().map((f) => fs.readFileSync(f, 'utf8')).join('\n');
        expect(originales).toContain(TG1);                                // la copia conserva el valor antiguo
        expect(fs.statSync(path.join(casa, 'secretos-bezhas')).mode & 0o777).toBe(0o700);
        for (const f of copias()) expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    });

    test('si el proveedor la acepta (ACTIVA) no toca nada: eso se rota, no se vacía', () => {
        const antes = leer('.env') + leer('api/.env');
        const r = estado(['--vaciar-muertas'], { SONDAS_SIMULAR: 'activa' });
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/Ninguna muerta que vaciar/);
        expect(leer('.env') + leer('api/.env')).toBe(antes);
        expect(copias()).toEqual([]);
    });

    test('sin red no se puede vaciar (no habría comprobación) y no cambia nada', () => {
        const antes = leer('.env');
        const r = estado(['--vaciar-muertas', '--sin-red']);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toMatch(/necesita comprobar con el proveedor/);
        expect(leer('.env')).toBe(antes);
    });

    test('conserva los finales de línea CRLF y los valores entre comillas', () => {
        escribir('win/.env', `X=1\r\nTELEGRAM_BOT_TOKEN="${TG1}"\r\nY=2\r\n`);
        estado(['--vaciar-muertas'], { SONDAS_SIMULAR: 'rechazada' });
        expect(leer('win/.env')).toBe('X=1\r\nTELEGRAM_BOT_TOKEN=""\r\nY=2\r\n');
    });
});
