#!/usr/bin/env python3
"""Música ORIGINAL y enérgica (sin muestras ni licencias), sintetizada con numpy.
124 bpm, La menor (Am-F-C-G): bombo a negras, contratiempos, palmas en 2 y 4, bajo a corcheas y arpegio a semicorcheas.
Entra por capas (pad → bombo → arpegio) y se apaga al final. La voz la baja con sidechain render.sh.

Uso: music.py <tl.json> <salida.wav>"""
import json, sys, wave
import numpy as np

SR = 48000; BPM = 124; BEAT = 60 / BPM
T = float(json.load(open(sys.argv[1]))['total']) + 1.0
N = int(T * SR)
L = np.zeros(N, np.float32); R = np.zeros(N, np.float32)
rng = np.random.default_rng(11)
midi = lambda m: 440.0 * 2 ** ((m - 69) / 12)


def put(x, t, pan=0.0, g=1.0):
    i = int(t * SR)
    if i >= N: return
    j = min(N, i + len(x)); y = x[:j - i] * g
    L[i:j] += y * (1 - max(pan, 0)); R[i:j] += y * (1 + min(pan, 0))


def tone(f, dur, decay, harm=(1, .5, .25)):
    n = int(dur * SR); t = np.arange(n) / SR
    x = sum(a * np.sin(2 * np.pi * f * (k + 1) * t) for k, a in enumerate(harm))
    return (x * np.exp(-t / decay)).astype(np.float32)


def kick():
    n = int(.32 * SR); t = np.arange(n) / SR
    ph = 2 * np.pi * np.cumsum(45 + 95 * np.exp(-t / .035)) / SR
    return (np.sin(ph) * np.exp(-t / .13) * 1.15).astype(np.float32)


def hat(open_=False):
    n = int((.16 if open_ else .05) * SR); t = np.arange(n) / SR
    x = np.diff(rng.standard_normal(n + 1)).astype(np.float32)
    return x * np.exp(-t / (.07 if open_ else .014)) * .35


def clap():
    n = int(.22 * SR); t = np.arange(n) / SR
    x = np.diff(rng.standard_normal(n + 1)).astype(np.float32)
    e = np.exp(-t / .07) * (1 + .8 * (np.sin(2 * np.pi * 90 * t) > 0))
    return (x * e * .45).astype(np.float32)


def riser(dur):
    n = int(dur * SR); t = np.arange(n) / SR
    x = np.diff(rng.standard_normal(n + 1)).astype(np.float32)
    return x * (t / dur) ** 2 * .35


K, HC, HO, CL = kick(), hat(), hat(True), clap()
CH = [(57, 60, 64), (53, 57, 60), (48, 52, 55), (55, 59, 62)]
ROOT = [45, 41, 36, 43]
bars = int(T / (4 * BEAT)) + 1
end_t = T - 3.5
for b in range(bars):
    t0 = b * 4 * BEAT; c = b % 4
    if t0 > end_t: break
    # pad: siempre, con respiración lenta
    for m in CH[c]:
        x = tone(midi(m), 4 * BEAT + .3, 9, (1, .3, .12)) * (.55 + .45 * np.sin(np.linspace(0, np.pi, int((4 * BEAT + .3) * SR))))
        put(x, t0, pan=(m % 3 - 1) * .4, g=.07)
    if b == 0: put(riser(4 * BEAT), t0, g=.5)
    if b >= 1:  # bombo, contratiempos, palmas
        for q in range(4):
            put(K, t0 + q * BEAT, g=.78)
            put(HO, t0 + q * BEAT + BEAT / 2, g=.55, pan=.3)
            for s in (.25, .75): put(HC, t0 + q * BEAT + s * BEAT, g=.5, pan=-.3)
        for q in (1, 3): put(CL, t0 + q * BEAT, g=.8)
        for q in range(8):  # bajo a corcheas
            m = ROOT[c] + (12 if q % 4 == 3 else 0)
            put(tone(midi(m), BEAT / 2, .2, (1, .6, .3)), t0 + q * BEAT / 2, g=.34)
    if b >= 3:  # arpegio a semicorcheas
        notes = [CH[c][0] + 12, CH[c][1] + 12, CH[c][2] + 12, CH[c][1] + 24]
        for q in range(16):
            put(tone(midi(notes[q % 4]), BEAT / 4, .11, (1, .35, .15)), t0 + q * BEAT / 4, pan=(.5 if q % 2 else -.5), g=.12)
    if b % 8 == 7 and b >= 7: put(riser(4 * BEAT), t0, g=.5)   # subida antes del cambio de sección
fade = np.ones(N, np.float32); fi = int(2 * SR); fo = int(3.2 * SR)
fade[:fi] = np.linspace(0, 1, fi); fade[-fo:] = np.linspace(1, 0, fo)
out = np.stack([L * fade, R * fade], 1)
out = np.tanh(out * 1.3) / 1.3
out = (out / max(1e-6, np.abs(out).max()) * .8 * 32767).astype('<i2')
with wave.open(sys.argv[2], 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(out.tobytes())
print(f'música {T:.0f} s · {bars} compases')
