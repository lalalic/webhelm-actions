import { createWebMCP } from '../runtime/webmcp.mjs';
export async function run({helpers,config={}}){
  return createWebMCP(helpers).stop_conversation({thread_id:config.thread_id});
}
