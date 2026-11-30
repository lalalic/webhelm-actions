import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {run,LAST_TURN_COPY_JS} from '../actions/_validate_last_turn_completed.mjs';

function fixture({copy=true, hidden=false, earlier=true, latest=true, codeCopy=false, userCopy=false}={}) {
  const button={getClientRects:()=>hidden?[]:[1],visibility:hidden?'hidden':'visible'};
  const last={querySelectorAll:s=>{
    assert.equal(s,'.turn-action-controls button[aria-label="Copy"], .turn-action-controls button[data-testid="copy-turn-action-button"]');
    return copy?[button]:[];
  }};
  const old={querySelectorAll:()=>[{getClientRects:()=>[1],visibility:'visible'}]};
  const region={querySelectorAll:()=>[...(earlier?[old]:[]),...(latest?[last]:[])]};
  // Other Copy controls must never be queried.
  const doc={querySelector:s=>s==='[aria-label="Conversation"]'?region:null,querySelectorAll:()=>{throw Error('not scoped to latest turn');}};
  return runInNewContext(LAST_TURN_COPY_JS,{document:doc,getComputedStyle:b=>({visibility:b.visibility})});
}

test('only a visible response Copy in the latest turn is accepted',()=>{
  assert.equal(fixture(),true);
  assert.equal(fixture({copy:false,earlier:true}),false);
  assert.equal(fixture({copy:false,codeCopy:true,userCopy:true}),false);
  assert.equal(fixture({hidden:true}),false);
  assert.equal(fixture({latest:false,earlier:false}),false);
});
test('completion gate navigates to plain thread URL and checks Copy',async()=>{
  let navigated,reads=0;
  const helpers={goto_url:async u=>{navigated=u;},wait_for_load:async()=>{},page_info:async()=>({url:navigated}),js:async source=>{assert.equal(source,LAST_TURN_COPY_JS);return ++reads===2;}};
  assert.equal(await run({helpers,config:{thread_id:'thread-123',message:'must not prefill'}}),true);
  assert.equal(navigated,'https://chatgpt.com/c/thread-123');
  assert.equal(reads,2);
});
