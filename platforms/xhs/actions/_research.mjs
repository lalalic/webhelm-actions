/** Xiaohongshu research: browser-only metadata plus explicitly requested
 * HTTPS CDN downloads. Never posts, follows, reacts, reads credentials, or
 * serializes signed media URLs. Every note is identity-verified. */
import { sleep } from '../../_action_helpers.mjs';
import {readNoteMedia,mediaCandidates,downloadNoteMedia} from './_research_download.mjs';
import {learningFocus,studyEvidence,rankStudyCards,studyOverview} from './_research_study.mjs';

const XHS = 'https://www.xiaohongshu.com';
const MAX_CANDIDATES = 60;
const MAX_SAMPLES = 100;
const noteIdPattern = /^[a-f0-9]{24}$/i;

export function parseMetric(raw) {
  if (typeof raw !== 'string') return { raw: null, value: null, approximate: false };
  const text = raw.trim().replace(/[,，\s]/g, '');
  if (!text || /^(赞|收藏|评论|—|-)$/.test(text)) return { raw: raw.trim() || null, value: null, approximate: false };
  const match = text.match(/^(\d+(?:\.\d+)?)(万|千|w|W|k|K)?(\+)?$/);
  if (!match) return { raw: raw.trim(), value: null, approximate: false };
  const multiplier = /^(万|w)$/i.test(match[2] || '') ? 10000 : /^(千|k)$/i.test(match[2] || '') ? 1000 : 1;
  return { raw: raw.trim(), value: Math.round(Number(match[1]) * multiplier), approximate: multiplier !== 1 || !!match[3] };
}

function intOption(raw, name, fallback, max) {
  if (raw === undefined || raw === null) return fallback;
  if (!Number.isInteger(raw) || raw < 1 || raw > max) throw new TypeError(`${name} must be an integer from 1 to ${max}`);
  return raw;
}

function sourceFor(id) { return `${XHS}/explore/${id}`; }
async function navigateReadOnly(h,url) {
  // In this XHS SPA document.readyState often remains 'interactive' while
  // authenticated content has already rendered. WebHelm goto_url waits for
  // 'complete' and can timeout spuriously; navigate via the semantic navigation
  // browser helper and poll for the expected actual DOM instead.
  await h.goto_url(url,{wait:false});
}
function validXhsUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new TypeError('note_url must be a Xiaohongshu HTTPS note URL'); }
  if (url.protocol !== 'https:' || url.hostname !== 'www.xiaohongshu.com' ||
      url.username || url.password || url.port ||
      !/^\/(?:explore|discovery\/item)\/[a-f0-9]{24}$/i.test(url.pathname))
    throw new TypeError('note_url must be an HTTPS Xiaohongshu note detail URL');
  return url.pathname.match(/([a-f0-9]{24})$/i)[1];
}
function validAccountUrl(input) {
  let url;
  try {url=new URL(input)}catch{throw new TypeError('account_url must be an HTTPS Xiaohongshu user profile URL')}
  if(url.protocol!=='https:'||url.hostname!=='www.xiaohongshu.com'||url.username||url.password||url.port||
     !/^\/user\/profile\/[a-z0-9]{8,40}$/i.test(url.pathname))
    throw new TypeError('account_url must be an HTTPS Xiaohongshu user profile URL');
  return {navigation_url:url.href,profile_url:url.origin+url.pathname};
}
const snapshotCardScript = `(() => Array.from(document.querySelectorAll('section.note-item[data-note-id]')).map(e => {
  const id=e.getAttribute('data-note-id')||'';
  return {note_id:id,title:(e.querySelector('a.title')?.textContent||'').trim(),
    author:(e.querySelector('.author .name')?.textContent||'').trim(),
    likes_display:(e.querySelector('.like-wrapper .count')?.textContent||'').trim(),
    collected:true,source_url:'https://www.xiaohongshu.com/explore/'+id};
}).filter(x => /^[a-f0-9]{24}$/i.test(x.note_id)))()`;
const ownProfileScript = `(() => {
  const a=[...document.querySelectorAll('a[href*="/user/profile/"]')]
    .find(e => (e.textContent||'').trim()==='我');
  return a?.href?.split('?')[0]||'';
})()`;
// Video initialization is independent of comment hydration. Inspect only the
// current detail's HTML player; a blob URL is not a downloadable source.
const mediaScript = `(() => {
  const root=document.querySelector('.note-detail-mask');
  const v=root?.querySelector('video');
  const src=v?.currentSrc||v?.src||v?.querySelector('source[src]')?.src||'';
  const host=(()=>{try{const u=new URL(src);return u.protocol==='https:' &&
    !u.username&&!u.password&&u.hostname.endsWith('.xhscdn.com')?u.hostname:null}catch{return null}})();
  const type=v?'video':root?.querySelector('.swiper-slide img,.note-image-box img')?'images':'unknown';
  return {type,video_source_available:!!host,video_source_host:host,
    video_source_url:host?src:null,source_kind:host?'direct_https':src.startsWith('blob:')?'blob':src?'other':'missing',
    ready_state:v?.readyState??null,network_state:v?.networkState??null,
    error_code:v?.error?.code??null,document_visibility:document.visibilityState,
    duration_seconds:Number.isFinite(v?.duration)&&v.duration>0?Math.round(v.duration*100)/100:null,
    embedded_caption_tracks:v?.querySelectorAll('track').length||0};
})()`;
// Only read text nodes of the *currently opened* detail, not list card metrics.
const detailScript = `(() => {
  const mask=document.querySelector('.note-detail-mask');
  const detail=mask?.querySelector('.note-container');
  const bar=mask?.querySelector('.engage-bar-container');
  const comments=mask?.querySelector('.comments-el');
  const text=e=>(e?.textContent||'').trim();
  const total=text(comments?.querySelector('.total'));
  const countTotal=total.match(/(?:共|总计|全部)\\s*([\\d.,万千kKwW+]+)\\s*条评论/);
  const btn=cls=>text(bar?.querySelector(cls+' .count'));
  const commentItems=[...(comments?.querySelectorAll('.comment-item')||[])];
  const list=commentItems.map((c,i)=>({
    dom_index:i,comment_id:(c.id||'').replace(/^comment-/,''),
    text:text(c.querySelector('.content .note-text')),
    time:text(c.querySelector('.date > span:first-child')),
    is_reply:c.classList.contains('comment-item-sub'),
    reply_label:text(c.querySelector('.reply .count'))
  })).filter(c=>c.text);
  return {found:!!detail,ready:!!countTotal && !!text(bar?.querySelector('.collect-wrapper .count')) && !!text(bar?.querySelector('.chat-wrapper .count')),
    heading: text(detail?.querySelector('.title,.note-content .title')),
    body:text(detail?.querySelector('.desc,.note-content .desc')).slice(0,4500),
    likes_display:btn('.like-wrapper'),saves_display:btn('.collect-wrapper'),
    comments_display:countTotal?.[1]||null,comments_header:total||null,
    comment_button_display:btn('.chat-wrapper'),
    sample:list,visible_comment_count:list.length,
    loading:!!(comments?.innerText||'').includes('加载中'),
    media:${mediaScript},
    auth_blocked:/登录后|登录查看|扫码登录|请先登录/.test(detail?.innerText||'')};
})()`;

function noteIdentity(url,id){
  try{const u=new URL(url);return u.origin===XHS &&
    [`/explore/${id}`,`/discovery/item/${id}`].includes(u.pathname)}catch{return false}
}
function mediaStatus(m){
  if(!m||m.type==='unknown')return 'unverified';
  if(m.type==='images')return 'not_applicable';
  if(m.video_source_available)return 'direct_source_observed';
  if(m.error_code)return 'player_error';
  if(m.ready_state===0)return 'player_not_ready';
  if(m.source_kind==='blob')return 'browser_stream_only';
  return 'source_unavailable';
}
async function refreshMedia(h,d,card,waitMs){
  if(!d?.found||!waitMs||d.media?.video_source_available||d.media?.type==='images')return d;
  const attempts=Math.ceil(waitMs/500);
  for(let i=0;i<attempts;i++){
    await sleep(500);
    if(!noteIdentity((await h.page_info()).url,card.note_id))break;
    let m=null;
    try{m=await h.js(mediaScript)}catch{}
    if(!m)continue;
    if(!noteIdentity((await h.page_info()).url,card.note_id))break;
    d={...d,media:m};
    if(m.video_source_available||m.type==='images'||m.error_code||
       (m.source_kind==='blob'&&m.ready_state>=2))break;
  }
  return d;
}

function normalizeDetail(data, candidate, observedAt, limit, includeMediaUrl=false) {
  const likes = parseMetric(data.likes_display || candidate.likes_display || '');
  const saves = parseMetric(data.saves_display || '');
  // Trust the explicitly labelled comment total. The chat count is supplemental
  // evidence only and never replaces a missing comment total for qualification.
  const comments = parseMetric(data.comments_display || '');
  const raw = Array.isArray(data.sample) ? data.sample : [];
  const seen = new Set();
  const sample = raw.filter(x => {
    const key = x.comment_id || `${x.dom_index}:${x.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,limit).map(({dom_index,comment_id,text,time,is_reply,reply_label})=>({dom_index,comment_id,text,time,is_reply,reply_label}));
  return {
    note_id:candidate.note_id, url:sourceFor(candidate.note_id),
    title:data.heading||candidate.title,author:candidate.author,
    collected: candidate.collected,
    text:data.body || null,
    media:data.media?{type:data.media.type,status:mediaStatus(data.media),video_source_available:data.media.video_source_available,
      source_kind:data.media.source_kind??null,ready_state:data.media.ready_state??null,
      network_state:data.media.network_state??null,error_code:data.media.error_code??null,
      document_visibility:data.media.document_visibility??null,
      video_source_host:data.media.video_source_host,duration_seconds:data.media.duration_seconds,
      embedded_caption_tracks:data.media.embedded_caption_tracks,
      ...(includeMediaUrl&&data.media.video_source_available?{video_source_url:data.media.video_source_url}:{}),
      stt:{status:data.media.type==='video'?'not_transcribed':data.media.type==='images'?'not_applicable':'unverified',
        next_step:data.media.type==='video'?(data.media.video_source_available?
          'transfer_authorized_video_to_worknode_and_run_stt':'obtain_authorized_local_media_before_stt'):null}}:null,
    metrics:{likes,saves,comments},
    comments_header:data.comments_header || null,
    comment_button_display:data.comment_button_display || null,
    comments_sample:sample,
    sampled_count:sample.length,
    sampled_coverage:'visible_loaded_dom_only',
    observed_at:observedAt,
    evidence:{collection_card:candidate.collected===true,author_card:candidate.collected===null,
      detail_loaded:candidate.collected===true?!!data.ready:!!data.found,comment_total_from:comments.value!==null?'detail .comments-el .total':null}
  };
}
async function currentProfile(h) {
  // XHS keeps network requests alive; waiting for full load can timeout even
  // when the signed-in DOM has already hydrated. Check the existing tab first.
  const valid=raw=>{
    try{const url=new URL(raw);return url.origin===XHS && /^\/user\/profile\/[a-z0-9]+$/i.test(url.pathname)
      ?url.origin+url.pathname:null}catch{return null}
  };
  let profile=valid(await h.js(ownProfileScript).catch(()=>null));
  if(profile)return profile;
  await navigateReadOnly(h,`${XHS}/explore`);
  for(let i=0;i<12;i++){
    profile=valid(await h.js(ownProfileScript).catch(()=>null));
    if(profile)return profile;
    await sleep(400);
  }
  return null;
}
// Resolve only an exact display name in the signed-in account's visible following
// list. Follow controls themselves are never clicked. Route the site's
// synchronous profile-link navigation into the existing leased tab.
async function followedProfile(h,profile,name) {
  await navigateReadOnly(h,profile);
  // The count can render before Vue binds its click handler. Verify the
  // profile and the actual list, not just the synchronous click receipt.
  let opened=false;
  for(let i=0;i<24;i++){
    const page=await h.page_info().catch(()=>null);
    if(page?.url?.split('?')[0]!==profile){await sleep(350);continue;}
    const state=await h.js(`(() => {
      if(document.querySelector('.xhs-relation-name'))return 'open';
      const e=[...document.querySelectorAll('span.shows')].find(x=>x.textContent.trim()==='关注'&&x.getBoundingClientRect().width>0);
      if(!e || !e.parentElement.classList.contains('clickable'))return 'waiting';
      if(${i} % 4===3)e.parentElement.click();
      return 'waiting';
    })()`).catch(()=>null);
    if(state==='open'){opened=true;break;}
    await sleep(450);
  }
  if(!opened)return {reason:'following_list_unavailable'};
  let destination=null;
  for(let i=0;i<16;i++){
    const result=await h.js(`(() => {
      const names=[...document.querySelectorAll('.xhs-relation-name')];
      const matches=names.filter(e=>e.textContent.trim()===${JSON.stringify(name)});
      if(matches.length>1)return {status:'ambiguous'};
      if(matches.length===1){
        const node=matches[0], link=node.closest('a[href]');
        if(link)return {status:'destination',url:link.href};
        // XHS uses window.open for this specific profile-name click.
        // Capture its navigation destination synchronously, without opening
        // a foreground tab. Always restore the original browser function.
        const original=window.open;
        let url=null;
        try{
          window.open=function(value){if(url===null)url=String(value||'');return null;};
          node.click();
        }finally{window.open=original;}
        return url?{status:'destination',url}:{status:'unavailable'};
      }
      const last=names[names.length-1];
      if(last)last.scrollIntoView({block:'end'});
      return {status:'waiting'};
    })()`).catch(()=>null);
    if(result?.status==='ambiguous')return {reason:'followed_author_ambiguous'};
    if(result?.status==='unavailable')return {reason:'author_same_tab_destination_unavailable'};
    if(result?.status==='destination'){destination=result.url;break;}
    await sleep(350);
  }
  if(!destination)return {reason:'author_not_found_in_loaded_following'};
  let target=null;
  try{target=new URL(destination,XHS)}catch{}
  if(target?.origin!==XHS || !/^\/user\/profile\/[a-z0-9]+$/i.test(target.pathname) ||
      target.username || target.password || target.pathname===new URL(profile).pathname)
    return {reason:'author_profile_destination_invalid'};
  await navigateReadOnly(h,target.href);
  for(let i=0;i<24;i++){
    const page=await h.page_info().catch(()=>null);
    let url=null;
    try{url=new URL(page?.url)}catch{}
    if(url?.origin===XHS && url.pathname===target.pathname && page.title===name+' - 小红书')
      return {url:url.origin+url.pathname};
    await sleep(350);
  }
  return {reason:'author_profile_not_verified'};
}
async function collectCards(h,profile,limit,requestedId=null,author=null,isAccount=false) {
  if(!author&&!isAccount)await navigateReadOnly(h,`${profile}?tab=fav&subTab=note`);
  let cards=[];
  for (let i=0;i<16;i++) {
    try { cards=await h.js(snapshotCardScript); } catch { cards=[]; }
    if (cards.length) break;
    await sleep(400);
  }
  // Hydration is incremental: the XHS profile often has 10 cards initially
  // and 30 only a few seconds later. A 'not found' from the first batch is
  // not evidence that the saved post is absent.
  if(requestedId && !cards.some(x=>x.note_id===requestedId)) {
    for(let i=0;i<12;i++) {
      await sleep(500);
      try { cards=await h.js(snapshotCardScript); } catch { cards=[]; }
      if(cards.some(x=>x.note_id===requestedId)) break;
    }
  }
  // XHS loads more collection cards on scroll; never silently claim exhaustive coverage.
  for (let i=0;i<10 && cards.length<limit;i++) {
    if(author && requestedId && cards.some(x=>x.note_id===requestedId))break;
    const count=cards.length;
    await h.js('window.scrollTo(0,document.body.scrollHeight)');
    await sleep(400);
    try { cards=await h.js(snapshotCardScript); } catch { cards=[]; }
    if(cards.length===count && i>=3) break;
  }
  return cards.slice(0,limit).map(card=>(author||isAccount)?{...card,author:author||card.author,collected:null}:card);
}
async function openFromCollection(h,profile,card,author=null,isAccount=false) {
  if(!author&&!isAccount)await navigateReadOnly(h,`${profile}?tab=fav&subTab=note`);
  let clicked=false;
  for(let i=0;i<12;i++) {
    try { clicked=await h.js(`(() => {
      const e=Array.from(document.querySelectorAll('section.note-item'))
        .find(c=>c.getAttribute('data-note-id')===${JSON.stringify(card.note_id)});
      const a=e?.querySelector('a.cover,a.title');
      if(!a)return false;
      a.click();return true;
    })()`); } catch { clicked=false; }
    if(clicked)break;
    await sleep(350);
  }
  return clicked;
}
async function extractDetail(h,card,sampleLimit,maxWaitMs,includeMediaUrl=false,author=null,mediaWaitMs=0,allowPartial=false) {
  let d=null,identityVerified=false;
  const attempts=Math.ceil(maxWaitMs/500);
  for(let i=0;i<attempts;i++) {
    try { d=await h.js(detailScript); } catch { d=null; }
    const current=(await h.page_info()).url;
    if (/\/404(?:\?|$)|\/login(?:\?|$)/i.test(current))
      return {status:'blocked',reason:'post_detail_unavailable',note_id:card.note_id,url:sourceFor(card.note_id)};
    if(d?.auth_blocked)
      return {status:'blocked',reason:'login_required',note_id:card.note_id,url:sourceFor(card.note_id)};
    if(author){
      // Verify the modal's note identity before accepting content.
      identityVerified=noteIdentity(current,card.note_id);
    }
    if(d?.ready && (!author||identityVerified)) break;
    await sleep(500);
  }
  // Expand visible comment threads to improve coverage, without API calls or
  // any action that changes a post's comments, likes, saves, or publication.
  if(d?.ready && (!author||identityVerified) && sampleLimit > (d.sample?.length||0)) {
    for(let i=0;i<5;i++) {
      let opened=0;
      try { opened=await h.js(`(() => {
        const root=document.querySelector('.note-detail-mask .comments-el');
        if(!root)return 0;
        const options=[...root.querySelectorAll('*')].filter(e =>
          e.children.length===0 && /^(展开\s*\d+\s*条回复|展开更多回复|展开更多)$/.test((e.textContent||'').trim()));
        options.slice(0,3).forEach(e=>e.click());
        return options.length;
      })()`); } catch { break; }
      if(!opened) break;
      await sleep(500);
      try { d=await h.js(detailScript); } catch { break; }
      if((d.sample?.length||0)>=sampleLimit) break;
    }
  }
  if(mediaWaitMs&&d?.found&&noteIdentity((await h.page_info()).url,card.note_id))d=await refreshMedia(h,d,card,mediaWaitMs);
  if(author && !identityVerified)return {status:'blocked',reason:'note_identity_not_verified',note_id:card.note_id};
  if((author||allowPartial) && d?.found && !d.ready && (d.heading||d.body)){
    return {status:'partial',reason:'comment_detail_not_loaded',post:normalizeDetail(d,card,new Date().toISOString(),sampleLimit,includeMediaUrl)};
  }
  if(!d?.ready) return {status:'blocked',reason:'comment_detail_not_loaded',note_id:card.note_id,
    url:sourceFor(card.note_id),likes_from_collection:parseMetric(card.likes_display),
    comments_verified:false,details_accessible:!!d?.found};
  const post=normalizeDetail(d,card,new Date().toISOString(),sampleLimit,includeMediaUrl);
  return {status:'complete',post};
}

// The note state is used only for the active, identity-verified detail.
// No candidate URL, signed parameter or browser identity is returned/logged.
async function enrichPost(h,post,config){
  let note=null;
  try{note=await readNoteMedia(h,post.note_id)}catch{}
  if(!note?.identity_verified||note.note_id!==post.note_id)return post;
  if(!post.title && note.title)post.title=note.title;
  if(!post.text && note.text)post.text=note.text;
  if(note.type!=='video')return post;
  const count=mediaCandidates(note.video).length;
  const previous=post.media||{};
  post.media={...previous,type:'video',note_type_verified:true,
    stream_candidate_count:count,downloadable_source_observed:count>0,
    status:count>0?'stream_source_observed':previous.status||'source_unavailable',
    stt:previous.stt?.status==='transcribed'?previous.stt:{status:'not_transcribed',
      next_step:count>0?'download_authorized_media_then_run_stt':'obtain_authorized_local_media_before_stt'}};
  if(config.download_media===true){
    try{post.media.download=await downloadNoteMedia({note_id:post.note_id,video:note.video,
      output_dir:config.output_dir,max_media_mb:config.max_media_mb??250,
      download_timeout_ms:config.download_timeout_ms??45000});}
    catch(error){post.media.download={note_id:post.note_id,status:'failed',reason:String(error.message).slice(0,180)}}
  }
  return post;
}
function stateOnlyPost(note,id,card,sampleLimit){
  return {note_id:id,url:sourceFor(id),title:note.title||card.title||'',author:card.author||null,
    collected:card.collected??null,text:note.text||null,
    media:{type:note.type==='video'?'video':'unknown',status:'unverified',
      stt:{status:note.type==='video'?'not_transcribed':'not_applicable'}},
    metrics:{likes:parseMetric(''),saves:parseMetric(''),comments:parseMetric('')},
    comments_sample:[],sampled_count:0,sampled_coverage:'not_observed',observed_at:new Date().toISOString(),
    evidence:{note_state_identity_verified:true,detail_loaded:false,comment_total_from:null}};
}
async function researchDirectPost(h,url,id,config,sampleLimit,waitMs,threshold,mediaWaitMs){
  await navigateReadOnly(h,url);
  let identity=false, note=null;
  for(let i=0;i<12;i++){
    const page=await h.page_info().catch(()=>null);
    if(page && /\/(404|login)(?:\?|$)/.test(page.url||''))
      return {ok:false,status:'blocked',operation:'post',reason:'note_page_unavailable',publication_allowed:false};
    if(page&&noteIdentity(page.url,id)){
      identity=true;
      try{note=await readNoteMedia(h,id)}catch{}
      if(note?.identity_verified)break;
    }
    await sleep(350);
  }
  if(!identity||!note?.identity_verified)
    return {ok:false,status:'blocked',operation:'post',reason:'target_note_identity_unverified',publication_allowed:false};
  const card={note_id:id,author:null,collected:null,title:note.title||'',likes_display:''};
  const result=await extractDetail(h,card,sampleLimit,waitMs,false,true,mediaWaitMs,true);
  let post=result.post;
  if(!post)post=stateOnlyPost(note,id,card,sampleLimit);
  await enrichPost(h,post,config);
  post.qualifies_comment_threshold=post.metrics.comments.value!==null && post.metrics.comments.value>threshold;
  return {ok:!!post,status:result.post?result.status:'partial',operation:'post',
    selected:post,source:'signed_in_xhs_browser_current_note',
    coverage:'current_note_only; comments may be unavailable',
    publication_allowed:false,
    ...(result.reason?{reason:result.reason}:result.post?{}:{reason:'detail_dom_unavailable; verified_note_state_only'})};
}
async function researchStudy(h,{author,account,limit,studyLimit,sampleLimit,waitMs,threshold,focus,downloadLimit,config,mediaWaitMs}){
  let target;
  if(author){
    const own=await currentProfile(h);
    if(!own)return {ok:false,status:'blocked',operation:'study',reason:'login_or_own_profile_unavailable'};
    target=await followedProfile(h,own,author);
    if(target.reason)return {ok:false,status:'blocked',operation:'study',reason:target.reason,author};
  }else{
    target={url:account.profile_url};
    await navigateReadOnly(h,account.navigation_url);
    const page=await h.page_info().catch(()=>null);
    if(!page || !page.url.startsWith(account.profile_url))
      return {ok:false,status:'blocked',operation:'study',reason:'account_profile_not_verified'};
  }
  const isAccount=!!account;
  const list=await collectCards(h,target.url,limit,null,author,isAccount);
  if(!list.length)return {ok:false,status:'blocked',operation:'study',reason:'no_visible_account_cards',
    coverage:'visible_account_cards_only',publication_allowed:false};
  const selected=rankStudyCards(list,focus).slice(0,studyLimit);
  const posts=[],blockers=[];
  let downloads=0;
  // A note detail may replace/recycle the account card grid. Re-establish the
  // verified profile before EVERY next post; never reuse the last modal.
  const accountNavigation=author?target.url:account.navigation_url;
  for(const card of selected){
    await navigateReadOnly(h,accountNavigation);
    const clicked=await openFromCollection(h,target.url,card,author,isAccount);
    if(!clicked){blockers.push({note_id:card.note_id,reason:'account_card_not_available_for_click'});continue;}
    const result=await extractDetail(h,card,sampleLimit,waitMs,false,author||'account',mediaWaitMs,true);
    let post=result.post;
    if(!post){
      let state=null;
      try{if(noteIdentity((await h.page_info()).url,card.note_id))state=await readNoteMedia(h,card.note_id)}catch{}
      if(state?.identity_verified)post=stateOnlyPost(state,card.note_id,card,sampleLimit);
    }
    if(!post){blockers.push({note_id:card.note_id,reason:result.reason||'detail_unavailable'});continue;}
    const canDownload=config.download_media===true&&downloads<downloadLimit;
    await enrichPost(h,post,{...config,download_media:canDownload});
    if(post.media?.download&&post.media.download.status!=='source_unavailable')downloads++;
    post.study=studyEvidence(focus,post.title,post.text);
    post.study.evidence_level='title_and_visible_text';
    post.qualifies_comment_threshold=post.metrics.comments.value!==null&&post.metrics.comments.value>threshold;
    posts.push({status:result.post?result.status:'partial',...post});
  }
  const partial=blockers.length>0||posts.some(p=>p.status!=='complete'||
    (p.media?.download && !['downloaded','reused','source_unavailable'].includes(p.media.download.status)));
  return {ok:posts.length>0,status:posts.length?(partial?'partial':'complete'):'blocked',
    operation:'study',author:author||null,account_url:target.url,
    learning_focus:focus,study_limit:studyLimit,observed_account_cards:list.length,
    attempted_count:selected.length,studied_count:posts.length,posts,blockers,
    study_overview:studyOverview(posts,focus),
    coverage:'visible_account_cards_only; ranked by title keyword matches; not exhaustive',
    source:'signed_in_xhs_browser_visible_dom_and_verified_note_state',publication_allowed:false};
}

/**
 * config: {operation:'collections'|'author'|'post'|'study', author_name?:exact followed display name, account_url?:profile URL, scan_limit:1..60,
 *          min_comments_exclusive:integer>=0, comment_limit:1..100,
 *          detail_wait_ms:1000..30000, media_wait_ms?:0..15000, note_id?:ID, note_url?:XHS URL,
 *          learning_focus?:editing|vlog|general, study_limit?:1..12, download_media?:boolean,
 *          download_limit?:1..8, output_dir?:absolute path, max_media_mb?:1..1024}
 * Returns read-only, evidence-labelled metrics. Qualification requires a
 * visible, labelled comment count. Never infer from likes or a loaded sample.
 */
export default async function research({config:c={},helpers:h,log=()=>{}}) {
  const operation=c.operation==='batch'?'study':c.operation||'collections';
  if(!['collections','author','post','study'].includes(operation)) throw new TypeError('operation must be collections, author, post or study');
  const author=c.author_name;
  if(author!==undefined&&(typeof author!=='string'||!author.trim()||author!==author.trim()||author.length>100))
    throw new TypeError('author_name must be an exact followed display name');
  const account=c.account_url===undefined?null:validAccountUrl(c.account_url);
  if(author&&account)throw new TypeError('author_name and account_url are mutually exclusive');
  if(operation==='author'&&!author)throw new TypeError('author operation requires author_name');
  if(operation==='study'&&!author&&!account)throw new TypeError('study requires author_name or account_url');
  if(operation==='collections'&&(author||account))throw new TypeError('author_name/account_url require author, post or study operation');
  if(operation==='author'&&account)throw new TypeError('account_url requires study operation');
  if(operation==='post'&&account)throw new TypeError('account_url requires study operation');
  const limit=intOption(c.scan_limit,'scan_limit',20,MAX_CANDIDATES);
  const sampleLimit=intOption(c.comment_limit,'comment_limit',operation==='study'?8:50,MAX_SAMPLES);
  const waitMs=intOption(c.detail_wait_ms,'detail_wait_ms',operation==='study'?4500:10000,30000);
  if(waitMs<1000)throw new TypeError('detail_wait_ms must be at least 1000');
  const threshold=c.min_comments_exclusive??1000;
  if(!Number.isInteger(threshold)||threshold<0)throw new TypeError('min_comments_exclusive must be a nonnegative integer');
  if(c.include_media_url!==undefined&&typeof c.include_media_url!=='boolean')throw new TypeError('include_media_url must be boolean');
  if(c.download_media!==undefined&&typeof c.download_media!=='boolean')throw new TypeError('download_media must be boolean');
  if(c.download_media&&operation!=='post'&&operation!=='study')throw new TypeError('download_media requires post or study');
  if(c.output_dir!==undefined&&(typeof c.output_dir!=='string'||!c.output_dir.startsWith('/')))
    throw new TypeError('output_dir must be an absolute path');
  if(c.max_media_mb!==undefined&&(!Number.isInteger(c.max_media_mb)||c.max_media_mb<1||c.max_media_mb>1024))
    throw new TypeError('max_media_mb must be an integer from 1 to 1024');
  if(c.download_timeout_ms!==undefined&&(!Number.isInteger(c.download_timeout_ms)||c.download_timeout_ms<1000||c.download_timeout_ms>180000))
    throw new TypeError('download_timeout_ms must be 1000..180000');
  const mediaWaitMs=c.media_wait_ms??(operation==='post'&&c.include_media_url===true?6000:0);
  if(!Number.isInteger(mediaWaitMs)||mediaWaitMs<0||mediaWaitMs>15000)
    throw new TypeError('media_wait_ms must be an integer from 0 to 15000');
  if(!['post','study'].includes(operation)&&mediaWaitMs)
    throw new TypeError('media_wait_ms requires post or study operation');
  const requestedId=c.note_url?validXhsUrl(c.note_url):c.note_id||null;
  if(requestedId&&!noteIdPattern.test(requestedId))throw new TypeError('invalid note_id');
  if(c.note_url&&c.note_id&&c.note_id.toLowerCase()!==requestedId.toLowerCase())throw new TypeError('note_url/note_id mismatch');
  if(operation==='post'&&!requestedId)throw new TypeError('post mode requires note_id or note_url');
  if(operation==='author'&&requestedId)throw new TypeError('author catalog does not accept note_id or note_url; use post');
  if(operation==='study'&&requestedId)throw new TypeError('study requires account/author; for a note use post');
  const studyLimit=intOption(c.study_limit,'study_limit',5,12);
  const downloadLimit=intOption(c.download_limit,'download_limit',2,8);
  const focus=learningFocus(c.learning_focus||'general');
  if(operation==='study')return researchStudy(h,{author,account,limit,studyLimit,sampleLimit,waitMs,threshold,focus,downloadLimit,config:c,mediaWaitMs});
  if(operation==='post'&&c.note_url&&!author)
    return researchDirectPost(h,c.note_url,requestedId,c,sampleLimit,waitMs,threshold,mediaWaitMs);

  const profile=await currentProfile(h);
  if(!profile) return {ok:false,status:'blocked',operation,reason:'login_or_own_profile_unavailable'};
  if(author){
    const target=await followedProfile(h,profile,author);
    {
      if(target.reason)return {ok:false,status:'blocked',operation,author,reason:target.reason,publication_allowed:false};
      const list=await collectCards(h,target.url,operation==='post'?MAX_CANDIDATES:limit,requestedId,author);
      const base={operation,author,author_url:target.url,observed_author_cards:list.length,
        coverage:'visible_author_cards_only; not all author posts',source:'signed_in_xhs_browser_visible_dom',
        publication_allowed:false};
      if(operation==='author')return {...base,ok:list.length>0,status:list.length?'complete':'blocked',
        ...(list.length?{}:{reason:'author_notes_unavailable_or_empty'}),cards:list};
      const card=list.find(x=>x.note_id===requestedId);
      if(!card)return {...base,ok:false,status:'not_found',reason:'post_not_found_in_loaded_author_cards',selected:null};
      if(!await openFromCollection(h,target.url,card,author))
        return {...base,ok:false,status:'blocked',reason:'author_card_not_available_for_click',selected:null};
      const result=await extractDetail(h,card,sampleLimit,waitMs,c.include_media_url===true,author,mediaWaitMs);
      if(result.post){
        await enrichPost(h,result.post,c);
        result.post.qualifies_comment_threshold=result.post.metrics.comments.value!==null&&result.post.metrics.comments.value>threshold;
      }
      return {...base,ok:result.status==='complete',status:result.status,selected:result.post??null,
        ...(result.reason?{reason:result.reason}:{})};
    }
  }
  const list=await collectCards(h,profile,Math.max(limit,operation==='post'?60:limit),requestedId);
  if(!list.length) return {ok:false,status:'blocked',operation,reason:'collections_unavailable_or_empty',
    collection_url:`${profile}?tab=fav&subTab=note`,observed_at:new Date().toISOString()};
  const cards=operation==='post' ? list.filter(x=>x.note_id===requestedId) : list.slice(0,limit);
  if(!cards.length) return {ok:false,status:'not_found',operation,reason:'post_not_found_in_loaded_collections',
    observed_cards:list.length,collection_url:`${profile}?tab=fav&subTab=note`};
  const inspected=[],blockers=[];
  let selected=null;
  for(const card of cards) {
    const clicked=await openFromCollection(h,profile,card);
    if(!clicked){blockers.push({note_id:card.note_id,reason:'collection_card_not_available_for_click'});continue;}
    const result=await extractDetail(h,card,sampleLimit,waitMs,c.include_media_url===true,null,mediaWaitMs);
    if(result.status==='complete') {
      const post=result.post;
      if(operation==='post')await enrichPost(h,post,c);
      const count=post.metrics.comments.value;
      // The raw total must be present; approximation is allowed only when the
      // displayed count itself confidently exceeds the chosen threshold.
      post.qualifies_comment_threshold=count!==null&&count>threshold;
      inspected.push(post);
      if(operation==='post'||post.qualifies_comment_threshold){selected=post;break;}
    } else blockers.push({note_id:card.note_id,reason:result.reason});
  }
  const output={ok:!!selected,status:selected?'complete':blockers.length?'partial':'no_qualifying_post',operation,
    minimum_comments_exclusive:threshold,selected,
    inspected:inspected.map(p=>({note_id:p.note_id,url:p.url,title:p.title,metrics:p.metrics,
      qualifies_comment_threshold:p.qualifies_comment_threshold,observed_at:p.observed_at})),
    blockers,observed_collection_cards:list.length,attempted_detail_count:inspected.length+blockers.length,
    collection_url:`${profile}?tab=fav&subTab=note`,observed_at:new Date().toISOString(),
    coverage:'collection_cards_first_to_last_visible; not all saved posts',
    source:'signed_in_xhs_browser_visible_dom',publication_allowed:false};
  log(JSON.stringify({action:'xhs.research',operation,status:output.status,
    attempted:output.attempted_detail_count,selected_id:selected?.note_id||null}));
  return output;
}
