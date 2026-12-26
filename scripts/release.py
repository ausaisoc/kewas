"""Produce a minimal same-origin web release. No extension, development server or raw source tree."""
import hashlib
import json
import os
from pathlib import Path
import re
from shutil import copyfile
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
CACHE = Path(os.environ.get('KEWAS_ARTIFACTS', ROOT / 'packages'))
MODULES = ROOT / 'node_modules'
LAME_SHA = 'ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e'
BASE = ('index.html','config.html','manifest.json','favicon.svg','PRIVACY.md','THREAT_MODEL.md','THIRD_PARTY_NOTICES.md')
AUDIO = ('mediabunny','@mediabunny/mp3-encoder')

def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def component_files(out):
    lame = CACHE / 'lame-3.100.tar.gz'
    if sha(lame) != LAME_SHA:
        raise ValueError('Supply the unmodified LAME 3.100 source archive')
    encoder = MODULES / AUDIO[1]
    (out / 'audio').mkdir()
    copyfile(encoder / 'dist/bundles/mediabunny-mp3-encoder.worker.js', out / 'audio/mp3-worker.js')
    with zipfile.ZipFile(out / 'audio-sources.zip', 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        paths = [lame]
        for name in AUDIO:
            root = MODULES / name
            paths += [root / file for file in ('README.md','LICENSE','package.json')]
            paths += [file for folder in ('src','licenses') for file in (root/folder).rglob('*') if file.is_file()]
        for p in sorted(paths):
            if p.is_symlink():
                raise ValueError('Unexpected source link')
            relative = str(p.relative_to(MODULES)) if p != lame else p.name
            entry = zipfile.ZipInfo(relative,(2026,1,1,0,0,0))
            entry.external_attr = 0o644 << 16
            archive.writestr(entry, p.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    texts = [('Kewas browser and TinyASR', ROOT / 'vendor/tinyasr/LICENSE'),('Original Kewas', ROOT / 'LICENSE'),('Silero VAD', ROOT/'vendor/tinyasr/SILERO-LICENSE'),('ONNX Runtime',CACHE/'ort-LICENSE')]
    texts.append(('Minutes and Gemma',ROOT/'minutes/MinutesCredits.txt'))
    copyfile(CACHE / 'ort-ThirdPartyNotices.txt',out / 'ort-notices.txt')
    for name, info in json.loads((ROOT / 'package-lock.json').read_text())['packages'].items():
        if not name or info.get('dev') or '/@types/' in name:
            continue
        path = ROOT / name / 'LICENSE'
        if path.is_file():
            texts.append((name.removeprefix('node_modules/') + ' ' + info['version'],path))
    texts += [('LAME',encoder / 'licenses/lame'/part) for part in ['COPYING','LICENSE']]
    cargo = Path(os.environ.get('CARGO_HOME',Path.home()/'.cargo'))
    texts.append(('wasm-bindgen',next((cargo/'registry/src').glob('*/wasm-bindgen-0.2.128/LICENSE-MIT'))))
    with (out / 'licences.txt').open('w') as handle:
        for name,file in texts:
            handle.write(name + '\n\n' + file.read_text() + '\n\n')
        handle.write('ONNX Runtime third-party notices are available in ./ort-notices.txt.\n')

def weights(out):
    manifest = json.loads((ROOT / 'public/models/manifest.json').read_text())
    files = {}
    (out / 'models').mkdir()
    for kind in ('encoder_int8','decoder_int8','tokenizer','tiny','vad'):
        file = manifest['files'][kind]
        name = file['path']
        if not re.fullmatch(r'models/[\w.-]+\.(onnx|txt|gz)',name):
            raise ValueError('Check model path')
        hashes = hashlib.sha256()
        parts = []
        src = ROOT / 'public' / name
        if src.is_symlink():
            raise ValueError('Use local model files')
        with src.open('rb') as handle:
            while block := handle.read(16 * 1024 * 1024):
                hashes.update(block)
                digest = hashlib.sha256(block).hexdigest()
                rel = f'models/{digest}.bin'
                (out / rel).write_bytes(block)
                parts.append(dict(path=rel,sha256=digest,bytes=len(block)))
        if hashes.hexdigest() != file['sha256'] or not parts:
            raise ValueError('Speech file does not match the manifest')
        files[kind] = dict(file,parts=parts)
    # Optional Gemma pack, pinned to the exact converted decoder graphs.
    pack = Path(os.environ.get("KEWAS_MINUTES", ROOT/"minutes/build/onnx"))
    if (pack/"minutes-notes-gemma4-e2b-int4.onnx").is_file():
        checked = {n:h for h,n in (line.split() for line in (ROOT/"minutes/SHA256SUMS").read_text().splitlines())}
        manifest["minutes"] = {}
        for name in ("tokenizer.json","embed_tokens_q4.onnx","embed_tokens_q4.onnx_data",
                     "decoder_model_merged_q4.onnx_data","minutes-notes-gemma4-e2b-int4.onnx","minutes-tidy-gemma4-e2b-int4.onnx"):
            file = pack/name
            if sha(file) != checked[name]:
                raise ValueError("Unexpected Minutes model "+name)
            parts = []
            with file.open("rb") as f:
                while block := f.read(24*1024*1024):
                    digest = hashlib.sha256(block).hexdigest()
                    rel = "models/"+digest+".bin"
                    (out/rel).write_bytes(block)
                    parts.append([digest,len(block)])
            manifest["minutes"][name] = parts
    manifest['files'] = files
    (out / 'models/manifest.json').write_text(json.dumps(manifest, separators=(',',':')))

def prepare(out):
    for name in BASE:
        copyfile(DIST/name, out/name)
    (out/'assets').mkdir()
    for src in sorted((DIST / 'assets').iterdir()):
        if src.name.startswith('ffmpeg.worker-'):
            continue
        if src.is_symlink() or not re.fullmatch(r'[\w.-]+\.(css|js|mjs|wasm)',src.name,re.ASCII):
            raise ValueError('Unexpected asset')
        copyfile(src, out/'assets'/src.name)
    component_files(out)
    weights(out)
    paths = {p.relative_to(out).as_posix():sha(p) for p in sorted(out.rglob('*')) if p.is_file()}
    sw = (DIST/'sw.js').read_text()
    # Keep the small app shell available on a cold, offline restart. Large runtime
    # and model files are fetched only after explicit setup on this device.
    initial = [n for n in paths if (n.startswith(('assets/', 'audio/')) or n == 'favicon.svg')
               and not n.startswith(('assets/tinyasr-', 'assets/ort-', 'assets/asr.worker-')) and (out / n).stat().st_size < 2*1024*1024]
    sw = sw.replace('/*initial*/[]',json.dumps(initial))
    tag = hashlib.sha256((json.dumps(paths)+sw).encode()).hexdigest()[:16]
    (out/'sw.js').write_text(sw.replace('__BUILD__',tag))
    paths['sw.js'] = sha(out/'sw.js')
    for path in sorted(out.glob('**/*')):
        if path.suffix in ('.js','.mjs','.html','.css','.md','.json'):
            source=path.read_text()
            if any(k in source for k in ('/Users/','-----BEGIN PRIVATE','ffmpeg-core.','http://localhost:5174','/keet/')):
                raise ValueError('Unintended file reference in '+path.name)
    (out / 'release.json').write_text(json.dumps(paths, sort_keys=True,separators=(',',':')))
    return sha(out/'release.json')

def main():
    os.umask(0o077)
    CACHE.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        release = Path(temp) / 'site'
        release.mkdir()
        revision=prepare(release)
        location = CACHE / revision
        if not location.exists():
            release.rename(location)
        link=CACHE/('.current-' + str(os.getpid()))
        link.symlink_to(location.name)
        link.replace(CACHE/'current')
        print(revision, sum(p.stat().st_size for p in location.rglob('*') if p.is_file()), 'bytes')

if __name__ == '__main__':
    if sys.argv[1:] == ['--preview']:
        weights(DIST)
    else:
        main()
