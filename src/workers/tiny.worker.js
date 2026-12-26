// Adapted for Kewas from dkaraush/tinyasr web/index.html at 39021c5. GPL-3.0-or-later.

// Each engine has its own memory and helpers: live recognition and language ID can run concurrently.
let MEM, H = 0, ctl, runTask;
const mem = () => new Uint8Array(MEM.buffer);
const decoder = new TextDecoder();
function str(p) {
  if (!p) return null;
  const m = mem();
  let e = p;
  while (e < m.length && m[e]) e++;
  return decoder.decode(m.slice(p, e));
}
const SPIN = 2000;  // checks before sleeping (the next step usually comes within microseconds)
function parallel_for(n, task, ctx) {
  ctl[1] = n; ctl[4] = task; ctl[5] = ctx; Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
  for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
  // every helper reports once per step (all of them started before the first): ctx is not used after this returns
  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
}
async function instantiate(m, name) {
  const now = () => performance.now() / 1000;
  if (m.mt && m.threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
    const helpers = [];
    let timeout;
    try {
      MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      ctl = new Int32Array(new SharedArrayBuffer(64));  // step, n, next task, helpers done, task, ctx
      const mod = new WebAssembly.Module(m.mt);
      const ex = new WebAssembly.Instance(mod, { env: { memory: MEM, now, parallel_for } }).exports;
      runTask = ex[name + "_web_task"];
      if (!runTask) throw new Error("not a threaded build");
      const STACK = 1 << 20, alloc = ex[name + "_alloc"];

      await new Promise((resolve, reject) => {
        let up = 0;
        timeout = setTimeout(() => reject(new Error("helper startup timed out")), 10000);
        for (let k = 1; k < m.threads; k++) {
          const w = new Worker(new URL('./tiny-helper.js', import.meta.url), {type:'module'});
          helpers.push(w);
          w.onerror = w.onmessageerror = e => { e.preventDefault(); reject(e); };
          w.onmessage = () => { if (++up === m.threads - 1) resolve(); };
          w.postMessage({ mod, name, memory: MEM, ctl, top: alloc(STACK) + STACK, tls: alloc(ex.__tls_size.value), spin: SPIN });
        }
      });
      H = helpers.length;
      for (const w of helpers) w.onerror = w.onmessageerror = w.onmessage = null;
      return ex;
    } catch (err) {
      helpers.forEach(w => w.terminate());
      runTask = null;
      console.warn(name + ": using one thread", err);
    } finally {
      clearTimeout(timeout);

    }
  }
  const ex = new WebAssembly.Instance(new WebAssembly.Module(await single()), { env: { now } }).exports;
  MEM = ex.memory;
  return ex;
}

// Share one model across all bounded windows in this worker.
let x = null;
const models = {};  // file -> tinyasr_models pointer
const BEAM = 1;  // beam width of the full-context pass (0: the library's default, 4; 1: greedy): greedy, beam 4 is ~20% slower in wasm

function put(b) { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }
function cstr(s) { return put(new TextEncoder().encode(s + "\0")); }
function free([p, n]) { x.tinyasr_dealloc(p, n); }
function withPcm(a, f) {
  const p = x.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}
let vad = null;

function load(file, buf) {
  if (models[file]) return;
  const a = put(new Uint8Array(buf)), v = put(vad), err = x.tinyasr_alloc(256);
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a); free(v);
  const e = m ? null : str(err); x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || "could not load " + file);
  if (H) x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1);
  models[file] = m;
}
// A session / file takes exactly one language (tinylid picks it, below); without one, or with several, the library
// returns NULL and says why
function create(make, lang) {
  const l = cstr(lang || ""), err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const p = make(l[0], err, 512), e = str(err);
  free(l); x.tinyasr_dealloc(err, 512);
  if (!p) throw new Error(e || "could not start recognition");
  return p;
}
import one from '../generated/tiny/tinyasr.wasm?url';
import fast from '../generated/tiny/tinyasr-relaxed.wasm?url';
import multi from '../generated/tiny/tinyasr-mt.wasm?url';
import multiFast from '../generated/tiny/tinyasr-mt-relaxed.wasm?url';
import {absolutePublicUrl} from '../origin';

async function read(url, gzip = false) {
  const response = await fetch(url.startsWith('/') ? url : absolutePublicUrl(url), {mode:'same-origin', redirect:'error'});
  if (!response.ok) throw new Error('Could not read speech files.');
  if (!gzip) return response.arrayBuffer();
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
async function pick(relaxed, normal) {
  const bytes = await read(relaxed).catch(() => null);
  return bytes && WebAssembly.validate(bytes) ? bytes : read(normal);
}
const single = () => pick(fast, one);
async function init({encoderPath, decoderPath, cpuThreads}) {
  const threads = self.crossOriginIsolated ? cpuThreads : 1;
  const [module, weights, detector] = await Promise.all([
    (async () => instantiate({threads, mt: threads > 1 ? await pick(multiFast, multi).catch(() => null) : null}, 'tinyasr'))(),
    read(encoderPath, true), read(decoderPath, true)
  ]);
  x = module;
  vad = new Uint8Array(detector);
  load('en', weights);
  vad = null;
  return {backend: 'TinyASR WASM', threads: H + 1};
}
function decode({features, timeOffset, melBins}) {
  if (!x || melBins !== 0) throw new Error('Expected 16 kHz audio.');
  const f = create((l, err, n) => x.tinyasr_file_new(models.en, l, BEAM, err, n), 'en');
  const words = [];
  function drain() {
    for (let r; (r = x.tinyasr_file_next(f));) {
      for (const w of JSON.parse(str(r))) {
        if (w.text.trim()) words.push({text:w.text.trim(), start_time:w.start + timeOffset,
          end_time:w.end + timeOffset, confidence:1});
      }
    }
  }
  try {
    withPcm(features, p => x.tinyasr_file_push(f, p, features.length));
    drain();
    x.tinyasr_file_finish(f);
    drain();
    return {words, text:words.map(w => w.text).join(' ')};
  } finally { x.tinyasr_file_free(f); }
}
self.onmessage = async ({data:{type, id, payload}}) => {
  try {
    const result = type === 'LOAD' ? await init(payload) : decode(payload);
    self.postMessage({id, type:type + '_DONE', payload:result});
  } catch (error) {
    self.postMessage({id, type:'ERROR', payload:String(error)});
  }
};
