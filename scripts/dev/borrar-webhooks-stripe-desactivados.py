#!/usr/bin/env python3
"""
Borra de Stripe los endpoints de webhook DESACTIVADOS que se acordó retirar (sus secretos siguen valiendo para falsificar peticiones a esas URLs).

    python3 scripts/dev/borrar-webhooks-stripe-desactivados.py             # sólo lista y dice qué borraría (no cambia nada)
    python3 scripts/dev/borrar-webhooks-stripe-desactivados.py --confirmar # borra

Lo ejecuta una persona, desde su terminal: usa la STRIPE_SECRET_KEY del .env de la raíz (no se imprime). Garantías:
  - sólo borra los IDs de la lista ACORDADOS y sólo si siguen en estado `disabled` en el momento de borrar;
  - nunca toca el endpoint activo (ACTIVO) ni ninguno que no esté en la lista;
  - al final imprime la lista restante para comprobar que el activo sigue ahí.
"""
import json, os, re, sys, urllib.error, urllib.request

ACORDADOS = {
    'we_1UMW9dFomr6oeXVgRoZLWUA0',  # www.bezhas.com/api/stripe/webhook
    'we_1UKBuZFomr6oeXVgtrsvAt7y',  # api.bezhas.com/api/webhooks/stripe (anterior)
    'we_1TtuVKFomr6oeXVggenIlms1',  # api.bez.digital/webhooks/stripe
    'we_1T1PhaFomr6oeXVg7fF2fovO',  # bezhas.com/home
    'we_1SqWXNFomr6oeXVgjlHOcYlD',  # bezhas.com
}
ACTIVO = 'we_1UOln1Fomr6oeXVgsYWMSs4C'  # api.bezhas.com/api/webhooks/stripe (el vigente)


def clave():
    raiz = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    for linea in open(os.path.join(raiz, '.env'), errors='ignore').read().splitlines():
        m = re.match(r'[ \t]*STRIPE_SECRET_KEY[ \t]*=[ \t]*["\']?([^"\'\s#]+)', linea)
        if m:
            return m.group(1)
    sys.exit('No hay STRIPE_SECRET_KEY en .env')


def api(metodo, ruta, k):
    req = urllib.request.Request('https://api.stripe.com' + ruta, method=metodo, headers={'Authorization': 'Bearer ' + k})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())


def mostrar(k):
    for w in api('GET', '/v1/webhook_endpoints?limit=100', k)['data']:
        print('  %-34s %-9s %s' % (w['id'], w['status'], w['url']))


def main():
    confirmar = '--confirmar' in sys.argv
    k = clave()
    lista = api('GET', '/v1/webhook_endpoints?limit=100', k)['data']
    print('Endpoints actuales:')
    mostrar(k)
    borrar = [w['id'] for w in lista if w['id'] in ACORDADOS and w['status'] == 'disabled' and w['id'] != ACTIVO]
    print(f'\nSe borrarían {len(borrar)} de los {len(ACORDADOS)} acordados:', ', '.join(borrar) or '(ninguno)')
    if not confirmar:
        print('Modo simulación: no se ha cambiado nada. Repite con --confirmar para borrar.')
        return
    for i in borrar:
        try:
            r = api('DELETE', '/v1/webhook_endpoints/' + i, k)
            print('borrado', i, '(deleted=%s)' % r.get('deleted'))
        except urllib.error.HTTPError as e:
            print('ERROR', i, e.code, e.read().decode()[:120])
    print('\nEndpoints restantes (el activo debe seguir):')
    mostrar(k)


main()
