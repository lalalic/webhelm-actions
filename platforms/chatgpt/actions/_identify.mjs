// Identify the caller using an exact, recent, structured tool-call marker.
// Never match user text, assistant prose, thought content or tool results.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKER=/^[A-Za-z0-9_-]{16,128}$/;
const ORIGIN='https://chatgpt.com';
// Both sidebar sections use a conversation key plus the same verified row
// link, but Pinned uses a different attribute from Recents.
export const RECENTS_JS=`(()=>{const rows=[...document.querySelectorAll('[data-pinned-content-tab-drop-key],[data-sidebar-chatgpt-conversation-key]')];return rows.map(row=>({section:row.hasAttribute('data-pinned-content-tab-drop-key')?'pinned':'recent',key:row.getAttribute('data-pinned-content-tab-drop-key')??row.getAttribute('data-sidebar-chatgpt-conversation-key'),href:row.querySelector('a[data-interactive-row-link][href]')?.getAttribute('href')}))})()`;

export function candidateIds(rows){
  if(!Array.isArray(rows))return [];
  const pinned=new Set(),recent=new Set();
  for(const row of rows){
    try{
      const url=new URL(row.href,ORIGIN);
      const id=url.pathname.match(/^\/c\/([^/]+)\/?$/)?.[1];
      if(url.origin!==ORIGIN||!UUID.test(id||'')||row.key!=='chatgpt:conversation:'+id)continue;
      if(row.section==='pinned')pinned.add(id);
      else if(row.section==='recent'||row.section===undefined)recent.add(id);
    }catch{}
  }
  const selected=[...pinned].slice(0,10);
  const seen=new Set(selected);
  for(const id of [...recent].filter(id=>!seen.has(id)).slice(0,10))selected.push(id);
  return selected;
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
  let ids=candidateIds(await helpers.js(RECENTS_JS));
  // A freshly loaded sidebar may hydrate asynchronously.
  if(!ids.length&&typeof helpers.wait==='function'){
    await helpers.wait(1);
    ids=candidateIds(await helpers.js(RECENTS_JS));
  }
  if(!ids.length)return {status:'unavailable',thread_id:null,checked:0,reason:'recents_unavailable'};
  const matches=[];
  let checked=0,unavailable=0;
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
  // Best effort within bounded Pinned and Recents. An exact fresh marker is positive
  // evidence even if another row is unavailable; two observed matches
  // remain ambiguous. Report partial coverage explicitly.
  if(matches.length>1)return {status:'ambiguous',thread_id:null,checked,unavailable};
  if(matches.length===1)return {
    status:'identified',thread_id:matches[0],thread_url:ORIGIN+'/c/'+matches[0],
    verified_by:'tool_call_marker',checked,unavailable
  };
  return {status:'inconclusive',thread_id:null,checked,unavailable,
    reason:'marker_not_found_in_visible_recents'};
}
