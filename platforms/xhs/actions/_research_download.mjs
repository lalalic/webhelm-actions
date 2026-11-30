/** Private, opt-in XHS research media resolver and downloader.
 * No browser CDP, request interception, cookies or credentials. URL data is
 * kept in memory during bounded HTTPS download and never logged.
 */
import {execFile} from 'node:child_process';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const execFileAsync=promisify(execFile);
const ID = /^[a-f0-9]{24}$/i;
const DEFAULT_ROOT = path.join(os.homedir(),'Downloads','XHS-Research');
export function safeMediaUrl(raw) {
  if(typeof raw!=='string'||raw.length>8192)return null;
  let url;
  try {url=new URL(raw.startsWith('//')?'https:'+raw:raw);}catch{return null;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port && url.port!=='80' && url.port!=='443'||
    !url.hostname.endsWith('.xhscdn.com')||url.hash)return null;
  url.protocol='https:';url.port='';
  return url.href;
}
function origins(video){
  const key=video?.consumer?.originVideoKey;
  if(typeof key!=='string'||!key||key.length>1024)return [];
  const clean=key.replace(/^\/+/, '');
  if(!clean||clean.includes('..')||clean.includes('?')||clean.includes('#'))return [];
  return ['https://sns-video-bd.xhscdn.com/'+clean.split('/').map(encodeURIComponent).join('/')];
}
/** Browser-provided detail must be bound to the precise active note ID. */
export function mediaCandidates(video={}) {
  if(!video||typeof video!=='object'||Array.isArray(video))return [];
  const raw=[];
  for(const url of origins(video))raw.push({url,quality:'original_key',audioRank:1,pixels:Infinity,bit:Infinity,backup:0});
  const roots=[video,video.media];
  if(video.mediaV2){
    let v=video.mediaV2;
    if(typeof v==='string' && v.length<=200_000){try{v=JSON.parse(v)}catch{v=null}}
    if(v&&typeof v==='object')roots.push(v,v.media,v.video);
  }
  for(const r of roots){
    if(!r||typeof r!=='object')continue;
    const streams=r.stream||r.media?.stream;
    if(!streams||typeof streams!=='object')continue;
    for(const group of Object.values(streams).slice(0,20)){
      if(!Array.isArray(group))continue;
      for(const entry of group.slice(0,15)){
        if(!entry||typeof entry!=='object')continue;
        const w=Number(entry.width)||0,h=Number(entry.height)||0,bit=Number(entry.videoBitrate)||0;
        const audioBitrate=entry.audioBitrate==null?null:Number(entry.audioBitrate);
        const audioRank=audioBitrate>0?0:audioBitrate===0?2:1;
        const pixels=w>0&&h>0?w*h:Infinity;
        const urls=[entry.masterUrl,...(Array.isArray(entry.backupUrls)?entry.backupUrls.slice(0,5):[])];
        urls.forEach((url,backup)=>raw.push({url,quality:'web_stream',audioRank,pixels,bit:bit||Infinity,backup}));
      }
    }
  }
  // Research is speech-first, not archival video acquisition. Try distinct
  // master renditions before redundant backup URLs within each audio class.
  raw.sort((a,b)=>a.audioRank-b.audioRank || a.backup-b.backup || a.pixels-b.pixels || a.bit-b.bit);
  const seen=new Set(), result=[];
  for(const item of raw){
    const url=safeMediaUrl(item.url);
    if(url&&!seen.has(url)){
      seen.add(url);result.push({url,quality:item.quality});
      if(result.length>=12)break;
    }
  }
  return result;
}
export const noteMediaScript = `(() => {
  const id = __ID__;
  const state=window.__INITIAL_STATE__||{};
  const map=state.note?.noteDetailMap||{};
  const matched=map[id]?.note||Object.values(map).map(e=>e?.note).find(n=>n?.noteId===id);
  const n=matched?.noteId===id?matched:null;
  if(!n)return {found:false,identity_verified:false};
  const v=n.video||{};
  return {found:true,identity_verified:true,note_id:n.noteId,type:n.type||null,
    title:String(n.title||'').slice(0,180),
    text:String(n.desc||'').slice(0,4500),
    video:n.type==='video'?{consumer:{originVideoKey:v.consumer?.originVideoKey||null},
      media:{stream:v.media?.stream||{}},stream:v.stream||{},mediaV2:v.mediaV2||null}:null};
})()`;
export async function readNoteMedia(h,expectedId){
  if(!ID.test(expectedId))throw TypeError('Invalid note ID');
  return h.js(noteMediaScript.replace('__ID__',JSON.stringify(expectedId)));
}
export function resolveStudyRoot(folder){
  const root=folder??DEFAULT_ROOT;
  if(typeof root!=='string'||!path.isAbsolute(root)||root==='/'||root.includes('\0'))throw TypeError('output_dir must be a safe absolute directory');
  const full=path.resolve(root);
  // Reject symlink ancestors to prevent an apparent outside-Git destination
  // from resolving into a source tree or unrelated protected location.
  for(let cur=full;cur!==path.dirname(cur);cur=path.dirname(cur)){
    if(fs.existsSync(cur)&&fs.lstatSync(cur).isSymbolicLink())throw Error('output_dir must not use symlinks');
    if(fs.existsSync(path.join(cur,'.git')))throw Error('output_dir must be outside Git repositories');
  }
  return full;
}
// Keep the signed URL private; errors must not contain URL or provider bodies.
// fetchImpl is a module-level test seam, never an Action config option.
export async function downloadMediaFile(url,file,maxBytes,timeoutMs,fetchImpl=fetch){
  if(safeMediaUrl(url)!==url || !url.startsWith('https://'))throw Error('download: invalid media URL');
  const part=file+'.part';
  const signal=AbortSignal.timeout(timeoutMs);
  let response,bytes=0,owned=false;
  try{
    response=await fetchImpl(url,{redirect:'manual',signal,headers:{Accept:'video/*, audio/*, application/octet-stream','Accept-Encoding':'identity'}});
    if(response.status!==200 || response.headers.has('content-range'))throw Error('download: expected complete media response');
    const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if(!type.startsWith('video/')&&!type.startsWith('audio/')&&type!=='application/octet-stream')throw Error('download: response is not a media file');
    const encoding=response.headers.get('content-encoding');
    if(encoding && encoding.toLowerCase()!=='identity')throw Error('download: unexpected content encoding');
    const length=response.headers.get('content-length');
    const expected=length===null?null:Number(length);
    if(expected!==null && (!/^\d+$/.test(length)||!Number.isSafeInteger(expected)||expected<=0))throw Error('download: invalid content length');
    if(expected!==null && expected>maxBytes)throw Error('download: file too large');
    if(!response.body)throw Error('download: empty response');
    const handle=await fsp.open(part,'wx',0o600);
    owned=true;
    const counter=new Transform({transform(chunk,_,done){
      bytes+=chunk.length;
      done(bytes>maxBytes?Error('download: file too large'):null,chunk);
    }});
    try{
      await pipeline(Readable.fromWeb(response.body),counter,handle.createWriteStream(),{signal});
    }finally{await handle.close();}
    if(!bytes)throw Error('download: empty response');
    if(expected!==null && expected!==bytes)throw Error('download: incomplete response');
    await fsp.rename(part,file);
    return bytes;
  }catch(error){
    if(signal.aborted)throw Error('download: timeout');
    const safeReasons=['download: expected complete media response','download: response is not a media file',
      'download: unexpected content encoding','download: invalid content length','download: file too large',
      'download: empty response','download: incomplete response'];
    throw Error(safeReasons.includes(error?.message)?error.message:'download: transport or file error');
  }finally{
    if(response?.body && !response.body.locked)await response.body.cancel().catch(()=>{});
    if(owned)await fsp.rm(part,{force:true});
  }
}
async function sha256(file){
  return new Promise((resolve,reject)=>{
    const h=createHash('sha256'),stream=fs.createReadStream(file);
    stream.on('data',x=>h.update(x));stream.once('error',reject);
    stream.once('end',()=>resolve(h.digest('hex')));
  });
}
async function verifyExisting(file){
  let stdout;
  try{({stdout}=await execFileAsync('ffprobe',['-v','error','-show_entries',
    'format=duration:stream=codec_type','-of','json',file],{timeout:15000,maxBuffer:200000}));}catch{throw Error('media verification failed');}
  let data;try{data=JSON.parse(stdout)}catch{throw Error('media verification failed');}
  const duration=Number(data.format?.duration);
  if(!Number.isFinite(duration)||duration<=0||!data.streams?.some(s=>s.codec_type==='video'))
    throw Error('existing media has no valid video stream');
  return {duration_seconds:Math.round(duration*1000)/1000,
    audio_stream:data.streams.some(s=>s.codec_type==='audio')};
}
export async function downloadNoteMedia({note_id,video,output_dir,max_media_mb=250,download_timeout_ms=45000}={}, {fetchImpl=fetch}={}){
  if(!ID.test(note_id||''))throw TypeError('note_id must be a 24-char ID');
  if(!Number.isInteger(max_media_mb)||max_media_mb<1||max_media_mb>1024)throw TypeError('max_media_mb out of range');
  if(!Number.isInteger(download_timeout_ms)||download_timeout_ms<1000||download_timeout_ms>180000)throw TypeError('download_timeout_ms out of range');
  const candidates=mediaCandidates(video),base={note_id,source_kind:'web_stream',candidate_count:candidates.length};
  if(!candidates.length)return {...base,status:'source_unavailable'};
  const root=resolveStudyRoot(output_dir),folder=path.join(root,note_id);
  await fsp.mkdir(root,{recursive:true,mode:0o700});
  // Do not overwrite or trust preexisting results without checks.
  if(fs.existsSync(folder)){
    const receiptPath=path.join(folder,'receipt.json');
    try{
      if(!(await fsp.lstat(folder)).isDirectory() || !(await fsp.lstat(receiptPath)).isFile())throw Error('untrusted receipt path');
      const receipt=JSON.parse(await fsp.readFile(receiptPath,'utf8'));
      if(receipt.file!=='media.mp4')throw Error('unexpected reused filename');
      const file=path.join(folder,'media.mp4');
      if(!(await fsp.lstat(file)).isFile())throw Error('nonregular media not accepted');
      const stat=await fsp.stat(file);
      if(receipt.status==='complete'&&receipt.video_stream===true && stat.size===receipt.bytes && stat.size>0){
        const info=await verifyExisting(file);
        const digest=await sha256(file);
        if(receipt.sha256 && receipt.sha256!==digest)throw Error('receipt digest mismatch');
        if(!info.audio_stream)return {...base,status:'failed',reason:'existing_media_missing_audio_use_new_output_dir'};
        await fsp.chmod(file,0o600);
        await fsp.chmod(receiptPath,0o600);
        return {...base,status:'reused',file_path:file,bytes:stat.size,sha256:digest,
          ...info};
      }
    }catch{}
    return {...base,status:'failed',reason:'existing_target_incomplete_or_untrusted'};
  }
  let reason='all_media_candidates_failed';
  // Bound external requests: the full Action has a finite IPC execution budget.
  for(const candidate of candidates.slice(0,3)){
    const temp=await fsp.mkdtemp(path.join(root,`.xhs-${note_id}-`));
    try{
      const output=path.join(temp,'data');
      await fsp.mkdir(output,{mode:0o700});
      const stagedFile=path.join(output,'media.mp4');
      const bytes=await downloadMediaFile(candidate.url,stagedFile,max_media_mb*1048576,download_timeout_ms,fetchImpl);
      const info=await verifyExisting(stagedFile);
      if(!info.audio_stream)throw Error('media_missing_audio');
      const receipt={status:'complete',source:'direct_download',file:'media.mp4',bytes,
        sha256:await sha256(stagedFile),video_stream:true,...info};
      await fsp.writeFile(path.join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
      if(fs.existsSync(folder))throw Error('concurrent_output_exists');
      await fsp.rename(output,folder);
      const file=path.join(folder,receipt.file||'media.mp4');
      await fsp.chmod(file,0o600);
      await fsp.chmod(path.join(folder,'receipt.json'),0o600);
      return {...base,status:'downloaded',source_kind:candidate.quality,
        file_path:file,bytes:receipt.bytes,sha256:receipt.sha256,
        duration_seconds:receipt.duration_seconds,audio_stream:receipt.audio_stream};
    }catch(error){reason=String(error?.message||'media_download_error').slice(0,180);
      if(reason==='concurrent_output_exists')break;
    }finally{await fsp.rm(temp,{recursive:true,force:true});}
  }
  return {...base,status:'failed',reason};
}
