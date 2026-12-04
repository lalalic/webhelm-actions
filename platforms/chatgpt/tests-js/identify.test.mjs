import test from 'node:test';
import assert from 'node:assert/strict';
import {RECENTS_JS,candidateIds,candidatePlan,matchesMarker,run} from '../actions/_identify.mjs';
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
test('both sidebar sections discover keyed links, including pinned-only conversations',()=>{
  const create=(key,href,pinned)=>({
    hasAttribute(name){return pinned&&name==='data-pinned-content-tab-drop-key';},
    getAttribute(name){return name===(pinned?'data-pinned-content-tab-drop-key':'data-sidebar-chatgpt-conversation-key')?key:null;},
    querySelector(selector){assert.equal(selector,'a[data-interactive-row-link][href]');return {getAttribute:()=>href};},
    matches(){return false;},querySelectorAll(){return [];}
  });
  const doc={querySelectorAll(selector){
    assert.equal(selector,'[data-pinned-content-tab-drop-key],[data-sidebar-chatgpt-conversation-key]');
    return [create(row(a).key,row(a).href,false),create(row(b).key,row(b).href,true)];
  }};
  const rows=Function('document','return '+RECENTS_JS)(doc);
  assert.deepEqual(rows.map(r=>r.section),['recent','pinned']);
  assert.deepEqual(candidateIds(rows),[b,a]);
});
test('pinned and recent bounds are independent, deduplicated, and key-validated',()=>{
  const ids=Array.from({length:23},(_,i)=>'12345678-abcd-4321-9876-'+String(i).padStart(12,'0'));
  const pinned=ids.slice(0,11).map(id=>({...row(id),section:'pinned'}));
  const recent=[...ids.slice(0,2),...ids.slice(11)].map(id=>({...row(id),section:'recent'}));
  const input=[...recent,{...row(b),section:'pinned',key:'wrong'},...pinned];
  assert.deepEqual(candidateIds(input),[...ids.slice(0,10),...ids.slice(11,21)]);
});
test('pinned-only marker is identified from the network receipt',async()=>{
  let current='https://chatgpt.com/';
  const result=await run({config:{id:marker},helpers:{
    goto_url:async url=>{current=url;},wait_for_load:async()=>{},page_info:async()=>({url:current}),
    js:async()=>[{...row(b),section:'pinned'},{...row(a),section:'recent'}],
    wait_for_response:async({url,navigate})=>{
      current=navigate;
      const id=navigate.split('/').at(-1);
      return {status:200,url,json:body(id,id===b?[user,shell]:[user])};
    }
  }});
  assert.equal(result.status,'identified');
  assert.equal(result.thread_id,b);
  assert.equal(result.checked,2);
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

test('loading candidates take priority across both sidebar sections and before caps',()=>{
  const ids=Array.from({length:12},(_,i)=>'12345678-abcd-4321-9876-'+String(i).padStart(12,'0'));
  const rows=ids.map(id=>({...row(id),section:'pinned'}));
  rows.at(-1).loading=true;
  rows.push({...row(b),section:'recent',loading:true});
  rows.push({...row(ids[0]),section:'recent',loading:true});
  rows.push({...row(a),section:'pinned',loading:true,key:'wrong'});
  const plan=candidatePlan(rows);
  assert.deepEqual(plan.running,[ids[0],ids[11],b]);
  assert.equal(plan.fallback.length,8);
  assert.equal(new Set(candidateIds(rows)).size,11);
});
test('visible explicit progress indicator is a hint, hidden spinner is ignored',()=>{
  const mk=(visible)=>({hasAttribute:()=>false,getAttribute:()=>row(a).key,matches:()=>false,
    querySelector:()=>({getAttribute:()=>row(a).href}),
    querySelectorAll:()=>[{getClientRects:()=>visible?[{}]:[]}]});
  const evaluate=Function('document','getComputedStyle','return '+RECENTS_JS);
  const result=evaluate({querySelectorAll:()=>[mk(true),mk(false)]},()=>({visibility:'visible'}));
  assert.deepEqual(result.map(x=>x.loading),[true,false]);
});
test('running tier matches first and only falls back when no exact marker exists',async()=>{
  const c='98765432-abcd-4321-9876-0123456789ac';
  for(const [matching,expected,order] of [
    [[b],'identified',[b,c]],
    [[b,c],'ambiguous',[b,c]],
    [[a],'identified',[b,c,a]],
    [[], 'inconclusive',[b,c,a]]
  ]){
    let current='https://chatgpt.com/';
    const visited=[];
    const receipt=await run({config:{id:marker},helpers:{
      goto_url:async url=>{current=url;},wait_for_load:async()=>{},page_info:async()=>({url:current}),
      js:async()=>[{...row(a),section:'pinned'},{...row(b),section:'recent',loading:true},{...row(c),section:'recent',loading:true}],
      wait_for_response:async({url,navigate})=>{
        current=navigate;const id=navigate.split('/').at(-1);visited.push(id);
        return {status:200,url,json:body(id,matching.includes(id)?[user,shell]:[user])};
      }
    }});
    assert.deepEqual(visited,order);
    assert.equal(receipt.status,expected);
    if(expected==='identified')assert.equal(receipt.thread_id,matching[0]);
    if(order.length===2)assert.equal(receipt.unchecked,1);
  }
});

test('identify opens a collapsed sidebar once before scanning and waits for hydration',async()=>{
  const {prepareSidebar,SIDEBAR_STATE_JS,OPEN_SIDEBAR_JS}=await import('../actions/_identify.mjs');
  let ticks=0,opens=0;
  const plan=await prepareSidebar({
    wait:async()=>{ticks++},
    js:async code=>{
      if(code===SIDEBAR_STATE_JS)return ticks<2?'false':'true';
      if(code===OPEN_SIDEBAR_JS){opens++;return true}
      if(code===RECENTS_JS)return ticks>=4?[row(a)]:[];
      throw Error('unexpected operation');
    }
  });
  assert.equal(opens,1);
  assert.equal(ticks,4);
  assert.deepEqual(plan,{running:[],fallback:[a]});
});
test('already-open sidebar is not toggled',async()=>{
  const {prepareSidebar,SIDEBAR_STATE_JS}=await import('../actions/_identify.mjs');
  assert.deepEqual(await prepareSidebar({
    wait:async()=>{throw Error('unexpected wait')},
    js:async code=>{
      if(code===SIDEBAR_STATE_JS)return 'true';
      if(code===RECENTS_JS)return [row(a)];
      throw Error('unexpected toggle');
    }
  }),{running:[],fallback:[a]});
});
test('failed shortcut does not scan hidden rows or repeatedly toggle',async()=>{
  const {prepareSidebar,SIDEBAR_STATE_JS,OPEN_SIDEBAR_JS}=await import('../actions/_identify.mjs');
  let opens=0;
  const plan=await prepareSidebar({
    wait:async()=>{},
    js:async code=>{
      if(code===SIDEBAR_STATE_JS)return 'false';
      if(code===OPEN_SIDEBAR_JS){opens++;return true}
      return [row(a)];
    }
  });
  assert.equal(opens,1);
  assert.deepEqual(plan,{running:[],fallback:[]});
});
