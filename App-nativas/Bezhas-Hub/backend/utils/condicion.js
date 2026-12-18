'use strict';

/**
 * Condición de un paso de automatización. Antes se ejecutaba como JavaScript (`new Function`): ejecución de código remota.
 * Ahora sólo se admite `input.campo` / `previous.campo`, sola o comparada con un literal.
 *   previous.total > 100 · input.estado === 'ok' · previous.success
 */
const FORMA = /^\s*(input|previous)((?:\.[A-Za-z_]\w{0,60}){1,8})\s*(?:(===|!==|==|!=|>=|<=|>|<)\s*(true|false|null|-?\d+(?:\.\d+)?|'[^'\\]{0,200}'|"[^"\\]{0,200}"))?\s*$/;

const OPERADORES = {
    '===': (a, b) => a === b, '==': (a, b) => a === b, '!==': (a, b) => a !== b, '!=': (a, b) => a !== b,
    '>': (a, b) => a > b, '<': (a, b) => a < b, '>=': (a, b) => a >= b, '<=': (a, b) => a <= b,
};

const literal = (t) => (/^['"]/.test(t) ? t.slice(1, -1) : JSON.parse(t));

function evaluarCondicion(texto, input, previous) {
    const m = typeof texto === 'string' && texto.length <= 500 && FORMA.exec(texto);
    if (!m) throw new Error('Condición no admitida: usa input.campo o previous.campo, sola o comparada con un valor');
    const [, raiz, ruta, operador, derecha] = m;
    let valor = raiz === 'input' ? input : previous;
    for (const clave of ruta.slice(1).split('.')) {
        valor = valor !== null && typeof valor === 'object' && Object.hasOwn(valor, clave) ? valor[clave] : undefined;
    }
    return operador ? OPERADORES[operador](valor, literal(derecha)) : Boolean(valor);
}

module.exports = { evaluarCondicion };
