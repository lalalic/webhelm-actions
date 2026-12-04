import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { run as newTurn } from "../actions/_new_turn.mjs";
import { targetUrl } from "../runtime/lifecycle-common.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("manifest maps every ChatGPT action to an existing native .mjs module", () => {
  const manifest = readFileSync(join(root, "manifest.yaml"), "utf8");
  const body = manifest.split("actions:\n")[1].split("\nverification:")[0];
  const entries = [...body.matchAll(/^\s{2}[\w-]+:\s+"([^"]+)"/gm)].map((m) =>
    m[1]
  );
  assert.equal(entries.length, 13);
  assert.ok(entries.includes("actions/_identify.mjs"));
  assert.ok(entries.includes("actions/_get_thread_state.mjs"));
  assert.ok(entries.includes("actions/_stop_conversation.mjs"));
  assert.ok(!entries.includes("actions/_validate_last_turn_completed.mjs"));
  for (const file of entries) {
    assert.match(file, /\.mjs$/);
    assert.ok(existsSync(join(root, file)), file);
  }
  assert.doesNotMatch(body, /\.py/);
  assert.match(manifest, /^status: migrated_unverified$/m);
  assert.match(manifest, /^  status: migrated_unverified$/m);
});

test("all ChatGPT JavaScript modules pass node syntax validation", () => {
  for (const folder of ["actions", "runtime", "queues"]) {
    for (
      const name of readdirSync(join(root, folder)).filter((x) =>
        x.endsWith(".mjs")
      )
    ) {
      const file = join(root, folder, name),
        r = spawnSync(process.execPath, ["--check", file], {
          encoding: "utf8",
        });
      assert.equal(r.status, 0, `${file}: ${r.stderr}`);
    }
  }
});

test("target routing preserves project/thread/temporary URL mapping", () => {
  assert.equal(
    targetUrl({ prompt: "probe" }),
    "https://chatgpt.com/?prompt=probe",
  );
  assert.equal(
    targetUrl({ project_id: "p", prompt: "probe" }),
    "https://chatgpt.com/g/p/project?prompt=probe",
  );
  assert.equal(
    targetUrl({ thread_id: "t", prompt: "probe" }),
    "https://chatgpt.com/c/t?prompt=probe",
  );
  assert.equal(
    targetUrl({ project_id: "p", thread_id: "t", prompt: "probe" }),
    "https://chatgpt.com/g/p/c/t?prompt=probe",
  );
  assert.equal(
    targetUrl({ temporary: true, prompt: "probe" }),
    "https://chatgpt.com/?temporary-chat=true&prompt=probe",
  );
  assert.throws(
    () => targetUrl({ temporary: true, thread_id: "t" }),
    /cannot be combined/,
  );
});

test('legacy thread-turn route accepts canonical Project slug but refuses different Thread/Project before Send', async () => {
  const {sameChatGPTThreadRoute} = await import('../actions/_action-common.mjs');
  const thread='b725d128-f1e2-420c-9bbc-f2a3c6f83624';
  const root=`https://chatgpt.com/g/g-p-A1B2C3D4/c/${thread}`;
  const slug=`https://chatgpt.com/g/g-p-A1B2C3D4-project-name/c/${thread}`;
  assert.equal(sameChatGPTThreadRoute(root,slug),true);
  assert.equal(sameChatGPTThreadRoute(root,slug+'?prompt=hi'),true);
  assert.equal(sameChatGPTThreadRoute(`https://chatgpt.com/c/${thread}`,slug),true);
  for(const url of [
    `https://chatgpt.com/g/g-p-A1B2C3D45-project-name/c/${thread}`,
    `https://chatgpt.com/g/g-p-WRONG-project/c/${thread}`,
    `https://chatgpt.com/c/${thread}`,
    `https://evil.example/g/g-p-A1B2C3D4/c/${thread}`,
    `https://chatgpt.com/g/g-p-A1B2C3D4/c/other-thread`,
  ]) assert.equal(sameChatGPTThreadRoute(root,url),false,url);
  const {run:threadTurn}=await import('../actions/_thread_turn.mjs');
  let clicks=0;
  await assert.rejects(()=>threadTurn({config:{thread_url:root,prompt:'never send'},helpers:{
    new_tab:async()=>1,wait_for_load:async()=>{},
    page_info:async()=>({url:`https://chatgpt.com/g/g-p-A1B2C3D4/c/not-the-thread`}),
    js:async()=>{clicks++;return '#prompt-textarea'},
  }}),/thread redirect mismatch/);
  assert.equal(clicks,0,'Different Thread must fail before touching the composer');
});

test("browser Action rejects async; queue routing stays in WebHelm", async () => {
  for(const mode of ['async',true,'ASYNC','Sync','',1]) {
    await assert.rejects(()=>newTurn({helpers:{},config:{mode,thread_id:'t',message:'x'}}),/mode is not a browser Action input/);
  }
  await assert.rejects(()=>newTurn({helpers:{},config:{sync:true,thread_id:'t',message:'x'}}),/mode is not a browser Action input/);
});

test("new-turn direct Action uses caller Session and returns verified receipt", async () => {
  const { SEND_ENABLED_JS, CLICK_SEND_JS } = await import(
    "../runtime/lifecycle-common.mjs"
  );
  let enabled = true, clicked = 0, nav = "";
  const url = targetUrl({ thread_id: "t", prompt: "hello" });
  const scopedUrl = "https://chatgpt.com/g/p-project/c/t";
  const helpers = {
    goto_url: async (value) => {
      nav = value;
    },
    wait_for_load: async () => {},
    page_info: async () => ({ url: scopedUrl }),
    js: async (source) => {
      if (source === SEND_ENABLED_JS) return enabled;
      if (source === CLICK_SEND_JS) {
        clicked++;
        enabled = false;
        return true;
      }
      if (source.includes("could not load this chatgpt conversation")) {
        return null;
      }
      return false;
    },
  };
  const result = await newTurn({
    helpers,
    config: { project_id: "p", thread_id: "t", message: "hello" },
  });
  assert.equal(nav, url, "new-turn navigates by ordinary thread ID and ?prompt");
  assert.equal(clicked, 1);
  assert.equal(result.status, "submitted");
  assert.equal(result.thread_url, scopedUrl, "canonical Project redirect is returned");
  assert.equal(result.verified_by, "send-clicked");
});

test("delivery failures normalize to stable public error codes", async () => {
  const { classify } = await import("../runtime/chatgpt-delivery-errors.mjs");
  assert.deepEqual(
    classify("ChatGPT visible delivery error: conversation_too_long"),
    {
      ok: false,
      code: "conversation_too_long",
      message: "Conversation is too long to continue",
    },
  );
  assert.equal(
    classify("Log in to ChatGPT")["code"],
    "authentication_required",
  );
  assert.equal(
    classify("unclassified private failure")["code"],
    "delivery_failed",
  );
});

test("generic submission receipts require a matching user turn; Temporary Chat opts into cleared-composer evidence", async () => {
  const { submissionReceipt } = await import("../runtime/readiness.mjs");
  assert.equal(submissionReceipt([], 0, "sent", ""), null);
  assert.equal(
    submissionReceipt([], 0, "sent", "", { allowComposerCleared: true })
      .verified_by,
    "composer-cleared",
  );
  assert.equal(
    submissionReceipt([{ text: "sent", id: "u1" }], 0, "sent", "").turn.id,
    "u1",
  );
});

test('read-only ChatGPT validate waits for hydrated composer instead of early false', async () => {
  const { run } = await import('../actions/_validate.mjs');
  let stateCalls=0;
  const helpers={
    goto_url:async()=>{},wait_for_load:async()=>{},
    js:async code => {
      if(code.includes('log in to chatgpt') && !code.includes('BrowserWorkspaceValidateProbe20261020'))return false;
      if(code.includes('BrowserWorkspaceValidateProbe20261020'))return {ready:++stateCalls>=3,login:false};
      return null;
    },
  };
  assert.equal(await run({helpers}),true);
  assert.equal(stateCalls,3);
});

test("new-turn sync rejects a redirect to a different thread before sending", async () => {
  const { run } = await import("../actions/_new_turn.mjs");
  let submitted = false;
  const helpers = {
    goto_url: async () => {},
    wait_for_load: async () => {},
    page_info: async () => ({ url: "https://chatgpt.com/g/project/c/different-id" }),
    js: async () => null,
    click: async () => { submitted = true; },
  };
  await assert.rejects(() => run({ helpers, config: {
    thread_id: "expected-id", message: "test", project_id: "project",
  }}), /thread redirect mismatch/);
  assert.equal(submitted, false, "never submit to a different thread");
});

test("new-turn accepts click even if Send remains enabled and user turn is absent", async () => {
  const { prefilledSubmit, SEND_ENABLED_JS } = await import("../runtime/lifecycle-common.mjs");
  const prompt = "WebHelm new-turn redirect verification for Neo Mobile Chat Gateway";
  let sent = 0;
  const helpers = {
    js: async source => {
      if (source === SEND_ENABLED_JS) return true; // composer can re-enable rapidly
      if (source.includes("const selectors=['button[aria-label=")) return 'button[aria-label="Send"]';
      if (source.includes("h4[data-conversation-role=")) {
        return sent ? ["You said: " + prompt] : [];
      }
      return null;
    },
    click: async selector => {
      assert.equal(selector, 'button[aria-label="Send"]');
      sent++;
    },
  };
  const receipt = await prefilledSubmit(helpers, prompt);
  assert.equal(sent, 1);
  assert.equal(receipt.verified_by, "send-clicked");
});

test("prefilled submission does not inspect or reload the conversation after Send click", async () => {
  const { prefilledSubmit, SEND_ENABLED_JS } = await import("../runtime/lifecycle-common.mjs");
  const prompt = "Unique persisted owner message example";
  let clicks = 0, reloads = 0, lastUrl;
  const helpers = {
    page_info: async () => ({url: "https://chatgpt.com/g/g-p-test/c/thread-test?prompt=abc"}),
    goto_url: async url => { reloads++; lastUrl=url; },
    wait_for_load: async () => {},
    js: async code => {
      if (code === SEND_ENABLED_JS) return true;
      if (code.includes("const selectors=['button[aria-label=")) return 'button[aria-label="Send"]';
      if (code.includes('const roles=')) return [];
      if (code.includes('h4[data-conversation-role=user]')) return reloads > 0;
      return null;
    },
    click: async () => { clicks++; },
  };
  const receipt = await prefilledSubmit(helpers, prompt, {postSubmitTimeout:0.3});
  assert.equal(clicks,1,"Never click Send again to recover a receipt");
  assert.equal(reloads,0,"click is the final success check; no reload");
  assert.equal(receipt.verified_by,"send-clicked");
});


test("prefilled Send rechecks a React-replaced button without duplicate clicks", async () => {
  const {prefilledSubmit, SEND_ENABLED_JS} = await import("../runtime/lifecycle-common.mjs");
  let probes = 0, clicks = 0;
  let enabled = true;
  const helpers = {
    sleep: async () => {},
    js: async src => {
      if (src === SEND_ENABLED_JS) return enabled;
      if (src.includes("const selectors=['button[aria-label=")) {
        return ++probes < 3 ? null : 'button[aria-label="Send"]';
      }
      if (src.includes('const roles=')) return clicks ? ['You said: ' + 'smoke'] : [];
      return null;
    },
    click: async selector => {
      assert.equal(selector, 'button[aria-label="Send"]');
      clicks++;
      enabled = false;
    },
  };
  const receipt = await prefilledSubmit(helpers, 'smoke');
  assert.equal(clicks, 1);
  assert.equal(receipt.verified_by, 'send-clicked');
  assert.ok(probes >= 3);
});


test("prefilled Send selects visible button when a hidden duplicate appears first", async () => {
  const {prefilledSubmit}=await import('../runtime/lifecycle-common.mjs');
  let hiddenClicks=0,visibleClicks=0;
  const mock=(shown)=>({
    disabled:false,attrs:{'aria-label':'Send'},
    getAttribute(k){return this.attrs[k]??null},
    setAttribute(k,v){this.attrs[k]=v},
    removeAttribute(k){delete this.attrs[k]},
    getClientRects(){return shown?[{}]:[]},
    click(){shown?visibleClicks++:hiddenClicks++},
  });
  const hidden=mock(false),shown=mock(true);
  const document={
    querySelectorAll(selector){
      if(selector==='[data-webhelm-prefilled-send]')return [hidden,shown].filter(x=>x.getAttribute('data-webhelm-prefilled-send'));
      return selector.includes('button[aria-label="Send"]')?[hidden,shown]:[];
    },
    querySelector(selector){
      if(selector==='[data-webhelm-prefilled-send="1"]')return shown.getAttribute('data-webhelm-prefilled-send')?shown:null;
      return this.querySelectorAll(selector)[0]??null;
    },
  };
  const helpers={
    sleep:async()=>{},
    js:async code=>runInNewContext(code,{document}),
    click:async selector=>{
      assert.equal(selector,'[data-webhelm-prefilled-send="1"]');
      const target=document.querySelector(selector);
      assert.equal(target,shown);
      target.click();return true;
    },
  };
  const result=await prefilledSubmit(helpers,'safe prefill');
  assert.equal(result.verified_by,'send-clicked');
  assert.equal(visibleClicks,1);
  assert.equal(hiddenClicks,0);
});

test("prefilled Send never clicks if disabled, and a failed click is not SENT", async () => {
  const {prefilledSubmit, SEND_ENABLED_JS} = await import("../runtime/lifecycle-common.mjs");
  let clicks=0;
  const helpers={
    sleep:async()=>{},
    js:async code=>{
      if(code===SEND_ENABLED_JS)return false;
      throw Error("Unexpected content or post-send probe");
    },
    click:async()=>{clicks++},
  };
  await assert.rejects(
    ()=>prefilledSubmit(helpers,"irrelevant", {send:true}),
    /Send button was not observed ready/,
  );
  assert.equal(clicks,0);
  const enabled={
    ...helpers,
    js:async code=>{
      if(code===SEND_ENABLED_JS)return true;
      if(code.includes("const selectors=['button[aria-label="))return 'button[aria-label="Send"]';
      throw Error("Unexpected content or post-send probe");
    },
    click:async()=>{clicks++;throw Error("click failed");},
  };
  await assert.rejects(()=>prefilledSubmit(enabled,"irrelevant"),/click failed/);
  assert.equal(clicks,1);
});

test('new queue readiness Action only checks the enabled Send button and never clicks',async()=>{
  const {run}=await import('../actions/_validate_new_turn_ready.mjs');
  const {SEND_ENABLED_JS}=await import('../runtime/lifecycle-common.mjs');
  let navigated='',checks=0;
  const helpers={
    goto_url:async url=>{navigated=url;},wait_for_load:async()=>{},sleep:async()=>{},
    js:async script=>{assert.equal(script,SEND_ENABLED_JS);return ++checks===3;},
    click:async()=>{throw Error('readiness Action must never click Send');},
  };
  assert.equal(await run({helpers,config:{thread_id:'thread-1',message:'Hi'}}),true);
  assert.equal(checks,3);
  assert.equal(new URL(navigated).searchParams.get('prompt'),'Hi');
});

test('ChatGPT policy registers validate_new_turn_ready and safe merge rules',async()=>{
  const policy=(await import('../queues/new-turn.mjs')).default;
  assert.equal(policy.action,'new-turn');
  assert.equal(policy.validate,'validate_new_turn_ready');
  assert.equal(policy.retries,1,'ChatGPT queue retries a failed action once');
  assert.equal(policy.group({thread_id:'a'}),'a');
  assert.equal(policy.title({message:'First line\nprivate'}),'First line');
  assert.equal(policy.url({thread_id:'a'}),'https://chatgpt.com/c/a');
    assert.equal(policy.merge({mergeable:true,message:'one'},{mergeable:true,message:'two'}).message,'one\ntwo');
  assert.equal(policy.merge({mergeable:true,message:'one',file:['/a']},{mergeable:true,message:'two'}),null);
  assert.equal(policy.merge({mergeable:true,message:'one',thinking_level:'high'},{mergeable:true,message:'two'}),null);
  assert.equal(policy.merge({mergeable:true,message:'one'},{mergeable:true,message:'two',thinking_level:'medium'}),null);
  assert.equal(policy.merge({mergeable:true,message:'one',thinking_level:''},{mergeable:true,message:'two'}),null);
});

test('queued and direct new-turn share binary attachment upload before one Send click',async t=>{
  const {mkdtempSync,writeFileSync,rmSync,readFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {SEND_ENABLED_JS,CLICK_SEND_JS}=await import('../runtime/lifecycle-common.mjs');
  const dir=mkdtempSync(join(tmpdir(),'webhelm-chatgpt-binary-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'photo.png');
  const bytes=Buffer.from([0,255,1,2,127,128]);
  writeFileSync(file,bytes);
  let clicks=0,uploaded=0,nav='';
  const helpers={
    goto_url:async url=>{nav=url;},wait_for_load:async()=>{},
    page_info:async()=>({url:'https://chatgpt.com/c/t'}),sleep:async()=>{},
    upload_file:async (selector,path)=>{
      assert.equal(selector,'input[type="file"]');
      assert.deepEqual(readFileSync(path),bytes);uploaded++;
    },
    js:async script=>{
      if (script===SEND_ENABLED_JS) return true;
      if (script===CLICK_SEND_JS) {clicks++;return true;}
      if (script.includes('could not load this chatgpt conversation')) return null;
      if (script.includes('input[name="upload-media"]')) return 'input[type="file"]';
      if (script.includes('button[aria-label^="Remove "]')) return uploaded;
      return null;
    },
  };
  const outcome=await newTurn({helpers,config:{thread_id:'t',message:'Check image',file:[file]}});
  assert.equal(uploaded,1);
  assert.equal(clicks,1);
  assert.equal(outcome.verified_by,'send-clicked');
  assert.equal(new URL(nav).searchParams.get('prompt'),'Check image');
});

test('queue READY hands the same prefilled Session to new-turn without duplicate navigation', async () => {
  const policy = (await import('../queues/new-turn.mjs')).default;
  const {run: validate} = await import('../actions/_validate_new_turn_ready.mjs');
  const {SEND_ENABLED_JS, CLICK_SEND_JS} = await import('../runtime/lifecycle-common.mjs');
  const config = {thread_id:'test-thread-123',message:'queued prompt',thinking_level:''};
  let navs = 0, clicks = 0, ready = false, observedUrl = '';
  const helpers = {
    goto_url: async url => { navs++; observedUrl=url; ready=navs===1; },
    wait_for_load: async () => {},
    page_info: async () => ({url:observedUrl}),
    sleep: async () => {},
    js: async source => {
      if (source === SEND_ENABLED_JS) return ready;
      if (source === CLICK_SEND_JS) { clicks++; return ready; }
      return null;
    },
  };
  assert.equal(await validate({helpers,config}),true);
  const receipt=await newTurn({helpers,config:policy.execute(config)});
  assert.equal(receipt.verified_by,'send-clicked');
  assert.equal(navs,1,'navigation must occur only during validation');
  assert.equal(clicks,1);
  observedUrl='https://chatgpt.com/c/different-thread';
  await assert.rejects(()=>newTurn({helpers,config:policy.execute(config)}),/thread redirect mismatch/);
  assert.equal(clicks,1,'wrong thread cannot be sent');
});
