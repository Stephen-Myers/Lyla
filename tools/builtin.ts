import { z } from 'zod';
import si from 'systeminformation';
import type { ToolDefinition, ToolRegistry } from './types';
import { appNameProblem, parseWebUrl, windowsLauncher, type Launcher } from './launch';
import { readWebPage, searchWeb, type Fetcher, refusesLyla } from './web';
import type { MemoryStore } from '../core/memory';
import type { SystemTelemetry } from '../shared/types';

export async function collectTelemetry(): Promise<SystemTelemetry> {
  const [currentLoad, mem, battery] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.battery().catch(() => null),
  ]);

  return {
    cpu: Math.round(currentLoad.currentLoad),
    memory: Math.round((mem.active / mem.total) * 100),
    memoryUsedGb: Number((mem.active / 1024 ** 3).toFixed(1)),
    memoryTotalGb: Number((mem.total / 1024 ** 3).toFixed(1)),
    battery: battery?.hasBattery ? Math.round(battery.percent) : undefined,
    charging: battery?.hasBattery ? battery.isCharging : undefined,
    networkOnline: true,
    timestamp: Date.now(),
  };
}

export function registerBuiltinTools(
  registry: ToolRegistry,
  memory: MemoryStore,
  launcher: Launcher = windowsLauncher,
  fetcher: Fetcher = fetch,
): void {
  registry.register(systemStatusTool());
  registry.register(openApplicationTool(launcher));
  registry.register(webSearchTool(fetcher));
  registry.register(readWebPageTool(fetcher));
  registry.register(memoryRememberTool(memory));
  registry.register(memoryRecallTool(memory));
  registry.register(memoryForgetTool(memory));
  registry.register(getTimeTool());
}

function systemStatusTool(): ToolDefinition {
  return {
    name: 'get_system_status',
    description: 'Read CPU, memory, and battery telemetry for the local machine.',
    permission: 'computer_control',
    inputSchema: z.object({}),
    async execute() {
      const telemetry = await collectTelemetry();
      const parts = [
        `CPU ${telemetry.cpu}%`,
        `memory ${telemetry.memory}% (${telemetry.memoryUsedGb}/${telemetry.memoryTotalGb} GB)`,
      ];
      if (telemetry.battery != null) {
        parts.push(
          `battery ${telemetry.battery}%${telemetry.charging ? ' (charging)' : ''}`,
        );
      }
      return {
        ok: true,
        output: `System status: ${parts.join(', ')}.`,
        data: telemetry,
      };
    },
  };
}

function openApplicationTool(launcher: Launcher): ToolDefinition<{ application: string }> {
  return {
    name: 'open_application',
    description: 'Open a desktop application by name, or an http(s) web address, on Windows.',
    permission: 'computer_control',
    inputSchema: z.object({
      application: z.string().describe('Application name or executable, e.g. Chrome, Spotify, or an https:// URL'),
    }),
    async execute({ application }) {
      const app = application.trim();
      if (!app) {
        return { ok: false, output: '', error: 'No application specified.' };
      }

      try {
        const known = KNOWN_APPS.get(app.toLowerCase());
        const url = known ? null : parseWebUrl(app);
        if (known) {
          await launcher.openApp(known);
        } else if (url) {
          await launcher.openUrl(url.href);
        } else if (/^[a-z][a-z0-9+.-]*:/i.test(app)) {
          return { ok: false, output: '', error: `I only open http and https addresses, not "${app}".` };
        } else {
          const problem = appNameProblem(app);
          if (problem) return { ok: false, output: '', error: problem };
          await launcher.openApp(app);
        }
        return { ok: true, output: `Opened ${app}.` };
      } catch (error) {
        return {
          ok: false,
          output: '',
          error: `Could not open ${app}: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };
}

const NO_GUESSING = "Tell the user plainly; don't guess or answer from the screen.";

// Fetched in the background: the user's browser, tabs, game or show are never touched or brought forward.
function webSearchTool(fetcher: Fetcher): ToolDefinition<{ query: string }> {
  return {
    name: 'web_search',
    description:
      "Search the web and get back the top results (title, address, snippet). Runs in the background without opening the user's browser, so it is safe while they game or watch something. Use read_web_page on a result for details. Never use screen capture to read search results.",
    permission: 'web',
    inputSchema: z.object({
      query: z.string().describe('Search query'),
    }),
    async execute({ query }) {
      const q = query.trim();
      if (!q) return { ok: false, output: '', error: 'Empty search query.' };
      try {
        const results = (await searchWeb(q, fetcher)).slice(0, 6);
        if (!results.length) {
          return { ok: false, output: '', error: `The search for "${q}" came back with no readable results. ${NO_GUESSING}` };
        }
        const lines = results.map(
          (r, i) =>
            `${i + 1}. ${r.title}\n   ${r.url}${refusesLyla(r.url) ? ' (this site refuses LYLA; read another)' : ''}${r.snippet ? `\n   ${r.snippet}` : ''}`,
        );
        return {
          ok: true,
          output: `Search results for "${q}" (snippets only; say where a fact came from):\n${lines.join('\n')}`,
          data: { query: q, results },
        };
      } catch (error) {
        return {
          ok: false,
          output: '',
          error: `Couldn't get search results for "${q}": ${error instanceof Error ? error.message : String(error)}. ${NO_GUESSING} Offer to open the search in their browser (open_application) only if they want it.`,
        };
      }
    },
  };
}

function readWebPageTool(fetcher: Fetcher): ToolDefinition<{ url: string }> {
  return {
    name: 'read_web_page',
    description:
      "Read the text of a web page by its http(s) address, usually a web_search result, in the background without opening the user's browser.",
    permission: 'web',
    inputSchema: z.object({
      url: z.string().describe('The page address, e.g. from a web_search result'),
    }),
    async execute({ url }) {
      try {
        const page = await readWebPage(url, fetcher);
        if (!page.text) return { ok: false, output: '', error: `${page.url} had no readable text. ${NO_GUESSING}` };
        return {
          ok: true,
          output: `${page.title || page.url}\n${page.url}\n\n${page.text}${page.truncated ? '\n[…page cut off here]' : ''}`,
          data: { title: page.title, url: page.url, truncated: page.truncated },
        };
      } catch (error) {
        return {
          ok: false,
          output: '',
          error: `Couldn't read ${url}: ${error instanceof Error ? error.message : String(error)}. ${NO_GUESSING}`,
        };
      }
    },
  };
}

function memoryRememberTool(memory: MemoryStore): ToolDefinition<{ content: string; tags?: string[] }> {
  return {
    name: 'memory_remember',
    description: 'Store a useful long-term memory about the user, preference, or project decision.',
    permission: 'file_modify',
    inputSchema: z.object({
      content: z.string().describe('The fact, written so it makes sense on its own'),
      tags: z.array(z.string()).optional(),
    }),
    async execute({ content }, ctx) {
      const confirmed = await ctx.confirm(`Remember: "${content}"?`);
      if (!confirmed) {
        return { ok: false, output: '', error: 'User declined to store that memory.' };
      }
      const entry = memory.remember(content, { importance: 70 });
      return { ok: true, output: `Remembered: ${entry.content}`, data: entry };
    },
  };
}

function memoryRecallTool(memory: MemoryStore): ToolDefinition<{ query: string }> {
  return {
    name: 'memory_recall',
    description:
      'Search long-term memory, including faded memories and past conversations. Use when the user asks "do you remember…" or refers to something from before.',
    permission: 'file_read',
    inputSchema: z.object({
      query: z.string(),
    }),
    async execute({ query }) {
      const hits = await memory.recall(query, { includeArchived: true, budgetTokens: 1200, limit: 10 });
      const episodes = memory.searchEpisodes(query, 3);
      if (!hits.length && !episodes.length) {
        return { ok: true, output: 'No matching memories found.' };
      }
      const lines = [
        ...hits.map((h) => `- ${h.content}`),
        ...episodes.map((e) => `- Conversation on ${new Date(e.endedAt).toDateString()}: ${e.summary}`),
      ];
      return {
        ok: true,
        output: lines.join('\n'),
        data: { facts: hits, episodes },
      };
    },
  };
}

function memoryForgetTool(memory: MemoryStore): ToolDefinition<{ query: string }> {
  return {
    name: 'memory_forget',
    description:
      'Forget stored memories. Matches memories that contain every key word in the query as a whole word, so pass one or two distinctive words such as "coffee" or "sister Ana".',
    permission: 'file_modify',
    inputSchema: z.object({
      query: z.string().describe('Key words from the memories to forget'),
    }),
    async execute({ query }, ctx) {
      const matches = memory.findForForget(query);
      if (!matches.length) {
        return { ok: true, output: `No memories match "${query}". Nothing was forgotten.` };
      }
      const confirmed = await ctx.confirm(forgetPrompt(matches), { required: true });
      if (!confirmed) {
        return { ok: false, output: '', error: 'User declined forget request.' };
      }
      const removed = memory.forgetIds(matches.map((m) => m.id));
      // Also take it out of saved conversations, so it is not learned again.
      memory.scrub(query);
      return {
        ok: true,
        output: `Forgot ${removed.length} memor${removed.length === 1 ? 'y' : 'ies'}.`,
        data: removed,
      };
    },
  };
}

/** The confirmation names exactly what will be deleted. */
export function forgetPrompt(matches: Array<{ content: string }>, shown = 5): string {
  const count = matches.length;
  const lines = matches.slice(0, shown).map((m) => `• ${m.content}`);
  if (count > shown) lines.push(`…and ${count - shown} more`);
  return [`Forget ${count} memor${count === 1 ? 'y' : 'ies'}?`, ...lines].join('\n');
}

function getTimeTool(): ToolDefinition {
  return {
    name: 'get_current_time',
    description: 'Get the current local date and time.',
    permission: 'computer_control',
    inputSchema: z.object({}),
    async execute() {
      const now = new Date();
      const output = now.toLocaleString(undefined, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      return { ok: true, output: `It is ${output}.`, data: { iso: now.toISOString() } };
    },
  };
}

/** Friendly names for common apps, mapped to names `start` can find. */
const KNOWN_APPS = new Map<string, string>([
  ['chrome', 'chrome'],
  ['google chrome', 'chrome'],
  ['edge', 'msedge'],
  ['microsoft edge', 'msedge'],
  ['firefox', 'firefox'],
  ['spotify', 'spotify'],
  ['notepad', 'notepad'],
  ['explorer', 'explorer'],
  ['file explorer', 'explorer'],
  ['code', 'code'],
  ['vs code', 'code'],
  ['visual studio code', 'code'],
  ['calculator', 'calc'],
  ['calc', 'calc'],
  ['terminal', 'wt'],
  ['windows terminal', 'wt'],
]);
