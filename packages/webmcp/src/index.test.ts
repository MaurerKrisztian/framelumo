import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineTool, errorResult, jsonResult, registerTools, runTool, toResult, ToolError, validateInput, webmcpAvailable, type AnyTool } from './index';

const g = globalThis as unknown as { document?: unknown; navigator?: unknown };
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  delete g.document;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
});

const echo = defineTool<{ text: string; times?: number }>({
  name: 'echo',
  description: 'Repeats text.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1 }, times: { type: 'integer', minimum: 1, maximum: 3 } },
    required: ['text'],
  },
  execute: ({ text, times = 1 }) => ({ result: Array(times).fill(text).join(' ') }),
});

/** A stand-in for the browser's `document.modelContext` (current spec: unregister by aborting). */
function fakeSpecContext() {
  const tools = new Map<string, { execute: (input: unknown, opts: { signal: AbortSignal }) => Promise<unknown>; description: string }>();
  const ctx = {
    registerTool: vi.fn((tool: { name: string; description: string; execute: never }, opts?: { signal?: AbortSignal }) => {
      if (tools.has(tool.name)) return Promise.reject(new DOMException('Duplicate', 'InvalidStateError'));
      tools.set(tool.name, tool);
      opts?.signal?.addEventListener('abort', () => tools.delete(tool.name));
      return Promise.resolve();
    }),
  };
  g.document = { modelContext: ctx };
  return { ctx, tools };
}

describe('registerTools', () => {
  it('does nothing without WebMCP', () => {
    expect(webmcpAvailable()).toBe(false);
    const off = registerTools([echo]);
    expect(typeof off).toBe('function');
    off();
  });

  it('registers with document.modelContext and unregisters by aborting', async () => {
    const { ctx, tools } = fakeSpecContext();
    expect(webmcpAvailable()).toBe(true);
    const off = registerTools([echo]);
    expect(ctx.registerTool).toHaveBeenCalledTimes(1);
    const [definition, options] = ctx.registerTool.mock.calls[0] as unknown as [Record<string, unknown>, { signal: AbortSignal }];
    expect(definition.name).toBe('echo');
    expect(definition.inputSchema).toEqual(echo.inputSchema);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const out = await tools.get('echo')!.execute({ text: 'hi', times: 2 }, { signal: new AbortController().signal });
    expect(out).toEqual({ content: [{ type: 'text', text: JSON.stringify({ result: 'hi hi' }, null, 2) }], structuredContent: { result: 'hi hi' } });
    off();
    expect(tools.size).toBe(0);
  });

  it('can register the same names again after unregistering', () => {
    const { tools } = fakeSpecContext();
    registerTools([echo])();
    registerTools([echo]);
    expect(tools.has('echo')).toBe(true);
  });

  it('supports the older navigator.modelContext with unregisterTool', () => {
    const names = new Set<string>();
    const legacy = { registerTool: vi.fn((t: { name: string }) => void names.add(t.name)), unregisterTool: vi.fn((n: string) => void names.delete(n)) };
    Object.defineProperty(globalThis, 'navigator', { value: { modelContext: legacy }, configurable: true });
    const off = registerTools([echo]);
    expect(names.has('echo')).toBe(true);
    off();
    expect(legacy.unregisterTool).toHaveBeenCalledWith('echo');
    expect(names.size).toBe(0);
  });

  it('skips tools with invalid names', () => {
    const { ctx } = fakeSpecContext();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerTools([{ ...echo, name: 'bad name!' } as AnyTool]);
    expect(ctx.registerTool).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('runTool', () => {
  it('validates input and explains problems', async () => {
    expect(await runTool(echo, {})).toEqual(errorResult('text is required.'));
    expect(await runTool(echo, { text: '' })).toEqual(errorResult('text must not be empty.'));
    expect(await runTool(echo, { text: 'a', times: 9 })).toEqual(errorResult('times must be at most 3.'));
    expect(await runTool(echo, { text: 5 })).toEqual(errorResult('text must be a string.'));
  });

  it('accepts JSON strings and numbers sent as text', async () => {
    const r = await runTool(echo, '{"text":"x","times":"3"}');
    expect(r.structuredContent).toEqual({ result: 'x x x' });
  });

  it('turns thrown errors into error results', async () => {
    const failing = defineTool({ name: 'fail', description: 'Fails.', execute: () => Promise.reject(new ToolError('Open an image first.')) });
    expect(await runTool(failing, {})).toEqual({ content: [{ type: 'text', text: 'Open an image first.' }], isError: true });
  });
});

describe('results and validation', () => {
  it('wraps plain values', () => {
    expect(toResult(undefined)).toEqual({ content: [{ type: 'text', text: 'Done.' }] });
    expect(toResult('ok')).toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(toResult([1, 2]).structuredContent).toBeUndefined();
    const full = { content: [{ type: 'text' as const, text: 'as is' }] };
    expect(toResult(full)).toBe(full);
    expect(jsonResult({ a: 1 }, 'Summary').content[0]).toEqual({ type: 'text', text: 'Summary\n\n{\n  "a": 1\n}' });
  });

  it('checks enums, arrays and nested objects', () => {
    const schema = {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['a', 'b'] },
        list: { type: 'array', items: { type: 'object', properties: { n: { type: 'number', minimum: 0 } }, required: ['n'] }, maxItems: 2 },
        flag: { type: 'boolean' },
      },
    };
    expect(validateInput(schema, { mode: 'c' })).toEqual({ error: 'mode must be one of: "a", "b".' });
    expect(validateInput(schema, { list: [{ n: 1 }, {}] })).toEqual({ error: 'list[1].n is required.' });
    expect(validateInput(schema, { list: [{ n: -1 }] })).toEqual({ error: 'list[0].n must be at least 0.' });
    expect(validateInput(schema, { list: [1, 2, 3] })).toEqual({ error: 'list takes at most 2 items.' });
    expect(validateInput(schema, { flag: 'true', extra: 1 })).toEqual({ value: { flag: true, extra: 1 } });
    expect(validateInput(schema, { mode: null })).toEqual({ value: {} });
    expect(validateInput(schema, 'nope')).toEqual({ error: 'The input must be a JSON object.' });
  });
});
