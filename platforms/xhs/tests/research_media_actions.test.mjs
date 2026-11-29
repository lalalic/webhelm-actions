import test from 'node:test';
import assert from 'node:assert/strict';
import {safeMediaUrl,mediaCandidates,readNoteMedia,resolveStudyRoot,downloadNoteMedia} from '../actions/_research_media.mjs';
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
