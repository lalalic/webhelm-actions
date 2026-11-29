import test from 'node:test';
import assert from 'node:assert/strict';
import research,{parseMetric} from '../actions/_research.mjs';
const profile='https://www.xiaohongshu.com/user/profile/60d93722000000000101ff82';
const id1='6af52fac000000001803a731';
const id2='6afdaa6b000000002b01be7f';
const cards=[
 {note_id:id1,title:'First saved post',author:'A',collected:true,likes_display:'2.4万',source_url:`https://www.xiaohongshu.com/explore/${id1}`},
 {note_id:id2,title:'Second saved post',author:'B',collected:true,likes_display:'99',source_url:`https://www.xiaohongshu.com/explore/${id2}`},
];
function harness(details={}){
 const calls=[];let url='https://www.xiaohongshu.com/explore',active=null;
 const h={
   calls,
   goto_url:async u=>{calls.push(['goto',u]);url=u;active=null;},
   wait_for_load:async()=>{},
   page_info:async()=>({url,title:'XHS',readyState:'complete'}),
   js:async source=>{
    calls.push(['js',source.slice(0,90)]);
    if(source.includes('window.scrollTo'))return true;
    if(source.includes("const a=[...document.querySelectorAll('a[href*="))return profile;
    if(source.includes("section.note-item[data-note-id]"))return cards;
    if(source.includes('a.click();return true;')){
      const match=source.match(/c\.getAttribute\('data-note-id'\)===\"([a-f0-9]+)\"/);
      if(!match)return false;
      active=match[1];url=`https://www.xiaohongshu.com/explore/${active}?xsec_token=PRIVATE`;
      return true;
    }
    if(source.includes("const mask=document.querySelector('.note-detail-mask')")){
      return details[active]??{found:true,ready:false,loading:true,likes_display:'99',saves_display:'',comments_display:null,sample:[]};
    }
    throw Error('Unexpected browser script '+source.slice(0,110));
   }
 };
 return {h,calls};
}
const detail=(comments,likes='3.4万',saves='1.1万')=>({found:true,ready:true,heading:'Selected',body:'An original note',
 likes_display:likes,saves_display:saves,comments_display:comments,comments_header:`共 ${comments} 条评论`,
 comment_button_display:comments,media:{type:'video',video_source_available:true,
 video_source_host:'sns-video-v28.xhscdn.com',video_source_url:'https://sns-video-v28.xhscdn.com/private-signed-token',
 duration_seconds:72,embedded_caption_tracks:0},sample:[{dom_index:0,comment_id:'sample-1',text:'这是我的看法',time:'刚刚',is_reply:false,reply_label:''},
 {dom_index:1,comment_id:'sample-2',text:'我不同意',time:'昨天',is_reply:true,reply_label:''}],visible_comment_count:2});

test('metric parser preserves literal counts and identifies abbreviations without conflating likes',()=>{
 assert.deepEqual(parseMetric('1.2万'),{raw:'1.2万',value:12000,approximate:true});
 assert.deepEqual(parseMetric('3.5k'),{raw:'3.5k',value:3500,approximate:true});
 assert.deepEqual(parseMetric('1,200'),{raw:'1,200',value:1200,approximate:false});
 assert.equal(parseMetric('赞').value,null);
 assert.equal(parseMetric('').value,null);
});
test('invalid configuration rejects before any browser action',async()=>{
 const {h,calls}=harness();
 for(const c of [
  {operation:'other'}, {operation:'post'}, {operation:'post',note_url:'https://evil.example/explore/'+id1},
  {operation:'post',note_url:'https://www.xiaohongshu.com/explore/'+id1+'/?secret=x'},
  {scan_limit:61}, {comment_limit:0},{detail_wait_ms:500}, {min_comments_exclusive:0.5},
 ])await assert.rejects(research({config:c,helpers:h}),/must|requires|invalid/i);
 assert.equal(calls.length,0);
});
test('saved-post research verifies labelled comment total, stops at first >1000, and samples only displayed DOM',async()=>{
 const {h,calls}=harness({[id1]:detail('9','2.4万','500'),[id2]:detail('1.3万','99','5000')});
 const r=await research({config:{operation:'collections',scan_limit:2,min_comments_exclusive:1000,comment_limit:1},helpers:h});
 assert.equal(r.ok,true);assert.equal(r.status,'complete');assert.equal(r.attempted_detail_count,2);
 assert.equal(r.inspected[0].metrics.comments.value,9);
 assert.equal(r.inspected[0].metrics.likes.value,24000);
 assert.equal(r.selected.note_id,id2);assert.equal(r.selected.metrics.comments.value,13000);
 assert.equal(r.selected.metrics.saves.value,5000);
 assert.equal(r.selected.sampled_count,1);
 assert.equal(r.selected.comments_sample[0].text,'这是我的看法');
 assert.equal(r.selected.qualifies_comment_threshold,true);
 assert.equal(r.selected.media.type,'video');
 assert.equal(r.selected.media.duration_seconds,72);
 assert.equal(r.selected.media.stt.status,'not_transcribed');
 assert.equal(r.selected.media.video_source_available,true);
 assert.equal(r.selected.media.video_source_url,undefined,'do not expose potentially signed video URL by default');
 assert.equal(r.source,'signed_in_xhs_browser_visible_dom');
 assert.equal(r.publication_allowed,false);
 assert.equal(calls.some(([verb,u])=>verb==='goto' && /evil/.test(u)),false);
 assert.equal(calls.some(([verb,u])=>verb==='goto' && u.includes('xsec_token')),false);
});
test('video URL requires explicit private STT handoff flag',async()=>{
 const {h}=harness({[id1]:detail('1101')});
 const r=await research({config:{operation:'post',note_id:id1,include_media_url:true},helpers:h});
 assert.equal(r.selected.media.video_source_url,'https://sns-video-v28.xhscdn.com/private-signed-token');
 assert.equal(r.selected.media.stt.status,'not_transcribed');
 assert.equal(r.selected.qualifies_comment_threshold,true);
});
test('loading comments never qualifies a post from likes, nor fabricates comment count',async()=>{
 const {h}=harness({[id1]:{found:true,ready:false,loading:true,likes_display:'2.4万',comments_display:null}});
 const r=await research({config:{operation:'collections',scan_limit:1,detail_wait_ms:1000},helpers:h});
 assert.equal(r.ok,false);assert.equal(r.status,'partial');assert.equal(r.selected,null);
 assert.equal(r.blockers[0].reason,'comment_detail_not_loaded');
 assert.equal(r.attempted_detail_count,1);
 assert.equal(r.inspected.length,0);
});
test('post lookup requires an observed saved card and does not infer other personal posts are saved',async()=>{
 const {h}=harness({[id2]:detail('1000')});
 const r=await research({config:{operation:'post',note_id:id2,scan_limit:1},helpers:h});
 assert.equal(r.status,'complete');assert.equal(r.selected.note_id,id2);
 assert.equal(r.selected.qualifies_comment_threshold,false);
 const miss=await research({config:{operation:'post',note_id:'abcdef123456abcdef123456'},helpers:h});
 assert.equal(miss.status,'not_found');assert.equal(miss.ok,false);
});

function followedHarness(details={},options={}){
 const {h,calls}=harness(details);
 const originalJs=h.js, originalGoto=h.goto_url, originalPage=h.page_info;
 const authorUrl='https://www.xiaohongshu.com/user/profile/abcdef123456abcdef123456';
 let authorPage=false,detailPage=false;
 h.goto_url=async u=>{authorPage=u.startsWith(authorUrl);detailPage=false;return originalGoto(u)};
 for(const fn of ['new_tab','close_tab','switch_tab','activate_tab'])h[fn]=async()=>{throw Error('unexpected tab operation '+fn)};
 h.page_info=async()=>{
   const p=await originalPage();
   if(authorPage&&!detailPage)return {url:authorUrl+'?xsec_token=PRIVATE',title:'Film Studio - 小红书'};
   if(authorPage&&options.wrongNote)return {...p,url:authorUrl};
   return p;
 };
 h.js=async source=>{
   if(source.includes("span.shows"))return "open";
   if(source.includes(".xhs-relation-name")){
     if(options.ambiguous)return {status:'ambiguous'};
     assert.ok(source.includes('Film Studio'));
     return {status:'destination',url:options.destination??authorUrl+'?xsec_token=PRIVATE'};
   }
   if(source.includes('a.click();return true;'))detailPage=true;
   return originalJs(source);
 };
 return {h,calls,authorUrl};
}
test('author catalog follows exact name, returns visible author cards without opening or switching tabs',async()=>{
 const {h,calls,authorUrl}=followedHarness();
 const r=await research({config:{operation:'author',author_name:'Film Studio',scan_limit:2},helpers:h});
 assert.equal(r.status,'complete');assert.equal(r.author_url,authorUrl);
 assert.equal(r.cards.length,2);assert.equal(r.cards[0].author,'Film Studio');assert.equal(r.cards[0].collected,null);
 assert.equal(r.publication_allowed,false);
 assert.equal(calls.filter(x=>x[0]==='goto'&&x[1].startsWith(authorUrl)).length,1);
 assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
test('author post reuses observed card and preserves detail/media evidence without claiming collection membership',async()=>{
 const {h}=followedHarness({[id1]:detail('42')});
 const r=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,comment_limit:1},helpers:h});
 assert.equal(r.status,'complete');assert.equal(r.selected.note_id,id1);
 assert.equal(r.selected.collected,null);assert.equal(r.selected.evidence.author_card,true);
 assert.equal(r.selected.evidence.collection_card,false);
 assert.equal(r.selected.metrics.comments.value,42);
 assert.equal(r.selected.media.video_source_url,undefined);
});
test('author research returns observed text as partial if comment totals are unavailable',async()=>{
 const {h}=followedHarness({[id1]:{found:true,ready:false,heading:'Film technique',body:'Example',sample:[]}});
 const r=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,detail_wait_ms:1000},helpers:h});
 assert.equal(r.status,'partial');assert.equal(r.selected.text,'Example');
 assert.equal(r.selected.metrics.comments.value,null);
 assert.equal(r.selected.qualifies_comment_threshold,false);
});
test('author research fails closed on mismatching post identity or ambiguous author',async()=>{
 const {h}=followedHarness({[id1]:detail('42')},{wrongNote:true});
 const r=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,detail_wait_ms:1000},helpers:h});
 assert.equal(r.status,'blocked');assert.equal(r.reason,'note_identity_not_verified');assert.equal(r.selected,null);
 const ambiguous=await research({config:{operation:'author',author_name:'Film Studio'},helpers:followedHarness({},{ambiguous:true}).h});
 assert.equal(ambiguous.reason,'followed_author_ambiguous');
});

test('same-tab author navigation rejects a non-XHS destination',async()=>{
 const {h,calls}=followedHarness({},{destination:'https://invalid.example/user/profile/abcdef'});
 const r=await research({config:{operation:'author',author_name:'Film Studio'},helpers:h});
 assert.equal(r.reason,'author_profile_destination_invalid');
 assert.equal(calls.some(x=>x[0]==='goto'&&x[1].includes('invalid.example')),false);
});

test('media wait independently refreshes a late player without rereading comments',async()=>{
 const initial=detail('42');initial.media={type:'unknown',video_source_available:false};
 const {h}=followedHarness({[id1]:initial});
 const old=h.js;let reads=0;
 h.js=async source=>{
   if(source.includes("const root=document.querySelector('.note-detail-mask')")&&!source.includes("const mask=document.querySelector('.note-detail-mask')")){
     reads++;return {...detail('42').media,source_kind:'direct_https',ready_state:4};
   }
   return old(source);
 };
 const r=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,comment_limit:1,media_wait_ms:1000},helpers:h});
 assert.equal(r.status,'complete');assert.equal(r.selected.media.status,'direct_source_observed');
 assert.equal(r.selected.media.duration_seconds,72);assert.equal(reads,1);
 assert.equal(r.selected.media.video_source_url,undefined);
});
test('blob-only playback and unknown player do not imply downloadable media or completed STT',async()=>{
 const initial=detail('42');initial.media={type:'video',video_source_available:false,source_kind:'blob',ready_state:0,document_visibility:'hidden'};
 const {h}=followedHarness({[id1]:initial});
 const old=h.js;
 h.js=async source=>{
   if(source.includes("const root=document.querySelector('.note-detail-mask')")&&!source.includes("const mask=document.querySelector('.note-detail-mask')"))return initial.media;
   return old(source);
 };
 const r=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,comment_limit:1,media_wait_ms:1000,include_media_url:true},helpers:h});
 assert.equal(r.selected.media.status,'player_not_ready');
 assert.equal(r.selected.media.video_source_url,undefined);
 assert.equal(r.selected.media.stt.next_step,'obtain_authorized_local_media_before_stt');
 assert.equal(r.selected.media.stt.status,'not_transcribed');
 const unknown=detail('42');unknown.media={type:'unknown',video_source_available:false};
 const u=await research({config:{operation:'post',author_name:'Film Studio',note_id:id1,comment_limit:1},helpers:followedHarness({[id1]:unknown}).h});
 assert.equal(u.selected.media.stt.status,'unverified');
});
test('media wait is bounded and restricted to post research',async()=>{
 const {h,calls}=harness();
 for(const c of [{media_wait_ms:1000},{operation:'post',note_id:id1,media_wait_ms:15001},{operation:'post',note_id:id1,media_wait_ms:-1}])
   await assert.rejects(research({config:c,helpers:h}),/media_wait_ms/);
 assert.equal(calls.length,0);
});

test('direct note_url post reads verified note state and detects browser stream without video DOM',async()=>{
 const {h,calls}=harness({[id1]:{...detail('45'),media:{type:'unknown',video_source_available:false}}});
 const base=h.js;let inspected=0;
 h.js=async source=>{
   if(source.includes('const id = "'+id1+'"')){
     inspected++;
     return {found:true,identity_verified:true,note_id:id1,type:'video',title:'声音设计1',text:'声音设计和节奏剪辑',
       video:{media:{stream:{EF4:[{width:1280,height:720,masterUrl:'http://sns-video-zl.xhscdn.com/demo.mp4'}]}}}};
   }
   return base(source);
 };
 const url=`https://www.xiaohongshu.com/explore/${id1}?xsec_token=private-123&xsec_source=pc_followed`;
 const r=await research({config:{operation:'post',note_url:url,detail_wait_ms:1000},helpers:h});
 assert.equal(r.ok,true);assert.equal(r.selected.note_id,id1);
 assert.equal(r.selected.media.type,'video');assert.equal(r.selected.media.stream_candidate_count,1);
 assert.equal(r.selected.media.status,'stream_source_observed');assert.equal(inspected>=1,true);
 assert.equal(JSON.stringify(r).includes('private-123'),false);
 assert.equal(JSON.stringify(r).includes('demo.mp4'),false);
 assert.ok(calls.some(([type,value])=>type==='goto'&&value===url));
});
test('study of a followed author batches individual notes and produces text-grounded topics',async()=>{
 const {h}=followedHarness({[id1]:{...detail('40'),heading:'声音设计与节奏剪辑',body:'音效和节奏'},
   [id2]:{...detail('10'),heading:'Vlog旅行与旁白',body:'路线和人物故事'}});
 const original=h.js;
 h.js=async source=>{
   const matched=source.match(/const id = "([a-f0-9]{24})"/);
   if(matched)return {found:true,identity_verified:true,note_id:matched[1],type:'video',title:'视频测试',
     video:{media:{stream:{EF4:[{masterUrl:'http://sns-video-zl.xhscdn.com/a.mp4'}]}}}};
   return original(source);
 };
 const r=await research({config:{operation:'study',author_name:'Film Studio',learning_focus:'editing',
  scan_limit:2,study_limit:2,detail_wait_ms:1000,comment_limit:1},helpers:h});
 assert.equal(r.status,'complete');assert.equal(r.studied_count,2);
 assert.equal(r.posts[0].media.download,undefined);
 assert.equal(r.posts[0].study.learning_focus,'editing');
 assert.equal(r.study_overview.interpretation.includes('not verified editing techniques'),true);
 assert.equal(JSON.stringify(r).includes('sns-video-zl.xhscdn.com/a.mp4'),false);
});
test('study by direct account URL does not require own followed profile',async()=>{
 const {h}=harness({[id1]:detail('8')});
 const accountUrl='https://www.xiaohongshu.com/user/profile/abcdef123456abcdef123456';
 const original=h.js;
 h.js=async source=>{
   if(source.includes('const id = "'+id1+'"'))
     return {found:true,identity_verified:true,note_id:id1,type:'video',video:{media:{stream:{}}}};
   return original(source);
 };
 const r=await research({config:{operation:'study',account_url:accountUrl,learning_focus:'vlog',
   scan_limit:2,study_limit:1,detail_wait_ms:1000},helpers:h});
 assert.equal(r.ok,true);assert.equal(r.studied_count,1);
 assert.equal(r.posts[0].study.learning_focus,'vlog');
 assert.equal(r.account_url,accountUrl);
});
