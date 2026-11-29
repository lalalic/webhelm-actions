// INVARIANT — ChatGPT URL-prefill delivery contract (newThread/newTurn):
// 1. Use targetUrl(..., prompt) and navigate to the ?prompt= URL. The URL is
//    the submission trigger; do not instead focus/type into an editable composer.
// 2. Observe location and enabled Send button status. ChatGPT can keep
//    ?prompt= until Send is clicked; do not require its removal before clicking.
// 3. Click the enabled Send button AT MOST ONCE and mark submitted.
//    Extract the durable thread ID from the resulting URL or a correlated
//    creation-response stream when the URL is unavailable.
// 4. Never resend after clicking. Do not replace these checks
//    with composer DOM visibility, contenteditable selection, or text matching.
// 5. A structured @App mention (which edits the composer) is an explicit
//    opt-in exception ONLY; never make it part of the default model route.
// Keep this protocol when refactoring: earlier composer-first changes caused
// "ChatGPT app mention requires a visible composer" in Codex multi-turn runs.

import { statSync } from "node:fs";

// The long-running daemon may have cached an older helper before an Action
// hot-update. Import the current helper revision for each Action invocation.
async function currentHelper(relative) {
  const url = new URL(relative, import.meta.url);
  const stat = statSync(url);
  return import(url.href + `?mtime=${stat.mtimeMs}&size=${stat.size}`);
}
import {
  prefilledSubmitWithApp,
  requireNoDeliveryError,
  sleep,
  targetUrl,
} from "./_action-common.mjs";
export async function run({ helpers, config = {}, log = () => {} }) {
  const { deliveryMessage, withPromptFile } = await currentHelper("./_prompt-file.mjs");
  const { prefilledSubmit } = await currentHelper("../runtime/lifecycle-common.mjs");
  // The long-running daemon may still hold an older _action-common module.
  const {sameChatGPTThreadRoute, setModel, setThinkingLevel} = await currentHelper("./_action-common.mjs");
  const { js, goto_url, wait_for_load, page_info } = helpers;
  const project_id = String(config.project_id || "").trim() || null,
    message = String(config.message ?? ""),
    enforcement_context = config.enforcement_context ?? "",
    source_thread_id = String(config.source_thread_id || "").trim() || null,
    app = String(config.app || '').trim(),
    model_choice = String(config.model_choice || '').trim(),
    thinking_level = String(config.thinking_level ?? 'high').trim(),
    temporary = !!config.temporary;
  if (
    ["job_id", "jobId", "task_id", "taskId", "pr_number", "prNumber"].some(
      (k) => k in config,
    )
  ) throw new Error("new-thread does not accept Job/Task/PR context");
  if ((config.mode ?? "chat") !== "chat") {
    throw new Error("new-thread supports chat mode only");
  }
  if (!message.trim()) throw new Error("message is required");
  if (temporary && project_id) {
    throw new Error("temporary=true cannot be combined with project_id");
  }
  const delivered = deliveryMessage(message,enforcement_context);
  const url = targetUrl({ project_id, temporary, prompt: delivered });
  // A plain new thread can recover a verified creation ID without relying on
  // client navigation. Project membership and structured App mentions retain
  // the existing URL verification; temporary chats have no durable ID.
  let observer=null;
  if (!temporary && !project_id && !app && typeof helpers.observe_network === "function" &&
      typeof helpers.click === "function") {
    try {
      observer=await helpers.observe_network({url:"https://chatgpt.com/backend-api/f/conversation",method:"POST"});
    } catch {
      log("new-thread network observer unavailable; using URL receipt");
    }
  }
  const {networkThreadReceipt}=await currentHelper("./_network-thread-receipt.mjs");
  // New-thread and new-turn use the same URL-prefilled Send contract.
  // Do not inspect or click Chat/Work or New chat controls. Verify the
  // destination instead; an existing conversation or foreign origin must
  // not be treated as a new conversation.
  await goto_url(url);
  await wait_for_load();
  await requireNoDeliveryError(helpers);
  const observed = new URL((await page_info()).url);
  const parts = observed.pathname.split('/').filter(Boolean);
  const expectedProject = project_id && parts[0] === 'g' &&
    (parts[1] === project_id || parts[1]?.startsWith(project_id + '-')) &&
    (parts.length === 2 || (parts.length === 3 && parts[2] === 'project'));
  if (observed.origin !== 'https://chatgpt.com' ||
      (project_id ? !expectedProject : parts.length !== 0)) {
    throw new Error('ChatGPT new-thread destination mismatch');
  }
  if (
    temporary &&
    !await js(
      `(() => location.search.includes('temporary-chat=true')||[...document.querySelectorAll('button')].some(b=>(b.getAttribute('aria-label')||'').toLowerCase().includes('turn off temporary chat')||(b.textContent||'').trim().toLowerCase()==='turn off temporary chat')||[...document.querySelectorAll('h1')].some(h=>(h.textContent||'').trim().toLowerCase()==='temporary chat'))()`,
    )
  ) throw new Error("ChatGPT Temporary Chat mode was not activated");
  await requireNoDeliveryError(helpers);
  const model = await setModel(helpers, model_choice);
  const thinking = await setThinkingLevel(helpers, thinking_level);
  const submitHelpers=observer?{...helpers,async click(selector){
    observer.arm();
    return helpers.click(selector);
  }}:helpers;
  const receipt = await withPromptFile(helpers, message, prompt =>
    app ? prefilledSubmitWithApp(submitHelpers, prompt, app) : prefilledSubmit(submitHelpers, prompt),
    enforcement_context);
  if (temporary) {
    return {
      status: "submitted",
      mode: "new-thread",
      temporary: true,
      project_id: null,
      source_thread_id,
      thread_id: null,
      thread_url: null,
      model,
      thinking,
      verified_by: receipt.verified_by,
      user_message_id: receipt.turn?.id || null,
    };
  }
  const end = Date.now() + 60000;
  let thread_id = null, thread_url = null;
  while (Date.now() < end) {
    const current = (await page_info()).url.split("?")[0],
      path = new URL(current).pathname.replace(/\/$/, "");
    if (path.includes("/c/") && !current.includes("local-chatgpt")) {
      thread_id = path.split("/").pop();
      thread_url = current;
      if (thread_id) break;
    }
    await sleep(200);
  }
  let thread_id_source=thread_id?"url":null;
  if(!thread_id&&observer){
    const recovered=networkThreadReceipt(observer.snapshot(),delivered);
    if(recovered){
      ({thread_id,thread_url}=recovered);
      thread_id_source="network";
    }
  }
  if(observer){
    const observed=networkThreadReceipt(observer.snapshot(),delivered);
    // Record only verified identity and source, not request/response data.
    log("new-thread network receipt",{thread_id:observed?.thread_id||null,source:thread_id_source});
    observer.close();
    if(thread_id&&observed&&observed.thread_id!==thread_id)throw new Error("ChatGPT URL and creation response Thread IDs disagree");
  }
  if (!thread_id) {
    // A caller-owned session can recover the URL read-only, without a second Send.
    if (config.recover_thread_receipt === true) return {
      status: "submitted", mode: "new-thread", temporary: false, project_id,
      thread_id: null, thread_url: null, verified_by: receipt.verified_by,
      receipt_pending: true, model, thinking,
    };
    throw new Error('ChatGPT did not assign a durable thread id after Send click');
  }
  // Canonical Project URLs may append -<slug>, but a different Project
  // whose ID merely starts with the expected ID is never acceptable.
  if(project_id && !sameChatGPTThreadRoute(
    `https://chatgpt.com/g/${encodeURIComponent(project_id)}/c/${encodeURIComponent(thread_id)}`,
    thread_url,
  )) throw new Error("ChatGPT new thread is not inside the requested Project");
  return {
    status: "submitted",
    mode: "new-thread",
    temporary: false,
    project_id,
    source_thread_id,
    thread_id,
    thread_url,
    thread_id_source,
    model,
    thinking,
    verified_by: receipt.verified_by,
    user_message_id: receipt.turn?.id || null,
  };
}
