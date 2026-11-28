const crypto = require('crypto');

/**
 * Cifrado en reposo (AES-256-GCM) de los datos bancarios de la tesorería.
 *
 * La clave sale de TREASURY_VAULT_KEY (32 bytes en hex o base64). Sin ella NO se guarda ni se lee ningún dato bancario: falla cerrado
 * en vez de caer a un valor por defecto o a texto en claro (antes la cuenta bancaria se guardaba en claro con un comentario que decía
 * «encrypted»). Formato: v1.<iv>.<tag>.<texto cifrado>, todo en base64url.
 */
function clave(env = process.env) {
    const bruta = env.TREASURY_VAULT_KEY;
    if (!bruta) return null;
    const buf = /^[0-9a-fA-F]{64}$/.test(bruta) ? Buffer.from(bruta, 'hex') : Buffer.from(bruta, 'base64');
    return buf.length === 32 ? buf : null;
}

const disponible = (env) => !!clave(env);

function cifrar(objeto, env = process.env) {
    const k = clave(env);
    if (!k) throw Object.assign(new Error('TREASURY_VAULT_KEY no configurada (32 bytes en hex o base64)'), { code: 'VAULT_NOT_CONFIGURED' });
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const cifrado = Buffer.concat([c.update(JSON.stringify(objeto), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), cifrado.toString('base64url')].join('.');
}

function descifrar(texto, env = process.env) {
    if (!texto) return null;
    const k = clave(env);
    if (!k) throw Object.assign(new Error('TREASURY_VAULT_KEY no configurada'), { code: 'VAULT_NOT_CONFIGURED' });
    const [v, iv, tag, datos] = String(texto).split('.');
    if (v !== 'v1' || !iv || !tag || !datos) throw new Error('Formato cifrado desconocido');
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(datos, 'base64url')), d.final()]).toString('utf8'));
}

module.exports = { cifrar, descifrar, disponible };
