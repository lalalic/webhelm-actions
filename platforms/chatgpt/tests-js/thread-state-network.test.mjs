import test from 'node:test';
import assert from 'node:assert/strict';
import {run, THREAD_STATE_JS} from '../actions/_get_thread_state.mjs';
const thread='thread-123',url='https://chatgpt.com/backend-api/conversations/'+thread;
function fixture({current='final',final={},includeOld=true}={}){
  const node=(parent,role,extra={})=>({parent,message:{author:{role},...extra}});
  return {conversation_id:thread,current_node:current,mapping:{
    old:node(null,'user'),oldFinal:node('old','assistant',{channel:'final',end_turn:true,status:'finished_successfully'}),
    user:node(includeOld?'oldFinal':null,'user'),
    analysis:node('user','assistant',{channel:'analysis',end_turn:false,status:'finished_successfully'}),
    tool:node('analysis','tool'),
    final:node('tool','assistant',{channel:'final',end_turn:true,status:'finished_successfully',content:{content_type:'text',parts:['']},...final}),
    pending:node('user','assistant',{channel:'analysis',end_turn:false,status:'in_progress'}),
    newer:node('final','user'),
  }};
}
function helpersFor(data,probe={state:'READY',stop_visible:false}){
  return {
    wait_for_response:async options=>{
      assert.deepEqual(options,{url,navigate:'https://chatgpt.com/c/'+thread,timeout_ms:15000});
      return {status:200,url:url+'?num_turns=10&include_has_versions=true',json:data};
    },
    page_info:async()=>({url:'https://chatgpt.com/c/'+thread}),
    wait_for_load:async()=>{},
    js:async source=>source===THREAD_STATE_JS?{state:'unexpected'}:probe,
  };
}
async function state(data,probe){
  return (await run({helpers:helpersFor(data,probe),config:{thread_id:thread}})).state;
}
test('empty final response on latest active user branch is completed',async()=>{
  assert.equal(await state(fixture()),'completed');
  assert.equal(await state(fixture({includeOld:false})),'completed');
});
test('incomplete, stale, unsuccessful or ambiguous active branch never reports completed',async()=>{
  for(const current of ['user','analysis','tool','pending','newer','missing'])
    assert.notEqual(await state(fixture({current})),'completed',current);
  for(const final of [{status:'in_progress'},{status:'failed'},{end_turn:false},{channel:'analysis'},{author:{role:'tool'}}])
    assert.notEqual(await state(fixture({final})),'completed');
  const cycle=fixture();cycle.mapping.tool.parent='tool';
  assert.equal(await state(cycle),'unexpected');
  assert.equal(await state({...fixture(),conversation_id:'different-thread'}),'unexpected');
  assert.equal(await state({mapping:{},current_node:'x'}),'unexpected');
});
test('action uses plain thread navigation and rejects missing or wrong-route observations',async()=>{
  const helpers=helpersFor(fixture());
  assert.equal((await run({helpers,config:{thread_id:thread,message:'must not prefill'}})).state,'completed');
  const wrong={...helpers,page_info:async()=>({url:'https://chatgpt.com/c/wrong'}),goto_url:async()=>{}};
  assert.equal((await run({helpers:wrong,config:{thread_id:thread}})).state,'unexpected');
  assert.equal((await run({helpers:{...helpers,wait_for_response:async()=>null},config:{thread_id:thread}})).state,'unexpected');
  assert.equal((await run({helpers:{},config:{thread_id:thread}})).state,'unexpected');
});

const recap={channel:null,end_turn:false,status:'finished_successfully',
  content:{content_type:'reasoning_recap',content:'Worked for 10m 45s'},
  metadata:{reasoning_status:'reasoning_ended',finished_duration_sec:645}};
test('model-service reasoning recap is eligible without final text or end_turn',async()=>{
  assert.equal(await state(fixture({final:recap})),'completed');
  assert.equal(await state(fixture({final:{...recap,metadata:{reasoning_status:'reasoning_started'}}})),'unexpected');
  assert.equal(await state(fixture({final:{...recap,status:'in_progress'}})),'running');
  assert.equal(await state(fixture({final:recap,current:'newer'})),'unexpected');
});
test('recap alone does not authorize recovery during ongoing or unknown generation',async()=>{
  for(const [probe,expected] of [[{state:'READY',stop_visible:false},'completed'],
    [{state:'RUNNING',stop_visible:true},'running'],[{state:'NOT_READY',stop_visible:false},'unexpected'],
    [{state:'BLOCKED'},'unexpected'],[null,'unexpected']]){
    assert.equal(await state(fixture({final:recap}),probe),expected);
  }
});
function paginated(latest=recap){
  return {conversation_id:thread,current_node:'latest',messages:[
    {id:'old',author:{role:'user'}},
    {id:'old-final',author:{role:'assistant'},channel:'final',status:'finished_successfully',end_turn:true},
    {id:'user',author:{role:'user'}},
    {id:'thoughts',author:{role:'assistant'},channel:null,status:'finished_successfully',end_turn:false,
      content:{content_type:'thoughts'},metadata:{reasoning_status:'is_reasoning'}},
    {id:'latest',author:{role:'assistant'},...latest}
  ]};
}
test('observed paginated messages-array shape validates current recap, not older final',async()=>{
  assert.equal(await state(paginated()),'completed');
  const d=paginated();d.messages.push({id:'newer',author:{role:'user'}});d.current_node='newer';
  assert.equal(await state(d),'unexpected');
  d.current_node='latest';assert.equal(await state(d),'unexpected');
  assert.equal(await state(paginated({...recap,status:'in_progress'})),'running');
  const stale=paginated();stale.current_node='old-final';assert.equal(await state(stale),'unexpected');
});
test('actual response shape uses generation guard in read-only Action',async()=>{
  assert.equal(await state(paginated()),'completed');
  assert.equal(await state(paginated(),{state:'RUNNING',stop_visible:true}),'running');
});
