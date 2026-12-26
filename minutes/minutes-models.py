"""Download pinned source weights only during development."""
import hashlib
from pathlib import Path
import sys
import subprocess

root = Path(__file__).resolve().parent

def get(destination, repo, rev, name, checksum):
    destination.parent.mkdir(exist_ok=True,parents=True)
    def valid(path):
        if not path.exists():
            return False
        with path.open('rb') as f:
            return hashlib.file_digest(f,'sha256').hexdigest()==checksum
    if valid(destination):
        return
    tmp = destination.with_suffix('.partial')
    url = f'https://huggingface.co/{repo}/resolve/{rev}/{name}'
    subprocess.run(['curl','-fLsS','--retry','3',url,'-o',tmp],check=True)
    if not valid(tmp):
        raise ValueError(f'{url} failed SHA-256 verification')
    tmp.replace(destination)

onnx = '--onnx' in sys.argv
out = root/'build'/('onnx' if onnx else 'minutes')
if onnx:
    sums = {n:h for h,n in (row.split() for row in (root/'SHA256SUMS').read_text().splitlines())}
    for name in ('embed_tokens_q4.onnx','decoder_model_merged_q4.onnx','embed_tokens_q4.onnx_data','decoder_model_merged_q4.onnx_data','tokenizer.json','config.json'):
        get(out/name,'onnx-community/gemma-4-E2B-it-ONNX','6f21c99d7e18237f8d2ce92aadfdbfeba877f63a',
            ('onnx/' if '.onnx' in name else '')+name,sums[name])
else:
    get(out/'gemma.gguf','unsloth/gemma-4-E2B-it-GGUF','0314792d7f1f7e229411f620751375812bb9faf2',
        'gemma-4-E2B-it-Q4_K_M.gguf','740185b21d22ceb83a11c3aa62ad5842ef32c70f6096d756bbee85a1e4ec34b8')
for kind,rev,sha in [
    ('notes','26e43164be08b254d16e65ed6951b28cd223483b','5f7d625017112df3c18df7bc1bd5a5ffe3b017946345c59aa6337eba8754d2c9'),
    ('tidy','99a97ae03f97fd72caf209e0e22c4756ecfe768e','1d96c706130435f2f29591e3b777acade419630f3b0e07d2f26b1fd1d4bb703d')]:
    repo=f'praveenvnktsh00/minutes-{kind}-gemma4-e2b'
    version='-v3' if kind=='notes' else ''
    if onnx:
        for file in ('adapter_config.json','adapters.safetensors'):
            name=kind+'-'+file
            get(out/name,repo,rev,'adapters'+version+'/'+file,sums[name])
    else:
        name=f'minutes-{kind}-lora{version}.gguf'
        get(out/name,repo,rev,name,sha)
