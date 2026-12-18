#!/usr/bin/env python3
"""
Sustituye una clave (de IA o de Stripe) por la nueva en TODOS los .env locales donde aparece, sin que el valor pase por ninguna conversación ni por argumentos
de la línea de comandos (se pide por teclado, oculto), y comprueba contra el proveedor que la nueva funciona.

    python3 scripts/dev/rotar-clave.py OPENAI_API_KEY         # también DEEPSEEK_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET...

Antes de pegar la nueva: créala en el panel del proveedor y REVOCA la antigua allí (es lo que de verdad la invalida).
Se copian los ficheros originales a ~/secretos-bezhas/rotacion-AAAA-MM-DD/ (carpeta 700, ficheros 600).
Variables de prueba: ROTAR_RAIZ (otra raíz), ROTAR_NUEVA (valor sin pedirlo), ROTAR_SIN_PROBAR=1 (no llama al proveedor).
"""
import datetime, getpass, glob, os, re, shutil, sys, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _sondas  # Telegram, Etherscan/Polygonscan, HubSpot, Pinata (sondas de sólo lectura compartidas con estado-claves.py)

PROVEEDORES = {
    'OPENAI': lambda v: urllib.request.Request('https://api.openai.com/v1/models', headers={'Authorization': 'Bearer ' + v}),
    'DEEPSEEK': lambda v: urllib.request.Request('https://api.deepseek.com/models', headers={'Authorization': 'Bearer ' + v}),
    'GEMINI': lambda v: urllib.request.Request('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers={'x-goog-api-key': v}),
    # Stripe: GET /v1/account con la propia clave (sk_/rk_). Los secretos de webhook (whsec_) y las publicables (pk_) no se pueden probar.
    'STRIPE_SECRET': lambda v: urllib.request.Request('https://api.stripe.com/v1/account', headers={'Authorization': 'Bearer ' + v}),
    'STRIPE_RESTRICTED': lambda v: urllib.request.Request('https://api.stripe.com/v1/account', headers={'Authorization': 'Bearer ' + v}),
    'ANTHROPIC': lambda v: urllib.request.Request('https://api.anthropic.com/v1/models?limit=1', headers={'x-api-key': v, 'anthropic-version': '2023-06-01'}),
}


# Forma esperada de cada variable: evita pegar, por ejemplo, un secreto de webhook donde va la clave secreta.
FORMATOS = [
    (r'STRIPE_SECRET_KEY', r'(sk|rk)_(live|test)_[A-Za-z0-9]{20,}', 'una clave secreta de Stripe (sk_live_… / rk_live_… / sk_test_…)'),
    (r'STRIPE_WEBHOOK_SECRET|STRIPE_.*WEBHOOK.*', r'whsec_[A-Za-z0-9]{16,}', 'un secreto de webhook de Stripe (whsec_…)'),
    (r'STRIPE_PUBLISHABLE_KEY', r'pk_(live|test)_[A-Za-z0-9]{20,}', 'una clave publicable de Stripe (pk_live_… / pk_test_…)'),
]


def formato_valido(nombre, valor):
    for patron, forma, descripcion in FORMATOS:
        if re.fullmatch(patron, nombre):
            return (None if re.fullmatch(forma, valor) else descripcion)
    return None


def probar(nombre, valor):
    if nombre == 'STRIPE_SECRET_KEY':
        return _probar('STRIPE_SECRET', valor)
    if nombre.startswith('STRIPE_'):
        return None, 'Stripe no permite probar este tipo de valor desde aquí'
    return _probar(nombre, valor)


def _probar(nombre, valor):
    sonda = _sondas.sondear(nombre, valor)
    if sonda:
        return sonda
    clave = next((p for p in PROVEEDORES if nombre.startswith(p)), None)
    if not clave:
        return None, 'proveedor no reconocido: no se puede comprobar'
    try:
        with urllib.request.urlopen(PROVEEDORES[clave](valor), timeout=20) as r:
            return True, f'activa (HTTP {r.status})'
    except urllib.error.HTTPError as e:
        return False, f'rechazada por el proveedor (HTTP {e.code})'
    except Exception as e:  # red caída, etc.
        return None, f'no se pudo comprobar ({type(e).__name__})'


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r'[A-Z][A-Z0-9_]*', sys.argv[1]):
        sys.exit('Uso: rotar-clave-ia.py NOMBRE_DE_LA_VARIABLE (p. ej. OPENAI_API_KEY)')
    nombre = sys.argv[1]
    raiz = os.environ.get('ROTAR_RAIZ') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    os.chdir(raiz)
    ficheros = [p for p in glob.glob('**/.env*', recursive=True, include_hidden=True)
                if 'node_modules' not in p and '.claude/worktrees' not in p and 'secretos-bezhas' not in p
                and not p.endswith(('.example', '.md')) and os.path.isfile(p)]
    # Se trabaja LÍNEA A LÍNEA y sólo con espacios y tabuladores ([ \t]): un `\s*` cruzaría el salto de línea y, con el valor vacío
    # (`CLAVE=`), se tragaría la línea siguiente.
    patron = re.compile(r'^([ \t]*(?:export[ \t]+)?' + re.escape(nombre) + r'[ \t]*=[ \t]*)(["\']?)([^"\'\s#]*)(["\']?)(.*)$')

    def contiene(f):
        return any(patron.match(l) for l in open(f, errors='ignore', newline='').read().split('\n'))
    afectados = [f for f in ficheros if contiene(f)]
    if not afectados:
        sys.exit(f'{nombre} no aparece en ningún .env local.')
    print(f'{nombre} está en {len(afectados)} fichero(s):')
    for f in afectados:
        print('  -', f)

    nueva = os.environ.get('ROTAR_NUEVA') or getpass.getpass('Pega la clave NUEVA (no se muestra): ').strip()
    if len(nueva) < 12 or re.search(r'\s', nueva):
        sys.exit('La clave nueva no parece válida (muy corta o con espacios). No se ha cambiado nada.')
    esperado = formato_valido(nombre, nueva)
    if esperado:
        sys.exit(f'{nombre} debe ser {esperado}; lo pegado no tiene esa forma. No se ha cambiado nada.')
    if not os.environ.get('ROTAR_SIN_PROBAR'):
        ok, detalle = probar(nombre, nueva)
        print('Comprobación con el proveedor:', detalle)
        if ok is False:
            sys.exit('El proveedor rechaza la clave nueva: no se ha cambiado nada.')

    destino = os.path.expanduser(f'~/secretos-bezhas/rotacion-{datetime.date.today().isoformat()}')
    os.makedirs(destino, mode=0o700, exist_ok=True)
    os.chmod(os.path.dirname(destino), 0o700)   # makedirs sólo aplica el modo a la carpeta final: el padre ~/secretos-bezhas también tiene que ser privado
    os.chmod(destino, 0o700)
    for f in afectados:
        copia = os.path.join(destino, f.replace('/', '__') + f'.antes-{nombre}')
        shutil.copy2(f, copia)
        os.chmod(copia, 0o600)
        # newline='' conserva los finales de línea del fichero (CRLF o LF); el \r final queda dentro de group(5).
        lineas = open(f, errors='ignore', newline='').read().split('\n')
        lineas = [patron.sub(lambda m: m.group(1) + m.group(2) + nueva + m.group(4) + m.group(5), l) if patron.match(l) else l for l in lineas]
        open(f, 'w', newline='').write('\n'.join(lineas))
    print(f'Hecho: {nombre} sustituida en {len(afectados)} fichero(s). Originales en {destino}.')
    print('Recuerda: la clave ANTIGUA sólo queda invalidada cuando la revocas en el panel del proveedor.')


main()
