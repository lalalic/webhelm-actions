import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {LATEST_CHAT_JS,getLatestChatFromSidebar,newSidebarCandidate} from '../actions/_sidebar-chat.mjs';

const id='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
function fixture({dot=false,key=id,href='/c/'+id,empty=false}={}) {
  const link={getAttribute:k=>k==='href'?href:k==='aria-label'?'Latest':null};
  const marker={closest:()=>null,getBoundingClientRect:()=>({width:8,height:8})};
  const row={getAttribute:()=> 'chatgpt:conversation:'+key,
    querySelector:s=>{assert.equal(s,'a[data-interactive-row-link][href]');return link},
    querySelectorAll:()=>dot?[marker]:[]};
  return {js:async source=>JSON.parse(JSON.stringify(vm.runInNewContext(source,{
    URL,location:{origin:'https://chatgpt.com'},
    document:{querySelector:s=>{assert.equal(s,'[data-sidebar-chatgpt-conversation-key]');return empty?null:row}},
    getComputedStyle:()=>({backgroundColor:'rgb(53, 127, 255)',borderRadius:'9999px',opacity:'1',visibility:'visible'}),
  })))};
}
test('latest Recents row returns its durable href and optional blue dot',async()=>{
  assert.equal(LATEST_CHAT_JS.includes('data-sidebar-chatgpt-conversation-key'),true);
  assert.deepEqual(await getLatestChatFromSidebar(fixture({dot:true})),{
    thread_id:id,thread_url:'https://chatgpt.com/c/'+id,title:'Latest',has_dot:true});
  assert.equal((await getLatestChatFromSidebar(fixture())).has_dot,false);
});
test('missing sidebar, inconsistent identity or foreign link fails closed',async()=>{
  for(const options of [{empty:true},{key:other},{href:'https://example.com/c/'+id}])
    assert.equal(await getLatestChatFromSidebar(fixture(options)),null);
  assert.equal(await getLatestChatFromSidebar({js:async()=>{throw Error('DOM unavailable')}}),null);
});
test('only a changed latest ID is a candidate, regardless of dot',()=>{
  const before={thread_id:other},after={thread_id:id,has_dot:true};
  assert.equal(newSidebarCandidate(before,after),after);
  assert.equal(newSidebarCandidate(after,after),null);
  assert.equal(newSidebarCandidate(null,after),null);
  assert.equal(newSidebarCandidate(before,null),null);
});
