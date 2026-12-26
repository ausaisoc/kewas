import {test,expect} from 'bun:test';
import {draft,matchNames,prompt} from './meeting';
import type {SessionRecord} from './types';
const note = {title:'Review',location:'Wollongong',speakers:['Praveen Kumar','Max'],durationSec:60,snapshot:{fullText:'Praven confirmed the launch date was moved to Friday. Max will email the customers on Thursday.'}} as SessionRecord;
test('correct unique nearby spellings for inference while preserving source',()=>{
  for(const kind of [true,false]){
    const input=prompt(note,kind,0);
    expect(input).toContain('Wollongong');
    expect(input).toContain('Review');
    expect(input).toContain('Praveen confirmed');
  }
  expect(note.snapshot.fullText).toContain('Praven');
});
test('skip ambiguous names, fragments and ordinary words',()=>{
  expect(matchNames('Alina said hi. Plans for June include billing.', ['Alena','Alisa','June','Bill']).changes).toEqual([]);
  expect(matchNames('Say hi to Praven.',note.speakers).changes).toEqual(['Praven → Praveen']);
});
test('mentioning a decision is not agreeing to own it',()=>{
  const result=draft('## Action items\n- **Max**: Email customers on Thursday\n- **Praveen**: Move the launch to Friday\n- **Jay**: Email customers',note,true);
  expect(result).toEqual(['## Action items','- **Max**: Email customers on Thursday']);
});
