import { targetUrl, sameChatGPTThreadRoute } from '../actions/_action-common.mjs';
import { PROBE_JS } from './chatgpt-probe.mjs';
import { waitUntilStable } from './readiness.mjs';

export function inspectStop(click=false,threadId=null){
  // Revalidate inside the same page execution as the mutation, not merely
  // in the preceding asynchronous browser helper call.
  if(threadId!==null){
    const parts=location.pathname.split('/').filter(Boolean);
    if(location.origin!=='https://chatgpt.com'||location.search||
      !((parts.length===2&&parts[0]==='c'&&parts[1]===threadId)||
        (parts.length===4&&parts[0]==='g'&&parts[2]==='c'&&parts[3]===threadId)))
      return 'wrong_route';
  }
  const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[hidden],[aria-hidden="true"]');
  const buttons=[...document.querySelectorAll('main button')].filter(b=>{
    if(!visible(b))return false;
    const l=(b.getAttribute('aria-label')||'').trim().toLowerCase();
    const t=(b.getAttribute('title')||'').trim().toLowerCase();
    const d=(b.getAttribute('data-testid')||'').trim().toLowerCase();
    return ['stop generating','stop answering','stop response','stop'].includes(l)||
      ['stop generating','stop answering'].includes(t)||['stop-button','stop-generating-button'].includes(d);
  });
  if(buttons.length!==1)return buttons.length===0?'absent':'ambiguous';
  const b=buttons[0];
  if(b.disabled||b.getAttribute('aria-disabled')==='true')return 'disabled';
  if(click)b.click();
  return click?'clicked':'ready';
}
export const STOP_STATE_JS='('+inspectStop.toString()+')(false)';
export const stopClickJS=id=>'('+inspectStop.toString()+')(true,'+JSON.stringify(id)+')';
export const STOP_COMPOSER_READY_JS = `(() => {
  const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[hidden],[aria-hidden="true"]');
  return [...document.querySelectorAll('main #prompt-textarea,main [contenteditable="true"][data-lexical-editor="true"],main [role="textbox"][contenteditable="true"],main textarea')]
    .some(e=>visible(e)&&!e.disabled&&!e.readOnly&&e.getAttribute('aria-disabled')!=='true'&&
      (e.isContentEditable||e.tagName==='TEXTAREA'));
})()`;

// This operation must be invoked only by an authorized takeover caller, not
// by normal observation. Never navigate or repeat a potentially applied stop.
export async function stopConversation(helpers,{thread_id}={}){
  const id=String(thread_id||'').trim();
  if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('valid thread_id required');
  const expected=targetUrl({thread_id:id});
  const same=async()=>{
    const {url}=await helpers.page_info();
    return sameChatGPTThreadRoute(expected,url)&&!new URL(url).search;
  };
  const checkRoute=async()=>{if(!await same())throw Error('ChatGPT stop thread route mismatch');};
  const ready=async()=>{
    await checkRoute();
    const probe=await helpers.js(PROBE_JS);
    const composer=probe?.state==='READY'&&probe.stop_visible===false&&
      await helpers.js(STOP_COMPOSER_READY_JS);
    await checkRoute();
    return composer===true;
  };
  await checkRoute();
  const control=await helpers.js(STOP_STATE_JS);
  if(control==='absent'&&await ready())return {status:'already_stopped',thread_id:id};
  if(control!=='ready')throw Error('ChatGPT stop control unavailable or ambiguous');
  let provider='dom';
  const api=helpers.webmcp;
  const tools=typeof api?.tools==='function'?await api.tools({discovery_ms:1000}).catch(()=>null):null;
  // Only invoke a native stop whose declared schema accepts an empty object.
  const native=Array.isArray(tools)&&tools.find(t=>t.name==='stop_conversation'&&
    t.inputSchema?.type==='object'&&!(t.inputSchema.required||[]).length);
  await checkRoute();
  // Generation can finish during discovery. Never click a different control.
  const current=await helpers.js(STOP_STATE_JS);
  if(current==='absent'&&await ready())return {status:'already_stopped',thread_id:id};
  if(current!=='ready')throw Error('ChatGPT stop control changed before invocation');
  if(native){
    provider='native';
    try { await api.stop_conversation({}, {discovery_ms:500,timeout_ms:10000}); }
    catch { /* verify actual page; never repeat an uncertain native mutation */ }
  }else{
    const receipt=await helpers.js(stopClickJS(id));
    if(receipt!=='clicked'&&!(receipt==='absent'&&await ready()))
      throw Error('ChatGPT stop was not dispatched');
  }
  await waitUntilStable(async()=>await ready(),Boolean,
    {timeout:20,interval:0.25,stableSamples:2,phase:'stop completion',sleep:helpers.sleep});
  return {status:'stopped',thread_id:id,provider};
}
