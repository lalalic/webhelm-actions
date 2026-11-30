// Recovery-only completion gate: check the last turn's response Copy control.
import { sameChatGPTThreadRoute, targetUrl } from './_action-common.mjs';

export const LAST_TURN_COPY_JS = `(() => {
  const conversation = document.querySelector('[aria-label="Conversation"]');
  const last = [...(conversation?.querySelectorAll('[data-content-search-turn-key]') || [])].at(-1);
  if (!last) return false;
  return [...last.querySelectorAll('.turn-action-controls button[aria-label="Copy"], .turn-action-controls button[data-testid="copy-turn-action-button"]')]
    .some(b => b.getClientRects().length > 0 && getComputedStyle(b).visibility === 'visible');
})()`;

export async function run({ helpers, config = {} }) {
  const thread_id = String(config.thread_id || '').trim();
  if (!thread_id) throw Error('thread_id required for completion gate');
  const expected = targetUrl({ thread_id });
  await helpers.goto_url(expected);
  await helpers.wait_for_load();
  const deadline = Date.now() + 12000;
  do {
    const url = (await helpers.page_info()).url;
    if (sameChatGPTThreadRoute(expected, url) && !new URL(url).search &&
        await helpers.js(LAST_TURN_COPY_JS)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (true);
}
