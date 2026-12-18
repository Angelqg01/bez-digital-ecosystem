'use strict';

/**
 * services/landingSales — avisa de los pagos que llegan desde la landing comercial de Q-Trust
 * (marketing/landing-clientes): el diagnóstico Q-Readiness y las aportaciones de socio fundador.
 *
 * Esos Payment Links llevan metadata.source = 'landing-q-trust' (Stripe la copia a la sesión de
 * Checkout). No son planes, ni recargas, ni compras de BEZ: no se provisiona ni se entrega nada
 * automáticamente. Solo se avisa por correo para que alguien dé el siguiente paso a mano
 * (reunión de arranque, créditos de fundador, muro de fundadores).
 *
 *   LANDING_SALES_ALERT_EMAIL   destinatario del aviso (por defecto yoelceo@bezhas.com)
 *
 * El log no lleva datos personales: solo la sesión, el producto y el importe.
 */

const logger = require('../utils/logger');

const SOURCE = 'landing-q-trust';
const NOMBRES = {
    esencial: 'Q-Readiness Esencial',
    completo: 'Q-Readiness Completo',
    fundador: 'Socio fundador de Q-Trust',
};

function esVentaLanding(session) {
    return session?.metadata?.source === SOURCE;
}

function campo(session, key) {
    const f = (session.custom_fields || []).find((c) => c.key === key);
    return f?.text?.value || f?.dropdown?.value || f?.numeric?.value || '';
}

function importe(session) {
    const total = Number(session.amount_total || 0) / 100;
    const iva = Number(session.total_details?.amount_tax || 0) / 100;
    const cur = String(session.currency || 'eur').toUpperCase();
    // Formato español con punto de miles siempre (Intl en «es» no agrupa los importes de 4 cifras).
    const f = (n) => {
        const [ent, dec] = n.toFixed(2).split('.');
        return `${ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
    };
    return { texto: `${f(total)} ${cur}`, iva: `${f(iva)} ${cur}`, total };
}

function componerAviso(session) {
    const tier = session.metadata?.tier || 'desconocido';
    const producto = NOMBRES[tier] || `Producto de la landing (${tier})`;
    const { texto, iva } = importe(session);
    const cd = session.customer_details || {};
    const empresa = cd.business_name || cd.name || '';
    const nif = (cd.tax_ids || []).map((t) => `${t.type}: ${t.value}`).join(', ');

    const lineas = [
        `Pago recibido en la landing de Q-Trust.`,
        ``,
        `Producto: ${producto}`,
        `Importe: ${texto} (IVA incluido: ${iva})`,
        `Empresa o nombre: ${empresa || '—'}`,
        `Correo: ${cd.email || '—'}`,
        `País: ${cd.address?.country || '—'}`,
        `NIF-IVA: ${nif || '—'}`,
    ];
    if (tier === 'fundador') {
        lineas.push(`Nombre para el muro de fundadores: ${campo(session, 'murofundadores') || 'anónimo'}`);
        lineas.push('', 'Siguiente paso: escribirle en 2 días laborables y dejar los créditos de uso en su cuenta.');
    } else {
        lineas.push(`Contacto técnico: ${campo(session, 'contactotecnico') || '—'}`);
        lineas.push('', 'Siguiente paso: escribirle en 1 día laborable para fijar la reunión de arranque.');
    }
    lineas.push('', `Sesión de Stripe: ${session.id}`);

    return { subject: `Nueva venta en la landing: ${producto} · ${texto}`, text: lineas.join('\n'), producto, importe: texto };
}

/**
 * Avisa de una venta de la landing. Nunca lanza: un aviso fallido no debe romper el webhook.
 * deps permite inyectar sendMail y env en los tests.
 */
async function avisarVenta(session, deps = {}) {
    const env = deps.env || process.env;
    const sendMail = deps.sendMail || require('./mailer').sendMail;
    const aviso = componerAviso(session);
    logger.info({ sessionId: session.id, producto: aviso.producto, importe: aviso.importe }, '[landing] venta recibida');
    const to = env.LANDING_SALES_ALERT_EMAIL || 'yoelceo@bezhas.com';
    try {
        const r = await sendMail({ to, subject: aviso.subject, text: aviso.text });
        return { notified: !!r?.sent };
    } catch (err) {
        logger.warn({ sessionId: session.id, err: err.message }, '[landing] aviso de venta no enviado');
        return { notified: false };
    }
}

module.exports = { esVentaLanding, componerAviso, avisarVenta, SOURCE };
