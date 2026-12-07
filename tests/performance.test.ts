import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_CONFIG } from '../config/defaults';
import { anthropicSystemBlocks } from '../ai/llm/anthropic';
import { createLlmProvider } from '../ai/llm/provider';
import { LylaAssistant } from '../core/assistant';
import { Janitor, measureRule, sweepRule, type RetentionRule } from '../core/janitor';
import { Logger } from '../core/logging';
import { MemoryStore } from '../core/memory';
import { ToolRegistry } from '../tools/types';
import { parseForegroundWindow, WindowsWindowInspector } from '../vision/window/windows';
import type { ChatMessage } from '../shared/types';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-perf-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const HOUR = 60 * 60 * 1000;

function file(dir: string, name: string, ageMs: number, bytes = 10): string {
  const full = path.join(dir, name);
  fs.writeFileSync(full, 'x'.repeat(bytes));
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(full, when, when);
  return full;
}

describe('snapshots to the window', () => {
  function makeAssistant() {
    const assistant = new LylaAssistant(structuredClone(DEFAULT_CONFIG), {
      memoryPath: path.join(tempDir(), 'mem.json'),
    });
    const internals = assistant as unknown as {
      messages: ChatMessage[];
      emitSnapshot: () => void;
    };
    return { assistant, internals };
  }

  it('sends at most one snapshot per interval, and the last change is never lost', () => {
    vi.useFakeTimers();
    const { assistant, internals } = makeAssistant();
    const seen: number[] = [];
    assistant.on('snapshot', (snapshot: { messages: ChatMessage[] }) => seen.push(snapshot.messages.length));

    for (let i = 0; i < 50; i++) {
      internals.messages.push({ id: `m${i}`, role: 'user', content: 'hi', timestamp: i, status: 'complete' });
      internals.emitSnapshot();
    }
    // The first goes out at once; the rest wait for one trailing snapshot.
    expect(seen).toEqual([1]);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([1, 50]);
  });

  it('keeps only the newest messages, but never drops one still streaming', () => {
    const { assistant, internals } = makeAssistant();
    internals.messages = Array.from({ length: 320 }, (_, i) => ({
      id: `m${i}`,
      role: 'user' as const,
      content: '',
      timestamp: i,
      status: i === 5 ? ('streaming' as const) : ('complete' as const),
    }));
    (assistant as unknown as { trimMessages: () => void }).trimMessages();
    // Trimming stops at the streaming message rather than cutting past it.
    expect(internals.messages[0].id).toBe('m5');

    internals.messages[0].status = 'complete';
    (assistant as unknown as { trimMessages: () => void }).trimMessages();
    expect(internals.messages).toHaveLength(300);
    expect(internals.messages[0].id).toBe('m20');
  });
});

describe('janitor', () => {
  it('removes files past the age limit and beyond the newest N', () => {
    const dir = tempDir();
    file(dir, 'a.png', 1 * HOUR);
    file(dir, 'b.png', 2 * HOUR);
    file(dir, 'c.png', 3 * HOUR);
    file(dir, 'old.png', 48 * HOUR);
    file(dir, 'notes.txt', 48 * HOUR);
    const rule: RetentionRule = { id: 'x', label: 'X', dir, match: /\.png$/, maxFiles: 2, maxAgeMs: 24 * HOUR, clearable: true };

    expect(sweepRule(rule)).toMatchObject({ removed: 2, freedBytes: 20 });
    expect(fs.readdirSync(dir).sort()).toEqual(['a.png', 'b.png', 'notes.txt']);
  });

  it('never removes a file the rule keeps, even when clearing', () => {
    const dir = tempDir();
    const current = file(dir, 'lyla-2026-12-01.log', 30 * 24 * HOUR);
    file(dir, 'lyla-2026-11-01.log', 30 * 24 * HOUR);
    const rule: RetentionRule = {
      id: 'logs',
      label: 'Logs',
      dir,
      match: /^lyla-.*\.log$/,
      maxAgeMs: 14 * 24 * HOUR,
      keep: () => [current],
      clearable: true,
    };
    sweepRule(rule);
    expect(fs.readdirSync(dir)).toEqual(['lyla-2026-12-01.log']);

    const janitor = new Janitor(() => [rule]);
    expect(janitor.clear('logs')[0]).toMatchObject({ files: 1 });
  });

  it('measures but never deletes a rule without limits, and refuses to clear one that is not clearable', () => {
    const dir = tempDir();
    file(dir, 'lyla-memory.json', 365 * 24 * HOUR, 123);
    const rule: RetentionRule = { id: 'memory', label: 'Memory', dir, match: /\.json$/, clearable: false };
    const janitor = new Janitor(() => [rule]);

    expect(janitor.sweep().removed).toBe(0);
    expect(janitor.clear('memory')).toEqual([{ id: 'memory', label: 'Memory', files: 1, bytes: 123, clearable: false }]);
    expect(fs.existsSync(path.join(dir, 'lyla-memory.json'))).toBe(true);
  });

  it('treats a missing folder as empty', () => {
    const rule: RetentionRule = { id: 'x', label: 'X', dir: path.join(tempDir(), 'nope'), match: /./, maxFiles: 0, clearable: true };
    expect(sweepRule(rule).removed).toBe(0);
    expect(measureRule(rule)).toMatchObject({ files: 0, bytes: 0 });
  });
});

describe('log files', () => {
  it('continue in a numbered file once today\'s file is full', async () => {
    const root = tempDir();
    const day = new Date().toISOString().slice(0, 10);
    fs.mkdirSync(path.join(root, 'logs'));
    fs.writeFileSync(path.join(root, 'logs', `lyla-${day}.log`), '');
    fs.truncateSync(path.join(root, 'logs', `lyla-${day}.log`), 10 * 1024 * 1024);

    const log = new Logger();
    log.initFileSink(root);
    expect(path.basename(log.currentLogPath()!)).toBe(`lyla-${day}-2.log`);

    // Release the file before the folder is removed (Windows locks open files).
    const stream = (log as unknown as { stream: fs.WriteStream }).stream;
    await new Promise((resolve) => stream.end(resolve));
  });
});

describe('memory file', () => {
  it('is replaced whole on save, with no temporary file left behind', () => {
    const memoryPath = path.join(tempDir(), 'memory', 'lyla-memory.json');
    const store = new MemoryStore(memoryPath);
    store.remember('likes tea');
    expect(JSON.parse(fs.readFileSync(memoryPath, 'utf8')).entries).toHaveLength(1);
    expect(fs.readdirSync(path.dirname(memoryPath))).toEqual(['lyla-memory.json']);
  });

  it('keeps an unreadable file as a backup instead of overwriting it', () => {
    const memoryPath = path.join(tempDir(), 'lyla-memory.json');
    fs.writeFileSync(memoryPath, '{ not json');
    const store = new MemoryStore(memoryPath);
    store.remember('fresh start');
    const backups = fs.readdirSync(path.dirname(memoryPath)).filter((f) => f.includes('.corrupt-'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(memoryPath), backups[0]), 'utf8')).toBe('{ not json');
  });
});

describe('prompt caching', () => {
  it('marks the stable system prompt, not the per-turn part, as cacheable', () => {
    const blocks = anthropicSystemBlocks([
      { role: 'system', content: 'You are LYLA.' },
      { role: 'system', content: 'Relevant memories: tea' },
      { role: 'user', content: 'hi' },
    ]);
    expect(blocks).toEqual([
      { type: 'text', text: 'You are LYLA.', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Relevant memories: tea' },
    ]);
  });

  it('sends system blocks and automatic caching to Anthropic', async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response('data: {"type":"message_stop"}\n\n', { status: 200 });
    });
    const provider = createLlmProvider({ ...DEFAULT_CONFIG.llm, provider: 'anthropic', model: '', apiKey: 'k' });
    for await (const _ of provider.completeStream({
      messages: [
        { role: 'system', content: 'stable' },
        { role: 'system', content: 'volatile' },
        { role: 'user', content: 'hi' },
      ],
    })) {
      // drain
    }
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
    expect((body.system as Array<{ text: string }>).map((b) => b.text)).toEqual(['stable', 'volatile']);
  });
});

describe('tool schemas', () => {
  it('are built once and rebuilt when tools change', () => {
    const registry = new ToolRegistry();
    const tool = (name: string) => ({
      name,
      description: name,
      permission: 'file_read' as const,
      inputSchema: z.object({ q: z.string() }),
      execute: async () => ({ ok: true, output: '' }),
    });
    registry.register(tool('a'));
    const first = registry.toLlmTools();
    expect(registry.toLlmTools()).toBe(first);
    registry.register(tool('b'));
    expect(registry.toLlmTools().map((t) => t.name)).toEqual(['a', 'b']);
    registry.unregister('a');
    expect(registry.toLlmTools().map((t) => t.name)).toEqual(['b']);
  });
});

describe('active window lookup', () => {
  it('parses the helper\'s answer', () => {
    expect(parseForegroundWindow(null)).toBeNull();
    expect(parseForegroundWindow('{}')).toBeNull();
    expect(parseForegroundWindow('not json')).toBeNull();
    expect(
      parseForegroundWindow('{"title":" Doc - Word ","processName":"WINWORD","processId":42,"bounds":{"x":1,"y":2,"width":3,"height":4}}'),
    ).toEqual({
      title: 'Doc - Word',
      processName: 'WINWORD',
      processId: 42,
      exePath: null,
      bounds: { x: 1, y: 2, width: 3, height: 4 },
    });
  });

  it.skipIf(process.platform !== 'win32')(
    'reuses one PowerShell process for every lookup',
    async () => {
      const inspector = new WindowsWindowInspector();
      try {
        await inspector.getForegroundWindow();
        const child = (inspector as unknown as { child: unknown }).child;
        expect(child).not.toBeNull();
        const started = Date.now();
        await Promise.all([inspector.getForegroundWindow(), inspector.getForegroundWindow()]);
        expect((inspector as unknown as { child: unknown }).child).toBe(child);
        expect(Date.now() - started).toBeLessThan(2000);
      } finally {
        inspector.dispose();
      }
    },
    20_000,
  );
});
