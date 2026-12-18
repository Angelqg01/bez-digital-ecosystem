#!/usr/bin/env python3
"""Genera los dosieres PDF (ES y EN) a partir de marketing/landing-clientes.

Uso, desde cualquier carpeta:  python3 marketing/dossier-inversores/generar.py
Necesita pdfunite (poppler) y el Chromium headless de Playwright.
"""
import pathlib
import re
import shutil
import subprocess
import tempfile

RAIZ = pathlib.Path(__file__).resolve().parents[1]
SRC = RAIZ / 'landing-clientes'
DESTINOS = [RAIZ / 'dossier-inversores', SRC]

CSS = """<style>@page{size:A4;margin:0}
*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;animation:none!important;transition:none!important}
nav,#test,#cform,.cform,#bankBtn,#year,.layers{display:none!important}
.tbl{overflow:visible!important;margin-left:0;margin-right:0}table{min-width:0!important;table-layout:fixed;font-size:11px}th,td{padding:8px!important;overflow-wrap:anywhere}td.p,td .num{white-space:normal!important;font-size:10px}
.res{position:static!important}
.card,.tier,li,.faq details,h2,h3{break-inside:avoid}h2,h3{break-after:avoid}
section{padding-top:34px!important;padding-bottom:34px!important}
.reveal{opacity:1!important;transform:none!important}</style>"""

# Despliega las siete capas, que en la web se ven de una en una.
CAPAS = """<script>(()=>{const g=document.querySelector('.layers');if(!g)return;const out=document.createElement('div');
document.querySelectorAll('#lbtn button').forEach(b=>{b.click();const c=document.getElementById('ldet').cloneNode(true);c.removeAttribute('id');c.style.cssText='display:block;margin-top:12px;min-height:0';out.appendChild(c)});g.after(out)})()</script>"""


def portada(sub, aviso):
    return ('<section style="height:1050px;display:flex;flex-direction:column;justify-content:center;break-after:page">'
            '<div style="padding:0 70px"><img src="logo-bezhas.png" alt="BeZhas" style="width:72px"><h1>BeZhas Q-Trust</h1>'
            f'<p class="lede">{sub}</p><p class="mute" style="margin-top:48px">{aviso}</p></div></section>')


IDIOMAS = {
    'ES': ('', portada(
        'Dossier informativo: la plataforma, el crowdfunding de la organización y el aviso legal. Diciembre de 2026.',
        'Documento informativo. No es una oferta de inversión ni de valores, ni una invitación a comprar tokens. '
        'Lo que figura como en desarrollo todavía no está disponible. Contacto: yoelceo@bezhas.com')),
    'EN': ('-en', portada(
        'Information pack: the platform, the crowdfunding for the organisation and the legal notice. December 2026.',
        'For information only. This is not an offer of investment or securities, nor an invitation to buy tokens. '
        'Items marked as in development are not yet available. Contact: yoelceo@bezhas.com')),
}


def preparar(nombre, sufijo, cubierta):
    s = (SRC / f'{nombre}{sufijo}.html').read_text(encoding='utf-8')
    s = s.replace('<details>', '<details open>').replace('</head>', CSS + '</head>', 1)
    # Los enlaces relativos apuntarían a ficheros de este equipo.
    s = re.sub(r'href="(?!https?:|mailto:|#)[^"]*"', '', s)
    if nombre == 'index':
        s = re.sub(r'(<body[^>]*>)', lambda m: m.group(1) + cubierta, s, count=1)
        s = s.replace('</body>', CAPAS + '</body>')
    else:
        # La ficha del titular sigue con huecos [completar]: no entra en el PDF.
        s, n = re.subn(r'<h2 id="titular">.*?(?=<h2)', '', s, flags=re.S)
        assert n == 1, 'no se encontró la sección del titular'
        s = re.sub(r'<nav .*?</nav>', '', s, flags=re.S)
        s = re.sub(r'<a [^>]*>(←[^<]*|English version|Versión en español)</a>( · )?', '', s)
    # Textos que solo tienen sentido en la web interactiva.
    s = re.sub(r'\s*(Toca una capa|Tap a layer|Select a layer|Click a layer)[^<.]*\.', '', s)
    s = s.replace('<input type="range"', '<input hidden type="range"')
    s = re.sub(r'(Mueve el año|Move the year|Drag the year)[^<]*', '', s)
    for viejo in ('el titular indicado arriba', 'the site owner identified above', 'the owner indicated above',
                  'the site owner named above', 'the site owner above'):
        s = s.replace(viejo, 'BeZhas')
    return s


def main():
    base = pathlib.Path.home() / '.cache/ms-playwright'
    navegadores = sorted(p for n in ('chrome-headless-shell', 'headless_shell') for p in base.glob(f'chromium_headless_shell-*/*/{n}'))
    assert navegadores, 'falta Chromium: pnpm exec playwright install chromium'
    with tempfile.TemporaryDirectory() as tmp:
        w = pathlib.Path(tmp)
        shutil.copy(SRC / 'logo-bezhas.png', w)
        for idioma, (sufijo, cubierta) in IDIOMAS.items():
            partes = []
            for nombre in ('index', 'legal'):
                html = w / f'{nombre}{sufijo}.html'
                html.write_text(preparar(nombre, sufijo, cubierta), encoding='utf-8')
                pdf = html.with_suffix('.pdf')
                subprocess.run([str(navegadores[-1]), '--headless', '--no-pdf-header-footer', '--virtual-time-budget=6000',
                                f'--print-to-pdf={pdf}', html.as_uri()], check=True, timeout=90, capture_output=True)
                partes.append(str(pdf))
            final = w / f'BeZhas-Q-Trust-dossier-{idioma}.pdf'
            subprocess.run(['pdfunite', *partes, str(final)], check=True)
            for destino in DESTINOS:
                shutil.copy(final, destino / final.name)
            print(final.name)


if __name__ == '__main__':
    main()
