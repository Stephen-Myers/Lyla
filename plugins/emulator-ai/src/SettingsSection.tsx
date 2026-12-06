import type { PluginSettingsProps } from '../../../plugin-sdk';
import { RUN_NOTES_MAX, mergeSettings } from './settings';
import type { EmulatorAiDirectorConfig, EmulatorAiSettings, EmulatorAiSupervisionConfig } from './types';

/** Emulator AI fields, shown under the plugin's toggle in LYLA's Settings. */
export function EmulatorAiSettingsSection({ settings, onChange }: PluginSettingsProps) {
  const emu = mergeSettings(settings);
  const setEmu = (patch: Partial<EmulatorAiSettings>) => onChange({ ...emu, ...patch });
  const setSup = (patch: Partial<EmulatorAiSupervisionConfig>) =>
    setEmu({ supervision: { ...emu.supervision, ...patch } });
  const setDir = (patch: Partial<EmulatorAiDirectorConfig>) => setEmu({ director: { ...emu.director, ...patch } });
  const seconds = (ms: number) => Math.round(ms / 1000);

  return (
    <>
      <div className="field">
        <label>API address (this machine only)</label>
        <input
          value={emu.baseUrl}
          onChange={(e) => setEmu({ baseUrl: e.target.value.trim() })}
          placeholder="http://127.0.0.1:8765"
        />
      </div>

      <div className="field">
        <label>Token</label>
        <input
          type="password"
          value={emu.token}
          onChange={(e) => setEmu({ token: e.target.value.trim() })}
          placeholder="[integration] token from Emulator AI"
        />
      </div>

      <div className="field">
        <label>Request timeout (s)</label>
        <input
          type="number"
          min={1}
          max={60}
          value={seconds(emu.requestTimeoutMs)}
          onChange={(e) => setEmu({ requestTimeoutMs: Math.max(1, Number(e.target.value) || 8) * 1000 })}
        />
      </div>

      <div className="field">
        <label>Status polling (s)</label>
        <input
          type="number"
          min={1}
          max={60}
          value={seconds(emu.pollIntervalMs)}
          onChange={(e) => setEmu({ pollIntervalMs: Math.max(1, Number(e.target.value) || 3) * 1000 })}
        />
      </div>

      <div className="field">
        <label>Default run mode</label>
        <select
          value={emu.defaultMode}
          onChange={(e) => setEmu({ defaultMode: e.target.value as EmulatorAiSettings['defaultMode'] })}
        >
          <option value="team">Team (Observer, Strategist, Coordinator, Executor)</option>
          <option value="agent">Agent (single agent)</option>
        </select>
      </div>

      <div className="field">
        <label>Spoken gameplay updates</label>
        <select
          value={emu.spokenUpdates}
          onChange={(e) => setEmu({ spokenUpdates: e.target.value as EmulatorAiSettings['spokenUpdates'] })}
        >
          <option value="off">Off</option>
          <option value="important">Important only (run start/end, stuck, hints)</option>
          <option value="all">All (also turn summaries, at most every 30s)</option>
        </select>
      </div>

      <div className="field">
        <label>
          <input
            type="checkbox"
            checked={emu.director.enabled}
            onChange={(e) => setDir({ enabled: e.target.checked })}
          />{' '}
          Director mode: LYLA is the player
        </label>
        <p className="emu-help">
          Runs go turn by turn. At key moments (character creation, names, choices, battles, new places, getting
          stuck) LYLA decides in character what the team does next. Her personality, including your Personality
          notes, shapes those choices. The Emulator AI team still reads the screen and presses the buttons.
        </p>
      </div>

      {emu.director.enabled && (
        <>
          <div className="field">
            <label>Check in at least every (s)</label>
            <input
              type="number"
              min={30}
              max={3600}
              value={emu.director.checkInSeconds}
              onChange={(e) => setDir({ checkInSeconds: Math.max(30, Number(e.target.value) || 180) })}
            />
          </div>

          <div className="field">
            <label>Max decisions per hour</label>
            <input
              type="number"
              min={1}
              max={240}
              value={emu.director.maxDecisionsPerHour}
              onChange={(e) => setDir({ maxDecisionsPerHour: Math.max(1, Number(e.target.value) || 30) })}
            />
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={emu.director.commentary}
                onChange={(e) => setDir({ commentary: e.target.checked })}
              />{' '}
              Comment on the game in character (spoken unless spoken updates are off)
            </label>
          </div>
        </>
      )}

      <div className="field">
        <label>Run notes (added to every run)</label>
        <textarea
          rows={4}
          maxLength={RUN_NOTES_MAX}
          value={emu.runNotes}
          placeholder="Notes the Emulator AI team gets at the start of every run, alongside the game profile's own notes."
          onChange={(e) => setEmu({ runNotes: e.target.value })}
        />
      </div>

      <div className="field">
        <label>Supervision</label>
        <select
          value={emu.supervision.mode}
          onChange={(e) => setSup({ mode: e.target.value as EmulatorAiSupervisionConfig['mode'] })}
        >
          <option value="passive">Passive · watch and report</option>
          <option value="advisory">Advisory · suggest hints for approval</option>
          <option value="autonomous">Autonomous · send strategic hints within limits</option>
        </select>
      </div>

      <div className="field">
        <label>Review every (s)</label>
        <input
          type="number"
          min={5}
          max={600}
          value={seconds(emu.supervision.intervalMs)}
          onChange={(e) => setSup({ intervalMs: Math.max(5, Number(e.target.value) || 20) * 1000 })}
        />
      </div>

      <div className="field">
        <label>Hint cooldown (s)</label>
        <input
          type="number"
          min={10}
          max={3600}
          value={seconds(emu.supervision.interventionCooldownMs)}
          onChange={(e) => setSup({ interventionCooldownMs: Math.max(10, Number(e.target.value) || 120) * 1000 })}
        />
      </div>

      <div className="field">
        <label>Max hints per hour</label>
        <input
          type="number"
          min={0}
          max={60}
          value={emu.supervision.maxInterventionsPerHour}
          onChange={(e) => setSup({ maxInterventionsPerHour: Math.max(0, Number(e.target.value) || 0) })}
        />
      </div>

      <div className="field">
        <label>Max model requests per hour</label>
        <input
          type="number"
          min={0}
          max={600}
          value={emu.supervision.maxModelRequestsPerHour}
          onChange={(e) => setSup({ maxModelRequestsPerHour: Math.max(0, Number(e.target.value) || 0) })}
        />
      </div>

      <div className="field">
        <label>
          <input
            type="checkbox"
            checked={emu.supervision.useVision}
            onChange={(e) => setSup({ useVision: e.target.checked })}
          />{' '}
          Read game screenshots with the vision model
        </label>
      </div>

      <div className="field">
        <label>
          <input
            type="checkbox"
            checked={emu.supervision.allowCloudModels}
            onChange={(e) => setSup({ allowCloudModels: e.target.checked })}
          />{' '}
          Allow cloud models (OpenAI, Anthropic) to see screenshots and gameplay history
        </label>
      </div>
    </>
  );
}
