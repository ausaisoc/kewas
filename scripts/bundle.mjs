// Offline browser compilation. Only generated static assets go to the Rust server.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';

const extension = process.argv.includes('--extension');
if (!extension && !process.env.NODE_ENV) process.env.NODE_ENV = 'production';
const out = extension ? 'dist-extension' : 'dist';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
rmSync(out, { recursive:true, force:true });
mkdirSync(out + '/assets', {recursive:true});
const assets = new Map();
function asset(name, data) {
  const suffix = extname(name);
  const hash = createHash('sha256').update(data).digest('hex').slice(0,16);
  const file = basename(name, suffix) + '-' + hash + suffix;
  writeFileSync(out + '/assets/' + file, data);
  return file;
}
const define = {
  __KEWAS_VERSION__: JSON.stringify(pkg.version),
  __PARAKEET_VERSION__: JSON.stringify(pkg.dependencies['parakeet.js']),
  __ONNXRUNTIME_VERSION__: JSON.stringify(pkg.dependencies['onnxruntime-web']),
  __KEWAS_EXTENSION__: String(extension)
};
const local = {
  name:'local-files',
  setup(builder) {
    builder.onLoad({filter:/\/src\/workers\/.*\.[jt]s$/}, ({path}) => {
      const contents = readFileSync(path,'utf8').replace(/new URL\('([^']+)', import.meta.url\)/g, (_, spec) => {
        const source = resolve(dirname(path),spec);
        if (spec.endsWith('.worker.ts') && spec.includes(extension?'media.worker':'ffmpeg.worker')) return 'undefined';
        if (extension && (spec.endsWith('tiny.worker.js') || spec.endsWith('minutes.worker.js'))) return 'undefined';
        if (!assets.has(source)) {
          if (!/\.(wasm|mjs)$/.test(spec)) throw Error('Build worker first: '+spec);
          assets.set(source,asset(source,readFileSync(source)));
        }
        return 'new URL("./'+assets.get(source)+'",import.meta.url)';
      });
      return { contents, loader:extname(path).slice(1) };
    });
    builder.onLoad({filter:/node_modules\/(@huggingface\/transformers|parakeet\.js|onnxruntime-web)\/.*\.m?js$/}, ({path}) => ({
      contents: readFileSync(path,'utf8')
        .replace('["huggingface.co", "hf.co"]','[]')
        .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@[^"'`\s]+\/dist\//g,'/kewas/ort/')
        .replace(/https:\/\/(cdn\.jsdelivr\.net|unpkg\.com|huggingface\.co|hf\.co)/g,'')
    }));
  }
};
async function bundle(entry, dest) {
  const result = await build({
    entryPoints:[entry], outfile:out+'/assets/app.js', write:false, bundle:true,
    target:'es2022', format:'esm', platform:'browser', minify:true, define,
    alias:{'parakeet.js/hub':resolve('src/shims/empty-hub.ts')}, plugins:[local],
    loader:{'.wasm':'file','.txt':'text'},assetNames:'[name]-[hash]',publicPath:extension?'/assets/':'/kewas/assets/'
  });
  for (const file of result.outputFiles) {
    if (file.path.endsWith('.wasm')) writeFileSync(file.path,file.contents);
    else if (dest) writeFileSync(out+'/'+dest,file.contents);
    else assets.set(resolve(entry),asset(basename(entry).replace(/\.ts$/,'.js'),file.contents));
  }
  return assets.get(resolve(entry));
}
for (const worker of ['process.worker.ts','asr.worker.ts',...(extension?['ffmpeg.worker.ts']:['minutes.worker.js','tiny-helper.js','tiny.worker.js','media.worker.ts'])]) {
  await bundle('src/workers/'+worker);
}
const css = asset('styles.css',readFileSync('src/styles.css'));
for (const [page, entry] of [['index','main'],['config','config']]) {
  const js = await bundle('src/'+entry+'.ts');
  const html = readFileSync(page+'.html','utf8').replace('./src/styles.css','./assets/'+css)
    .replace('./src/'+entry+'.ts','./assets/'+js);
  writeFileSync(out+'/'+page+'.html',html);
}
function copy(source, dest=source.replace(/^public\//,'')) {
  cpSync(source,out+'/'+dest,{recursive:true});
}
for (const file of ['favicon.svg','THIRD_PARTY_NOTICES.md','THREAT_MODEL.md','assets/capture-processor.js']) copy('public/'+file);
if (extension) {
  copy('extension/icons','icons');
  for (const name of ['popup.css','options.html','PRIVACY.md']) copy('extension/'+name);
  copy('extension/PRIVACY.md','PRIVACY.md');
  copy('public/models/manifest.json');
  copy('public/ffmpeg');
  await bundle('extension/background.ts','background.js');
  await bundle('extension/popup.ts','extension/popup.js');
  writeFileSync(out+'/extension/popup.html',readFileSync('extension/popup.html','utf8').replace('./popup.ts','./popup.js'));
  const manifest = JSON.parse(readFileSync('extension/manifest.json','utf8'));
  writeFileSync(out+'/manifest.json',JSON.stringify({...manifest,version:pkg.version,version_name:pkg.version}));
} else {
  for (const name of ['manifest.json','PRIVACY.md','sw.js','audio/mp3-worker.js']) copy('public/'+name);
}
