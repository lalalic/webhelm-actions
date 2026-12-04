import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { THREAD_STATE_JS, run } from '../actions/_get_thread_state.mjs';

const node=(attrs={},text='',visible=true)=>({
  innerText:text, getAttribute:k=>attrs[k]??null,
  getClientRects:()=>visible?[{}]:[],
  closest:s=>s.startsWith('[hidden]')?null:null,
  matches:()=>false,querySelector:()=>null,querySelectorAll:()=>[],
});
function fixture({label='',id='',message='',hidden=false,role='',copy=false,composer=false,stop=false,disabled=false,ariaDisabled=false,inMessage=false}={}){
  const control=node({'data-testid':id,'aria-disabled':ariaDisabled?'true':null},label,!hidden);
  control.disabled=disabled;
  control.closest=s=>s==='[data-message-author-role]'&&inMessage?node():null;
  const main=node();
  const panel=node({},message);panel.parentElement=main;control.parentElement=panel;
  const last=node({'data-message-author-role':role});
  const turn=node();
  last.closest=s=>s.startsWith('[hidden]')?null:turn;
  const cp=node({'data-testid':'copy-turn-action-button'});
  turn.querySelectorAll=()=>copy?[cp]:[];
  main.querySelectorAll=s=>s==='[data-message-author-role]'?(role?[last]:[]):[
    ...(label||id?[control]:[]),...(stop?[node({'data-testid':'stop-button'})]:[])
  ];
  main.querySelector=s=>s.includes('#prompt-textarea')&&composer?node():null;
  return vm.runInNewContext(THREAD_STATE_JS,{document:{querySelector:()=>main},getComputedStyle:()=>({visibility:'visible'})});
}
for(const [name,options,state] of [
  ['temporary limit',{label:'Try again',message:'A temporary limit is preventing this chat from loading. Try again later.'},'rate-limit'],
  ['disabled retry without English error text',{label:'Try again',disabled:true},'rate-limit'],
  ['aria-disabled retry',{label:'Try again',ariaDisabled:true},'rate-limit'],
  ['disabled retry with composer',{label:'Try again',disabled:true,composer:true},'unexpected'],
  ['disabled retry inside message',{label:'Try again',disabled:true,inMessage:true},'unexpected'],
  ['hidden disabled retry',{label:'Try again',disabled:true,hidden:true},'unexpected'],
  ['maximum',{label:'Start a new chat',message:'You have reached the maximum length for this conversation.'},'maximum'],
  ['stream timeout',{label:'Retry',message:'Error in message stream'},'timeout'],
  ['generic load failure',{label:'Try again',message:'Could not load this ChatGPT conversation'},'unexpected'],
  ['conversation not found',{label:'Try again',message:'Conversation not found'},'unexpected'],
  ['retry alone',{label:'Try again'},'unexpected'],
  ['hidden retry',{label:'Try again',hidden:true,message:'A temporary limit is preventing this chat from loading.'},'unexpected'],
  ['empty',{},'unexpected'],
]) test(name,()=>assert.equal(fixture(options).state,state));

const thread='test-thread', url='https://chatgpt.com/c/'+thread;
const api='https://chatgpt.com/backend-api/conversations/'+thread;
const final={author:{role:'assistant'},channel:'final',end_turn:true,status:'finished_successfully'};
const recap={author:{role:'assistant'},status:'finished_successfully',end_turn:false,
  content:{content_type:'reasoning_recap'},metadata:{reasoning_status:'reasoning_ended'}};
const pending={author:{role:'assistant'},status:'in_progress'};
function conversation(latest){return {conversation_id:thread,current_node:'latest',messages:[
  {id:'user',author:{role:'user'}},{id:'latest',...latest}
]};}
function helpers(latest,probe={state:'READY',stop_visible:false},dom={state:'unexpected'}){
  return {page_info:async()=>({url}),wait_for_response:async options=>{
    assert.equal(options.navigate,url);
    return latest?{status:200,url:api,json:conversation(latest)}:null;
  },wait_for_load:async()=>{},js:async source=>source===THREAD_STATE_JS?dom:probe};
}
for(const [name,latest,probe,dom,expected] of [
  ['final without Copy',final,undefined,undefined,'completed'],
  ['recap without Copy',recap,undefined,undefined,'completed'],
  ['recap still running',recap,{state:'RUNNING',stop_visible:true},undefined,'running'],
  ['recap not ready',recap,{state:'NOT_READY',stop_visible:false},undefined,'unexpected'],
  ['network in progress',pending,undefined,undefined,'running'],
  ['failed without Retry',{...final,status:'failed'},undefined,undefined,'unexpected'],
  ['network failure plus Stop',null,{state:'RUNNING',stop_visible:true},undefined,'unexpected'],
  ['DOM rate-limit despite final',final,undefined,{state:'rate-limit'},'rate-limit'],
  ['DOM error without network',null,undefined,{state:'maximum'},'maximum'],
])test(name,async()=>assert.equal((await run({config:{thread_id:thread},helpers:helpers(latest,probe,dom)})).state,expected));
test('wrong route cannot return completion',async()=>{
  const h=helpers(final);h.page_info=async()=>({url:'https://chatgpt.com/c/other'});
  assert.equal((await run({config:{thread_id:thread},helpers:h})).state,'unexpected');
});
test('browser failure is unexpected',async()=>{
  const result=await run({config:{thread_id:thread},helpers:{page_info:async()=>{throw Error('deadline')}}});
  assert.equal(result.state,'unexpected');
});

for(const state of ['timeout','maximum','rate-limit'])test('DOM '+state+' returns before network observer',async()=>{
  const h=helpers(final,undefined,{state});
  h.wait_for_response=async()=>assert.fail('network must not run for decisive DOM');
  const result=await run({config:{thread_id:thread},helpers:h});
  assert.equal(result.state,state);
});
test('DOM is inspected before network and again after navigation',async()=>{
  const h=helpers(final);
  const order=[];
  h.js=async()=>{order.push('dom');return {state:order.length===3?'rate-limit':'unexpected'};};
  const observe=h.wait_for_response;
  h.wait_for_response=async options=>{order.push('network');return observe(options);};
  assert.equal((await run({config:{thread_id:thread},helpers:h})).state,'rate-limit');
  assert.deepEqual(order,['dom','network','dom']);
});
