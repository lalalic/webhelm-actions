/** Evidence-based study themes. These tags are text matches, not video analysis. */
const TERMS={
  editing:[
    ['hook',/开头|前.?3秒|钩子|hook|吸引注意/i],
    ['pacing',/节奏|卡点|剪辑点|节拍|cut|快剪|慢剪/i],
    ['sound_design',/声音设计|音效|拟音|环境音|音频|bgm|背景音乐|sound/i],
    ['story_structure',/叙事|故事|结构|冲突|反转|起承转合/i],
    ['transition',/转场|匹配剪辑|蒙太奇|衔接|transition/i],
    ['subtitles',/字幕|标题字|字卡|caption/i],
    ['shot_language',/镜头|景别|运镜|构图|分镜|shot/i],
  ],
  vlog:[
    ['personal_story',/人物|故事|生活|日常|经历|真实|记录|旅居/i],
    ['opening_hook',/开头|钩子|hook|悬念/i],
    ['route_and_place',/路线|旅行|旅游|街头|城市|walk|走路|出发/i],
    ['shooting',/镜头|拍摄|构图|运镜|机位|景别/i],
    ['voiceover',/旁白|配音|口播|讲述|对话/i],
    ['editing',/剪辑|节奏|转场|配乐|字幕|bgm/i],
    ['character_action',/人物|行为|互动|声音|细节/i],
  ],
  general:[],
};
export function learningFocus(value='general'){
  const input=String(value||'general').trim().toLowerCase();
  const normalized=({'剪辑':'editing','后期':'editing','editing':'editing','vlog':'vlog','vlog技巧':'vlog','短视频':'vlog','general':'general','通用':'general'})[input];
  if(!normalized)throw TypeError('learning_focus must be editing, vlog or general');
  return normalized;
}
export function studyEvidence(focus, title='', text=''){
  const normalized=learningFocus(focus);
  const haystack=(String(title||'')+'\n'+String(text||'')).slice(0,6000);
  const matches=TERMS[normalized].filter(([,re])=>re.test(haystack)).map(([id])=>id);
  return {learning_focus:normalized,observed_text_signals:matches,
    basis:'post_title_and_visible_text_only',video_editing_analysis:'not_performed',
    score:matches.length};
}
export function rankStudyCards(cards,focus){
  const normalized=learningFocus(focus);
  return [...cards].map((card,index)=>({card,index,score:studyEvidence(normalized,card.title).score}))
    .sort((a,b)=>b.score-a.score||a.index-b.index).map(({card})=>card);
}
const REVIEW_GUIDES={
  editing:[
    'Measure the first 3–5 seconds: what creates the hook and when is the first cut?',
    'Map shot order, cut positions, camera movement and transitions to narrative purpose.',
    'Examine BGM continuity, sound effects, changes in ambience and ending fades.',
    'Check subtitle style, placement and timing against spoken words.',
    'Identify which real scene action, not decorative scenery, advances the story.',
  ],
  vlog:[
    'Identify the personal story, character action and audience-facing opening hook.',
    'Reconstruct the route, locations and sequence of experiences from actual footage.',
    'Separate spoken natural dialogue, voiceover, ambient sound and music.',
    'Map the beginning, development, emotional turn and deliberate ending.',
    'Compare shot choices, captions and edit pacing with the intended story.',
  ],
  general:['Inspect source video and transcript before claiming a demonstrated technique.'],
};
export function studyOverview(posts,focus){
  const counts={};
  for(const post of posts){
    for(const tag of post.study?.observed_text_signals||[]) counts[tag]=(counts[tag]||0)+1;
  }
  const normalized=learningFocus(focus);
  return {learning_focus:normalized,text_signal_counts:counts,
    video_review_checklist:REVIEW_GUIDES[normalized],
    interpretation:'keyword matches are leads for manual/vision review, not verified editing techniques',
    next_step:'Review downloaded clips for hook, shot sequence, pacing, sound continuity, subtitles and endings; run STT or video analysis separately.'};
}
