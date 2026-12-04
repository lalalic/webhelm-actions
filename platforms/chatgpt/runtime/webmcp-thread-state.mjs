import { targetUrl, sameChatGPTThreadRoute } from '../actions/_action-common.mjs';
import { PROBE_JS } from './chatgpt-probe.mjs';

// Only inspect visible controls. Never click, prefill or send.
export function inspectThread() {
  const visible = e => !!e && e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden],[aria-hidden="true"]');
  const main = document.querySelector('main');
  if (!main) return {state:'unexpected', evidence:'main_missing'};
  const controls = [...main.querySelectorAll('button,a,[role="button"]')].filter(visible);
  const label = e => [e.getAttribute('aria-label'),e.getAttribute('title'),e.innerText]
    .map(x=>(x||'').trim());
  const matches = (e,re) => label(e).some(x=>re.test(x));
  // Error text must be outside authored messages or inside an explicit error
  // control container. Never classify quoted instructions as a page error.
  const nearError = (e,re) => {
    for(let p=e.parentElement;p&&p!==main;p=p.parentElement){
      if(p.matches('[data-message-author-role]') || p.querySelector('[data-message-author-role]')) break;
      if(visible(p) && re.test(p.innerText||'')) return true;
    }
    return false;
  };
  const retry = controls.filter(e=>matches(e,/^(try again|retry)$/i));
  const fresh = controls.filter(e=>matches(e,/^start (a )?new chat$/i));
  if(fresh.some(e=>nearError(e,/maximum (length|number of messages)|conversation (is )?too long|reached the (maximum|limit)/i)))
    return {state:'maximum',evidence:'maximum_new_chat'};
  // A disabled page-level retry with no composer is a decisive temporary
  // unavailability signal, even if the localized error wording changes.
  const disabledRetry = retry.some(e=>
    (e.disabled===true || e.getAttribute('aria-disabled')==='true') &&
    !e.closest('[data-message-author-role]'));
  if(disabledRetry && !main.querySelector('#prompt-textarea,[contenteditable="true"]'))
    return {state:'rate-limit',evidence:'disabled_retry_control'};
  if(retry.some(e=>nearError(e,/temporary limit is preventing this chat from loading/i)))
    return {state:'rate-limit',evidence:'temporary_limit_retry'};
  if(retry.some(e=>nearError(e,/network error|error in message stream|stream (timed out|timeout)|request timed out|something went wrong (while|generating)|error generating/i)))
    return {state:'timeout',evidence:'response_error_retry'};
  return {state:'unexpected',evidence:'no_decisive_control'};
}

export const THREAD_STATE_JS = '('+inspectThread.toString()+')()';

// Explicit in-progress evidence must belong to the latest active branch.
export function activeMessage(conversation,id){
  if(!conversation||typeof conversation!=='object')return null;
  const reported=conversation.conversation_id??conversation.id;
  if(reported!=null&&reported!==id)return null;
  const current=conversation.current_node;
  if(typeof current!=='string'||!current)return null;
  if(Array.isArray(conversation.messages)){
    const messages=conversation.messages;
    const latest=messages.at(-1);
    if(latest?.id!==current||messages.filter(m=>m?.id===current).length!==1||
      !messages.slice(0,-1).some(m=>m?.author?.role==='user'))return null;
    return latest;
  }
  const mapping=conversation.mapping;
  if(!mapping||typeof mapping!=='object'||Array.isArray(mapping)||!Object.hasOwn(mapping,current))return null;
  const latest=mapping[current]?.message;
  const seen=new Set();
  let node=current;
  while(typeof node==='string'&&node&&!seen.has(node)&&Object.hasOwn(mapping,node)){
    seen.add(node);
    const entry=mapping[node];
    if(!entry||typeof entry!=='object')return null;
    if(node!==current&&entry?.message?.author?.role==='user')return latest;
    node=entry?.parent;
  }
  return null;
}

// Classify the latest active assistant message using the existing network
// semantics. A reasoning recap needs a live READY/Stop guard.
function completionEvidence(message){
  if(message?.author?.role!=='assistant'||message.status!=='finished_successfully')return null;
  if(message.channel==='final'&&message.end_turn===true)return 'final';
  if(message.content?.content_type==='reasoning_recap'&&
    message.metadata?.reasoning_status==='reasoning_ended')return 'reasoning_recap';
  return null;
}

// WebMCP is optional. Accept only a selected, authenticated, durable
// conversation and explicit latest-message evidence. A ready composer or
// an idle phase alone does not prove that the last turn completed.
export function nativeConversationState(raw,id){
  let value=raw;
  if(Array.isArray(raw?.content)){
    if(raw.content.length!==1||raw.content[0]?.type!=='text')return null;
    try{value=JSON.parse(raw.content[0].text);}catch{return null;}
  }
  if(value?.conversationId!==id||value.authenticated!==true||
    value.temporaryChat!==false||value.navigationPending!==false||
    !Array.isArray(value.messages))return null;
  return value;
}

async function observeNativeTurn(helpers,id,same){
  if(typeof helpers.webmcp?.get_conversation_state!=='function')return null;
  try{
    const state=nativeConversationState(await helpers.webmcp.get_conversation_state(
      {},{discovery_ms:500,timeout_ms:1500}),id);
    if(!state||!await same())return null;
    const probe=await helpers.js(PROBE_JS);
    if(!await same())return null;
    // The native state identifies the selected conversation; the existing
    // live Stop guard independently establishes ongoing generation.
    if(state.messages.some(m=>(m?.author?.role??m?.role)==='user')&&probe?.state==='RUNNING'&&probe.stop_visible===true)
      return {state:'running',evidence:'active_branch_stop_control'};
    // Only use completion when the provider actually exposes equivalent
    // terminal fields. Unknown or truncated schemas fall back to network.
    if(state.messageCount!==state.messages.length)return null;
    const messages=state.messages;
    const latest=messages.at(-1);
    if(!messages.slice(0,-1).some(m=>m?.author?.role==='user'))return null;
    const kind=completionEvidence(latest);
    if(latest?.author?.role==='assistant'&&latest.status==='in_progress')
      return {state:'running',evidence:'active_message_in_progress'};
    if(kind&&state.operation===null&&state.composer?.pendingSubmit===false&&
      probe?.state==='READY'&&probe.stop_visible===false)
      return {state:'completed',evidence:kind};
    return null;
  }catch{return null;}
}

async function observeLatestTurn(helpers,id){
  if(typeof helpers.wait_for_response!=='function')return null;
  const expected=targetUrl({thread_id:id});
  const url=new URL('/backend-api/conversations/'+encodeURIComponent(id),'https://chatgpt.com').href;
  const same=async()=>{
    const page=(await helpers.page_info()).url;
    return sameChatGPTThreadRoute(expected,page)&&!new URL(page).search;
  };
  try{
    const response=await helpers.wait_for_response({url,navigate:expected,timeout_ms:15000});
    if(response?.status!==200)return null;
    const actual=new URL(response.url);
    if(actual.origin!==new URL(url).origin||actual.pathname!==new URL(url).pathname||!await same())return null;
    const latest=activeMessage(response.json,id);
    if(!latest)return {state:'unexpected',evidence:'no_decisive_state'};
    const kind=completionEvidence(latest);
    if(kind==='final')return {state:'completed',evidence:kind};
    if(latest.author?.role==='assistant'&&latest.status==='in_progress')
      return {state:'running',evidence:'active_message_in_progress'};
    await helpers.wait_for_load();
    const probe=await helpers.js(PROBE_JS);
    if(!await same())return null;
    if(kind==='reasoning_recap'&&probe?.state==='READY'&&probe.stop_visible===false)
      return {state:'completed',evidence:kind};
    if(probe?.state==='RUNNING'&&probe.stop_visible===true)
      return {state:'running',evidence:'active_branch_stop_control'};
    return {state:'unexpected',evidence:'no_decisive_state'};
  }catch{return null;}
}

export async function getThreadState(helpers,{thread_id}={}){
  const id=String(thread_id||'').trim();
  if(!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('valid thread_id required');
  const expected=targetUrl({thread_id:id});
  const same=async()=>{const {url}=await helpers.page_info();return sameChatGPTThreadRoute(expected,url)&&!new URL(url).search;};
  try {
    // Inspect the requested page first. The existing network helper couples
    // its observer with navigation and has no cancellation API. Only invoke
    // it after the DOM gate, so an error page never waits for a JSON timeout.
    if(!await same())await helpers.goto_url(expected);
    await helpers.wait_for_load();
    const errorState=async()=>{
      if(!await same())return {state:'unexpected',evidence:'thread_route_mismatch'};
      const dom=await helpers.js(THREAD_STATE_JS);
      if(!await same())return {state:'unexpected',evidence:'thread_route_mismatch'};
      return ['timeout','maximum','rate-limit'].includes(dom?.state)?dom:null;
    };
    const first=await errorState();
    if(first)return first;
    const native=await observeNativeTurn(helpers,id,same);
    if(native){
      const next=await errorState();
      if(next)return next;
      return native;
    }
    const observed=await observeLatestTurn(helpers,id);
    await helpers.wait_for_load();
    // Recheck after network navigation: the page may have changed state.
    const second=await errorState();
    if(second)return second;
    return observed??{state:'unexpected',evidence:'network_observation_failed'};
  }catch{
    return {state:'unexpected',evidence:'observation_failed'};
  }
}
