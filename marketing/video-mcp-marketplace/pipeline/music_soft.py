#!/usr/bin/env python3
"""Música ORIGINAL suave y envolvente (ambient), sintetizada con numpy/scipy, sin muestras ni licencias.
66 bpm · Do7M – La m7 – Fa7M – Sol6: colchón de pads con ataque lento, arpegio de campanas muy suave,
bajo sub largo y reverberación amplia. Sin percusión. La voz la baja con el sidechain de render.sh.

Uso: music_soft.py <tl.json> <salida.wav>"""
import json, sys, wave
import numpy as np
from scipy.signal import oaconvolve, butter, sosfilt

SR = 48000; BPM = 66; BEAT = 60 / BPM; BAR = 4 * BEAT
T = float(json.load(open(sys.argv[1]))['total']) + 2.0
N = int(T * SR)
L = np.zeros(N, np.float32); R = np.zeros(N, np.float32)
rng = np.random.default_rng(5)
midi = lambda m: 440.0 * 2 ** ((m - 69) / 12)


def put(x, t, pan=0.0, g=1.0):
    i = int(t * SR)
    if i >= N: return
    j = min(N, i + len(x)); y = x[:j - i] * g
    L[i:j] += y * (1 - max(pan, 0)); R[i:j] += y * (1 + min(pan, 0))


def pad(f, dur, att=1.8, rel=2.4):
    n = int((dur + rel) * SR); t = np.arange(n) / SR
    x = np.zeros(n)
    for det in (-0.0016, 0.0, 0.0016):                       # tres voces ligeramente desafinadas
        ff = f * (1 + det)
        x += np.sin(2 * np.pi * ff * t + rng.uniform(0, 6.28)) + .28 * np.sin(2 * np.pi * 2 * ff * t) + .1 * np.sin(2 * np.pi * 3 * ff * t)
    env = np.minimum(1, t / att) * np.where(t < dur, 1, np.exp(-(t - dur) / (rel / 4)))
    return (x * env / 3).astype(np.float32)


def bell(f, dur=2.2):
    n = int(dur * SR); t = np.arange(n) / SR
    x = np.sin(2 * np.pi * f * t) + .35 * np.sin(2 * np.pi * 2.01 * f * t) * np.exp(-t / .5) + .12 * np.sin(2 * np.pi * 4.2 * f * t) * np.exp(-t / .15)
    return (x * np.minimum(1, t / .012) * np.exp(-t / .9)).astype(np.float32)


CH = [(60, 64, 67, 71), (57, 60, 64, 67), (53, 57, 60, 64), (55, 59, 62, 64)]   # Cmaj7 · Am7 · Fmaj7 · G6
ROOT = [36, 33, 29, 31]
bars = int(T / BAR) + 1
for b in range(0, bars, 2):                                  # un acorde cada dos compases
    t0 = b * BAR; c = (b // 2) % 4
    if t0 > T: break
    for k, m in enumerate(CH[c]):
        put(pad(midi(m), 2 * BAR), t0, pan=(k - 1.5) * .35, g=.11)
    put(pad(midi(ROOT[c]), 2 * BAR, 2.2, 2.5), t0, g=.2)    # sub largo
    if b >= 2:                                               # arpegio de campanas a corcheas, suave
        seq = [CH[c][0] + 12, CH[c][2] + 12, CH[c][1] + 24, CH[c][3] + 12, CH[c][2] + 12, CH[c][1] + 12, CH[c][3] + 24, CH[c][2] + 12]
        for q in range(16):
            if rng.random() < .22: continue
            put(bell(midi(seq[q % 8])), t0 + q * BEAT / 2, pan=(-.55 if q % 2 else .55), g=.075 * (.7 + .3 * ((q % 4) == 0)))
# reverb amplia (IR sintética de ~3,2 s, estéreo) y filtro paso bajo para quitar aspereza
ir_n = int(3.2 * SR); t = np.arange(ir_n) / SR
irs = [rng.standard_normal(ir_n) * np.exp(-t / .9) for _ in range(2)]
irs = [i * np.minimum(1, t / .03) for i in irs]
irs = [i / np.sqrt((i ** 2).sum()) for i in irs]
sos = butter(2, 6500 / (SR / 2), 'low', output='sos')
wet = [oaconvolve(x.astype(np.float64), ir, mode='full')[:N] for x, ir in zip((L, R), irs)]
dry = [L.astype(np.float64), R.astype(np.float64)]
out = np.stack([sosfilt(sos, .62 * d + .55 * w) for d, w in zip(dry, wet)], 1)
fi = int(3 * SR); fo = int(4 * SR); fade = np.ones(N); fade[:fi] = np.linspace(0, 1, fi); fade[-fo:] = np.linspace(1, 0, fo)
out *= fade[:, None]
out = out / max(1e-6, np.abs(out).max()) * .7
with wave.open(sys.argv[2], 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((out * 32767).astype('<i2').tobytes())
print(f'música suave {T:.0f} s · {bars} compases')
