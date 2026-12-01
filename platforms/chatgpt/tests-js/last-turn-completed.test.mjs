import test from 'node:test';
import assert from 'node:assert/strict';
import {run,lastTurnCompleted} from '../actions/_validate_last_turn_completed.mjs';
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
test('empty final response on latest active user branch is a valid terminal turn',()=>{
  assert.equal(lastTurnCompleted(fixture(),thread),true);
  assert.equal(lastTurnCompleted(fixture({includeOld:false}),thread),true);
});
test('running tool/analysis, new user, stale branch, unsuccessful or ambiguous state fail closed',()=>{
  for(const current of ['user','analysis','tool','pending','newer','missing'])assert.equal(lastTurnCompleted(fixture({current}),thread),false,current);
  for(const final of [{status:'in_progress'},{status:'failed'},{end_turn:false},{channel:'analysis'},{author:{role:'tool'}}])
    assert.equal(lastTurnCompleted(fixture({final}),thread),false);
  const cycle=fixture();cycle.mapping.tool.parent='tool';assert.equal(lastTurnCompleted(cycle,thread),false);
  assert.equal(lastTurnCompleted(fixture(),'different-thread'),false);
  assert.equal(lastTurnCompleted({mapping:{},current_node:'x'},thread),false);
});
test('action arms observer before plain thread navigation, uses no DOM or prompt',async()=>{
  const helpers={wait_for_response:async options=>{
    assert.deepEqual(options,{url,navigate:'https://chatgpt.com/c/'+thread,timeout_ms:15000});
    return {status:200,url:url+'?num_turns=10&include_has_versions=true',json:fixture()};
  },page_info:async()=>({url:'https://chatgpt.com/c/'+thread})};
  assert.equal(await run({helpers,config:{thread_id:thread,message:'must not prefill'}}),true);
  assert.equal(await run({helpers:{...helpers,page_info:async()=>({url:'https://chatgpt.com/c/wrong'})},config:{thread_id:thread}}),false);
  assert.equal(await run({helpers:{...helpers,wait_for_response:async()=>null},config:{thread_id:thread}}),false);
  assert.equal(await run({helpers:{},config:{thread_id:thread}}),false);
});
