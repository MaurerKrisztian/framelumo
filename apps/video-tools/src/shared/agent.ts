/**
 * WebMCP for the quick tools: each page offers one tool, `quick_tool_run`, that opens the file on
 * the page, runs the same job as its button (with the progress shown on the page) and saves the
 * result to My files.
 */
import type { MediaKind, ToolSlug } from '@framelumo/media';
import { defineTool, fileInputProperties, jsonResult, ToolError, type AnyTool, type JsonSchema, type ToolContext } from '@framelumo/webmcp';

export { blobToBase64, ToolError } from '@framelumo/webmcp';

const site = () => import('@framelumo/webmcp/site');

/** Lets the page render what a tool just set (pages clear old results when their settings change). */
export const settle = () => new Promise<void>((r) => setTimeout(r, 60));

/** The file an agent gave (a My files key or a URL). */
export async function agentFile(a: { file?: string; url?: string }, kinds: MediaKind[], signal: AbortSignal): Promise<File> {
  const { resolveFileInput } = await site();
  return resolveFileInput(a, kinds, signal);
}

/** Saves a job's result to My files and reports it, or reports its error. */
export async function finish(out: { file: File | null; error: string | null }, from: ToolSlug, download?: boolean, extra: Record<string, unknown> = {}) {
  if (!out.file) throw new ToolError(out.error ?? 'The job did not finish.');
  const { saveOutput } = await site();
  return jsonResult({ ...(await saveOutput(out.file, { from, download })), ...extra }, `Saved "${out.file.name}".`);
}

export function quickTool<I extends { file?: string; url?: string; download?: boolean }>(opts: {
  description: string;
  kinds?: MediaKind[];
  properties: Record<string, JsonSchema>;
  required?: string[];
  readOnly?: boolean;
  noFile?: boolean;
  execute: (input: I, ctx: ToolContext) => Promise<unknown>;
}): AnyTool {
  return defineTool<I>({
    name: 'quick_tool_run',
    title: 'Run this quick tool',
    description: opts.description,
    inputSchema: {
      type: 'object',
      properties: { ...(opts.noFile ? {} : fileInputProperties(opts.kinds ?? ['video'])), ...opts.properties, ...(opts.readOnly ? {} : { download: { type: 'boolean', description: "Also download the result to the user's device (it is always saved to My files)." } }) },
      ...(opts.required ? { required: opts.required } : {}),
    },
    ...(opts.readOnly ? { annotations: { readOnlyHint: true } } : {}),
    execute: opts.execute,
  });
}
