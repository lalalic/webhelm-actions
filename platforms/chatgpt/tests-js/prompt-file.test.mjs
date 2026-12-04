import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {existsSync,readFileSync} from 'node:fs';
import {run as newThread,verifiedSidebarReceipt} from '../actions/_new_thread.mjs';
import {run as newTurn} from '../actions/_new_turn.mjs';
import {withPromptFile,deliveryMessage,PROMPT_FILE_MESSAGE,PROMPT_FILE_THRESHOLD} from '../actions/_prompt-file.mjs';
import {SEND_ENABLED_JS,CLICK_SEND_JS} from '../runtime/lifecycle-common.mjs';

function browserFixture(){
  const calls={uploads:[],navigation:[],clicks:0};
  let clicked=false;
  const helpers={
    sleep:async()=>{},
    goto_url:async url=>{calls.navigation.push(url)},
    wait_for_load:async()=>{},
    page_info:async()=>({url:clicked?'https://chatgpt.com/c/same-thread':(calls.navigation.at(-1)||'https://chatgpt.com/')}),
    upload_file:async (selector,file)=>{
      assert.equal(selector,'input[type="file"]');
      assert.ok(existsSync(file));
      assert.ok(file.endsWith('/prompt.md'));
      calls.uploads.push({file,text:readFileSync(file,'utf8')});
    },
    js:async script=>{
      new Script(script);
      if(script.includes('data-reasoning-slider'))return {ready:true,caption:'Thinking effort\nHigh'};
      if(script===SEND_ENABLED_JS)return !clicked;
      if(script===CLICK_SEND_JS){clicked=true;calls.clicks++;return true;}
      if(script.includes('could not load this chatgpt conversation'))return null;
      if(script.includes('input[name="upload-media"]'))return 'input[type="file"]';
      if(script.includes('button[aria-label^="Remove "]'))return calls.uploads.length;
      if(script.includes('const roles='))return clicked?[new URL(calls.navigation.at(-1)).searchParams.get('prompt')]:[];
      return null;
    },
  };
  return {calls,helpers};
}

test('2000-char boundary matches durable queue; short messages do not allocate files',async()=>{
  assert.equal(PROMPT_FILE_THRESHOLD,2000);
  assert.equal(deliveryMessage('x'.repeat(2000)),'x'.repeat(2000));
  assert.equal(deliveryMessage('x'.repeat(2001)),PROMPT_FILE_MESSAGE);
  const fixture=browserFixture();
  await withPromptFile(fixture.helpers,'short',async delivered=>assert.equal(delivered,'short'));
  assert.equal(fixture.calls.uploads.length,0);
});

test('large prompt.md keeps exact text and is removed after callback; also cleans on failure',async()=>{
  const f=browserFixture(),long='\n Leading and trailing spaces  '+ '中文'.repeat(1300)+'  ';
  let attachmentPath;
  const result=await withPromptFile(f.helpers,long,async delivered=>{
    assert.equal(delivered,PROMPT_FILE_MESSAGE);
    attachmentPath=f.calls.uploads[0].file;
    assert.equal(f.calls.uploads[0].text,long);
    assert.ok(existsSync(attachmentPath),'exists through confirmed submission');
    return 'submitted';
  });
  assert.equal(result,'submitted');
  assert.equal(existsSync(attachmentPath),false,'temporary prompt.md removed');
  await assert.rejects(()=>withPromptFile(f.helpers,long,async()=>{
    attachmentPath=f.calls.uploads[1].file;
    throw Error('submission refused');
  }),/submission refused/);
  assert.equal(existsSync(attachmentPath),false,'also removes file on failure');
});

test('new-thread uses prompt.md for >2k chars and returns real thread receipt',async()=>{
  const f=browserFixture(),long='  '+'A'.repeat(2400)+' last-word  \n';
  const result=await newThread({helpers:f.helpers,config:{message:long,mode:'chat',temporary:false}});
  assert.equal(result.status,'submitted');
  assert.equal(result.thread_id,'same-thread');
  assert.equal(result.verified_by,'send-clicked');
  assert.equal(f.calls.clicks,1);
  assert.equal(f.calls.uploads.length,1);
  assert.equal(f.calls.uploads[0].text,long);
  assert.ok(f.calls.navigation.length>=1);
  assert.ok(f.calls.navigation.every(u=>new URL(u).searchParams.get('prompt')===PROMPT_FILE_MESSAGE));
  assert.equal(existsSync(f.calls.uploads[0].file),false);
});

test('new-turn sync uses prompt.md for >2k chars; async cannot run in browser Action',async()=>{
  const f=browserFixture(),long='  '+'B'.repeat(2100)+'  \n';
  const result=await newTurn({helpers:f.helpers,config:{thread_id:'same-thread',message:long}});
  assert.equal(result.status,'submitted');
  assert.equal(result.verified_by,'send-clicked');
  assert.equal(f.calls.uploads.length,1);
  assert.equal(f.calls.uploads[0].text,long);
  assert.equal(f.calls.clicks,1);
  assert.equal(new URL(f.calls.navigation[0]).searchParams.get('prompt'),PROMPT_FILE_MESSAGE);
  assert.equal(existsSync(f.calls.uploads[0].file),false);
  await assert.rejects(()=>newTurn({helpers:{},config:{mode:'async',thread_id:'same-thread',message:long}}),/mode is not a browser Action input/);
});


test('optional enforcement_context stays in visible composer while long task is uploaded verbatim',async()=>{
  const f=browserFixture(),id='resp_'+'1'.repeat(40);
  const context='Heartbeat via chat_report; send completed:true.\nNeo model request: '+id;
  const original='[USER]\n'+ 'text'.repeat(1300)+'\n[/USER]';
  const expected='<top-instructions>\n'+context+'\n</top-instructions>\n\n'+PROMPT_FILE_MESSAGE;
  assert.equal(deliveryMessage(original,context),expected);
  assert.ok(expected.length<PROMPT_FILE_THRESHOLD);
  const result=await newThread({helpers:f.helpers,config:{message:original,enforcement_context:context,mode:'chat',temporary:false}});
  assert.equal(result.status,'submitted');
  assert.equal(f.calls.uploads[0].text,original);
  assert.equal(new URL(f.calls.navigation[0]).searchParams.get('prompt'),expected);
  const f2=browserFixture();
  const follow=await newTurn({helpers:f2.helpers,config:{thread_id:'same-thread',message:original,enforcement_context:context}});
  assert.equal(follow.status,'submitted');
  assert.equal(f2.calls.uploads[0].text,original);
  assert.equal(new URL(f2.calls.navigation.at(-1)).searchParams.get('prompt'),expected);
  await assert.rejects(()=>newTurn({helpers:{},config:{mode:'async',thread_id:'same-thread',message:original,enforcement_context:context}}),/mode is not a browser Action input/);
});

test('optional enforcement_context works for short messages and rejects unsafe oversized context',async()=>{
  const ctx='Always acknowledge completion';
  assert.equal(deliveryMessage('hello',ctx),'<top-instructions>\n'+ctx+'\n</top-instructions>\n\nhello');
  assert.equal(deliveryMessage('hello'),'hello');
  assert.equal(deliveryMessage('x'.repeat(2001)),PROMPT_FILE_MESSAGE);
  assert.equal(deliveryMessage('x'.repeat(1600),ctx).includes('prompt.md'),false);
  assert.equal(deliveryMessage('x'.repeat(1950),ctx).includes('prompt.md'),true);
  assert.throws(()=>deliveryMessage('hello','A'.repeat(1501)),/enforcement_context/);
  assert.throws(()=>deliveryMessage('hello','</top-instructions>'),/enforcement_context/);
});

test('newThread and newTurn share opt-in thinking selection and Send once even on failure',async()=>{
  for (const action of [newThread,newTurn]) {
    for (const requested of [undefined, '', 'high', 'medium']) {
      const f=browserFixture(),original=f.helpers.js;
      let reads=0;
      f.helpers.js=async script=>{
        if(script.includes('data-reasoning-slider')){
          reads++;
          if(requested==='medium')throw Error('picker DOM changed');
          return {ready:true,caption:'Thinking effort\nHigh'};
        }
        return original(script);
      };
      const result=await action({helpers:f.helpers,config:{message:'Hello',thread_id:'same-thread',thinking_level:requested}});
      assert.equal(result.status,'submitted');
      assert.equal(f.calls.clicks,1);
      assert.equal(result.thinking.status,requested===undefined||requested==='high'?'applied':requested==='medium'?'skipped':'not-requested');
      assert.equal(reads,requested===''?0:1);
      if(requested===undefined)assert.equal(result.thinking.requested,'high');
      if(requested==='medium')assert.match(result.thinking.warning,/picker DOM changed/);
    }
  }
});

test('both Actions skip failed model selection and still click Send exactly once',async()=>{
  for(const action of [newThread,newTurn]){
    for(const requested of ['', 'GPT-6']){
      const f=browserFixture(),original=f.helpers.js;
      let pickerReads=0;
      f.helpers.js=async script=>{
        if(script.includes('Select ChatGPT model')&&!script.includes('data-reasoning-slider')){
          pickerReads++;
          throw Error('picker DOM changed');
        }
        return original(script);
      };
      const result=await action({helpers:f.helpers,config:{message:'Hello',thread_id:'same-thread',model_choice:requested}});
      assert.equal(result.status,'submitted');
      assert.equal(f.calls.clicks,1);
      assert.equal(result.model.status,requested?'skipped':'not-requested');
      assert.equal(pickerReads,requested?1:0);
      if(requested)assert.match(result.model.warning,/picker DOM changed/);
    }
  }
});

for (const pending of [true, false]) {
  test(`new-thread URL timeout ${pending ? 'returns pending receipt' : 'fails'} fails closed without screenshot or resend`, async t => {
    const f=browserFixture();
    let now=1000, sent=false;
    t.mock.method(Date,'now',()=>now);
    const before={thread_id:'11111111-1111-4111-8111-111111111111',has_dot:false};
    const after={thread_id:'22222222-2222-4222-8222-222222222222',has_dot:true};
    const js=f.helpers.js;
    let sidebarReads=0, observation;
    f.helpers.js=async script=>{
      if(script.includes('data-sidebar-chatgpt-conversation-key')){
        sidebarReads++;
        return sent?after:before;
      }
      if(script.includes('const selectors=')&&script.includes('data-webhelm-prefilled-send'))return 'button[aria-label="Send"]';
      return js(script);
    };
    f.helpers.page_info=async()=>{
      if(sent)now+=60001;
      return {url:'https://chatgpt.com/'};
    };
    f.helpers.cdp=async()=>assert.fail('unexpected CDP call');
    f.helpers.observe_network=async()=>assert.fail('unexpected network observer');
    f.helpers.capture_screenshot=async()=>assert.fail('unexpected screenshot');
    const goto=f.helpers.goto_url;
    f.helpers.goto_url=async url=>{assert.equal(sent,false,'unexpected navigation after Send');return goto(url)};
    f.helpers.click=async()=>{sent=true;f.calls.clicks++;return true};
    const log=(message,data)=>{if(message==='new-thread sidebar observation')observation=data};
    const run=()=>newThread({helpers:f.helpers,config:{message:'timeout test',thinking_level:'',recover_thread_receipt:pending},log});
    if(pending){
      const r=await run();
      assert.equal(r.thread_id,null);
      assert.equal(r.thread_url,null);
      assert.equal(r.verified_by,'send-clicked');
      assert.equal(r.receipt_pending,true);
      assert.equal(Object.hasOwn(r,'timeout_screenshot'),false);
      assert.deepEqual(r.sidebar_candidate,after);
    }else await assert.rejects(run,/did not assign a durable thread id/);
    assert.equal(f.calls.clicks,1);
    assert.equal(f.calls.navigation.length,1);
    assert.equal(sidebarReads,2);
    assert.deepEqual(observation,{before:before.thread_id,after:after.thread_id,candidate:after.thread_id,verified:null,has_dot:true});
  });
}

test('new-thread needs no Chat/Work or New chat controls and navigates once',async()=>{
  const f=browserFixture(),original=f.helpers.js;
  f.helpers.js=async expression=>{
    assert.doesNotMatch(expression,/f=n=>b.find|New chat|Cannot select Chat mode/);
    return original(expression);
  };
  const r=await newThread({helpers:f.helpers,config:{message:'test URL prefill',thinking_level:''}});
  assert.equal(r.verified_by,'send-clicked');
  assert.equal(r.thread_id,'same-thread');
  assert.equal(f.calls.navigation.length,1);
  assert.equal(f.calls.clicks,1);
});

test('new-thread refuses a wrong landing route before Send',async()=>{
  for(const destination of ['https://example.test/','https://chatgpt.com/c/existing-thread','https://chatgpt.com/g/other/project']){
    const f=browserFixture();
    f.helpers.page_info=async()=>({url:destination});
    await assert.rejects(newThread({helpers:f.helpers,config:{message:'never send'}}),/destination mismatch/);
    assert.equal(f.calls.clicks,0);
  }
});

test('project new-thread preserves project scope before and after Send',async()=>{
  const f=browserFixture();
  f.helpers.page_info=async()=>({url:f.calls.clicks?'https://chatgpt.com/g/g-p-abc-title/c/same-thread':'https://chatgpt.com/g/g-p-abc-title/project'});
  const result=await newThread({helpers:f.helpers,config:{project_id:'g-p-abc',message:'project test',thinking_level:''}});
  assert.equal(result.thread_id,'same-thread');
  assert.equal(f.calls.navigation.length,1);
  assert.equal(f.calls.clicks,1);
  const other=browserFixture();
  other.helpers.page_info=async()=>({url:'https://chatgpt.com/g/g-p-abcd/project'});
  await assert.rejects(newThread({helpers:other.helpers,config:{project_id:'g-p-abc',message:'never send'}}),/destination mismatch/);
  assert.equal(other.calls.clicks,0);
});

test('temporary new-thread retains its explicit temporary-mode verification',async()=>{
  const f=browserFixture(),original=f.helpers.js;
  f.helpers.js=async expression=>{
    if(expression.includes("location.search.includes('temporary-chat=true')"))return true;
    return original(expression);
  };
  const r=await newThread({helpers:f.helpers,config:{message:'temporary test',temporary:true,thinking_level:''}});
  assert.equal(r.temporary,true);
  assert.equal(r.thread_id,null);
  assert.equal(f.calls.navigation.length,1);
  assert.equal(f.calls.clicks,1);
  const wrong=browserFixture();
  await assert.rejects(newThread({helpers:wrong.helpers,config:{message:'never send',temporary:true,thinking_level:''}}),/Temporary Chat mode was not activated/);
  assert.equal(wrong.calls.clicks,0);
});

test('read-only new-thread receipt verification requires exact fresh first user message',async()=>{
  const id='22222222-2222-4222-8222-222222222222';
  const candidate={thread_id:id,thread_url:'https://chatgpt.com/c/'+id};
  const before={thread_id:'11111111-1111-4111-8111-111111111111'};
  const sentAtSec=Math.floor(Date.now()/1000)-2;
  const delivered='UNIQUE_MVP_TEST_ABC';
  let readCount=0;
  const helpers={
    page_info:async()=>({url:candidate.thread_url}),
    wait_for_response:async options=>{
      readCount++;
      assert.equal(options.url,'https://chatgpt.com/backend-api/conversations/'+id);
      assert.equal(options.navigate,candidate.thread_url);
      return {status:200,url:options.url,json:{
        conversation_id:id,create_time:sentAtSec+1,
        messages:[{author:{role:'user'},content:{parts:[delivered]}}]
      }};
    }
  };
  assert.deepEqual(await verifiedSidebarReceipt(helpers,candidate,before,delivered,sentAtSec),
    {thread_id:id,thread_url:candidate.thread_url});
  assert.equal(readCount,1);
  assert.equal(await verifiedSidebarReceipt(helpers,candidate,before,'wrong prompt',sentAtSec),null);
  assert.equal(await verifiedSidebarReceipt(helpers,candidate,candidate,delivered,sentAtSec),null);
  const poisoned={...helpers,wait_for_response:async options=>({
    status:200,url:options.url,json:{conversation_id:id,create_time:sentAtSec-100,
      messages:[{author:{role:'user'},content:{parts:[delivered]}}]}
  })};
  assert.equal(await verifiedSidebarReceipt(poisoned,candidate,before,delivered,sentAtSec),null);
  assert.equal(await verifiedSidebarReceipt({...helpers,page_info:async()=>({url:'https://chatgpt.com/'})},candidate,before,delivered,sentAtSec),null);
  assert.equal(await verifiedSidebarReceipt(helpers,{...candidate,thread_url:'https://evil.example/c/'+id},before,delivered,sentAtSec),null);
});

test('new-thread recovers a durable ID after a single clicked Send, without resending',async t=>{
  const f=browserFixture();
  let now=Date.now(),sent=false;
  const id='22222222-2222-4222-8222-222222222222';
  const before={thread_id:'11111111-1111-4111-8111-111111111111'};
  const after={thread_id:id,thread_url:'https://chatgpt.com/c/'+id};
  const originalJS=f.helpers.js;
  let sidebarReads=0;
  f.helpers.js=async source=>{
    if(source.includes('data-sidebar-chatgpt-conversation-key')){
      sidebarReads++; return sidebarReads===1?before:sidebarReads===2?null:after;
    }
    if(source.includes('const selectors=')&&source.includes('data-webhelm-prefilled-send'))return 'button[aria-label="Send"]';
    return originalJS(source);
  };
  t.mock.method(Date,'now',()=>now);
  f.helpers.page_info=async()=>{if(sent)now+=60001;return {url:sent&&f.calls.navigation.length>1?after.thread_url:'https://chatgpt.com/'}};
  const originalClick=f.helpers.click;
  f.helpers.click=async selector=>{sent=true;f.calls.clicks++;return true};
  f.helpers.wait_for_response=async options=>{
    assert.equal(options.navigate,after.thread_url);
    return {status:200,url:options.url,json:{conversation_id:id,create_time:now/1000,
      messages:[{author:{role:'user'},content:{parts:['NEW_THREAD_RECEIPT_MVP']}}]}};
  };
  const result=await newThread({helpers:f.helpers,config:{message:'NEW_THREAD_RECEIPT_MVP',thinking_level:''}});
  assert.equal(result.thread_id,id);
  assert.equal(result.thread_id_source,'sidebar-verified-conversation');
  assert.equal(result.verified_by,'send-clicked');
  assert.equal(f.calls.clicks,1);
  assert.equal(f.calls.navigation.length,2);
  assert.equal(f.calls.navigation.at(-1),'https://chatgpt.com/');
});

function nativeFixture(result={ok:true}){
  const f=browserFixture(), calls=[];
  const attachments=[];
  f.helpers.webmcp={
    tools:async()=>[{name:'upload_conversation_files'},{name:'get_conversation_state'}],
    get_conversation_state:async()=>({conversationId:'same-thread',authenticated:true,navigationPending:false,
      attachments:[...attachments],composer:{uploading:false,canSubmit:true}}),
    upload_conversation_files:async input=>{
      calls.push(input);
      attachments.push({id:'new-id',name:'server-assigned-name.md'});
      return result;
    }
  };
  return {...f,nativeCalls:calls};
}

test('long prompt uses native upload with exact base64 bytes and waits for new attachment',async()=>{
  const f=nativeFixture(),message='中文 with spaces '.repeat(250);
  await withPromptFile(f.helpers,message,async delivered=>assert.equal(delivered,PROMPT_FILE_MESSAGE));
  assert.equal(f.calls.uploads.length,0);
  assert.equal(f.nativeCalls.length,1);
  const file=f.nativeCalls[0].files[0];
  assert.equal(file.name,'prompt.md');
  assert.equal(file.mimeType,'text/markdown');
  assert.equal(Buffer.from(file.data,'base64').toString('utf8'),message);
});

test('uncertain native write never repeats via DOM or submits',async()=>{
  const f=nativeFixture(null);
  await assert.rejects(()=>withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.fail('sent')),/outcome unverified/);
  assert.equal(f.nativeCalls.length,1);
  assert.equal(f.calls.uploads.length,0);
});

test('absent native tool falls back to existing DOM upload',async()=>{
  const f=nativeFixture();
  f.helpers.webmcp.tools=async()=>[];
  await withPromptFile(f.helpers,'x'.repeat(2100),async()=>{});
  assert.equal(f.nativeCalls.length,0);
  assert.equal(f.calls.uploads.length,1);
});

test('native upload fails before mutation when authentication is absent',async()=>{
  const f=nativeFixture();
  f.helpers.webmcp.get_conversation_state=async()=>({authenticated:false,attachments:[],navigationPending:false});
  await assert.rejects(()=>withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.fail('sent')),/authenticated composer/);
  assert.equal(f.nativeCalls.length,0);
  assert.equal(f.calls.uploads.length,0);
});


test('DOM upload waits only for enabled Send before and after upload',async()=>{
  const f=browserFixture(),original=f.helpers.js;
  let checks=0,preflightChecks=0;
  f.helpers.js=async script=>{
    if(script.includes('button[aria-label^="Remove "]'))throw Error('attachment metadata unavailable');
    if(script===SEND_ENABLED_JS){
      if(!f.calls.uploads.length)return ++preflightChecks>=3;
      return ++checks>=3;
    }
    return original(script);
  };
  await withPromptFile(f.helpers,'x'.repeat(2100),async()=>{
    assert.ok(preflightChecks>=5);
    assert.ok(checks>=5);
  });
  assert.equal(f.calls.uploads.length,1);
});

test('long prompt preflight fails closed without uploading when Send never becomes ready',async t=>{
  const f=browserFixture(),original=f.helpers.js;
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  f.helpers.sleep=async()=>{now+=10000;};
  f.helpers.js=async script=>script===SEND_ENABLED_JS?false:original(script);
  await assert.rejects(()=>withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.fail('sent')),/upload preflight was not observed ready/);
  assert.equal(f.calls.uploads.length,0);
});

test('stalled DOM upload reports optional attachment count without retrying',async t=>{
  const f=browserFixture(),original=f.helpers.js;
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  f.helpers.sleep=async()=>{if(f.calls.uploads.length)now+=61000;};
  f.helpers.js=async script=>script===SEND_ENABLED_JS?!f.calls.uploads.length:original(script);
  await assert.rejects(()=>withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.fail('sent')),/30s without progress.*before":0,"after":1,"uploadAttempted":true.*no duplicate upload/);
  assert.equal(f.calls.uploads.length,1);
});


test('DOM upload renews inactivity deadline on forward progress beyond 30 seconds',async t=>{
  const f=browserFixture(),original=f.helpers.js;
  let now=1000,uploadedAt=null;
  t.mock.method(Date,'now',()=>now);
  f.helpers.sleep=async ms=>{now+=ms;};
  const upload=f.helpers.upload_file;
  f.helpers.upload_file=async(...args)=>{await upload(...args);uploadedAt=now;};
  f.helpers.js=async script=>{
    if(script.includes('[role="progressbar"][aria-valuenow]')){
      const elapsed=now-uploadedAt;
      if(elapsed<20000)return 5;
      if(elapsed<45000)return 35;
      if(elapsed<70000)return 70;
      if(elapsed<80000)return 95;
      return null;
    }
    if(script===SEND_ENABLED_JS)return uploadedAt===null||now-uploadedAt>=85000;
    return original(script);
  };
  await withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.ok(now-uploadedAt>=85000));
  assert.equal(f.calls.uploads.length,1);
});

test('unchanged, regressed or missing progress cannot extend a stalled upload',async t=>{
  const f=browserFixture(),original=f.helpers.js;
  let now=1000,uploadedAt=null;
  t.mock.method(Date,'now',()=>now);
  f.helpers.sleep=async ms=>{now+=ms;};
  const upload=f.helpers.upload_file;
  f.helpers.upload_file=async(...args)=>{await upload(...args);uploadedAt=now;};
  f.helpers.js=async script=>{
    if(script.includes('[role="progressbar"][aria-valuenow]')){
      const elapsed=now-uploadedAt;
      if(elapsed<10000)return 70;
      if(elapsed<20000)return 30;
      if(elapsed<25000)return null;
      return 70;
    }
    if(script===SEND_ENABLED_JS)return uploadedAt===null;
    return original(script);
  };
  await assert.rejects(()=>withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.fail('sent')),/30s without progress; highest progress: 70%/);
  assert.ok(now-uploadedAt<33000);
  assert.equal(f.calls.uploads.length,1);
});

test('indeterminate progress and DOM read failures never block a ready Send',async()=>{
  const f=browserFixture(),original=f.helpers.js;
  let reads=0;
  f.helpers.js=async script=>{
    if(script.includes('[role="progressbar"][aria-valuenow]'))throw Error('progress unavailable');
    if(script===SEND_ENABLED_JS)return !f.calls.uploads.length||++reads>=3;
    return original(script);
  };
  await withPromptFile(f.helpers,'x'.repeat(2100),async()=>assert.ok(reads>=5));
  assert.equal(f.calls.uploads.length,1);
});
