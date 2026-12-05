import type { PluginSettingsProps } from '../../../plugin-sdk';
import { mergeSettings } from './settings';
import type { EmulatorAiSettings, EmulatorAiSupervisionConfig } from './types';

/** Emulator AI fields, shown under the plugin's toggle in LYLA's Settings. */
export function EmulatorAiSettingsSection({ settings, onChange }: PluginSettingsProps) {
  const emu = mergeSettings(settings);
  const setEmu = (patch: Partial<EmulatorAiSettings>) => onChange({ ...emu, ...patch });
  const setSup = (patch: Partial<EmulatorAiSupervisionConfig>) =>
    setEmu({ supervision: { ...emu.supervision, ...patch } });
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
