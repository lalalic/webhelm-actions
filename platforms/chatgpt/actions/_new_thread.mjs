// INVARIANT — ChatGPT URL-prefill delivery contract (newThread/newTurn):
// 1. Use targetUrl(..., prompt) and navigate to the ?prompt= URL. The URL is
//    the submission trigger; do not instead focus/type into an editable composer.
// 2. Observe location and enabled Send button status. ChatGPT can keep
//    ?prompt= until Send is clicked; do not require its removal before clicking.
// 3. Click the enabled Send button AT MOST ONCE and mark submitted.
//    Extract the durable thread ID from the resulting URL within 60 seconds.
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
  const {getLatestChatFromSidebar, newSidebarCandidate} = await currentHelper("./_sidebar-chat.mjs");
  let sidebar_before = null;
  const receipt = await withPromptFile(helpers, message, async prompt => {
    if (!temporary && !project_id) sidebar_before = await getLatestChatFromSidebar(helpers);
    return app ? prefilledSubmitWithApp(helpers, prompt, app) : prefilledSubmit(helpers, prompt);
  }, enforcement_context);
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
  do {
    const current = new URL((await page_info()).url);
    const parts = current.pathname.split('/').filter(Boolean);
    const threadRoute = (parts.length === 2 && parts[0] === 'c') ||
      (parts.length === 4 && parts[0] === 'g' && parts[2] === 'c');
    if (current.origin === 'https://chatgpt.com' && threadRoute &&
        !parts.at(-1).includes('local-chatgpt')) {
      thread_id = parts.at(-1);
      thread_url = current.origin + current.pathname.replace(/\/$/, '');
      break;
    }
    if (Date.now() >= end) break;
    await sleep(200);
  } while (true);
  const thread_id_source = thread_id ? "url" : null;
  if (!thread_id) {
    // The latest Recents row can change because of another concurrent chat.
    // Diagnostics only: do not treat it as a receipt, navigate, or resend.
    const sidebar_after = !project_id ? await getLatestChatFromSidebar(helpers) : null;
    const sidebar_candidate = newSidebarCandidate(sidebar_before, sidebar_after);
    log("new-thread sidebar observation", {
      before: sidebar_before?.thread_id || null,
      after: sidebar_after?.thread_id || null,
      candidate: sidebar_candidate?.thread_id || null,
      has_dot: sidebar_after?.has_dot ?? null,
    });
    if (config.recover_thread_receipt === true) return {
      status: "submitted", mode: "new-thread", temporary: false, project_id,
      thread_id: null, thread_url: null, verified_by: receipt.verified_by,
      receipt_pending: true, sidebar_before, sidebar_after, sidebar_candidate,
      model, thinking,
    };
    throw new Error("ChatGPT did not assign a durable thread id after Send click");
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
