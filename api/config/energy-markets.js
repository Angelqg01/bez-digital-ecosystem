'use strict';

/**
 * config/energy-markets.js — en qué países puede liquidarse energía entre usuarios.
 *
 * Medir, optimizar y trazar no dependen del país. Vender energía entre usuarios
 * sí: exige una figura legal (comunidad energética, gestor, comercializadora…).
 * Por eso el P2P está CERRADO en todo el mundo salvo en los países que se abran
 * a mano en ENERGY_P2P_MARKETS (ISO 3166-1 alfa-2, separados por comas), y sólo
 * tras dictamen legal de ese país. Ver docs/developer/PLAN_ENERGY_MUNDIAL.md.
 */

const COUNTRY_RE = /^[A-Z]{2}$/;

function openMarkets(env = process.env) {
    return String(env.ENERGY_P2P_MARKETS || '')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => COUNTRY_RE.test(s));
}

const isOpen = (country, env = process.env) => openMarkets(env).includes(country);

module.exports = { COUNTRY_RE, openMarkets, isOpen };
