// Read only the first ordinary Recents row, never a pinned or project row.
// The blue dot is an observation, not proof of ownership of a conversation.
export const LATEST_CHAT_JS = String.raw`(() => {
  const row = document.querySelector('[data-sidebar-chatgpt-conversation-key]');
  if (!row) return null;
  const link = row.querySelector('a[data-interactive-row-link][href]');
  if (!link) return null;
  const url = new URL(link.getAttribute('href'), location.origin);
  const match = url.origin === 'https://chatgpt.com' &&
    url.pathname.match(/^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i);
  if (!match || row.getAttribute('data-sidebar-chatgpt-conversation-key') !==
    'chatgpt:conversation:' + match[1]) return null;
  const dot = [...row.querySelectorAll('span,div,svg,circle')].some(el => {
    if (el.closest('button,a,[popover]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.width > 14 || r.height > 14 ||
        Math.abs(r.width-r.height) > 2) return false;
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    const color = style.backgroundColor || '';
    const rgb = color.match(/^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/);
    return !!rgb && +rgb[3] > +rgb[1]+35 && +rgb[3] > +rgb[2]+20 &&
      (parseFloat(style.borderRadius) >= r.width/3 || style.borderRadius.includes('%'));
  });
  return {thread_id:match[1], thread_url:url.origin+url.pathname.replace(/\/$/, ''),
    title:(link.getAttribute('aria-label') || link.querySelector('[data-thread-title]')?.textContent || '').trim(),
    has_dot:dot};
})()`;

export async function getLatestChatFromSidebar(helpers) {
  try { return (await helpers.js(LATEST_CHAT_JS)) || null; }
  catch { return null; }
}

export function newSidebarCandidate(before, after) {
  return before?.thread_id && after?.thread_id && before.thread_id !== after.thread_id
    ? after : null;
}
