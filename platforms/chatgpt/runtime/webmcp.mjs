import { uploadConversationFiles } from './webmcp-upload.mjs';
import { stopConversation } from './webmcp-stop.mjs';
import { getThreadState } from './webmcp-thread-state.mjs';

// ChatGPT-specific capability adapter. Actions call the semantic operation
// regardless of native availability; the provider owns selection and fallback.
// Only required operations are implemented. Upload accepts local
// paths (not wire-level base64); get_thread_state returns the established
// {state,evidence} contract, not the raw native conversation-state schema.
export function createWebMCP(helpers){
  return Object.freeze({
    upload_conversation_files: input=>uploadConversationFiles(helpers,input),
    get_thread_state: input=>getThreadState(helpers,input),
    stop_conversation: input=>stopConversation(helpers,input),
  });
}
