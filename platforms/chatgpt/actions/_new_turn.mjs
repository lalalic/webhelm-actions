// INVARIANT — ChatGPT URL-prefill delivery contract (newThread/newTurn):
// 1. Use targetUrl(..., prompt) and navigate to the ?prompt= URL. The URL is
//    the submission trigger; do not instead focus/type into an editable composer.
// 2. Observe location and enabled Send button status. ChatGPT can keep
//    ?prompt= until Send is clicked; do not require its removal before clicking.
// 3. Click the enabled Send button AT MOST ONCE and mark submitted.
// 4. Never resend after clicking. Do not replace these checks
//    with composer DOM visibility, contenteditable selection, or text matching.
// 5. A structured @App mention (which edits the composer) is an explicit
//    opt-in exception ONLY; never make it part of the default model route.
// Keep this protocol when refactoring: earlier composer-first changes caused
// "ChatGPT app mention requires a visible composer" in Codex multi-turn runs.

import { statSync } from "node:fs";

// An Action module may be re-imported by the long-running Daemon after an
// update, but Node caches its *static dependencies* by URL. Always resolve the
// current helper revision at invocation time to avoid mixing new Actions with
// stale pre-update helpers (including binary upload and Send receipt logic).
async function currentHelper(relative) {
  const url = new URL(relative, import.meta.url);
  const stat = statSync(url);
  return import(url.href + `?mtime=${stat.mtimeMs}&size=${stat.size}`);
}

import {
  prefilledSubmitWithApp,
  requireNoDeliveryError,
  targetUrl,
  sameChatGPTThreadRoute,
} from "./_action-common.mjs";
export async function run({ helpers, config = {} }) {
  // Queue routing belongs to WebHelm; this Action always sends directly.
  if (Object.hasOwn(config,'mode') || Object.hasOwn(config,'sync'))
    throw TypeError('mode is not a browser Action input; use WebHelm Queue or direct Session routing');
  const { deliveryMessage, withPromptFile, uploadAttachments } = await currentHelper("./_prompt-file.mjs");
  const { prefilledSubmit } = await currentHelper("../runtime/lifecycle-common.mjs");
  const {setModel,setThinkingLevel} = await currentHelper("./_action-common.mjs");
  const project_id=String(config.project_id||'').trim()||null,
    thread_id=String(config.thread_id||'').trim(),
    message=String(config.message??''),
    enforcement_context=config.enforcement_context??'',
    app=String(config.app||'').trim(),
    model_choice=String(config.model_choice||'').trim(),
    thinking_level=String(config.thinking_level??'high').trim(),
    files=config.file??[];
  if (!thread_id) throw Error('thread_id is required');
  if (!Array.isArray(files) || files.length>4) throw TypeError('file must contain at most four paths');
  if (!message.trim() && !files.length) throw Error('message or file required');
  const prompt=message.trim()?message:'See attached files.';
  const { goto_url, wait_for_load, page_info } = helpers;
  // The thread ID alone is sufficient. ChatGPT may canonicalize this
  // ordinary URL to its Project-scoped /g/<id>[-slug]/c/<thread> URL.
  const url = targetUrl({ thread_id, prompt: deliveryMessage(prompt,enforcement_context) });
  // Queue validation already navigated and prefilled this exact request.
  // Preserve its ready composer; direct calls must still navigate.
  if (config.queue_prefilled !== true) {
    await goto_url(url);
    await wait_for_load();
  }
  await requireNoDeliveryError(helpers);
  // A plain /c/<id>?prompt= URL can canonically redirect to
  // /g/<project-id>[-slug]/c/<id>. Verify the ID, not pathname equality.
  const observedUrl = (await page_info()).url;
  const observedPath = new URL(observedUrl).pathname.replace(/\/$/, "");
  if (!sameChatGPTThreadRoute(url, observedUrl)) {
    throw new Error("ChatGPT thread redirect mismatch");
  }
  const observedScope = observedPath.match(/\/g\/([^/]+)\/c\//)?.[1] || null;
  if (project_id && observedScope &&
      observedScope !== project_id &&
      !observedScope.startsWith(project_id + "-")) {
    throw new Error("ChatGPT thread redirected outside requested Project");
  }
  await requireNoDeliveryError(helpers);
  const model = await setModel(helpers, model_choice);
  const thinking = await setThinkingLevel(helpers,thinking_level);
  if (files.length) await uploadAttachments(helpers,files);
  const receipt = await withPromptFile(helpers, prompt, content =>
    app ? prefilledSubmitWithApp(helpers, content, app) : prefilledSubmit(helpers, content),
    enforcement_context);
  const canonicalUrl = (await page_info()).url.split("?")[0];
  return {
    status: "submitted",
    mode: "new-turn",
    project_id,
    thread_id,
    thread_url: canonicalUrl,
    model,
    thinking,
    verified_by: receipt.verified_by,
    user_message_id: receipt.turn?.id || null,
  };
}
