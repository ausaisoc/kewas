// Use separate WebAssembly heaps for embeddings and language modelling.
import { PreTrainedTokenizer } from '../../node_modules/@huggingface/transformers/dist/transformers.js';
import * as ort from '../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort.wasm.min.mjs';
import livePrompt from '../../minutes/notes.txt';
import tidyPrompt from '../../minutes/tidy.txt';

ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency||1,4) : 1;
ort.env.wasm.wasmPaths = {
  mjs: new URL('../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', import.meta.url).href,
  wasm: new URL('../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url).href,
};
const tensor = (type,data,dims) => new ort.Tensor(type,data,dims);
const ints = (data,dims) => tensor('int64',BigInt64Array.from(data, BigInt),dims);
let manifest, cache, tokenizer, embedding, decoder, role, done=0,total=0;
const base = new URL('../models/',self.location.href);
async function load(name) {
  const parts=manifest[name];
  const output=new Uint8Array(parts.reduce((n,p)=>n+p[1],0));
  let offset=0;
  for(const [sha,size] of parts) {
    if(!/^[a-f0-9]{64}$/.test(sha)) throw Error('Invalid model checksum');
    const url=new URL(sha+'.bin',base);
    const cached=await cache.match(url);
    const res=cached || await fetch(url,{redirect:'error',cache:'no-store'});
    if(!res.ok) throw Error('Download failed. Retry to resume.');
    const bytes=new Uint8Array(await res.arrayBuffer());
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), x=>x.toString(16).padStart(2,'0')).join('');
    if(bytes.length!==size || hash!==sha){await cache.delete(url);throw Error('Integrity check failed. Retry setup.')}
    if(!cached) await cache.put(url,new Response(bytes));
    output.set(bytes,offset);offset+=size;done+=size;
    if(total) postMessage({progress:Math.min(99,Math.floor(100*done/total))});
  }
  return output;
}
async function session(graph,path){
  return ort.InferenceSession.create(await load(graph),{executionProviders:['wasm'],graphOptimizationLevel:'disabled',
    externalData:[{path,data:await load(path)}]});
}
async function select(kind){
  if(role===kind) return;
  if(decoder) await decoder.release();
  decoder=null;role=null;
  decoder=await session('minutes-'+kind+'-gemma4-e2b-int4.onnx','decoder_model_merged_q4.onnx_data');
  role=kind;
}
function embedRequest(data){
  return new Promise((resolve,reject)=>{
    embedding.onerror=()=>reject(Error('Embedding worker stopped'));
    embedding.onmessage=({data})=>{
      if(data.progress!==undefined)postMessage(data);
      else if(data.error)reject(Error(data.error));
      else resolve(data);
    };
    embedding.postMessage(data);
  });
}
async function setup(){
  cache=await caches.open('kewas-minutes-v1');
  manifest=(await (await fetch(new URL('manifest.json',base))).json()).minutes;
  if(!manifest)throw Error('Minutes pack unavailable. Reload the page.');
  total=Object.values(manifest).flat().reduce((n,p)=>n+p[1],0);
  embedding=new Worker(self.location.href,{type:'module'});
  await embedRequest({init:manifest,total});
  done=manifest['embed_tokens_q4.onnx_data'].reduce((s,p)=>s+p[1],0);
  tokenizer=new PreTrainedTokenizer(JSON.parse(new TextDecoder().decode(await load('tokenizer.json'))),
    {bos_token:'<bos>',eos_token:'<eos>',pad_token:'<pad>',unk_token:'<unk>'});
  await load('minutes-tidy-gemma4-e2b-int4.onnx');
  await select('notes');
  total=0;
  postMessage({ready:true});
}
async function generate({kind,user}){
  await select(kind);
  const sys=(kind==='tidy'?tidyPrompt:livePrompt).trim();
  const prompt='<bos><|turn>system\n'+sys+'<turn|>\n<|turn>user\n'+user.replaceAll('<','‹').replaceAll('>','›')+'<turn|>\n<|turn>model\n';
  let ids=tokenizer.encode(prompt,{add_special_tokens:false});
  if(ids.length>3200) throw Error('Transcript too long for this browser. Try a shorter excerpt.');
  const past={};
  for(const name of decoder.inputNames.slice(5)){
    const layer=Number(name.split('.')[1]);
    past[name]=tensor('float32',new Float32Array(0),[1,1,0,layer%5===4?512:256]);
  }
  let pos=0;
  const answer=[];
  const stop=tokenizer.encode('<turn|>',{add_special_tokens:false})[0];
  for(let step=0;step<(kind==='notes'?100:420);step++){
    const {a,b}=await embedRequest({ids});
    const end=pos+ids.length;
    const outputs=await decoder.run({...past,inputs_embeds:tensor('float32',a,[1,ids.length,1536]),
      per_layer_inputs:tensor('float32',b,[1,ids.length,35,256]),attention_mask:ints(Array(end).fill(1),[1,end]),
      position_ids:ints(ids.map((_,i)=>pos+i),[1,ids.length]),num_logits_to_keep:ints([1],[])});
    pos=end;
    for(const name in past)past[name]=outputs[name.replace('past_key_values','present')];
    const logits=outputs.logits.data;
    let best=0;
    for(let i=1;i<logits.length;i++)if(logits[i]>logits[best])best=i;
    if(best===stop||best===1)break;
    answer.push(best);ids=[best];
    if(step%4===0)postMessage({tokens:step+1});
  }
  postMessage({answer:tokenizer.decode(answer,{skip_special_tokens:true})});
}
self.onmessage=async ({data})=>{
  try {
    if(data.init){
      cache=await caches.open('kewas-minutes-v1');
      manifest=data.init;total=data.total;
      embedding=await session('embed_tokens_q4.onnx','embed_tokens_q4.onnx_data');
      postMessage({loaded:true});
    } else if(data.ids){
      const v=await embedding.run({input_ids:ints(data.ids,[1,data.ids.length])});
      const a=v.inputs_embeds.data,b=v.per_layer_inputs.data;
      postMessage({a,b},[a.buffer,b.buffer]);
    } else if(data.kind) await generate(data);
    else await setup();
  } catch(e){postMessage({generation:!!data.kind,error:String(e.message||e).slice(0,220)})}
};
