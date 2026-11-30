import test from 'node:test';
import assert from 'node:assert/strict';
import {safeMediaUrl,mediaCandidates,readNoteMedia,resolveStudyRoot,downloadNoteMedia} from '../actions/_research_download.mjs';
import {learningFocus,studyEvidence,rankStudyCards,studyOverview} from '../actions/_research_study.mjs';
const id='61bae4a400000000010240c8';
test('media URL host and scheme safety, forcing HTTPS and rejecting attacker URLs',()=>{
  for(const url of ['https://evil.example/p.mp4','https://xhscdn.com.evil.example/a',
    'https://u:p@sns-video-zl.xhscdn.com/a','file:///tmp/a','blob:https://www.xiaohongshu.com/a',
    'http://127.0.0.1/test.mp4','https://sns-video-zl.xhscdn.com:999/a'])
    assert.equal(safeMediaUrl(url),null,url);
  assert.equal(safeMediaUrl('http://sns-video-zl.xhscdn.com/test.mp4'),
    'https://sns-video-zl.xhscdn.com/test.mp4');
});
test('mediaV2 and EF4 candidate fallback, URL de-duplication and ranking',()=>{
  const video={media:{stream:{EF4:[{masterUrl:'http://sns-video-zl.xhscdn.com/video.mp4',
    backupUrls:['https://sns-bak-v10.xhscdn.com/backup.mp4','https://evil.example/x'],
    width:1280,height:720,videoBitrate:1200000}]}},
    mediaV2:JSON.stringify({stream:{H264:[{masterUrl:'https://sns-video-zl.xhscdn.com/video.mp4',
      width:320,height:240}]}})};
  const candidates=mediaCandidates(video);
  assert.equal(candidates.length,2);
  assert.ok(candidates.every(x=>x.url.startsWith('https://')&&x.quality==='web_stream'));
  assert.equal(candidates[0].url,'https://sns-video-zl.xhscdn.com/video.mp4');
});
test('media state is bound to requested note ID',async()=>{
  const h={js:async source=>{
    assert.ok(source.includes('const id = "'+id+'"'));
    return {note_id:id,type:'video',identity_verified:true,found:true};
  }};
  assert.equal((await readNoteMedia(h,id)).note_id,id);
  await assert.rejects(readNoteMedia(h,'bad'),/Invalid note ID/);
});
test('download root cannot point inside Git repo',()=>{
  assert.throws(()=>resolveStudyRoot('.'),/absolute/);
  assert.throws(()=>resolveStudyRoot(process.cwd()+'/tmp'),/outside Git/);
});
test('download without media candidates stays offline and leaves no file',async()=>{
  const receipt=await downloadNoteMedia({note_id:id,video:{},output_dir:'/tmp/xhs-no-source-test'});
  assert.equal(receipt.status,'source_unavailable');
  assert.equal(receipt.candidate_count,0);
});
test('focus tags are evidence-labelled and ranking stable',()=>{
  assert.equal(learningFocus('剪辑'),'editing');
  assert.equal(learningFocus('vlog'),'vlog');
  assert.throws(()=>learningFocus('unrecognized'),/learning_focus/);
  const cards=[{title:'美食探店'},{title:'声音设计和音乐剪辑'}, {title:'节奏剪辑'}];
  assert.equal(rankStudyCards(cards,'editing')[0].title,'声音设计和音乐剪辑');
  const evidence=studyEvidence('editing','声音设计和音乐剪辑','');
  assert.ok(evidence.observed_text_signals.includes('sound_design'));
  assert.equal(evidence.video_editing_analysis,'not_performed');
  const overview=studyOverview([{study:evidence}],'editing');
  assert.equal(overview.text_signal_counts.sound_design,1);
  assert.ok(overview.video_review_checklist.some(x=>x.includes('BGM')));
  assert.ok(studyOverview([],'vlog').video_review_checklist.some(x=>x.includes('personal story')));
});

test('research ranks confirmed audio-bearing low-res masters before larger or silent renditions',()=>{
  const root='https://media.xhscdn.com/';
  const entry=(name,width,height,audioBitrate,backupUrls=[])=>({masterUrl:root+name,width,height,audioBitrate,backupUrls});
  const candidates=mediaCandidates({media:{stream:{H265:[entry('silent',240,160,0),entry('large',1920,1080,64000)],H264:[entry('small',320,240,48000,[root+'backup']),entry('unknown',240,160,undefined)]}}});
  assert.deepEqual(candidates.map(x=>x.url),['small','large','backup','unknown','silent'].map(x=>root+x));
});

import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {downloadMediaFile} from '../actions/_research_download.mjs';

const mediaUrl='https://media.xhscdn.com/clip?token=private-fixture';
const response=(body,headers={},status=200)=>new Response(body,{status,headers:{'content-type':'video/mp4',...headers}});
async function privateDir(t){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'xhs-js-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}
test('HTTPS streaming writes exact bytes privately and never follows redirects',async t=>{
  const root=await privateDir(t), file=path.join(root,'media.mp4');
  const n=await downloadMediaFile(mediaUrl,file,10,1000,async(url,opts)=>{
    assert.equal(url,mediaUrl);assert.equal(opts.redirect,'manual');
    assert.equal(opts.headers['Accept-Encoding'],'identity');
    return response(Buffer.from('media'),{'content-length':'5'});
  });
  assert.equal(n,5);assert.equal(await fs.readFile(file,'utf8'),'media');
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
  assert.deepEqual(await fs.readdir(root),['media.mp4']);
});
test('rejects redirects, partial, HTML, empty, truncated, oversized and encoded responses with no artifacts',async t=>{
  const root=await privateDir(t), file=path.join(root,'media.mp4');
  const cases=[
    [()=>response('redirect',{location:'https://evil.invalid/'},302),/complete media/],
    [()=>response('partial',{},206),/complete media/],
    [()=>response('partial',{'content-range':'bytes 0-6/10'}),/complete media/],
    [()=>response('html',{'content-type':'text/html'}),/not a media/],
    [()=>response('abc',{'content-encoding':'gzip'}),/encoding/],
    [()=>response(''),/empty/],
    [()=>response('abc',{'content-length':'5'}),/incomplete/],
    [()=>response('abc',{'content-length':'999'}),/too large/],
    [()=>response('12345678901'),/too large/],
    [()=>{throw Error(mediaUrl)},/transport or file/],
  ];
  for(const [make,pattern] of cases){
    await assert.rejects(downloadMediaFile(mediaUrl,file,10,1000,make),e=>pattern.test(e.message)&&!e.message.includes('private-fixture'));
    assert.deepEqual(await fs.readdir(root),[]);
  }
  await assert.rejects(downloadMediaFile('https://evil.invalid/clip',file,10,1000,()=>assert.fail('must not fetch')),/invalid media URL/);
});
test('body timeout removes partial file',async t=>{
  const root=await privateDir(t),file=path.join(root,'media.mp4');
  const hold=setInterval(()=>{},1000);t.after(()=>clearInterval(hold));
  await assert.rejects(downloadMediaFile(mediaUrl,file,10,50,()=>response(new ReadableStream({
    start(controller){controller.enqueue(new Uint8Array([1]));}
  }))),/timeout/);
  assert.deepEqual(await fs.readdir(root),[]);
});
test('real ffprobe verifies audio, fallback, digest, receipt reuse and silent rejection',async t=>{
  const root=await privateDir(t);
  const silent=path.join(root,'silent.mp4'), av=path.join(root,'av.mp4');
  const ff=['-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=blue:s=160x90:r=5:d=1'];
  execFileSync('ffmpeg',[...ff,'-c:v','mpeg4',silent],{timeout:30000});
  execFileSync('ffmpeg',[...ff,'-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','mpeg4','-c:a','aac','-shortest',av],{timeout:30000});
  const silentBytes=await fs.readFile(silent),avBytes=await fs.readFile(av);
  const video={stream:{H264:[{masterUrl:'https://media.xhscdn.com/silent',width:160,height:90,audioBitrate:1},{masterUrl:'https://media.xhscdn.com/av',width:320,height:240,audioBitrate:1}]}};
  const opts={note_id:id,video,output_dir:path.join(root,'out')};
  const seen=[];
  const result=await downloadNoteMedia(opts,{fetchImpl:async url=>{
    seen.push(url);return response(url.endsWith('/silent')?silentBytes:avBytes);
  }});
  assert.equal(result.status,'downloaded',JSON.stringify(result));assert.equal(result.audio_stream,true);
  assert.equal(seen.length,2);assert.equal(result.sha256,createHash('sha256').update(avBytes).digest('hex'));
  const receiptPath=path.join(path.dirname(result.file_path),'receipt.json');
  const receipt=JSON.parse(await fs.readFile(receiptPath,'utf8'));
  assert.equal(receipt.sha256,result.sha256);assert.equal(receipt.video_stream,true);
  assert.equal((await downloadNoteMedia(opts,{fetchImpl:()=>assert.fail('must reuse')})).status,'reused');
  await fs.writeFile(receiptPath,JSON.stringify({...receipt,sha256:'0'.repeat(64)}));
  assert.equal((await downloadNoteMedia(opts,{fetchImpl:()=>assert.fail('must not overwrite')})).status,'failed');
  const onlySilent={...opts,output_dir:path.join(root,'silent-out'),video:{stream:{H264:[video.stream.H264[0]]}}};
  const failed=await downloadNoteMedia(onlySilent,{fetchImpl:async()=>response(silentBytes)});
  assert.equal(failed.status,'failed');assert.equal(failed.reason,'media_missing_audio');
  assert.deepEqual(await fs.readdir(onlySilent.output_dir),[]);
});
