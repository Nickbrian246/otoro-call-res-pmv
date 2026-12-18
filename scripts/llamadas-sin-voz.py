#!/usr/bin/env python3
"""
Llamadas "SIN VOZ DEL CLIENTE" con su grabación (recording_id), desde CloudWatch (/otoro-call/prod).

Uso en la EC2 (tiene el rol de AWS):
  python3 scripts/llamadas-sin-voz.py            # últimas 24 h
  python3 scripts/llamadas-sin-voz.py 72         # últimas 72 h
  python3 scripts/llamadas-sin-voz.py 24 --todas # todas las llamadas grabadas, no solo las sin voz

La grabación se baja desde el portal de Telnyx (Call Recordings) buscando el recording_id.
Este script no pide ni imprime URLs de descarga.
"""
import json
import re
import subprocess
import sys
import time

GROUP = '/otoro-call/prod'
hours = float(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1][0].isdigit() else 24
todas = '--todas' in sys.argv
start = int((time.time() - hours * 3600) * 1000)


def events(pattern):
    token = None
    while True:
        cmd = ['aws', 'logs', 'filter-log-events', '--log-group-name', GROUP,
               '--start-time', str(start), '--filter-pattern', pattern, '--output', 'json']
        if token:
            cmd += ['--next-token', token]
        out = json.loads(subprocess.check_output(cmd))
        for e in out.get('events', []):
            yield re.sub(r'\x1b\[[0-9;]*m', '', e['message'])
        token = out.get('nextToken')
        if not token:
            return


CALL = re.compile(r'\[(?:([^\]·]+?) · )?(v3:[\w-]+)\]')
sin_voz = {}
for m in events('"SIN VOZ DEL CLIENTE"'):
    c = CALL.search(m)
    if c:
        hora = re.search(r'(\d{1,2}:\d{2}:\d{2} [AP]M)', m)
        sin_voz[c.group(2)] = (c.group(1) or '?', hora.group(1) if hora else '?')

grab = {}
for m in events('"grabación guardada"'):
    c = CALL.search(m)
    rid = re.search(r'recording_id=([\w-]+)', m)
    dur = re.search(r'duración=(\S+) s', m)
    if c and rid:
        grab[c.group(2)] = (rid.group(1), dur.group(1) if dur else '?', c.group(1) or '?')

ids = list(grab) if todas else list(sin_voz)
print(f'{"hora (UTC)":<12} {"sucursal":<11} {"recording_id":<38} {"dur":>5}  call id')
for cid in ids:
    suc, hora = sin_voz.get(cid, (grab.get(cid, ('', '', '?'))[2], '-'))
    rid, dur, _ = grab.get(cid, ('(sin grabación)', '-', ''))
    marca = ' SIN VOZ' if cid in sin_voz and todas else ''
    print(f'{hora:<12} {suc:<11} {rid:<38} {dur:>5}  {cid}{marca}')
print(f'\n{len(sin_voz)} llamadas sin voz, {sum(1 for c in sin_voz if c in grab)} con grabación (últimas {hours:g} h).')
