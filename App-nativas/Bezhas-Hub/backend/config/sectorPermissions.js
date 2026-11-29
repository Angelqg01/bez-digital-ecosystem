'use strict';

/**
 * Permisos (scopes) que una clave de la consola de desarrollador puede pedir, por sector.
 *
 * El controlador guardaba `permissions` tal como llegaba en el cuerpo: cualquier desarrollador podía darse a su clave scopes de
 * cualquier sector (`payments:swap`, `gov:vote:cast`…). Ahora sólo se admiten los de su sector. Es la misma lista que muestra el
 * formulario de la consola; el test del propio fichero la compara con el frontend.
 */
const SECTOR_PERMISSIONS = {
    ecommerce: ['marketplace:read', 'marketplace:write', 'payments:read', 'payments:escrow:create', 'payments:swap', 'logistics:read', 'logistics:write'],
    logistics: ['logistics:read', 'logistics:write', 'logistics:fleet', 'supply:provenance:track', 'supply:compliance:verify', 'supply:warehouse:manage'],
    services: ['payments:read', 'payments:escrow:create', 'ai:moderate', 'identity:read', 'identity:verify'],
    realestate: ['realestate:tokenize', 'realestate:fractionate', 'realestate:manage', 'realestate:rent:collect', 'payments:read', 'payments:escrow:create', 'legal:contract:deploy'],
    finance: ['payments:read', 'payments:escrow:create', 'payments:swap', 'ai:analyze', 'identity:read', 'identity:verify'],
    healthcare: ['healthcare:prescriptions:verify', 'healthcare:supply:track', 'healthcare:records:read', 'healthcare:records:write', 'healthcare:compliance:audit', 'identity:verify'],
    automotive: ['automotive:vehicle:tokenize', 'automotive:parts:sync', 'automotive:maintenance:log', 'automotive:history:read', 'automotive:ownership:transfer', 'logistics:read'],
    manufacturing: ['manufacturing:iot:read', 'manufacturing:quality:certify', 'manufacturing:supply:track', 'manufacturing:twin:create', 'manufacturing:compliance:verify', 'supply:provenance:track'],
    energy: ['energy:credits:trade', 'energy:consumption:track', 'energy:grid:balance', 'energy:renewable:certify', 'energy:meters:read', 'carbon:credits:trade'],
    agriculture: ['agriculture:harvest:certify', 'agriculture:supply:track', 'agriculture:land:tokenize', 'agriculture:organic:verify', 'agriculture:iot:sensors', 'supply:provenance:track'],
    education: ['education:credentials:issue', 'education:credentials:verify', 'education:courses:manage', 'education:enrollment:track', 'education:certificates:mint', 'identity:verify'],
    insurance: ['insurance:policy:create', 'insurance:claim:process', 'insurance:claim:verify', 'insurance:oracle:trigger', 'insurance:premium:calculate', 'identity:verify', 'ai:analyze'],
    entertainment: ['entertainment:nft:mint', 'entertainment:royalties:distribute', 'entertainment:rights:manage', 'entertainment:tickets:issue', 'entertainment:streaming:track', 'payments:read'],
    legal: ['legal:contract:deploy', 'legal:notarize', 'legal:dispute:arbitrate', 'legal:documents:verify', 'legal:signatures:collect', 'identity:verify'],
    supply_chain: ['supply:provenance:track', 'supply:compliance:verify', 'supply:carbon:offset', 'supply:customs:clear', 'supply:warehouse:manage', 'logistics:read', 'logistics:write'],
    government: ['gov:identity:issue', 'gov:identity:verify', 'gov:vote:cast', 'gov:records:certify', 'gov:licenses:issue', 'identity:verify'],
    carbon: ['carbon:credits:issue', 'carbon:credits:trade', 'carbon:offset:verify', 'carbon:projects:certify', 'carbon:compliance:report', 'energy:renewable:certify'],
    other: []
};

const sectorValido = (sector) => Object.prototype.hasOwnProperty.call(SECTOR_PERMISSIONS, sector);

/** Devuelve los permisos pedidos que NO pertenecen al sector (vacío = todo correcto). */
function permisosNoPermitidos(sector, pedidos) {
    const permitidos = new Set(SECTOR_PERMISSIONS[sector] || []);
    return (Array.isArray(pedidos) ? pedidos : []).filter((p) => typeof p !== 'string' || !permitidos.has(p));
}

module.exports = { SECTOR_PERMISSIONS, sectorValido, permisosNoPermitidos };
