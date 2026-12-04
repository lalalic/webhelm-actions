import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { stopConversation,STOP_STATE_JS,stopClickJS,STOP_COMPOSER_READY_JS } from '../runtime/webmcp-stop.mjs';

const id='fixture-thread',url='https://chatgpt.com/c/'+id;
function fixture({native=false,done=false,route=url,uncertain=false,control='ready',finishDuringDiscovery=false}={}){
  let stops=0,stopped=done,nativeCalls=0;
  const h={
    page_info:async()=>({url:route}),
    js:async source=>{
      if(source===STOP_STATE_JS)return stopped?'absent':control;
      if(source===stopClickJS(id)){stops++;stopped=true;return 'clicked';}
      if(source===STOP_COMPOSER_READY_JS)return stopped;
      return {state:stopped?'READY':'RUNNING',stop_visible:!stopped};
    },
    sleep:async()=>{},
    webmcp:{
      tools:async()=>{
        if(finishDuringDiscovery)stopped=true;
        return native?[{name:'stop_conversation',inputSchema:{type:'object'}}]:[];
      },
      stop_conversation:async()=>{
        nativeCalls++;stopped=true;
        if(uncertain)throw Error('lost receipt');
        return {};
      },
    },
  };
  return {h,calls:()=>({stops,nativeCalls})};
}
for(const [name,options,provider] of [
  ['DOM fallback',{},'dom'],
  ['native preferred',{native:true},'native'],
  ['uncertain native verified by observation without DOM duplicate',{native:true,uncertain:true},'native'],
]){
  test(name,async()=>{
    const f=fixture(options);
    assert.deepEqual(await stopConversation(f.h,{thread_id:id}),{status:'stopped',thread_id:id,provider});
    assert.deepEqual(f.calls(),{stops:provider==='dom'?1:0,nativeCalls:provider==='native'?1:0});
  });
}
for(const options of [{done:true},{finishDuringDiscovery:true}]){
  test('naturally completed: '+JSON.stringify(options),async()=>{
    const f=fixture(options);
    assert.equal((await stopConversation(f.h,{thread_id:id})).status,'already_stopped');
    assert.deepEqual(f.calls(),{stops:0,nativeCalls:0});
  });
}
for(const options of [{route:'https://chatgpt.com/c/other'},{control:'disabled'},{control:'ambiguous'}]){
  test('fails closed: '+JSON.stringify(options),async()=>{
    const f=fixture(options);
    await assert.rejects(stopConversation(f.h,{thread_id:id}));
    assert.deepEqual(f.calls(),{stops:0,nativeCalls:0});
  });
}
test('DOM stop control exactly once; disabled, hidden, duplicate are not clicked',()=>{
  let clicks=0;
  const button=(disabled=false,hidden=false)=>({disabled,getClientRects:()=>hidden?[]:[{}],
    getAttribute:k=>k==='data-testid'?'stop-button':null,closest:()=>null,click:()=>clicks++});
  const run=(buttons,pathname='/c/'+id)=>vm.runInNewContext(stopClickJS(id),{
    document:{querySelectorAll:()=>buttons},location:{origin:'https://chatgpt.com',pathname,search:''},
    getComputedStyle:()=>({visibility:'visible'})});
  assert.equal(run([button(true)]),'disabled');
  assert.equal(run([button(false,true)]),'absent');
  assert.equal(run([button(),button()]),'ambiguous');
  assert.equal(run([button()],'/c/another-thread'),'wrong_route');
  assert.equal(clicks,0);
  assert.equal(run([button()]),'clicked');
  assert.equal(clicks,1);
});
