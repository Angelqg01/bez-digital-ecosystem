#!/usr/bin/env python3
"""
Estado de las claves de los .env locales, de SÓLO LECTURA y sin mostrar jamás un valor: por variable, en cuántos ficheros está, cuántos valores
distintos tiene y, si hay sonda, si el proveedor la acepta. Sirve para decidir qué hay que revocar primero (una clave ACTIVA se revoca y se
reemplaza; una ya muerta sólo se borra).

    python3 scripts/dev/estado-claves.py                     # tokens de bots, OAuth y servicios (grupo 4 del runbook)
    python3 scripts/dev/estado-claves.py --variables A,B     # otras variables concretas
    python3 scripts/dev/estado-claves.py --sin-red           # no llama a ningún proveedor

Variables de prueba: ESTADO_RAIZ (otra raíz).
"""
import argparse
import glob
import hashlib
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _sondas  # noqa: E402

GRUPO_4 = [
    r'TELEGRAM_BOT_TOKEN', r'TELEGRAM_TOKEN_[A-Z0-9_]+', r'GOOGLE_CLIENT_SECRET', r'GITHUB_CLIENT_SECRET', r'LINKEDIN_CLIENT_SECRET', r'LINKEDIN_ACCESS_TOKEN',
    r'FACEBOOK_APP_SECRET', r'X_CLIENT_SECRET', r'HUBSPOT_ACCESS_TOKEN', r'MOONPAY_SECRET_KEY', r'PINATA_[A-Z_]+', r'SMTP_PASS',
    r'ETHERSCAN_API_KEY', r'POLYGONSCAN_API_KEY',
]
PLANTILLA = re.compile(r'(your[_-]|change[_-]?me|xxxx|<[^>]+>|example|placeholder|replace[_-]|todo|^$|^0x0+$|^\*+$)', re.I)


def ficheros_env(raiz):
    return [p for p in glob.glob('**/.env*', root_dir=raiz, recursive=True, include_hidden=True)
            if 'node_modules' not in p and '.claude/worktrees' not in p and 'secretos-bezhas' not in p
            and not p.endswith(('.example', '.md', '.sample', '.template')) and os.path.isfile(os.path.join(raiz, p))]


def leer_variables(raiz, patrones):
    """{nombre: {valor: [ficheros]}}; los valores sólo viven en memoria."""
    regex = re.compile(r'^[ \t]*(?:export[ \t]+)?(' + '|'.join(f'(?:{p})' for p in patrones) + r')[ \t]*=[ \t]*(["\']?)([^"\'\s#]*)\2')
    hallado = {}
    for rel in ficheros_env(raiz):
        for linea in open(os.path.join(raiz, rel), errors='ignore').read().splitlines():
            m = regex.match(linea)
            if m:
                hallado.setdefault(m.group(1), {}).setdefault(m.group(3), []).append(rel)
    return hallado


def huella(valor):
    """Identifica un valor sin revelarlo: 4 hex del SHA-256 (sirve para ver si dos ficheros tienen el mismo)."""
    return hashlib.sha256(valor.encode()).hexdigest()[:4]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--variables', help='nombres separados por comas (por defecto, el grupo 4 del runbook)')
    ap.add_argument('--sin-red', action='store_true', help='no llama a ningún proveedor')
    args = ap.parse_args()

    raiz = os.environ.get('ESTADO_RAIZ') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    patrones = [re.escape(v.strip()) for v in args.variables.split(',') if v.strip()] if args.variables else GRUPO_4
    hallado = leer_variables(raiz, patrones)
    if not hallado:
        print('Ninguna de esas variables aparece en los .env locales.')
        return

    cuentas = {'activa': 0, 'rechazada': 0, 'sin_sonda': 0, 'plantilla': 0}
    print(f'{"VARIABLE":<28} {"FICHEROS":>8} {"VALORES":>7}  ESTADO')
    for nombre in sorted(hallado):
        por_valor = hallado[nombre]
        vivos = {v: f for v, f in por_valor.items() if not PLANTILLA.search(v)}
        ficheros = {f for fs in por_valor.values() for f in fs}
        if not vivos:
            cuentas['plantilla'] += 1
            print(f'{nombre:<28} {len(ficheros):>8} {len(por_valor):>7}  vacía o de plantilla: nada que revocar')
            continue
        partes = []
        for valor, fs in sorted(vivos.items(), key=lambda kv: huella(kv[0])):
            if args.sin_red or not _sondas.tiene_sonda(nombre):
                cuentas['sin_sonda'] += 1
                partes.append(f'#{huella(valor)} en {len(fs)} fichero(s): sin sonda (comprobar en el panel del proveedor)')
                continue
            ok, texto = _sondas.sondear(nombre, valor)
            cuentas['activa' if ok is True else 'rechazada' if ok is False else 'sin_sonda'] += 1
            etiqueta = 'ACTIVA: revocar y reemplazar' if ok is True else 'muerta: quitar de los .env' if ok is False else 'no concluyente'
            partes.append(f'#{huella(valor)} en {len(fs)} fichero(s): {etiqueta} [{texto}]')
        print(f'{nombre:<28} {len(ficheros):>8} {len(por_valor):>7}  {partes[0]}')
        for extra in partes[1:]:
            print(f'{"":<28} {"":>8} {"":>7}  {extra}')

    print(f'\nResumen: {cuentas["activa"]} activas, {cuentas["rechazada"]} muertas, {cuentas["sin_sonda"]} sin comprobar, {cuentas["plantilla"]} vacías/plantilla.')
    print('Los valores no se muestran: «#abcd» es una huella para ver si dos ficheros comparten el mismo valor.')
    print('Para cada ACTIVA: crear la nueva en el panel, revocar la antigua allí y python3 scripts/dev/rotar-clave.py NOMBRE.')


main()
