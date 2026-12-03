import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebMCP } from "../runtime/webmcp.mjs";

// Keep direct ChatGPT Actions aligned with the WebHelm durable queue.
// Large prompts travel as a prompt.md attachment, not as long ?prompt= URLs.
export const PROMPT_FILE_THRESHOLD = 2000;
export const PROMPT_FILE_MESSAGE = "Read prompt.md and execute the task in that file.";
// Optional caller-supplied per-request constraints. No service-specific tags,
// response IDs, or protocol parsing belong in WebHelm.
export function enforcementContext(value = '') {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !value.trim() || value.length > 1500 ||
      value.includes('</top-instructions>')) {
    throw new TypeError('enforcement_context must be a non-empty string of at most 1500 characters without closing tag');
  }
  return `<top-instructions>\n${value}\n</top-instructions>`;
}
export function fullDeliveryMessage(message, context = '') {
  const header = enforcementContext(context);
  return (header ? header+'\n\n' : '') + message;
}
export function requiresPromptFile(message, context = '') {
  return fullDeliveryMessage(message, context).length > PROMPT_FILE_THRESHOLD;
}
export function deliveryMessage(message, context = '') {
  const full = fullDeliveryMessage(message, context);
  if (full.length <= PROMPT_FILE_THRESHOLD) return full;
  const header = enforcementContext(context);
  if (!header) return PROMPT_FILE_MESSAGE;
  const short = header+'\n\n'+PROMPT_FILE_MESSAGE;
  if (short.length > PROMPT_FILE_THRESHOLD) throw new TypeError('enforcement_context exceeds the short message limit');
  return short;
}

export async function uploadPromptFile(helpers, filePath) {
  const webmcp=createWebMCP(helpers);
  await webmcp.upload_conversation_files({files:[filePath],phase:'prompt.md upload'});
}

// Cleanup happens after the submit callback completes or fails. For long
// messages, the composer receives only the bounded protocol header + file
// instruction. The complete original text never goes through the URL.
export async function withPromptFile(helpers, message, submit, context = '') {
  const delivery = deliveryMessage(message,context);
  if (!requiresPromptFile(message,context)) return await submit(delivery);
  const directory = mkdtempSync(join(tmpdir(), "webhelm-prompt-"));
  const file = join(directory, "prompt.md");
  try {
    writeFileSync(file, message, { encoding: "utf8", mode: 0o600 });
    await uploadPromptFile(helpers, file);
    return await submit(delivery);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Binary attachments use the same browser Action for direct and queued sends.
// Files are checked before any upload; the queue never implements site upload code.
export async function uploadAttachments(helpers, files = []) {
  const {existsSync,statSync}=await import('node:fs');
  const {isAbsolute}=await import('node:path');
  if (!Array.isArray(files) || files.length>4 ||
      files.some(file=>typeof file!=='string'||!isAbsolute(file)||!existsSync(file)||!statSync(file).isFile()))
    throw TypeError('file must contain at most four existing absolute files');
  const webmcp=createWebMCP(helpers);
  await webmcp.upload_conversation_files({files});
}
