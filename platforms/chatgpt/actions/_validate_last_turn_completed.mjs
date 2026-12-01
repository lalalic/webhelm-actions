// Recovery-only gate. The active branch's latest user turn must have a
// terminal assistant final or reasoning recap message, even without text.
import { sameChatGPTThreadRoute, targetUrl } from './_action-common.mjs';
import { PROBE_JS } from '../runtime/chatgpt-probe.mjs';

export function lastTurnCompleted(conversation,threadId){
  return completionKind(conversation,threadId)!==null;
}

function messageKind(message){
  if(message?.author?.role!=='assistant'||message.status!=='finished_successfully')return null;
  if(message.channel==='final'&&message.end_turn===true)return 'final';
  if(message.content?.content_type==='reasoning_recap'&&
    message.metadata?.reasoning_status==='reasoning_ended')return 'reasoning_recap';
  return null;
}

export function completionKind(conversation,threadId){
  if(!conversation||typeof conversation!=='object')return null;
  const reported=conversation.conversation_id??conversation.id;
  if(reported!=null&&reported!==threadId)return null;
  const {mapping,messages,current_node:current}=conversation;
  if(typeof current!=='string'||!current)return null;
  // The current paginated /backend-api/conversations/<id> response
  // contains the ordered active-branch messages, not a mapping.
  if(Array.isArray(messages)){
    const latest=messages.at(-1);
    if(latest?.id!==current||messages.filter(m=>m?.id===current).length!==1)return null;
    const kind=messageKind(latest);
    return kind&&messages.slice(0,-1).some(m=>m?.author?.role==='user')?kind:null;
  }
  // Legacy mapping response: walk the current node's parent chain.
  if(!mapping||typeof mapping!=='object'||Array.isArray(mapping))return null;
  const seen=new Set();
  let id=current,kind=null;
  while(typeof id==='string'&&id&&!seen.has(id)){
    seen.add(id);
    if(!Object.hasOwn(mapping,id))return null;
    const node=mapping[id],message=node?.message;
    if(!node||typeof node!=='object')return null;
    if(message?.author?.role==='user')return kind;
    if(seen.size===1){
      kind=messageKind(message);
      if(!kind)return null;
    }
    id=node.parent;
  }
  return null;
}

export async function run({helpers,config={}}){
  const thread_id=String(config.thread_id||'').trim();
  if(!thread_id||!/^[a-zA-Z0-9_-]+$/.test(thread_id))throw Error('valid thread_id required for completion gate');
  if(typeof helpers.wait_for_response!=='function')return false;
  const expected=targetUrl({thread_id});
  const url=new URL('/backend-api/conversations/'+encodeURIComponent(thread_id),'https://chatgpt.com').href;
  try{
    const response=await helpers.wait_for_response({url,navigate:expected,timeout_ms:15000});
    if(!response||response.status!==200)return false;
    const actual=new URL(response.url);
    if(actual.origin!==new URL(url).origin||actual.pathname!==new URL(url).pathname)return false;
    const page=(await helpers.page_info()).url;
    if(!sameChatGPTThreadRoute(expected,page)||new URL(page).search)return false;
    const kind=completionKind(response.json,thread_id);
    if(kind==='final')return true;
    if(kind!=='reasoning_recap')return false;
    // Reasoning may end before the final answer or another tool call. Do
    // not recover while the page still shows active generation or is not
    // ready. No Copy button or assistant text is required.
    await helpers.wait_for_load();
    const state=await helpers.js(PROBE_JS);
    const observed=(await helpers.page_info()).url;
    return sameChatGPTThreadRoute(expected,observed)&&!new URL(observed).search&&
      state?.state==='READY'&&state.stop_visible===false;
  }catch{return false;}
}
