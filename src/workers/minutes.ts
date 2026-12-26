import type {SessionRecord} from '../types';
import type {KewasApp} from '../app';
import {draft,matchNames,prompt} from '../meeting';

export class MinutesPanel {
  private worker?:Worker;
  private ready=false;
  private status='';
  private job?:{note:SessionRecord;tidy:boolean;key:string};
  private tracking?:SessionRecord;
  private cursor=0;
  private last=0;
  private open=false;
  constructor(private app:KewasApp,private active:()=>SessionRecord|null|undefined){}
  html(){
    return '<details class="minutes" id="minutes" '+(this.open?'open':'')+'>'+
      '<summary>Meeting notes · Transformers.js</summary>'+
      '<p>Optional · Gemma 4 E2B INT4. Allow 3.7 GB for the first download and use a desktop with at least 12 GB of RAM. Generation can take several minutes. Your meeting stays in this browser.</p>'+
      '<p>Live notes and wrap-up models by <a href="https://github.com/praveenVnktsh">Praveen</a>, creator of <a href="https://github.com/praveenVnktsh/minutes">Minutes</a>.</p>'+
      '<div class="actions"><button id="minutes-load" class="secondary">Load notes models</button><button id="minutes-clear" class="secondary">Clear model cache</button></div>'+
      '<p role="status" id="minutes-status"></p></details>';
  }
  attach(){
    const el=document.querySelector<HTMLDetailsElement>('#minutes');
    if(!el)return;
    el.ontoggle=()=>{if(el.isConnected)this.open=el.open};
    el.querySelector<HTMLButtonElement>('#minutes-load')!.onclick=()=>this.worker?this.stop():this.start();
    el.querySelector<HTMLButtonElement>('#minutes-clear')!.onclick=async()=>{
      this.stop();
      try{await caches.delete('kewas-minutes-v1');this.status='Removed cached note models.'}
      catch{this.status='Could not clear the model cache.'}
      this.paint();
    };
    const button=document.querySelector<HTMLButtonElement>('#wrap');
    if(button)button.onclick=()=>{const n=this.active();if(n)this.run(n,true)};
    const apply=document.querySelector<HTMLButtonElement>('#apply-names');
    if(apply)apply.onclick=()=>{
      const n=this.active();if(!n)return;
      const text=matchNames(n.snapshot.fullText,n.speakers).corrected;
      this.app.editTranscript(n.id,text);
      const field=document.querySelector<HTMLTextAreaElement>('[data-edit]');
      if(field)field.value=text;
      this.paint();
    };
    this.paint();
  }
  paint(){
    const el=document.getElementById('minutes-status');if(!el)return;
    el.textContent=this.status;
    const button=document.getElementById('minutes-load')!;
    button.textContent=this.ready?'Unload models':this.worker?'Cancel setup':'Load notes models';
    const n=this.active();if(!n)return;
    const wrap=document.querySelector<HTMLButtonElement>('#wrap');
    if(wrap){
      wrap.hidden=!this.ready||n.status!=='ready';
      wrap.disabled=!!this.job||!n.snapshot.fullText.trim();
    }
    const out=document.getElementById('drafts');
    if(out)out.textContent=[n.liveNotes?.length?'Live notes\n• '+n.liveNotes.join('\n• '):'',n.wrapUp?'Wrap-up\n'+n.wrapUp:'',this.job?.note===n?this.status:''].filter(Boolean).join('\n\n');
    const changes=document.getElementById('changes');
    if(changes){
      const items=matchNames(n.snapshot.fullText,n.speakers).changes;
      changes.textContent=items.length?'Name matches for AI notes · '+items.join(', '):'';
      const apply=document.getElementById('apply-names');
      if(apply)apply.hidden=!items.length||n.status!=='ready';
    }
  }
  private stop(message='Models unloaded. Your saved notes are unchanged.'){
    this.worker?.terminate();this.worker=undefined;this.job=undefined;
    this.ready=false;this.status=message;this.tracking=undefined;this.paint();
  }
  private start(){
    if(!window.caches||!window.Worker){this.stop('Local models need Cache Storage and workers.');return}
    this.open=true;
    this.status='Preparing local models…';
    const w=this.worker=new Worker(new URL('./minutes.worker.js', import.meta.url),{type:'module'});
    this.paint();
    w.onerror=()=>this.stop('Model worker stopped. Check available memory and retry.');
    w.onmessage=({data})=>{
      if(w!==this.worker)return;
      if(data.error&&data.generation){this.job=undefined;this.status=data.error;this.paint();return}
      if(data.tokens && this.job)this.status=(this.job.tidy?'Writing wrap-up':'Updating live notes')+' · '+data.tokens+' tokens';
      if(data.error){this.stop('Setup or generation failed. '+data.error);return}
      if(data.progress!==undefined)this.status='Loading verified model files · '+data.progress+'%';
      if(data.ready){this.ready=true;this.status='Ready · Live notes during recording and wrap-up on stop.'}
      if(this.job&&typeof data.answer==='string'){
        const {note,tidy,key}=this.job;
        this.job=undefined;
        if(key===this.key(note,tidy)&&this.app.sessions.includes(note)){
          const result=draft(data.answer,note,tidy);
          if(result.length)this.app.updateMeeting(note,tidy?{wrapUp:result.join('\n')}:{liveNotes:result});
          this.status=result.length?'Draft saved · Check against the recording.':'No supported points found.';
        }else this.status='Meeting changed. Generate again for the latest details.';
      }
      this.paint();this.tick();
    };
    w.postMessage({});
  }
  private key(n:SessionRecord,tidy:boolean){return JSON.stringify([n.title,n.location,n.speakers,tidy?n.snapshot.fullText:''])}
  private run(note:SessionRecord,tidy:boolean){
    if(!this.ready||this.job||!note.snapshot.fullText.trim())return;
    this.job={note,tidy,key:this.key(note,tidy)};
    this.status=tidy?'Writing wrap-up…':'Updating live notes…';
    this.worker!.postMessage({kind:tidy?'tidy':'notes',user:prompt(note,tidy,this.cursor)});
    this.cursor=note.snapshot.fullText.split(/\s+/).length;
    this.last=note.durationSec;
    this.paint();
  }
  tick(){
    if(!this.ready)return;
    const n=this.app.liveSession();
    if(n){
      if(this.tracking!==n){this.tracking=n;this.last=0;this.cursor=0}
      if(n.durationSec-this.last>=12&&n.snapshot.fullText.split(/\s+/).length>this.cursor+5)this.run(n,false);
    }else if(this.tracking?.status==='ready'&&!this.job){
      const finished=this.tracking;this.tracking=undefined;this.run(finished,true);
    }
  }
}
