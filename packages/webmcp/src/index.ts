/**
 * WebMCP for Framelumo: lets AI agents in the browser use every tool.
 *
 * WebMCP (https://webmachinelearning.github.io/webmcp/, a draft of the W3C Web Machine Learning
 * community group) lets a page offer its features to an agent as tools:
 * `document.modelContext.registerTool({ name, description, inputSchema, execute }, { signal })`.
 * The agent (built into the browser, or an extension) reads the descriptions and calls `execute`
 * with JSON input; aborting the signal unregisters the tool.
 *
 * - Browsers without WebMCP pay nothing: `registerTools` checks for the API and returns, nothing is
 *   polyfilled, and the shared tools (./site) are only imported when the API exists.
 * - Tools call the same functions as the buttons, so an agent gets exactly what a person would.
 * - Early Chrome builds exposed the API as `navigator.modelContext` with `unregisterTool(name)`, and
 *   bridges such as MCP-B return `{ unregister() }`; all of these are handled.
 * - Results are MCP `CallToolResult`s (`{ content: [...] }`): the spec passes any JSON value on to
 *   the agent, and MCP bridges expect exactly this shape. Failures come back as results with
 *   `isError` and a readable message, so the agent can correct its input and try again.
 */

export interface ToolAnnotations {
  /** The tool only reads (lists files, describes the current state…). */
  readOnlyHint?: boolean;
  /** The output contains data the page doesn't vouch for (e.g. text from a user's file). */
  untrustedContentHint?: boolean;
  /** The tool does something significant or hard to undo (e.g. deletes a file). */
  consequentialHint?: boolean;
  debugging?: boolean;
}

/** A JSON Schema object (the subset in `validateInput` is checked before a tool runs). */
export type JsonSchema = { [key: string]: unknown };

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string };

/** MCP CallToolResult. */
export interface ToolResult {
  content: ContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolContext {
  /** Aborted when the agent cancels the call. */
  signal: AbortSignal;
}

export interface WebMcpTool<Input = Record<string, unknown>> {
  /** 1–128 characters: letters, digits, `_`, `-` and `.`. Unique within the page. */
  name: string;
  /** Short label for browser UI. */
  title?: string;
  /** What the tool does and when to use it, written for the agent. */
  description: string;
  /** JSON Schema of the input object. */
  inputSchema?: JsonSchema;
  annotations?: ToolAnnotations;
  /**
   * Runs the tool. Return a string, a JSON-serializable object (sent as JSON text plus
   * `structuredContent`), or a full ToolResult. Throw to report a problem to the agent.
   */
  execute(input: Input, ctx: ToolContext): unknown;
}

/** Declares a tool with a typed input (the input is validated against `inputSchema` first). */
export function defineTool<Input = Record<string, unknown>>(tool: WebMcpTool<Input>): WebMcpTool<Input> {
  return tool;
}

/** An error whose message is meant for the agent (shown as is, without "Error:" noise). */
export class ToolError extends Error {
  override name = 'ToolError';
}

// ---------------------------------------------------------------------------
// The browser API
// ---------------------------------------------------------------------------

import type { MediaKind } from '@framelumo/media/tools';
import { modelContext } from './detect';

export { modelContext, webmcpAvailable } from './detect';

const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const EMPTY_SCHEMA: JsonSchema = { type: 'object', properties: {} };

const isThenable = (v: unknown): v is PromiseLike<unknown> => !!v && typeof (v as { then?: unknown }).then === 'function';

/**
 * Registers tools with the browser. Returns a function that unregisters them again. Does nothing
 * (and returns a no-op) when the browser has no WebMCP.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tools declare their own input types
export type AnyTool = WebMcpTool<any>;

export function registerTools(tools: AnyTool[]): () => void {
  const mc = modelContext();
  if (!mc || !tools.length) return () => {};
  const controller = new AbortController();
  const handles: { unregister(): void }[] = [];

  for (const tool of tools) {
    if (!NAME.test(tool.name)) {
      console.warn(`[webmcp] invalid tool name "${tool.name}"`);
      continue;
    }
    const definition: Record<string, unknown> = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema ?? EMPTY_SCHEMA,
      execute: (input: unknown, options?: { signal?: AbortSignal }) => runTool(tool, input, options?.signal),
    };
    if (tool.title) definition.title = tool.title;
    if (tool.annotations) definition.annotations = tool.annotations;

    const attempt = (retry: boolean) => {
      const failed = (e: unknown) => {
        if (controller.signal.aborted) return;
        if (retry) {
          // Most likely a registration under the same name that is still being removed (a page
          // that re-registers its tools); try once more.
          try {
            mc.unregisterTool?.(tool.name);
          } catch {
            /* not registered */
          }
          setTimeout(() => attempt(false), 0);
        } else console.warn(`[webmcp] could not register "${tool.name}"`, e);
      };
      try {
        const out = mc.registerTool(definition, { signal: controller.signal });
        if (out && typeof (out as { unregister?: unknown }).unregister === 'function') handles.push(out as { unregister(): void });
        if (isThenable(out)) out.then(undefined, failed);
      } catch (e) {
        failed(e);
      }
    };
    attempt(true);
  }

  return () => {
    if (controller.signal.aborted) return;
    controller.abort();
    for (const h of handles) {
      try {
        h.unregister();
      } catch {
        /* already gone */
      }
    }
    if (typeof mc.unregisterTool === 'function') {
      for (const t of tools) {
        try {
          mc.unregisterTool(t.name);
        } catch {
          /* already gone */
        }
      }
    }
  };
}

/** Runs a tool for the agent: validates the input, and turns the outcome (or failure) into a result. */
export async function runTool(tool: AnyTool, rawInput: unknown, signal?: AbortSignal): Promise<ToolResult> {
  try {
    let input = rawInput;
    if (typeof input === 'string') input = input.trim() ? JSON.parse(input) : {};
    const checked = validateInput(tool.inputSchema, input ?? {});
    if ('error' in checked) return errorResult(checked.error);
    const out = await tool.execute(checked.value, { signal: signal ?? new AbortController().signal });
    return toResult(out);
  } catch (e) {
    return errorResult(messageOf(e));
  }
}

function messageOf(e: unknown): string {
  if (e instanceof DOMException && e.name === 'AbortError') return 'Canceled.';
  if (e instanceof Error) return e.message || e.name;
  return String(e);
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export const textResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });

export const errorResult = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Data as JSON text (and as `structuredContent` for agents that read it), with an optional summary first. */
export function jsonResult(data: unknown, summary?: string): ToolResult {
  const json = JSON.stringify(data, null, 2);
  const result: ToolResult = { content: [{ type: 'text', text: summary ? `${summary}\n\n${json}` : json }] };
  if (isPlainObject(data)) result.structuredContent = data;
  return result;
}

function isToolResult(v: unknown): v is ToolResult {
  return isPlainObject(v) && Array.isArray(v.content) && v.content.every((c) => isPlainObject(c) && typeof c.type === 'string');
}

/** Whatever a tool returned, as a result. */
export function toResult(out: unknown): ToolResult {
  if (isToolResult(out)) return out;
  if (out === undefined || out === null) return textResult('Done.');
  if (typeof out === 'string') return textResult(out);
  return jsonResult(out);
}

/** Base64 of a blob (for image and audio content). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A picture the agent can look at (e.g. a preview of an edit), with an optional caption. */
export async function imageResult(blob: Blob, caption?: string, data?: Record<string, unknown>): Promise<ToolResult> {
  const content: ContentBlock[] = [];
  if (caption) content.push({ type: 'text', text: data ? `${caption}\n\n${JSON.stringify(data, null, 2)}` : caption });
  content.push({ type: 'image', data: await blobToBase64(blob), mimeType: blob.type || 'image/png' });
  return data ? { content, structuredContent: data } : { content };
}

// ---------------------------------------------------------------------------
// Input validation (the JSON Schema subset the tools use)
// ---------------------------------------------------------------------------

type Check = { value: unknown } | { error: string };

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function checkValue(schema: JsonSchema, value: unknown, path: string): Check {
  const types = schema.type === undefined ? null : Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
  let v = value;

  if (types) {
    const matches = (t: string): boolean => {
      if (t === 'integer') return typeof v === 'number' && isFinite(v);
      if (t === 'number') return typeof v === 'number' && isFinite(v);
      return typeOf(v) === t;
    };
    if (!types.some(matches)) {
      // Be forgiving about numbers and booleans sent as strings.
      if (typeof v === 'string' && (types.includes('number') || types.includes('integer')) && v.trim() !== '' && isFinite(Number(v))) v = Number(v);
      else if (typeof v === 'string' && types.includes('boolean') && (v === 'true' || v === 'false')) v = v === 'true';
      else return { error: `${path} must be ${types.map((t) => (t === 'integer' ? 'a whole number' : t === 'array' ? 'a list' : t === 'object' ? 'an object' : `a ${t}`)).join(' or ')}.` };
    }
    if (types.includes('integer') && !types.includes('number') && typeof v === 'number') v = Math.round(v);
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(v)) {
    return { error: `${path} must be one of: ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}.` };
  }
  if (typeof v === 'number') {
    if (typeof schema.minimum === 'number' && v < schema.minimum) return { error: `${path} must be at least ${schema.minimum}.` };
    if (typeof schema.maximum === 'number' && v > schema.maximum) return { error: `${path} must be at most ${schema.maximum}.` };
  }
  if (typeof v === 'string') {
    if (typeof schema.minLength === 'number' && v.length < schema.minLength) return { error: schema.minLength === 1 ? `${path} must not be empty.` : `${path} must be at least ${schema.minLength} characters.` };
    if (typeof schema.maxLength === 'number' && v.length > schema.maxLength) return { error: `${path} must be at most ${schema.maxLength} characters.` };
  }
  if (Array.isArray(v)) {
    if (typeof schema.minItems === 'number' && v.length < schema.minItems) return { error: `${path} needs at least ${schema.minItems} item${schema.minItems === 1 ? '' : 's'}.` };
    if (typeof schema.maxItems === 'number' && v.length > schema.maxItems) return { error: `${path} takes at most ${schema.maxItems} items.` };
    if (isPlainObject(schema.items)) {
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        const r = checkValue(schema.items as JsonSchema, v[i], `${path}[${i}]`);
        if ('error' in r) return r;
        out.push(r.value);
      }
      v = out;
    }
  }
  if (isPlainObject(v) && (isPlainObject(schema.properties) || Array.isArray(schema.required))) {
    const r = checkObject(schema, v, path);
    if ('error' in r) return r;
    v = r.value;
  }
  return { value: v };
}

function checkObject(schema: JsonSchema, obj: Record<string, unknown>, path: string): Check {
  const props = (isPlainObject(schema.properties) ? schema.properties : {}) as Record<string, JsonSchema>;
  const out: Record<string, unknown> = { ...obj };
  for (const key of (Array.isArray(schema.required) ? schema.required : []) as string[]) {
    if (out[key] === undefined || out[key] === null) return { error: `${path ? `${path}.` : ''}${key} is required.` };
  }
  for (const [key, sub] of Object.entries(props)) {
    // `null` means "not given", like a missing property.
    if (out[key] === undefined || out[key] === null) {
      delete out[key];
      continue;
    }
    const r = checkValue(sub, out[key], path ? `${path}.${key}` : key);
    if ('error' in r) return r;
    out[key] = r.value;
  }
  return { value: out };
}

/**
 * Checks tool input against its schema (types, enums, ranges, lengths, required properties) and
 * returns it with harmless fixes (numbers sent as strings become numbers, integers are rounded).
 */
export function validateInput(schema: JsonSchema | undefined, input: unknown): { value: Record<string, unknown> } | { error: string } {
  if (!isPlainObject(input)) return { error: 'The input must be a JSON object.' };
  if (!schema) return { value: input };
  const r = checkObject(schema, input, '');
  return 'error' in r ? r : { value: r.value as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Waiting for the app
// ---------------------------------------------------------------------------

/**
 * Resolves with `check()`'s value once it is truthy (checked every `interval` ms), e.g. until a
 * file has been read or a job has finished. Rejects after `timeout` ms or when `signal` aborts.
 */
export function waitFor<T>(check: () => T | null | undefined | false, opts: { timeout?: number; interval?: number; signal?: AbortSignal; what?: string } = {}): Promise<T> {
  const { timeout = 10 * 60_000, interval = 200, signal, what = 'the job' } = opts;
  return new Promise<T>((resolve, reject) => {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Canceled', 'AbortError'));
    };
    const tick = () => {
      try {
        const v = check();
        if (v) {
          signal?.removeEventListener('abort', onAbort);
          resolve(v);
          return;
        }
      } catch (e) {
        signal?.removeEventListener('abort', onAbort);
        reject(e);
        return;
      }
      if (Date.now() - started > timeout) {
        signal?.removeEventListener('abort', onAbort);
        reject(new ToolError(`Timed out waiting for ${what}. It may still finish; check again later.`));
        return;
      }
      timer = setTimeout(tick, interval);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    tick();
  });
}

// ---------------------------------------------------------------------------
// Common input
// ---------------------------------------------------------------------------

/** Input properties for a tool that opens a file: a My files key, or a URL. */
export function fileInputProperties(kinds: MediaKind[]): Record<string, JsonSchema> {
  const what = kinds.length ? kinds.map((k) => (k === 'pdf' ? 'PDF' : k)).join(' or ') : 'file';
  return {
    file: { type: 'string', description: `The ${what} to use: the "key" of an item in My files (see list_my_files), e.g. "saved:lx3k2a9f". Its exact name works too.` },
    url: { type: 'string', description: `Or a URL to fetch the ${what} from (https: or data:). The site must allow downloads from other pages (CORS).` },
  };
}
