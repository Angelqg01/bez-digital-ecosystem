#!/usr/bin/env python3
"""Construye el vídeo de fondo (bg.mp4) a partir de fondos.json y la línea de tiempo (tl.json) del render.

Cada escena lleva su(s) clip(s) de marketing/brand/fondos/: se recortan a 16:9 o 9:16, se alargan en ida y vuelta
(ping-pong) si son más cortos que la escena, se oscurecen un poco para que el texto se lea y entran/salen en
fundido con el fondo oscuro. Todo se codifica con NVENC (RTX).

Uso: compose_bg.py <dir_trabajo> <ANCHOxALTO> <long|reel> <salida.mp4>"""
import json, os, subprocess, sys

W, SZ, KEY, OUT = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
VW, VH = map(int, SZ.split('x')); FPS = 25
HERE = os.path.dirname(os.path.abspath(__file__)); D = os.path.dirname(HERE)
FONDOS = os.path.normpath(os.path.join(D, '..', 'brand', 'fondos'))
cfg = json.load(open(D + '/fondos.json')); tl = json.load(open(W + '/tl.json'))
CACHE = f'{W}/bg-cache'; os.makedirs(CACHE, exist_ok=True)
NV = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-pix_fmt', 'yuv420p', '-r', str(FPS)]
# Oscurecimiento por clip: los claros (playa, ciudad de día) necesitan más para que se lea el texto
DIM = {'miami-ciudad': -0.34, 'miami-playa': -0.32, 'singapur-atardecer': -0.28, 'singapur-tarde': -0.30,
       'silicon-valley-atardecer': -0.22, 'salud-financiera': -0.26, 'red-mundial': -0.2, 'nomina-teclado': -0.26}
grade = lambda c: f"eq=brightness={DIM.get(c, -0.17)}:saturation=0.9"
GRADE = 'vignette=PI/5'


def run(cmd): subprocess.run(['ffmpeg', '-y', '-loglevel', 'error'] + cmd, check=True)
def dur(p): return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p]))


def norm(name):   # recorte a la proporción final y 25 fps (con caché)
    o = f'{CACHE}/{name}.{VW}x{VH}.mp4'
    if not os.path.exists(o):
        run(['-i', f'{FONDOS}/{name}.mp4', '-an', '-vf', f'fps={FPS},scale={VW}:{VH}:force_original_aspect_ratio=increase,crop={VW}:{VH}'] + NV + [o])
    return o


def pingpong(name):   # clip + clip al revés: bucle sin salto
    o = f'{CACHE}/{name}.{VW}x{VH}.pp.mp4'
    if not os.path.exists(o):
        run(['-i', norm(name), '-filter_complex', '[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0[v]', '-map', '[v]'] + NV + [o])
    return o


segs = []
for r in tl['tl']:
    sid, length = r['id'], r['len']
    pcs = cfg[KEY][sid]; tot = sum(p.get('w', 1) for p in pcs)
    inputs, flt, labels = [], [], []
    for k, p in enumerate(pcs):
        need = length * p.get('w', 1) / tot
        n = norm(p['c']); d = dur(n)
        if d >= need: src = n; loop = []
        else: src = pingpong(p['c']); loop = ['-stream_loop', '-1']
        inputs += loop + ['-i', src]
        flt.append(f"[{k}:v]trim=duration={need:.3f},setpts=PTS-STARTPTS,fps={FPS},{grade(p['c'])}[p{k}]"); labels.append(f'[p{k}]')
    chain = ''.join(labels) + f'concat=n={len(pcs)}:v=1:a=0[c]' if len(pcs) > 1 else f'{labels[0]}null[c]'
    flt.append(chain)
    last = '[c]'
    ov = cfg['over'].get(sid)
    if ov:   # clip con pantalla verde, recortado con croma y superpuesto con transparencia
        k = len(pcs)
        inputs += ['-ss', str(ov.get('ss', 0)), '-i', f"{FONDOS}/{ov['c']}.mp4"]
        flt.append(f"[{k}:v]trim=duration={length:.3f},setpts=PTS-STARTPTS,fps={FPS},scale={VW}:{VH}:force_original_aspect_ratio=increase,crop={VW}:{VH},"
                   f"chromakey=0x00FF00:0.22:0.08,format=yuva420p,colorchannelmixer=aa={ov.get('op', .5)}[o]")
        flt.append('[c][o]overlay=shortest=1[cc]'); last = '[cc]'
    flt.append(f'{last}{GRADE},fade=t=in:st=0:d=0.6,fade=t=out:st={length - 0.6:.3f}:d=0.6,trim=duration={length:.3f}[v]')
    o = f'{CACHE}/seg_{sid}.mp4'
    run(inputs + ['-filter_complex', ';'.join(flt), '-map', '[v]'] + NV + [o])
    segs.append(o); print('fondo', sid, f'{length:.1f}s', [p['c'] for p in pcs], flush=True)

with open(f'{W}/bg-list.txt', 'w') as f:
    for s in segs: f.write(f"file '{s}'\n")
run(['-f', 'concat', '-safe', '0', '-i', f'{W}/bg-list.txt', '-c', 'copy', OUT])
print('bg', OUT, f'{dur(OUT):.1f}s (esperado {tl["total"]:.1f}s)')
