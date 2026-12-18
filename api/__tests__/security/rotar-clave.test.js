/**
 * scripts/dev/rotar-clave.py sustituye una clave en TODOS los .env locales. Se prueba sobre una raíz y un HOME de mentira.
 * Regresión que motivó el test: con la variable vacía (`CLAVE=`) un patrón con `\s*` cruzaba el salto de línea y se TRAGABA la línea siguiente.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Datos de prueba inventados. Se construyen por partes a propósito: un literal con forma de clave de Stripe lo bloquea la protección de secretos de GitHub.
const FALSA = (prefijo, letra, n) => prefijo + letra.repeat(n);
const SK_A = FALSA('sk_' + 'live_', 'A', 28);
const SK_D = FALSA('sk_' + 'live_', 'D', 28);
const WH_B = FALSA('whsec' + '_', 'B', 32);
const WH_C = FALSA('whsec' + '_', 'C', 32);
const WH_NUEVA = FALSA('whsec' + '_', 'N', 32);

const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'scripts', 'dev', 'rotar-clave.py');
let raiz; let casa;

const escribir = (rel, txt) => { const f = path.join(raiz, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
const leer = (rel) => fs.readFileSync(path.join(raiz, rel), 'utf8');
const ejecutar = (variable, nueva) => spawnSync('python3', [SCRIPT, variable], {
    encoding: 'utf8', env: { ...process.env, HOME: casa, ROTAR_RAIZ: raiz, ROTAR_NUEVA: nueva, ROTAR_SIN_PROBAR: '1' },
});

beforeEach(() => { raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'rot-')); casa = fs.mkdtempSync(path.join(os.tmpdir(), 'home-')); });
afterEach(() => { fs.rmSync(raiz, { recursive: true, force: true }); fs.rmSync(casa, { recursive: true, force: true }); });

test('sustituye la clave en todos los .env, conserva comentarios, CRLF y el resto de líneas', () => {
    escribir('.env', 'OPENAI_API_KEY=sk-vieja-0000000000000000\nOTRA=1\n');
    escribir('a/b/.env', 'export OPENAI_API_KEY="sk-vieja-0000000000000000"  # nota\r\nSIGUE=2\r\n');
    const r = ejecutar('OPENAI_API_KEY', 'sk-nueva-1111111111111111');
    expect(r.status).toBe(0);
    expect(leer('.env')).toBe('OPENAI_API_KEY=sk-nueva-1111111111111111\nOTRA=1\n');
    expect(leer('a/b/.env')).toBe('export OPENAI_API_KEY="sk-nueva-1111111111111111"  # nota\r\nSIGUE=2\r\n');
});

test('una variable vacía recibe la nueva y NO se traga la línea siguiente', () => {
    escribir('openclaw/.env', 'OPENAI_API_KEY=\nGOOGLE_API_KEY=AIzaNoDebeTocarse\nGEMINI_MODEL=gemini-2\n');
    expect(ejecutar('OPENAI_API_KEY', 'sk-nueva-1111111111111111').status).toBe(0);
    expect(leer('openclaw/.env')).toBe('OPENAI_API_KEY=sk-nueva-1111111111111111\nGOOGLE_API_KEY=AIzaNoDebeTocarse\nGEMINI_MODEL=gemini-2\n');
});

test('deja una copia 600 de los originales en ~/secretos-bezhas y no la vuelve a escanear', () => {
    escribir('.env', 'OPENAI_API_KEY=sk-vieja-0000000000000000\n');
    ejecutar('OPENAI_API_KEY', 'sk-nueva-1111111111111111');
    const dir = path.join(casa, 'secretos-bezhas', fs.readdirSync(path.join(casa, 'secretos-bezhas'))[0]);
    const copia = fs.readdirSync(dir).find((n) => n.includes('antes-OPENAI_API_KEY'));
    expect(fs.readFileSync(path.join(dir, copia), 'utf8')).toContain('sk-vieja-0000000000000000');
    expect((fs.statSync(path.join(dir, copia)).mode & 0o777).toString(8)).toBe('600');
    expect((fs.statSync(dir).mode & 0o777).toString(8)).toBe('700');
});

test('no cambia nada con una clave nueva inválida o una variable que no existe', () => {
    escribir('.env', 'OPENAI_API_KEY=sk-vieja-0000000000000000\n');
    expect(ejecutar('OPENAI_API_KEY', 'corta').status).toBe(1);
    expect(leer('.env')).toBe('OPENAI_API_KEY=sk-vieja-0000000000000000\n');
    expect(ejecutar('NO_EXISTE_KEY', 'sk-nueva-2222222222222222').status).toBe(1);
});

test('Stripe: una clave secreta con forma de secreto de webhook (o al revés) se rechaza sin cambiar nada', () => {
    escribir('.env', 'STRIPE_SECRET_KEY=' + SK_A + '\nSTRIPE_WEBHOOK_SECRET=' + WH_B + '\n');
    const r1 = ejecutar('STRIPE_SECRET_KEY', WH_C);
    expect(r1.status).toBe(1);
    expect(r1.stderr).toMatch(/clave secreta de Stripe/);
    expect(ejecutar('STRIPE_WEBHOOK_SECRET', SK_D).status).toBe(1);
    expect(leer('.env')).toBe('STRIPE_SECRET_KEY=' + SK_A + '\nSTRIPE_WEBHOOK_SECRET=' + WH_B + '\n');
});

test('Stripe: con la forma correcta se sustituye en todos los ficheros y el secreto de webhook no se prueba contra Stripe', () => {
    escribir('.env', 'STRIPE_WEBHOOK_SECRET=' + WH_B + '\n');
    escribir('api/.env', 'STRIPE_WEBHOOK_SECRET=' + WH_B + '\nDIDIT_API_KEY=intacta\n');
    const r = ejecutar('STRIPE_WEBHOOK_SECRET', WH_NUEVA);
    expect(r.status).toBe(0);
    expect(leer('.env')).toBe('STRIPE_WEBHOOK_SECRET=' + WH_NUEVA + '\n');
    expect(leer('api/.env')).toBe('STRIPE_WEBHOOK_SECRET=' + WH_NUEVA + '\nDIDIT_API_KEY=intacta\n');
});
