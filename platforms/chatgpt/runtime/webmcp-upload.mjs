import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { waitUntilStable } from './readiness.mjs';
import { SEND_ENABLED_JS } from './lifecycle-common.mjs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const FILE_INPUT_JS =
  `(() => {
    const general=[...document.querySelectorAll('input[type="file"]')].filter(e=>!e.disabled&&!e.accept.trim());
    if(general.length===1){
      if(general[0].id)return '#'+CSS.escape(general[0].id);
      const selector='input[type="file"]:not([disabled]):is([accept=""],:not([accept]))';
      if(document.querySelectorAll(selector).length===1)return selector;
    }
    return ['#upload-files','#upload-media','input[name="upload-media"]','input[type="file"]']
      .find(s=>{const a=document.querySelectorAll(s);return a.length===1&&!a[0].disabled;})||null;
  })()`;
const ADD_FILES_JS =
  `(() => {const b=[...document.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'').trim()==='Add files and more');if(b)b.click();return !!b;})()`;
// A file's display name belongs to the site, not the upload contract.
const ATTACHMENT_COUNT_JS =
  `(() => [...document.querySelectorAll('button[aria-label^="Remove "]')].filter(b=>b.getClientRects().length>0).length)()`;

// Observe only numeric progress inside attachment cards. ChatGPT also shows
// indeterminate progressbars and a later processing phase with no progressbar.
// Neither an unchanged number nor disappearance is evidence of new progress.
const ATTACHMENT_PROGRESS_JS =
  `(() => {
    let progress=null;
    for(const button of document.querySelectorAll('button[aria-label^="Remove "]')){
      if(!button.getClientRects().length)continue;
      for(const bar of button.parentElement?.querySelectorAll('[role="progressbar"][aria-valuenow]')||[]){
        if(!bar.getClientRects().length)continue;
        const raw=bar.getAttribute('aria-valuenow');
        const value=raw?.trim()?Number(raw):NaN;
        if(Number.isFinite(value)&&value>=0&&value<=100)
          progress=Math.max(progress??0,value);
      }
    }
    return progress;
  })()`;

// This is an inactivity timeout, not a maximum upload duration. Only
// forward numeric progress renews it; unrelated traffic, repeated values,
// transient read errors and a spinning indeterminate bar do not.
async function waitForUploadSend(helpers,phase) {
  const pause=helpers.sleep||sleep;
  const idleMs=30000;
  let lastAdvance=Date.now(),highWater=0,stableSend=0;
  while(Date.now()-lastAdvance<idleMs){
    let send=false;
    try{send=await helpers.js(SEND_ENABLED_JS)===true;}catch{}
    if(send){
      if(++stableSend>=3)return;
    }else{
      stableSend=0;
      let progress=null;
      try{progress=await helpers.js(ATTACHMENT_PROGRESS_JS);}catch{}
      if(typeof progress==='number'&&Number.isFinite(progress)&&progress>highWater&&progress<=100){
        highWater=progress;
        lastAdvance=Date.now();
      }
    }
    await pause(500);
  }
  throw Error(`ChatGPT ${phase} was not observed ready (30s without progress; highest progress: ${highWater}%)`);
}

// Native upload is preferred when discovered. Once invoked, never repeat
// through DOM on an uncertain result. Verify the actual composer draft.
const MIME = {'.md':'text/markdown','.txt':'text/plain','.json':'application/json',
  '.csv':'text/csv','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg',
  '.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.mp4':'video/mp4',
  '.mp3':'audio/mpeg','.wav':'audio/wav','.zip':'application/zip',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
function nativeValue(raw) {
  if (Array.isArray(raw?.content)) {
    if(raw.content.length!==1 || raw.content[0]?.type!=='text') return null;
    try { return JSON.parse(raw.content[0].text); } catch { return null; }
  }
  return raw;
}

async function nativeUpload(helpers, file, phase) {
  const api=helpers.webmcp;
  if(typeof api?.tools!=='function' || statSync(file).size>8*1024*1024) return false;
  const tools=await api.tools({discovery_ms:1500}).catch(()=>null);
  if(!Array.isArray(tools) || !tools.some(t=>t.name==='upload_conversation_files') ||
     !tools.some(t=>t.name==='get_conversation_state')) return false;
  const state=async()=>nativeValue(await api.get_conversation_state({}, {discovery_ms:500,timeout_ms:5000}));
  const before=await state();
  if(!before || !Array.isArray(before.attachments) || before.navigationPending!==false) return false;
  if(before.authenticated!==true) throw Error('ChatGPT native upload requires authenticated composer');
  const name=basename(file), oldIds=new Set(before.attachments.map(a=>a.id));
  const result=await api.upload_conversation_files({files:[{name,
    mimeType:MIME[extname(file).toLowerCase()]||'application/octet-stream',
    data:readFileSync(file).toString('base64')}]},{discovery_ms:1000,timeout_ms:30000});
  if(result==null || result?.isError===true)
    throw Error('ChatGPT native upload outcome unverified; no duplicate upload');
  await waitUntilStable(async()=>{
    const current=await state();
    if(!current || current.conversationId!==before.conversationId ||
       current.navigationPending!==false || current.authenticated!==true ||
       current.composer?.uploading!==false || current.composer?.canSubmit!==true ||
       !Array.isArray(current.attachments)) return null;
    const ids=current.attachments.map(a=>a.id);
    if(ids.length!==oldIds.size+1 || ids.some(id=>typeof id!=='string'||!id) ||
       ![...oldIds].every(id=>ids.includes(id))) return null;
    const added=ids.filter(id=>!oldIds.has(id));
    return added.length===1 ? {id:added[0]} : null;
  },Boolean,{timeout:120,interval:0.5,stableSamples:2,phase:'native '+phase,sleep:helpers.sleep});
  return true;
}

async function domUpload(helpers,file,phase) {
  if (typeof helpers.upload_file!=='function') throw Error('upload_file browser helper required');
  let selector=await helpers.js(FILE_INPUT_JS);
  if (!selector) {
    await helpers.js(ADD_FILES_JS);
    for (let i=0;i<50&&!selector;i++) {
      await sleep(100);
      selector=await helpers.js(FILE_INPUT_JS);
    }
  }
  if (!selector) throw Error('ChatGPT file upload input not found');
  // A URL-prefilled prompt must be ready before selecting the file.
  // File-only uploads can legitimately start with Send disabled.
  const waitSend=phase=>waitUntilStable(()=>helpers.js(SEND_ENABLED_JS),v=>v===true,
    {timeout:30,interval:0.5,stableSamples:3,phase,sleep:helpers.sleep});
  if(phase==='prompt.md upload') await waitSend(phase+' preflight');
  // Re-resolve the input after waiting; the site may have replaced it.
  selector=await helpers.js(FILE_INPUT_JS);
  if(!selector) throw Error('ChatGPT file upload input not found');
  const count=async()=>{try{return await helpers.js(ATTACHMENT_COUNT_JS)}catch{return null}};
  const before=await count();
  await helpers.upload_file(selector,file);
  // Give the asynchronous input change a chance to reach the Send control.
  await (helpers.sleep||sleep)(1000);
  try {
    await waitForUploadSend(helpers,phase);
  } catch(error) {
    const after=await count();
    throw Error(error.message+'; '+JSON.stringify({before,after,uploadAttempted:true})+'; no duplicate upload');
  }
}

// Both providers implement the same verified, one-file-at-a-time operation.
// Only an unavailable native provider before mutation permits fallback.
export async function uploadConversationFiles(helpers,{files,phase='attachment upload'}){
  if(!Array.isArray(files)||files.some(file=>typeof file!=='string'||!existsSync(file)||!statSync(file).isFile()))
    throw TypeError('files must contain existing local files');
  for(const file of files){
    if(!await nativeUpload(helpers,file,phase)) await domUpload(helpers,file,phase);
  }
}
