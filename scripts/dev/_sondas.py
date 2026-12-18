"""
Sondas de SÓLO LECTURA: comprueban contra el propio proveedor si una clave sigue activa. Las usan rotar-clave.py y estado-claves.py.

Cada sonda llama a un endpoint de lectura con la propia clave (nunca modifica nada) y devuelve (True | False | None, texto):
  True   el proveedor la acepta        False  la rechaza (401/403/404 o «clave inválida»)        None  no concluyente (red, límite, sin sonda)
El texto NUNCA contiene la clave: los mensajes de error de urllib pueden incluir la URL (y en Telegram la clave va en la URL), así que sólo se
informa del tipo de error.

Variable de prueba: SONDAS_SIMULAR=activa|rechazada (no sale a la red; sólo para los tests).
"""
import json
import os
import re
import urllib.error
import urllib.request


def _obtener(url, cabeceras=None):
    peticion = urllib.request.Request(url, headers=cabeceras or {})
    with urllib.request.urlopen(peticion, timeout=20) as r:
        return r.status, r.read(65536).decode('utf-8', 'replace')


def _por_estado(url, cabeceras=None):
    try:
        estado, _ = _obtener(url, cabeceras)
        return True, f'activa (HTTP {estado})'
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404):
            return False, f'rechazada por el proveedor (HTTP {e.code})'
        return None, f'no concluyente (HTTP {e.code})'
    except Exception as e:  # red caída, DNS…: sin el mensaje, que podría llevar la URL
        return None, f'no se pudo comprobar ({type(e).__name__})'


def _telegram(v):
    # La clave va en la ruta de la URL: getMe sólo lee quién es el bot.
    return _por_estado(f'https://api.telegram.org/bot{v}/getMe')


def _scan(v, cadena):
    # Etherscan API v2 sirve Etherscan, Polygonscan, etc. con una sola clave; «ethsupply» es una lectura pública.
    try:
        _, cuerpo = _obtener(f'https://api.etherscan.io/v2/api?chainid={cadena}&module=stats&action=ethsupply&apikey={v}')
        datos = json.loads(cuerpo)
    except urllib.error.HTTPError as e:
        return None, f'no concluyente (HTTP {e.code})'
    except Exception as e:
        return None, f'no se pudo comprobar ({type(e).__name__})'
    resultado = str(datos.get('result', ''))
    if datos.get('status') == '1':
        return True, 'activa'
    if re.search(r'invalid api key|missing/invalid', resultado, re.I):
        return False, 'rechazada por el proveedor (clave inválida)'
    return None, 'no concluyente (límite de uso u otra respuesta)'


def _hubspot(v):
    return _por_estado('https://api.hubapi.com/account-info/v3/details', {'Authorization': 'Bearer ' + v})


def _pinata(v):
    if v.count('.') != 2:
        return None, 'no es un JWT de Pinata: sin sonda'
    return _por_estado('https://api.pinata.cloud/data/testAuthentication', {'Authorization': 'Bearer ' + v})


# (patrón del nombre de la variable, sonda)
SONDAS = [
    (r'TELEGRAM_(BOT_)?TOKEN.*|TELEGRAM_TOKEN_.*', _telegram),
    (r'ETHERSCAN_API_KEY.*', lambda v: _scan(v, 1)),
    (r'POLYGONSCAN_API_KEY.*', lambda v: _scan(v, 137)),
    (r'HUBSPOT_ACCESS_TOKEN.*', _hubspot),
    (r'PINATA_JWT.*', _pinata),
]


def tiene_sonda(nombre):
    return any(re.fullmatch(patron, nombre) for patron, _ in SONDAS)


def sondear(nombre, valor):
    """(estado, texto) o None si no hay sonda para esa variable."""
    for patron, funcion in SONDAS:
        if re.fullmatch(patron, nombre):
            simulada = os.environ.get('SONDAS_SIMULAR')
            if simulada == 'activa':
                return True, 'activa (simulada)'
            if simulada == 'rechazada':
                return False, 'rechazada (simulada)'
            return funcion(valor)
    return None
