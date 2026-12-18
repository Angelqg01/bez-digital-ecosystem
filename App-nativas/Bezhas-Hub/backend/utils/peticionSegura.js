'use strict';

/**
 * Peticiones salientes a URLs que escribe una persona (anti-SSRF). Sólo https hacia IPs públicas: la IP se comprueba al
 * conectar (así un nombre que resuelve a la red interna tampoco pasa) y no se siguen redirecciones.
 */
const dns = require('dns');
const net = require('net');
const https = require('https');
const { validarUrlWebhook } = require('./webhookUrl');

const INTERNAS = new net.BlockList();
for (const [red, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) INTERNAS.addSubnet(red, bits, 'ipv4');
for (const [red, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) INTERNAS.addSubnet(red, bits, 'ipv6');

const esInterna = (ip) => INTERNAS.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');

function lookupPublico(host, opciones, callback) {
    dns.lookup(host, { ...opciones, all: true }, (err, direcciones) => {
        if (err) return callback(err);
        if (direcciones.some((d) => esInterna(d.address))) return callback(new Error('El destino apunta a una red interna'));
        return opciones.all ? callback(null, direcciones) : callback(null, direcciones[0].address, direcciones[0].family);
    });
}

const agente = new https.Agent({ lookup: lookupPublico });

/** Opciones de axios para una URL de usuario; lanza si la URL no es aceptable. */
function opcionesSeguras(url) {
    const motivo = validarUrlWebhook(url);
    if (motivo) throw new Error(motivo);
    return { httpsAgent: agente, maxRedirects: 0, proxy: false, maxContentLength: 1_000_000 };
}

module.exports = { opcionesSeguras, lookupPublico, esInterna };
