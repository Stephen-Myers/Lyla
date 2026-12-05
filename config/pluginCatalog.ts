/**
 * Optional plugins LYLA knows about. They appear in Settings → Plugins with a
 * toggle and a setup guide even before they are installed. The plugin code
 * itself is a separate download.
 */

export interface SetupStep {
  title: string;
  body: string;
  /** Command or snippet to show in a code block. */
  code?: string;
}

export interface CatalogPlugin {
  id: string;
  name: string;
  description: string;
  downloadUrl: string;
  /** Short note shown under the toggle. */
  note: string;
  setupGuide: SetupStep[];
}

export const RELEASES_URL = 'https://github.com/Stephen-Myers/Lyla/releases';

export const PLUGIN_CATALOG: CatalogPlugin[] = [
  {
    id: 'emulator-ai',
    name: 'Emulator AI',
    description:
      'Let LYLA start, watch, and coach Emulator AI, a separate app whose local AI agents play Game Boy Advance games in mGBA.',
    downloadUrl: RELEASES_URL,
    note: 'Optional add-on. Needs the Emulator AI desktop app running on this PC.',
    setupGuide: [
      {
        title: '1. Install the LYLA plugin',
        body: 'Download emulator-ai-plugin-<version>.zip from the LYLA releases page (Download page, above). Then choose Install plugin… above and pick the zip. You do not need to unzip it.',
      },
      {
        title: '2. Install Ollama and a vision model',
        body: 'Emulator AI thinks with local models through Ollama. Install Ollama, then pull a vision-capable model. The Emulator AI example config uses this one; any vision model works if you set it in its config.toml.',
        code: 'ollama pull gemma4:12b',
      },
      {
        title: '3. Install mGBA',
        body: 'Use mGBA 0.10 or newer. It needs Lua scripting, which the standard desktop builds include.',
      },
      {
        title: '4. Install Emulator AI',
        body: 'Emulator AI is a Python 3.11+ app. In its folder, create a virtual environment and install it.',
        code: 'python -m venv .venv\n.\\.venv\\Scripts\\Activate.ps1\npython -m pip install -e .',
      },
      {
        title: '5. Load your game and the bridge script',
        body: 'Open a game you own in mGBA. Emulator AI does not include games, and LYLA does not provide or find them. Then open Tools → Scripting… and load the bridge script. This command prints its path:',
        code: 'python -m emulator_ai.cli bridge-path',
      },
      {
        title: '6. Turn on Emulator AI\'s integration',
        body: 'In Emulator AI\'s INTEGRATION tab, or in config.toml, enable the integration and set a long random token. Keep the host at 127.0.0.1 and the port at 8765.',
        code: '[integration]\nenabled = true\nhost = "127.0.0.1"\nport = 8765\ntoken = "choose-a-long-random-token"',
      },
      {
        title: '7. Start Emulator AI and connect',
        body: 'Start Emulator AI, then turn on Emulator AI here and paste the same token. The Emulator AI panel shows "connected" when it works. Try saying "Start playing" or "What are the agents doing?"',
        code: 'python -m emulator_ai.cli ui',
      },
    ],
  },
];

export function catalogEntry(id: string): CatalogPlugin | undefined {
  return PLUGIN_CATALOG.find((p) => p.id === id);
}
