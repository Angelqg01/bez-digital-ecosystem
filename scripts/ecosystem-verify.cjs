#!/usr/bin/env node
/**
 * ecosystem-verify.cjs — prueba REAL del estado del ecosistema.
 *
 * A diferencia de ecosystem-audit.cjs (que solo comprueba que existen ficheros), aquí cada
 * comprobación se ejecuta de verdad contra la cadena, los artefactos compilados o los tests.
 * Lo que no se puede comprobar se marca como OMITIDO y NO cuenta como aprobado.
 *
 * Uso:
 *   node scripts/ecosystem-verify.cjs                       # cadena + ABIs (solo lectura)
 *   node scripts/ecosystem-verify.cjs --tests               # además forge test y jest del API
 *   node scripts/ecosystem-verify.cjs --api-url http://localhost:3001
 *   POLYGON_RPC_URL=https://... node scripts/ecosystem-verify.cjs
 *
 * Solo hace llamadas de lectura (eth_getCode / eth_call). Nunca firma ni envía transacciones.
 * Escribe el informe en ECOSYSTEM-VERIFY.txt.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { ethers } = require('ethers');
let sdk = null;
try {
  sdk = require('../sdk/contracts');
} catch (_) {
  /* sin SDK: se contrasta solo con abi/ */
}

const ROOT = path.resolve(__dirname, '..');
const SC = path.join(ROOT, 'smart-contracts');
const ABI_DIR = path.join(SC, 'abi');
const OUT_DIR = path.join(SC, 'out');
const DEPLOY_DIR = path.join(SC, 'deployments');

const args = process.argv.slice(2);
const WITH_TESTS = args.includes('--tests');
const apiIdx = args.indexOf('--api-url');
const API_URL = apiIdx >= 0 ? args[apiIdx + 1] : process.env.ECOSYSTEM_API_URL;

const NETWORKS = [
  {
    chainId: 137,
    name: 'Polygon',
    rpcs: [process.env.POLYGON_RPC_URL, 'https://polygon-bor-rpc.publicnode.com', 'https://polygon-rpc.com'].filter(Boolean),
  },
  {
    chainId: 56,
    name: 'BNB Chain',
    rpcs: [process.env.BSC_RPC_URL, 'https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org'].filter(Boolean),
  },
];

const results = []; // { layer, name, status: 'ok'|'fail'|'warn'|'skip', detail }
const add = (layer, name, status, detail = '') => results.push({ layer, name, status, detail });

function walkAddresses(obj, prefix = '') {
  const out = [];
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    // Claves como `polygonAddress` en 56.json son referencias a OTRA red: no se comprueban aquí.
    if (/^(polygon|ethereum|eth|bsc|bnb|base|arbitrum|optimism|l1|l2)Address$/i.test(k)) continue;
    if (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)) out.push({ path: p, key: k, address: v });
    else if (v && typeof v === 'object') out.push(...walkAddresses(v, p));
  }
  return out;
}

function loadAbi(name) {
  const f = path.join(ABI_DIR, `${name}.json`);
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  return Array.isArray(j) ? j : j.abi || null;
}

async function pickProvider(net) {
  for (const url of net.rpcs) {
    try {
      const p = new ethers.JsonRpcProvider(url, net.chainId, { staticNetwork: true });
      const id = (await p.getNetwork()).chainId;
      if (Number(id) !== net.chainId) continue;
      await p.getBlockNumber();
      return { provider: p, url };
    } catch (_) {
      /* siguiente RPC */
    }
  }
  return null;
}

// Funciones view sin argumentos del ABI que deberían responder si el ABI corresponde al código.
function zeroArgViews(abi) {
  return abi
    .filter((f) => f.type === 'function' && (f.stateMutability === 'view' || f.stateMutability === 'pure') && f.inputs.length === 0)
    .map((f) => f.name);
}

async function probeAbi(provider, address, abi) {
  const views = zeroArgViews(abi).slice(0, 8);
  if (views.length === 0) return { tried: 0, ok: 0, failed: [] };
  const c = new ethers.Contract(address, abi, provider);
  let ok = 0;
  const failed = [];
  for (const v of views) {
    try {
      await c[v].staticCall();
      ok++;
    } catch (_) {
      failed.push(v);
    }
  }
  return { tried: views.length, ok, failed };
}

async function verifyChain(net) {
  const layer = `CADENA ${net.name} (${net.chainId})`;
  const file = path.join(DEPLOY_DIR, `${net.chainId}.json`);
  if (!fs.existsSync(file)) {
    add(layer, `deployments/${net.chainId}.json`, 'skip', 'no existe');
    return;
  }
  const deploy = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entries = walkAddresses(deploy);
  const conn = await pickProvider(net);
  if (!conn) {
    add(layer, 'RPC', 'skip', `ningún RPC respondió (${net.rpcs.length} probados)`);
    return;
  }
  add(layer, 'RPC', 'ok', conn.url);

  const seen = new Set();
  for (const e of entries) {
    const label = `${e.path} ${e.address.slice(0, 6)}…${e.address.slice(-4)}`;
    let code;
    try {
      code = await conn.provider.getCode(e.address);
    } catch (err) {
      add(layer, label, 'skip', `getCode falló: ${err.shortMessage || err.message}`);
      continue;
    }
    if (!code || code === '0x') {
      add(layer, label, 'fail', 'SIN CÓDIGO: la dirección no es un contrato en esta red');
      continue;
    }
    const key = `${e.address.toLowerCase()}:${e.key}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // El ABI que usa el SDK para esa red (verificado por red si lo hay; si no, el del repo).
    let abi = null;
    let abiLabel = `abi/${e.key}.json`;
    let sdkC = null;
    try {
      sdkC = sdk && sdk.getContract(e.key, net.chainId);
    } catch (_) {}
    if (sdkC && sdkC.address && sdkC.address.toLowerCase() === e.address.toLowerCase()) {
      if (sdkC.abi) {
        abi = sdkC.abi;
        abiLabel = `SDK (${sdkC.abiSource || 'repo'})`;
      } else if (sdkC.abiSource === null) {
        add(layer, label, 'warn', `desplegado (${(code.length - 2) / 2} bytes); el SDK lo devuelve sin ABI (no hay ABI verificado)`);
        continue;
      }
    }
    if (!abi) abi = loadAbi(e.key);
    if (!abi) {
      add(layer, label, 'warn', `contrato desplegado (${(code.length - 2) / 2} bytes), sin ABI ${e.key}.json para contrastar`);
      continue;
    }
    const pr = await probeAbi(conn.provider, e.address, abi);
    if (pr.tried === 0) {
      add(layer, label, 'warn', 'desplegado; el ABI no tiene funciones view sin argumentos para contrastar');
    } else if (pr.ok === pr.tried) {
      add(layer, label, 'ok', `desplegado y responde a ${abiLabel} (${pr.ok}/${pr.tried} lecturas)`);
    } else if (pr.ok === 0) {
      add(layer, label, 'fail', `desplegado pero NO responde a ${abiLabel} (0/${pr.tried}): el código en cadena es otra versión`);
    } else {
      add(layer, label, 'warn', `ABI parcialmente distinto (${pr.ok}/${pr.tried}); fallan: ${pr.failed.join(', ')}`);
    }
  }

  // Token de producción: lectura real de metadatos.
  const bez = entries.find((e) => /^(BEZCoin|BezhasToken)$/.test(e.key));
  if (bez) {
    try {
      const erc20 = new ethers.Contract(
        bez.address,
        ['function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function totalSupply() view returns (uint256)'],
        conn.provider
      );
      const [sym, dec, ts] = await Promise.all([erc20.symbol(), erc20.decimals(), erc20.totalSupply()]);
      add(layer, `Token ${bez.key}`, 'ok', `${sym}, ${dec} decimales, supply ${ethers.formatUnits(ts, dec)}`);
      // ¿El token que da el SDK para esta red (getTokenContract) es este y responde a su ABI?
      const t = sdk && sdk.getTokenContract ? sdk.getTokenContract(net.chainId) : null;
      if (!t || !t.abi) {
        add(layer, 'SDK getTokenContract', 'fail', 'el SDK no devuelve token con ABI para esta red');
      } else if (t.address.toLowerCase() !== bez.address.toLowerCase()) {
        add(layer, 'SDK getTokenContract', 'fail', `el SDK apunta a ${t.address}, no a ${bez.address}`);
      } else {
        const pr = await probeAbi(conn.provider, bez.address, t.abi);
        add(layer, `SDK getTokenContract → ${t.name}`, pr.ok === pr.tried ? 'ok' : 'fail',
          `${pr.ok}/${pr.tried} lecturas${pr.failed.length ? '; fallan: ' + pr.failed.join(', ') : ''}`);
      }
    } catch (err) {
      add(layer, `Token ${bez.key}`, 'fail', `lectura ERC-20 falló: ${err.shortMessage || err.message}`);
    }
  }
}

function verifyAbiFreshness() {
  const layer = 'ABIs vs COMPILADO';
  if (!fs.existsSync(OUT_DIR)) {
    add(layer, 'smart-contracts/out', 'skip', 'no compilado (forge build)');
    return;
  }
  const files = fs.readdirSync(ABI_DIR).filter((f) => f.endsWith('.json') && f !== 'manifest.json');
  let fresh = 0;
  const stale = [];
  const noArtifact = [];
  const sig = (abi) => JSON.stringify(abi.map((x) => ethers.Fragment.from(x).format('full')).sort());
  for (const f of files) {
    const name = f.replace(/\.json$/, '');
    const abi = loadAbi(name);
    const outFile = fs
      .readdirSync(OUT_DIR)
      .map((d) => path.join(OUT_DIR, d, `${name}.json`))
      .find((p) => fs.existsSync(p));
    if (!abi || !outFile) {
      noArtifact.push(name);
      continue;
    }
    const compiled = JSON.parse(fs.readFileSync(outFile, 'utf8')).abi;
    try {
      if (sig(abi) === sig(compiled)) fresh++;
      else stale.push(name);
    } catch (_) {
      stale.push(name);
    }
  }
  add(layer, 'ABIs al día', stale.length === 0 ? 'ok' : 'fail', `${fresh}/${files.length} coinciden con out/`);
  if (stale.length) add(layer, 'ABIs desfasados', 'fail', stale.join(', '));
  if (noArtifact.length) add(layer, 'ABIs sin artefacto compilado', 'warn', noArtifact.join(', '));
}

function runTests() {
  const layer = 'TESTS';
  if (!WITH_TESTS) {
    add(layer, 'forge test', 'skip', 'usa --tests');
    add(layer, 'jest (api)', 'skip', 'usa --tests');
    return;
  }
  try {
    const out = execFileSync('forge', ['test'], { cwd: SC, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    const m = out.match(/(\d+) tests passed, (\d+) failed, (\d+) skipped/);
    add(layer, 'forge test', m && m[2] === '0' ? 'ok' : 'fail', m ? m[0] : 'sin resumen');
  } catch (err) {
    const txt = `${err.stdout || ''}${err.stderr || ''}`;
    const m = txt.match(/(\d+) tests passed, (\d+) failed, (\d+) skipped/);
    add(layer, 'forge test', 'fail', m ? m[0] : 'error al ejecutar');
  }
  // jest escribe el resumen en stderr: spawnSync para leer las dos salidas.
  const r = spawnSync('npx', ['jest', '--silent'], { cwd: path.join(ROOT, 'api'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const txt = `${r.stdout || ''}${r.stderr || ''}`;
  const sum = (txt.match(/^Tests:.*$/m) || [r.status === 0 ? 'ok (sin resumen)' : 'error al ejecutar'])[0].replace(/\s+/g, ' ');
  add(layer, 'jest (api)', r.status === 0 && !/\d+ failed/.test(sum) ? 'ok' : 'fail', sum);
}

async function checkApi() {
  const layer = 'API EN MARCHA';
  if (!API_URL) {
    add(layer, 'endpoints', 'skip', 'usa --api-url o ECOSYSTEM_API_URL');
    return;
  }
  for (const p of ['/health', '/api/health', '/api/contracts/catalog']) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(new URL(p, API_URL), { signal: ctl.signal });
      clearTimeout(t);
      add(layer, `GET ${p}`, r.ok ? 'ok' : r.status === 404 ? 'warn' : 'fail', `HTTP ${r.status}`);
    } catch (err) {
      add(layer, `GET ${p}`, 'fail', err.name === 'AbortError' ? 'timeout 8 s' : err.message);
    }
  }
}

function render() {
  const icon = { ok: '✅', fail: '❌', warn: '⚠️ ', skip: '⏭️ ' };
  const lines = [];
  lines.push('═'.repeat(64));
  lines.push('  BeZhas — VERIFICACIÓN REAL DEL ECOSISTEMA (scripts/ecosystem-verify.cjs)');
  lines.push(`  Generado: ${new Date().toISOString()}`);
  lines.push('  Solo lectura. OMITIDO no cuenta como aprobado.');
  lines.push('═'.repeat(64));
  let layer = null;
  for (const r of results) {
    if (r.layer !== layer) {
      layer = r.layer;
      lines.push('', `── ${layer} ${'─'.repeat(Math.max(0, 58 - layer.length))}`);
    }
    lines.push(`  ${icon[r.status]} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  }
  const c = (s) => results.filter((r) => r.status === s).length;
  const evaluated = c('ok') + c('fail') + c('warn');
  lines.push('', '═'.repeat(64));
  lines.push(`  Aprobadas: ${c('ok')}   Fallos: ${c('fail')}   Avisos: ${c('warn')}   Omitidas: ${c('skip')}`);
  lines.push(`  Aprobadas sobre evaluadas: ${evaluated ? Math.round((c('ok') / evaluated) * 100) : 0}% (sin contar omitidas)`);
  lines.push(c('fail') ? '  Veredicto: NO LISTO — hay fallos verificados arriba.' : c('skip') ? '  Veredicto: sin fallos en lo evaluado, pero hay comprobaciones omitidas.' : '  Veredicto: todo lo comprobado pasa.');
  lines.push('═'.repeat(64));
  return lines.join('\n');
}

(async () => {
  for (const net of NETWORKS) await verifyChain(net);
  verifyAbiFreshness();
  runTests();
  await checkApi();
  const out = render();
  console.log(out);
  fs.writeFileSync(path.join(ROOT, 'ECOSYSTEM-VERIFY.txt'), out + '\n');
  console.log('\nInforme guardado en ECOSYSTEM-VERIFY.txt');
  process.exitCode = results.some((r) => r.status === 'fail') ? 1 : 0;
})();
