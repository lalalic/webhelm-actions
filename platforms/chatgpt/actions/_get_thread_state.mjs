import { createWebMCP } from '../runtime/webmcp.mjs';
export { THREAD_STATE_JS, inspectThread, activeMessage, nativeConversationState } from '../runtime/webmcp-thread-state.mjs';

export async function run({helpers,config={}}){
  const webmcp=createWebMCP(helpers);
  return webmcp.get_thread_state({thread_id:config.thread_id});
}
