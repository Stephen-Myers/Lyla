import { z } from 'zod';
import type { ToolDefinition, ToolResult } from '../../../plugin-sdk';
import { FIELD_LIMITS } from './endpoints';
import { truncate } from './analysis';
import { ClarificationNeeded, friendlyError } from './errors';
import type { EmulatorAiPlugin } from './plugin';

/**
 * LLM tools for Emulator AI. Each maps a request onto one validated plugin
 * operation; none lets the model write URLs, raw HTTP, or controller input.
 */
export function createEmulatorAiTools(plugin: EmulatorAiPlugin): ToolDefinition<any>[] {
  return [
    statusTool(plugin),
    profilesTool(plugin),
    startTool(plugin),
    controlTool(plugin),
    setModeTool(plugin),
    messageTool(plugin),
    describeTool(plugin),
    diagnoseTool(plugin),
    historyTool(plugin),
    supervisionTool(plugin),
    directorTool(plugin),
    suggestionTool(plugin),
  ];
}

async function run(fn: () => Promise<string | ToolResult>): Promise<ToolResult> {
  try {
    const out = await fn();
    return typeof out === 'string' ? { ok: true, output: out } : out;
  } catch (error) {
    if (error instanceof ClarificationNeeded) {
      // Asking the user is a successful outcome, not a failure.
      return { ok: true, output: error.message, data: { needsClarification: true } };
    }
    return { ok: false, output: '', error: friendlyError(error) };
  }
}

function statusTool(plugin: EmulatorAiPlugin): ToolDefinition<{ include_events?: boolean }> {
  return {
    name: 'emulator_ai_status',
    description:
      'Get the Emulator AI run status: whether it is playing, which game and mode, current step, objective, and what the agents did recently. Use for "what are the agents doing", "what progress have you made", "how is the game going".',
    permission: 'computer_control',
    activityLabel: 'Checking the game AI',
    inputSchema: z.object({
      include_events: z.boolean().optional().describe('Include recent agent activity (default true).'),
    }),
    execute: ({ include_events }) =>
      run(async () => {
        const status = await plugin.getStatus();
        const snap = plugin.getSnapshot();
        const runInfo = status.run;
        const lines: string[] = [];
        if (runInfo?.active) {
          lines.push(
            `Run ${runInfo.run_id ?? ''} is ${runInfo.state.replace(/_/g, ' ')} in ${runInfo.mode ?? '?'} mode, step ${runInfo.current_step ?? '?'}${runInfo.goal ? `, goal "${truncate(runInfo.goal, 160)}"` : ''}.`,
          );
        } else {
          const last = runInfo?.last_run;
          lines.push(
            last
              ? `No run is active. Last run: ${last.outcome ?? 'unknown'} after ${last.steps ?? '?'} steps${last.stop_reason ? ` (${last.stop_reason})` : ''}.`
              : 'No run is active.',
          );
        }
        if (status.emulator) {
          lines.push(
            `Emulator: ${status.emulator.connected ? 'connected' : 'not connected'}${status.emulator.game_title ? `, ${status.emulator.game_title}` : ''}.`,
          );
        }
        if (status.possible_stuck) lines.push(`Possible loop: ${snap.latestLoopWarning ?? 'flagged by Emulator AI'}.`);
        if (include_events !== false) {
          const events = plugin.getRecentEvents(8);
          if (events.length) {
            lines.push('Recent agent activity:');
            for (const e of events) lines.push(`- [${e.type}] ${truncate(e.message, 160)}`);
          }
        }
        lines.push(`Supervision: ${snap.supervision.mode}. Next run mode: ${snap.preferredMode}.`);
        return { ok: true, output: lines.join('\n'), data: snap };
      }),
  };
}

function profilesTool(plugin: EmulatorAiPlugin): ToolDefinition<Record<string, never>> {
  return {
    name: 'emulator_ai_list_profiles',
    description: 'List the saved Emulator AI game profiles (games it can play).',
    permission: 'computer_control',
    activityLabel: 'Listing game profiles',
    inputSchema: z.object({}),
    execute: () =>
      run(async () => {
        const profiles = await plugin.getProfiles(true);
        if (!profiles.length) return 'Emulator AI has no saved game profiles.';
        return profiles
          .map((p) => `- ${p.game_title || p.game_code} (${p.game_code}), ${p.mode} mode${p.goal ? `: ${truncate(p.goal, 100)}` : ''}`)
          .join('\n');
      }),
  };
}

function startTool(
  plugin: EmulatorAiPlugin,
): ToolDefinition<{ game?: string; mode?: 'agent' | 'team'; goal?: string; step_through?: boolean }> {
  return {
    name: 'emulator_ai_start_run',
    description:
      'Start Emulator AI playing a saved game profile. game is the game name or profile code as the user said it ("Pokémon", "fire red"). If several profiles match, this returns a question to ask the user. Use mode only when the user names agent or team mode.',
    permission: 'computer_control',
    activityLabel: 'Starting the game AI',
    inputSchema: z.object({
      game: z.string().optional().describe('Game name or profile code the user mentioned.'),
      mode: z.enum(['agent', 'team']).optional().describe('agent = single agent, team = multi-agent team.'),
      goal: z.string().optional().describe('Gameplay goal, if the user stated one.'),
      step_through: z.boolean().optional().describe('Wait for a step release before every turn.'),
    }),
    execute: ({ game, mode, goal, step_through }) =>
      run(() => plugin.startRun({ game, mode, goal, stepThrough: step_through })),
  };
}

function controlTool(
  plugin: EmulatorAiPlugin,
): ToolDefinition<{ action: 'pause' | 'resume' | 'stop' | 'step' | 'continue' }> {
  return {
    name: 'emulator_ai_run_control',
    description:
      'Control the active Emulator AI run: pause, resume, continue (resume or release the next step), step (release one step-through turn), or stop.',
    permission: 'computer_control',
    activityLabel: 'Controlling the game AI',
    inputSchema: z.object({
      action: z.enum(['pause', 'resume', 'continue', 'step', 'stop']),
    }),
    execute: ({ action }) => run(() => plugin.control(action)),
  };
}

function setModeTool(plugin: EmulatorAiPlugin): ToolDefinition<{ mode: 'agent' | 'team' }> {
  return {
    name: 'emulator_ai_set_mode',
    description: 'Choose single-agent (agent) or multi-agent (team) mode for the next Emulator AI run.',
    permission: 'computer_control',
    activityLabel: 'Choosing the game AI mode',
    inputSchema: z.object({ mode: z.enum(['agent', 'team']) }),
    execute: async ({ mode }) => ({ ok: true, output: plugin.setPreferredMode(mode) }),
  };
}

function messageTool(plugin: EmulatorAiPlugin): ToolDefinition<{ message: string }> {
  return {
    name: 'emulator_ai_send_message',
    description: `Pass a strategy, instruction, correction, or hint to the Emulator AI team in plain language (for example "Heal at the Pokémon Center before the next battle"). Never button sequences. Max ${FIELD_LIMITS.messageMaxChars} characters.`,
    permission: 'computer_control',
    activityLabel: 'Messaging the game AI team',
    inputSchema: z.object({
      message: z.string().describe('The hint, phrased as an instruction to the team.'),
    }),
    execute: ({ message }) => run(() => plugin.sendUserMessage(message)),
  };
}

function describeTool(plugin: EmulatorAiPlugin): ToolDefinition<{ question?: string }> {
  return {
    name: 'emulator_ai_describe_game',
    description:
      'Describe what is happening in the game right now, from the latest Emulator AI screenshot (when a vision model is allowed) and the agents\' latest observation.',
    permission: 'computer_control',
    activityLabel: 'Looking at the game',
    inputSchema: z.object({
      question: z.string().optional().describe('What the user wants to know about the game screen.'),
    }),
    execute: ({ question }, ctx) =>
      run(() =>
        plugin.describeGame(question, (provider) =>
          ctx.confirm(`Send the Emulator AI game screenshot to ${provider} to describe it?`, { required: true }),
        ),
      ),
  };
}

function diagnoseTool(plugin: EmulatorAiPlugin): ToolDefinition<Record<string, never>> {
  return {
    name: 'emulator_ai_diagnose',
    description:
      'Explain why the Emulator AI may be stuck or not progressing: loop warnings, repeated inputs, repeated instructions, errors, pause or step-through state.',
    permission: 'computer_control',
    activityLabel: 'Diagnosing the game AI',
    inputSchema: z.object({}),
    execute: () => run(() => plugin.diagnose()),
  };
}

function historyTool(plugin: EmulatorAiPlugin): ToolDefinition<{ limit?: number }> {
  return {
    name: 'emulator_ai_history',
    description: 'List recent Emulator AI runs (previous sessions) with outcome, steps, and duration.',
    permission: 'computer_control',
    activityLabel: 'Reading game AI history',
    inputSchema: z.object({ limit: z.number().optional().describe('How many runs, 1 to 100. Default 10.') }),
    execute: ({ limit }) =>
      run(async () => {
        const runs = await plugin.history(limit ?? 10);
        if (!runs.length) return 'No previous runs are recorded.';
        return runs
          .map(
            (r) =>
              `- ${r.started_at ?? '?'}: ${r.game_title || r.game_code || 'game'} (${r.mode ?? '?'}), ${r.outcome ?? '?'} after ${r.steps ?? '?'} steps${r.elapsed_seconds != null ? ` in ${Math.round(r.elapsed_seconds)}s` : ''}${r.goal ? `, goal "${truncate(r.goal, 80)}"` : ''}${r.stop_reason ? ` (${truncate(r.stop_reason, 80)})` : ''}`,
          )
          .join('\n');
      }),
  };
}

function supervisionTool(
  plugin: EmulatorAiPlugin,
): ToolDefinition<{ mode: 'passive' | 'advisory' | 'autonomous' }> {
  return {
    name: 'emulator_ai_set_supervision',
    description:
      'Set how Lyla supervises Emulator AI: passive (watch and report), advisory (suggest hints for approval), autonomous (send strategic hints within limits).',
    permission: 'computer_control',
    activityLabel: 'Changing supervision mode',
    inputSchema: z.object({ mode: z.enum(['passive', 'advisory', 'autonomous']) }),
    execute: async ({ mode }, ctx) => {
      if (mode === 'autonomous') {
        const ok = await ctx.confirm(
          'Let Lyla send strategic hints to the Emulator AI team on its own (within the configured limits)?',
          { required: true },
        );
        if (!ok) return { ok: false, output: '', error: 'Supervision stays as it was.' };
      }
      return { ok: true, output: plugin.setSupervisionMode(mode) };
    },
  };
}

function directorTool(plugin: EmulatorAiPlugin): ToolDefinition<{ enabled: boolean }> {
  return {
    name: 'emulator_ai_set_director',
    description:
      'Turn Director mode on or off. On: Lyla is the player. Runs go turn by turn and, at key moments (character creation, names, choices, battles, new places, getting stuck), Lyla decides in character what the Emulator AI team does next and comments on the game. Off: the team plays on its own.',
    permission: 'computer_control',
    activityLabel: 'Changing who makes the game decisions',
    inputSchema: z.object({ enabled: z.boolean() }),
    execute: async ({ enabled }, ctx) => {
      if (enabled) {
        const ok = await ctx.confirm(
          'Let Lyla make the in-game decisions and send them to the Emulator AI team on her own (within the hourly limit)?',
          { required: true },
        );
        if (!ok) return { ok: false, output: '', error: 'Director mode stays off.' };
      }
      return { ok: true, output: plugin.setDirector(enabled) };
    },
  };
}

function suggestionTool(
  plugin: EmulatorAiPlugin,
): ToolDefinition<{ decision: 'approve' | 'dismiss'; suggestion_id?: string }> {
  return {
    name: 'emulator_ai_review_suggestion',
    description:
      'Approve (send) or dismiss Lyla\'s pending advisory hint for the Emulator AI team. Omit suggestion_id for the latest one.',
    permission: 'computer_control',
    activityLabel: 'Reviewing a hint',
    inputSchema: z.object({
      decision: z.enum(['approve', 'dismiss']),
      suggestion_id: z.string().optional(),
    }),
    execute: ({ decision, suggestion_id }) =>
      run(async () => {
        const result =
          decision === 'approve'
            ? await plugin.supervisor.approve(suggestion_id)
            : plugin.supervisor.dismiss(suggestion_id);
        return result.ok ? result.message : { ok: false, output: '', error: result.message };
      }),
  };
}
