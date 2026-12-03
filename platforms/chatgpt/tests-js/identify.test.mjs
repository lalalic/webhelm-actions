import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateIds,matchesMarker,run} from '../actions/_identify.mjs';
const marker='4e817d1d-d7c9-44f2-a892-2631de1b03e9';
const a='12345678-abcd-4321-9876-0123456789ab',b='98765432-abcd-4321-9876-0123456789ab';
const row=id=>({key:'chatgpt:conversation:'+id,href:'/c/'+id});
const call=(args,path='/neo/link_test/shell')=>({author:{role:'assistant'},recipient:'api_tool.call_tool',content:{content_type:'code',text:JSON.stringify({path,args})}});
const user={author:{role:'user'},content:{parts:[marker]}};
const shell=call({command:'exec',args:{command:'webhelm chatgpt identify '+marker}});
const body=(id,messages=[user,shell])=>({conversation_id:id,messages});
test('strict identity matches latest structured shell or self call only',()=>{
  assert.equal(matchesMarker(body(a),a,marker),true);
  assert.equal(matchesMarker(body(a,[user,call({command:'self',args:{id:marker}},'/neo/link_test/chatgpt')]),a,marker),true);
  for(const messages of [[user],[user,{...shell,author:{role:'tool'}}],[shell,user],[user,shell,call({command:'exec',args:{command:'echo ok'}})],[user,call({command:'exec',args:{command:'echo webhelm chatgpt identify '+marker}})]])
    assert.equal(matchesMarker(body(a,messages),a,marker),false);
  assert.equal(matchesMarker(body(a),b,marker),false);
});
test('recents allow only consistent same-origin UUID rows',()=>{
  assert.deepEqual(candidateIds([row(a),row(a),{...row(b),href:'https://elsewhere.test/c/'+b},{...row(b),key:'wrong'},row(b)]),[a,b]);
});
test('action identifies exact evidence despite unreadable rows, rejects ambiguity',async()=>{
  for(const [matchB,unavailable,status] of [[false,false,'identified'],[true,false,'ambiguous'],[false,true,'identified']]){
    let current='https://chatgpt.com/';
    const result=await run({config:{id:marker},helpers:{
      goto_url:async url=>{current=url;},wait_for_load:async()=>{},page_info:async()=>({url:current}),js:async()=>[row(a),row(b)],
      wait_for_response:async({url,navigate})=>{
        current=navigate;
        const id=navigate.split('/').at(-1);
        if(id===b&&unavailable)return null;
        return {status:200,url:url+'?num_turns=10&include_has_versions=true',json:body(id,id===a||matchB?[user,shell]:[user])};
      }
    }});
    assert.equal(result.status,status);
    assert.equal(result.thread_id,status==='identified'?a:null);
    assert.equal(result.unavailable,unavailable?1:0);
  }
});

test('no exact marker remains inconclusive even if a recent row is unreadable',async()=>{
  let current='https://chatgpt.com/';
  const result=await run({config:{id:marker},helpers:{
    goto_url:async url=>{current=url;},wait_for_load:async()=>{},page_info:async()=>({url:current}),js:async()=>[row(a),row(b)],
    wait_for_response:async({url,navigate})=>{
      current=navigate;
      if(navigate.endsWith(b))return null;
      return {status:200,url,json:body(a,[user])};
    }
  }});
  assert.deepEqual(result,{status:'inconclusive',thread_id:null,checked:1,unavailable:1,reason:'marker_not_found_in_visible_recents'});
});
