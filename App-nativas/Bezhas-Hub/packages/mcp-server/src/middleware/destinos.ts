/** Validación de lo que el cliente pone en una petición saliente (anti-SSRF). */
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

const INTERNAS = new net.BlockList();
for (const [red, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) INTERNAS.addSubnet(red, bits, 'ipv4');
for (const [red, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) INTERNAS.addSubnet(red, bits, 'ipv6');

export const esInterna = (ip: string): boolean => INTERNAS.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');

export function esRepositorio(valor: unknown): boolean {
    return typeof valor === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(valor) && !/\/\.{1,2}$/.test(valor);
}

const lookupPublico: net.LookupFunction = (host, opciones, callback) => {
    dns.lookup(host, { ...opciones, all: true }, (err, direcciones) => {
        if (err) return callback(err, '');
        if (direcciones.some((d) => esInterna(d.address))) return callback(new Error('El destino apunta a una red interna'), '');
        if (opciones.all) return callback(null, direcciones);
        return callback(null, direcciones[0].address, direcciones[0].family);
    });
};

/** GET https a un host público, sin seguir redirecciones y con tope de tamaño. */
export function getPublico(destino: unknown): Promise<{ status: number; ok: boolean; body: string }> {
    return new Promise((resolve, reject) => {
        const url = new URL(String(destino));
        const host = url.hostname.replace(/^\[|\]$/g, '');
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Sólo se admiten URLs https sin credenciales');
        if (net.isIP(host) && esInterna(host)) throw new Error('El destino apunta a una red interna');
        const req = https.get(url, { lookup: lookupPublico, signal: AbortSignal.timeout(10000) }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (trozo: string) => {
                body += trozo;
                if (body.length > 2_000_000) req.destroy(new Error('Respuesta demasiado grande'));
            });
            res.on('end', () => {
                const status = res.statusCode ?? 0;
                resolve({ status, ok: status >= 200 && status < 300, body });
            });
            res.on('error', reject);
        });
        req.on('error', reject);
    });
}
