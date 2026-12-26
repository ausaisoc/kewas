import type {SessionRecord} from './types';

const fold = (s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
function oneEdit(a:string,b:string){
  if(a.length>b.length)return oneEdit(b,a);
  if(b.length-a.length>1)return false;
  let i=0;
  while(i<a.length && a[i]===b[i])i++;
  return a.slice(i+Number(a.length===b.length))===b.slice(i+1);
}
export function matchNames(text:string, attendees:string[]){
  const names = attendees.slice(0,80).map(a=>a.trim().split(/\s+/)[0]).filter(Boolean);
  const changes=new Set<string>();
  const corrected=text.replace(/[\p{L}\p{M}]+(?:[-’'][\p{L}\p{M}]+)*/gu,(word,offset)=>{
    if(word.length>48||word.length<4||names.includes(word))return word;
    const key=fold(word);
    const before=text.slice(Math.max(0,offset-24),offset);
    const after=text.slice(offset+word.length,offset+word.length+28);
    const cue=/\b(?:with|from|ask|thanks|hello|hi|to|by|and|contact|email|call)\s+$/i.test(before)
      || /^\s+(?:will|said|agreed|asked|confirmed|reported|suggested|can|has|presented)\b/i.test(after);
    if(!cue && (!/^\p{Lu}/u.test(word)||/(?:^|[.!?])\s*$/.test(before)))return word;
    if(/^(will|mark|rose|bill|may|hope|grant|dawn|summer|june|april|grace|faith|peter)$/i.test(word)&&!cue)return word;
    const exact=names.filter(n=>fold(n)===key);
    const hits=exact.length?exact:names.filter(n=>n.length>=5 && n.length<=48 && fold(n)[0]===key[0] && oneEdit(fold(n),key));
    if(hits.length!==1 || (!exact.length && !cue))return word;
    changes.add(word+' → '+hits[0]);
    return hits[0];
  });
  return {corrected,changes:[...changes]};
}

export function prompt(note:SessionRecord,tidy:boolean,offset:number){
  const clean=(s:string)=>s.replace(/[\r\n<>]/g,' ').slice(0,180);
  const info=['Location '+(note.location||'unspecified'),'Attendees',...note.speakers].filter((s):s is string=>!!s).map(clean).join(', ').slice(0,900);
  const source=matchNames(note.snapshot.fullText,note.speakers).corrected;
  const context='Meeting title: '+clean(note.title)+'\nLocation: '+clean(note.location||'unspecified')+'\nAttendees: '+note.speakers.map(clean).join(', ').slice(0,900);
  const notes=note.liveNotes||[];
  if(tidy)return 'MEETING LENGTH: '+Math.ceil(note.durationSec/60)+' min\n'+context+'\nLIVE NOTES:\n'+
    (notes.map(s=>'- [ai] '+s).join('\n')||'(none)')+'\nTRANSCRIPT:\n[00:00] You: '+source;
  const clock=(t:number)=>String(Math.floor(t/60)).padStart(2,'0')+':'+String(Math.floor(t%60)).padStart(2,'0');
  const words=source.split(/\s+/);
  const start=Math.min(offset,Math.max(0,words.length-1));
  const at=clock(note.durationSec*start/words.length);
  return 'WINDOW: '+at+' to '+clock(note.durationSec)+'   BUDGET: at most 2 new notes\nTOPIC: '+(clean(note.title)||'none yet')+
    '\nNEXT ID: '+(notes.length+1)+'\nGLOSSARY: '+info+'\nCURRENT NOTES:\n'+
    (notes.map((s,i)=>(i+1)+' [ai] '+s).slice(-12).join('\n')||'  (none)')+
    '\nCONTEXT: '+(words.slice(Math.max(0,start-35),start).join(' ')||'(none)')+
    '\nNEW TRANSCRIPT:\n['+at+'] You: '+words.slice(start).slice(-350).join(' ');
}

export function draft(raw:string,note:SessionRecord,tidy:boolean){
  const source=fold(matchNames(note.snapshot.fullText,note.speakers).corrected);
  const known=new Set(source.match(/[\p{L}\p{N}]+/gu));
  const result=tidy?[]:[...note.liveNotes||[]];
  let section='';
  for(const line of raw.split('\n')){
    if(tidy && line.startsWith('## ')){section=line;continue}
    const op=line.match(/^(?:\+[pd]\s|>\d+ [pd]\s|~(\d+))[^|]*\|(.+)/);
    if(!tidy&&!op)continue;
    const s=(op?.[2]??line).trim();
    const owner=s.match(/^- \*{0,2}([^:*]+)\*{0,2}:/)?.[1]?.trim();
    if(owner){
      const escaped=fold(owner).replace(/[.*+?^$()|[\]\\]/g,'\\$&');
      const promise=new RegExp('(?:^|[^\\p{L}])'+escaped+'\\s+(?:will|shall|agreed to|promised to|is going to|is responsible for|to)\\s+([^.!?\\n]+)','u').exec(source);
      if(!promise || !fold(s.slice(s.indexOf(':')+1)).split(/\W+/).some(w=>w.length>=4 && promise[1].includes(w)))continue;
    }
    const terms=fold(s).match(/[\p{L}\p{N}]+/gu)||[];
    if(terms.some(w=>/\d/.test(w)&&!known.has(w)))continue;
    const key=terms.filter(w=>w.length>=4);
    if(!key.length||key.filter(w=>known.has(w)).length*2<key.length||result.includes(s))continue;
    if(section){result.push(section);section=''}
    const id=Number(op?.[1])-1;
    if(!tidy && id>=0 && id<result.length)result[id]=s;
    else result.push(s);
  }
  return result;
}
