import json
import os
import sys
import time


def process_class(cmd):
    if 'while :; do :; done' in cmd:
        return 'load generator'
    if '--type=renderer' in cmd:
        return 'renderer'
    if 'network.mojom.NetworkService' in cmd:
        return 'network service'
    if 'storage.mojom.StorageService' in cmd:
        return 'storage service'
    if '--type=gpu' in cmd:
        return 'gpu process'
    if '--type=' in cmd:
        return 'chromium other'
    if 'headless_shell' in cmd or 'chrome-linux' in cmd:
        return 'chromium browser'
    if 'workerProcessEntry' in cmd or 'workerMain' in cmd or '/process.js' in cmd:
        return 'test worker and e2e server'
    if 'playwright' in cmd:
        return 'playwright runner'
    return 'other'


def read(path):
    with open(path, 'rb') as handle:
        return handle.read().replace(b'\0', b' ').decode('utf-8', 'replace').strip()


def snapshot():
    threads = []
    for pid in filter(str.isdigit, os.listdir('/proc')):
        if int(pid) == os.getpid():
            continue
        try:
            cls = process_class(read(f'/proc/{pid}/cmdline'))
            for tid in os.listdir(f'/proc/{pid}/task'):
                run, wait, _ = read(f'/proc/{pid}/task/{tid}/schedstat').split()
                name = 'main thread' if tid == pid else read(f'/proc/{pid}/task/{tid}/comm')
                threads.append([int(tid), cls, name, int(run), int(wait)])
        except (OSError, ValueError):
            continue
    return {'t': int(time.time() * 1000), 'threads': threads}


def sample(output):
    with open(output, 'w') as handle:
        while not os.path.exists(output + '.stop'):
            handle.write(json.dumps(snapshot()) + '\n')
            handle.flush()
            time.sleep(0.5)


def report(output, log):
    with open(log) as handle:
        window = next(
            json.loads(line.split('measure-window ', 1)[1])
            for line in handle
            if 'measure-window ' in line
        )
    start = {}
    end = {}
    with open(output) as handle:
        for line in handle:
            data = json.loads(line)
            for tid, cls, name, run, wait in data['threads']:
                if data['t'] <= window['t0']:
                    start[tid] = (run, wait)
                if data['t'] <= window['t1'] + 500:
                    end[tid] = (cls, name, run, wait)
    totals = {}
    for tid, (cls, name, run, wait) in end.items():
        base = start.get(tid, (0, 0))
        for key in ((cls, '(all)'), (cls, name)):
            previous = totals.get(key, (0, 0))
            totals[key] = (previous[0] + run - base[0], previous[1] + wait - base[1])
    seconds = (window['t1'] - window['t0']) / 1000
    print(f'profile window={seconds:.1f}s cpus={os.cpu_count()} capacity={seconds * os.cpu_count():.1f} cpu-s')
    for (cls, name), (run, wait) in sorted(totals.items(), key=lambda item: -item[1][0]):
        if run >= 5e8 or (name == '(all)' and run >= 1e8):
            print(f'profile | {cls} | {name} | cpu {run / 1e9:.1f} s | runqueue wait {wait / 1e9:.1f} s')


if sys.argv[1] == 'sample':
    sample(sys.argv[2])
else:
    report(sys.argv[2], sys.argv[3])
