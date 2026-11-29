/** Private, opt-in XHS research media resolver and downloader.
 * No browser CDP, request interception, cookies or credentials. URL data is
 * passed via stdin to a bounded downloader and never returned to callers.
 */
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {promises as fsp} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const execFileAsync=promisify(execFile);
const MEDIA_SCRIPT = fileURLToPath(new URL('../scripts/research-media.py', import.meta.url));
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
function unique(items){return [...new Set(items.filter(Boolean))];}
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
  for(const url of origins(video))raw.push({url,quality:'original_key',score:Infinity});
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
        const score=Math.max(0,Math.min(w*h,100_000_000))*1000+Math.max(0,Math.min(bit,1_000_000_000));
        for(const url of [entry.masterUrl,...(Array.isArray(entry.backupUrls)?entry.backupUrls.slice(0,5):[])])
          raw.push({url,quality:'web_stream',score});
      }
    }
  }
  raw.sort((a,b)=>b.score-a.score);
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
async function runPython(url,folder,maxBytes,timeoutMs){
  const args=[MEDIA_SCRIPT,'--url-stdin','--download-only','--output-dir',folder,
    '--max-bytes',String(maxBytes)];
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',args,{stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    let stdout='',stderr='',done=false;
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');},timeoutMs);
    child.stdout.on('data',buf=>{stdout+=buf.toString().slice(0,4000);});
    child.stderr.on('data',buf=>{stderr+=buf.toString().slice(0,4000);});
    child.once('error',err=>{if(!done){done=true;clearTimeout(timer);reject(Error('media downloader unavailable: '+err.code));}});
    child.once('close',code=>{
      clearTimeout(timer);
      if(done)return;done=true;
      if(timedOut){reject(Error('media download timeout'));return;}
      if(code!==0){
        const error=stderr.match(/"reason"\s*:\s*"([^"\n]{1,160})"/);
        reject(Error('media download failed: '+(error?.[1]||'provider response invalid')));
      }else try{resolve(JSON.parse(stdout.trim().split('\n').at(-1)))}catch{reject(Error('invalid downloader receipt'))}
    });
    child.stdin.on('error',()=>{});child.stdin.end(url+'\n');
  });
}
async function sha256(file){
  return new Promise((resolve,reject)=>{
    const h=createHash('sha256'),stream=fs.createReadStream(file);
    stream.on('data',x=>h.update(x));stream.once('error',reject);
    stream.once('end',()=>resolve(h.digest('hex')));
  });
}
async function verifyExisting(file){
  const {stdout}=await execFileAsync('ffprobe',['-v','error','-show_entries',
    'format=duration:stream=codec_type','-of','json',file],{timeout:15000,maxBuffer:200000});
  const data=JSON.parse(stdout);
  const duration=Number(data.format?.duration);
  if(!Number.isFinite(duration)||duration<=0||!data.streams?.some(s=>s.codec_type==='video'))
    throw Error('existing media has no valid video stream');
  return {duration_seconds:Math.round(duration*1000)/1000,
    audio_stream:data.streams.some(s=>s.codec_type==='audio')};
}
export async function downloadNoteMedia({note_id,video,output_dir,max_media_mb=250,download_timeout_ms=45000}={}){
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
      const receipt=JSON.parse(await fsp.readFile(receiptPath,'utf8'));
      if(receipt.file!=='media.mp4')throw Error('unexpected reused filename');
      const file=path.join(folder,'media.mp4');
      if((await fsp.lstat(file)).isSymbolicLink())throw Error('symlinked media not accepted');
      const stat=await fsp.stat(file);
      if(receipt.status==='complete'&&receipt.video_stream===true && stat.size===receipt.bytes && stat.size>0){
        const info=await verifyExisting(file);
        await fsp.chmod(file,0o600);
        await fsp.chmod(receiptPath,0o600);
        return {...base,status:'reused',file_path:file,bytes:stat.size,sha256:await sha256(file),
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
      const receipt=await runPython(candidate.url,output,max_media_mb*1048576,download_timeout_ms);
      if(receipt.status!=='complete'||receipt.video_stream!==true||receipt.bytes<=0)throw Error('media verification failed');
      if(fs.existsSync(folder))throw Error('concurrent_output_exists');
      await fsp.rename(output,folder);
      const file=path.join(folder,receipt.file||'media.mp4');
      await fsp.chmod(file,0o600);
      await fsp.chmod(path.join(folder,'receipt.json'),0o600);
      return {...base,status:'downloaded',source_kind:candidate.quality,
        file_path:file,bytes:receipt.bytes,sha256:await sha256(file),
        duration_seconds:receipt.duration_seconds,audio_stream:receipt.audio_stream};
    }catch(error){reason=String(error?.message||'media_download_error').slice(0,180);
      if(reason==='concurrent_output_exists')break;
    }finally{await fsp.rm(temp,{recursive:true,force:true});}
  }
  return {...base,status:'failed',reason};
}
