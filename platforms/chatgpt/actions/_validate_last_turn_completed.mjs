// Recovery-only gate. The active branch's latest user turn must have a
// terminal assistant final message, even if its text is empty/tool-only.
import { sameChatGPTThreadRoute, targetUrl } from './_action-common.mjs';

export function lastTurnCompleted(conversation,threadId){
  if(!conversation||typeof conversation!=='object')return false;
  const reported=conversation.conversation_id??conversation.id;
  if(reported!=null&&reported!==threadId)return false;
  const {mapping,current_node:current}=conversation;
  if(!mapping||typeof mapping!=='object'||Array.isArray(mapping)||
     typeof current!=='string'||!current)return false;
  const seen=new Set();
  let id=current,final=false;
  while(typeof id==='string'&&id&&!seen.has(id)){
    seen.add(id);
    if(!Object.hasOwn(mapping,id))return false;
    const node=mapping[id],message=node?.message;
    if(!node||typeof node!=='object')return false;
    if(message?.author?.role==='user')return final;
    // Only the newest assistant node can prove that this turn ended. Never
    // walk past a newer assistant/tool message to accept an older final.
    if(seen.size===1){
      if(message?.author?.role!=='assistant'||message.channel!=='final'||
         message.end_turn!==true||message.status!=='finished_successfully')return false;
      final=true;
    }
    id=node.parent;
  }
  return false;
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
    return sameChatGPTThreadRoute(expected,page)&&!new URL(page).search&&lastTurnCompleted(response.json,thread_id);
  }catch{return false;}
}
