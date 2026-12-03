// Identify the caller using an exact, recent, structured tool-call marker.
// Never match user text, assistant prose, thought content or tool results.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKER=/^[A-Za-z0-9_-]{16,128}$/;
const ORIGIN='https://chatgpt.com';
// Both sidebar sections use a conversation key plus the same verified row
// link, but Pinned uses a different attribute from Recents.
// Loading is only a scheduling hint, never evidence of conversation identity.
// Prefer explicit busy/progress/spinner markers over title text or arbitrary
// CSS animations. The actual active sidebar variant still needs live validation.
export const RECENTS_JS=`(()=>{const selector='[aria-busy="true"],[role="progressbar"],[data-testid="loading-spinner"],.animate-spin';const rows=[...document.querySelectorAll('[data-pinned-content-tab-drop-key],[data-sidebar-chatgpt-conversation-key]')];return rows.map(row=>({section:row.hasAttribute('data-pinned-content-tab-drop-key')?'pinned':'recent',key:row.getAttribute('data-pinned-content-tab-drop-key')??row.getAttribute('data-sidebar-chatgpt-conversation-key'),href:row.querySelector('a[data-interactive-row-link][href]')?.getAttribute('href'),loading:[...(row.matches(selector)?[row]:[]),...row.querySelectorAll(selector)].some(e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden')}))})()`;

export function candidatePlan(rows){
  if(!Array.isArray(rows))return {running:[],fallback:[]};
  const pinned=new Set(),recent=new Set(),loading=new Set();
  for(const row of rows){
    try{
      const url=new URL(row.href,ORIGIN);
      const id=url.pathname.match(/^\/c\/([^/]+)\/?$/)?.[1];
      if(url.origin!==ORIGIN||!UUID.test(id||'')||row.key!=='chatgpt:conversation:'+id)continue;
      if(row.section==='pinned')pinned.add(id);
      else if(row.section==='recent'||row.section===undefined)recent.add(id);
      else continue;
      if(row.loading===true)loading.add(id);
    }catch{}
  }
  const prioritize=ids=>[...ids].sort((a,b)=>Number(loading.has(b))-Number(loading.has(a)));
  const selected=prioritize(pinned).slice(0,10);
  const seen=new Set(selected);
  for(const id of prioritize(recent).filter(id=>!seen.has(id)).slice(0,10))selected.push(id);
  return {running:selected.filter(id=>loading.has(id)),fallback:selected.filter(id=>!loading.has(id))};
}
export function candidateIds(rows){
  const {running,fallback}=candidatePlan(rows);
  return [...running,...fallback];
}
export function matchesMarker(conversation,threadId,marker){
  if(!MARKER.test(marker)||!UUID.test(threadId)||conversation?.conversation_id!==threadId||
    conversation.is_temporary_chat===true||!Array.isArray(conversation.messages))return false;
  const messages=conversation.messages;
  const userIndex=messages.findLastIndex(m=>m?.author?.role==='user');
  if(userIndex<0)return false;
  const call=messages.slice(userIndex+1).findLast(m=>m?.author?.role==='assistant'&&
    m.recipient==='api_tool.call_tool'&&m.content?.content_type==='code');
  if(!call||typeof call.content.text!=='string'||call.content.text.length>65536)return false;
  let data;
  try{data=JSON.parse(call.content.text);}catch{return false;}
  const path=data?.path;
  const args=data?.args;
  if(typeof path!=='string'||!args||typeof args!=='object')return false;
  if(/^\/neo\/[^/]+\/chatgpt$/.test(path))
    return args.command==='self'&&args.args?.id===marker;
  if(/^\/neo\/[^/]+\/shell$/.test(path))
    return args.command==='exec'&&args.args?.command==='webhelm chatgpt identify '+marker;
  return false;
}

export async function run({helpers,config={}}){
  const marker=config.id;
  if(typeof marker!=='string'||!MARKER.test(marker))
    throw Error('identify requires a unique 16–128 character marker (letters, digits, underscores, hyphens)');
  await helpers.goto_url(ORIGIN+'/');
  await helpers.wait_for_load();
  if(new URL((await helpers.page_info()).url).origin!==ORIGIN)
    throw Error('ChatGPT landing page unavailable');
  let plan=candidatePlan(await helpers.js(RECENTS_JS));
  // A freshly loaded sidebar may hydrate asynchronously.
  if(!plan.running.length&&!plan.fallback.length&&typeof helpers.wait==='function'){
    await helpers.wait(1);
    plan=candidatePlan(await helpers.js(RECENTS_JS));
  }
  if(!plan.running.length&&!plan.fallback.length)return {status:'unavailable',thread_id:null,checked:0,reason:'recents_unavailable'};
  const matches=[];
  let checked=0,unavailable=0;
  for(const ids of [plan.running,plan.fallback]){
    for(const id of ids){
      const url=ORIGIN+'/backend-api/conversations/'+id;
      const navigate=ORIGIN+'/c/'+id;
      try{
        const observed=await helpers.wait_for_response({url,navigate,timeout_ms:8000});
        const actual=new URL((await helpers.page_info()).url);
        const responseUrl=new URL(observed?.url||'about:blank');
        if(observed?.status!==200||responseUrl.origin!==ORIGIN||
          responseUrl.pathname!==new URL(url).pathname||actual.origin!==ORIGIN||
          actual.pathname!=='/c/'+id||observed.json?.conversation_id!==id||
          !Array.isArray(observed.json.messages)){
          unavailable++;continue;
        }
        checked++;
        if(matchesMarker(observed.json,id,marker))matches.push(id);
      }catch{unavailable++;}
    }
    // A fresh marker is required. Check the entire active tier for ambiguity,
    // but do not inspect idle history once a running-tier match exists.
    if(matches.length)break;
  }
  // Best effort within bounded Pinned and Recents. An exact fresh marker is positive
  // evidence even if another row is unavailable; two observed matches
  // remain ambiguous. Report partial coverage explicitly.
  const remaining=plan.running.length+plan.fallback.length-checked-unavailable;
  const coverage=remaining>0?{unchecked:remaining}:{};
  if(matches.length>1)return {status:'ambiguous',thread_id:null,checked,unavailable,...coverage};
  if(matches.length===1)return {
    status:'identified',thread_id:matches[0],thread_url:ORIGIN+'/c/'+matches[0],
    verified_by:'tool_call_marker',checked,unavailable,...coverage
  };
  return {status:'inconclusive',thread_id:null,checked,unavailable,
    reason:'marker_not_found_in_visible_recents'};
}
