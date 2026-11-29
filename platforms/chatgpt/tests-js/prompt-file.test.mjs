import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {existsSync,readFileSync} from 'node:fs';
import {run as newThread} from '../actions/_new_thread.mjs';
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
      if(script.includes('button[aria-label^="Remove "]'))return {names:['prompt.md'],pending:false};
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

test('new-thread falls back to correlated network ID after real URL wait contract expires, without resending',async(t)=>{
  const f=browserFixture(),id='6b076bbd-2030-83e9-a212-ed07f30ec6b0',prompt='network test',steps=[];
  let now=1000,sent=false;
  t.mock.method(Date,'now',()=>now);
  const js=f.helpers.js;
  f.helpers.js=async script=>{
    if(script.includes('const selectors=')&&script.includes('data-webhelm-prefilled-send'))return 'button[aria-label="Send"]';
    return js(script);
  };
  f.helpers.page_info=async()=>{
    if(sent)now+=60001;
    return {url:'https://chatgpt.com/'};
  };
  f.helpers.observe_network=async options=>{
    assert.deepEqual(options,{url:'https://chatgpt.com/backend-api/f/conversation',method:'POST'});
    steps.push('observe');
    return {arm(){steps.push('arm')},snapshot(){return {requests:[{
      status:200,mime:'text/event-stream',
      post_data:JSON.stringify({action:'next',messages:[{author:{role:'user'},content:{parts:[prompt]}}]}),
      body:'data: '+JSON.stringify({conversation_id:id})+'\n\n'
    }]}},close(){steps.push('close')}};
  };
  f.helpers.click=async selector=>{assert.equal(selector,'button[aria-label="Send"]');steps.push('send');sent=true;f.calls.clicks++;return true};
  const r=await newThread({helpers:f.helpers,config:{message:prompt,thinking_level:''}});
  assert.equal(r.thread_id,id);
  assert.equal(r.thread_id_source,'network');
  assert.equal(r.verified_by,'send-clicked');
  assert.equal(f.calls.clicks,1);
  assert.deepEqual(steps,['observe','arm','send','close']);
});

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
