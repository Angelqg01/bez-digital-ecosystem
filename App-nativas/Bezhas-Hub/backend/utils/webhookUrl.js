'use strict';

/**
 * Validación (síncrona, sin DNS) de la URL de un webhook que registra un usuario: sólo https, sin credenciales en la URL y sin
 * destinos internos (loopback, redes privadas, enlace local, metadatos de la nube). Es la primera barrera anti-SSRF; quien ENVÍE
 * el webhook debe volver a comprobar la IP a la que resuelve el nombre al conectar (un nombre público puede apuntar a una IP interna).
 * Devuelve un mensaje de error, o null si la URL es aceptable.
 */
const NOMBRES_INTERNOS = /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/i;

function ipv4Interna(h) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

function ipv6Interna(h) {
    const x = h.replace(/^\[|\]$/g, '').toLowerCase();
    if (!x.includes(':')) return false;
    if (x === '::' || x === '::1') return true;
    if (/^f[cd]/.test(x) || /^fe[89ab]/.test(x)) return true;              // ULA y enlace local
    const mapeada = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);               // IPv4 mapeada
    return mapeada ? ipv4Interna(mapeada[1]) : /^::ffff:/.test(x);
}

function validarUrlWebhook(valor) {
    if (typeof valor !== 'string' || valor.length === 0 || valor.length > 2048) return 'URL inválida';
    let u;
    try { u = new URL(valor); } catch { return 'URL inválida'; }
    if (u.protocol !== 'https:') return 'La URL del webhook debe ser https';
    if (u.username || u.password) return 'La URL no puede llevar credenciales';
    const host = u.hostname;
    if (!host || NOMBRES_INTERNOS.test(host) || ipv4Interna(host) || ipv6Interna(host)) return 'La URL apunta a un destino interno';
    if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return 'La URL apunta a un destino interno'; // IP en decimal/hex
    return null;
}

module.exports = { validarUrlWebhook };
