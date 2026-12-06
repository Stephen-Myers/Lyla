/**
 * Character creation sheets: for games whose start-of-game choices are hard
 * to find, each menu's options in the order the game shows them, so the team
 * knows how many presses it takes to reach a choice and LYLA picks only from
 * options that exist.
 *
 * No game's data ships with the plugin. Users add sheets for their own games
 * as JSON in the plugin's settings (stored in their LYLA config):
 *
 *   [{
 *     "title": "Sample Quest",
 *     "match": ["sample quest"],
 *     "menus": [
 *       { "prompt": "Choose a hair color", "options": ["Brown", "Blonde", "Pink"] },
 *       { "prompt": "Choose a character", "options": ["Male", "Female"], "match": ["male or female"] }
 *     ]
 *   }]
 *
 * "match" on a sheet: words found in the game's profile title, the
 * emulator's game title, or the profile code. "match" on a menu (optional):
 * extra words that show the menu is on screen; the prompt itself always
 * counts, and so does the prompt without "Choose a" when that leaves two or
 * more words ("hair color"). "color" and "colour" are treated alike.
 */

export interface GameMenu {
  /** The prompt as the game shows it. */
  prompt: string;
  /** Options in on-screen order; the page opens showing the first. */
  options: string[];
  /** Lowercase phrases that show this menu is on screen. */
  match: string[];
}

export interface GameSheet {
  id: string;
  title: string;
  /** Lowercase phrases matched against the game's titles and codes. */
  match: string[];
  menus: GameMenu[];
}

export const GAME_SHEETS_MAX = 20000;

/** Lowercase, single spaces, and "colour" spelled "color". */
function norm(text: string): string {
  return text.toLowerCase().replace(/colour/g, 'color').replace(/\s+/g, ' ').trim();
}

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim());

const parseCache = new Map<string, { sheets: GameSheet[]; error: string | null }>();

/** Read sheets from the settings JSON. Bad entries are skipped and reported. */
export function parseGameSheets(json: string): { sheets: GameSheet[]; error: string | null } {
  const text = json.trim();
  if (!text) return { sheets: [], error: null };
  const cached = parseCache.get(text);
  if (cached) return cached;
  let result: { sheets: GameSheet[]; error: string | null };
  try {
    const raw = JSON.parse(text) as unknown;
    const list = Array.isArray(raw) ? raw : [raw];
    const sheets: GameSheet[] = [];
    const problems: string[] = [];
    list.forEach((entry, i) => {
      const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const title = strings(e.title)[0];
      const menus = (Array.isArray(e.menus) ? e.menus : [])
        .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>) : {}))
        .map((m) => {
          const prompt = strings(m.prompt)[0];
          const options = strings(m.options);
          if (!prompt || !options.length) return null;
          const short = norm(prompt).replace(/^choose (?:a|an|your|the) /, '');
          const match = [norm(prompt), ...(short.split(' ').length >= 2 ? [short] : []), ...strings(m.match).map(norm)];
          return { prompt, options, match: [...new Set(match)] };
        })
        .filter((m): m is GameMenu => m !== null);
      if (!title || !menus.length) {
        problems.push(`sheet ${i + 1} needs a "title" and at least one menu with a "prompt" and "options"`);
        return;
      }
      const match = strings(e.match).map(norm);
      sheets.push({ id: norm(title).replace(/[^a-z0-9]+/g, '-'), title, match: match.length ? match : [norm(title)], menus });
    });
    result = { sheets, error: problems.length ? `Skipped: ${problems.join('; ')}.` : null };
  } catch (error) {
    result = { sheets: [], error: `Not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  parseCache.set(text, result);
  return result;
}

/** The sheet for the first title or code that matches one of the sheets. */
export function findGameSheet(sheets: GameSheet[], ...names: Array<string | null | undefined>): GameSheet | null {
  for (const name of names) {
    if (!name) continue;
    const n = norm(name);
    const sheet = sheets.find((s) => s.match.some((m) => n.includes(m)));
    if (sheet) return sheet;
  }
  return null;
}

/** The sheet's menu that a turn's text describes, if any. */
export function findMenu(sheet: GameSheet, text: string): GameMenu | null {
  // The menu mentioned last wins: "moved from 'Choose a skin tone' to
  // 'Choose a hair colour'" means the hair menu is on screen now.
  const t = norm(text);
  let best: GameMenu | null = null;
  let bestAt = -1;
  for (const menu of sheet.menus) {
    for (const phrase of menu.match) {
      const at = t.lastIndexOf(phrase);
      if (at > bestAt) {
        bestAt = at;
        best = menu;
      }
    }
  }
  return best;
}

/** The menu's option with this name (any case and spacing), if it has one. */
export function findOption(menu: GameMenu, name: string): string | null {
  const want = name.toLowerCase().replace(/\s+/g, ' ').trim();
  return menu.options.find((o) => o.toLowerCase() === want) ?? null;
}

/**
 * The option a free-text direction names for this menu. Longer names win,
 * so "Light Blue" isn't read as "Blue".
 */
export function optionInText(menu: GameMenu, text: string): string | null {
  const byLength = [...menu.options].sort((a, b) => b.length - a.length);
  // Options come from the user's sheet, so escape anything regex-special.
  const pattern = (option: string) =>
    new RegExp(`(?:^|[^a-z0-9])${option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?:$|[^a-z0-9])`, 'i');
  return byLength.find((option) => pattern(option).test(text)) ?? null;
}

/**
 * RIGHT presses to reach an option. Each page opens showing its first option
 * (seen in a real run: one RIGHT press from the first option gave the second), and
 * each press moves one option, so option N takes N - 1 presses.
 */
export function pressesFor(menu: GameMenu, option: string): number {
  return Math.max(0, menu.options.indexOf(option));
}

const presses = (n: number): string =>
  n === 0 ? 'no RIGHT presses: it is already showing, just press A' : `${n} RIGHT press${n === 1 ? '' : 'es'}`;

/** "Choose a hair color": Pink (option 10 of 12, 9 RIGHT presses on this screen). */
export function describePick(menu: GameMenu, option: string): string {
  const n = pressesFor(menu, option);
  return `"${menu.prompt}": ${option} (option ${n + 1} of ${menu.options.length}, ${n === 0 ? presses(0) : `${presses(n)} on this screen`})`;
}

/** How the team should work these menus so a pick isn't confirmed early. */
export const MENU_RULE =
  'Each of these pages opens showing its first option, and each RIGHT press moves to the next option in order: option 10 takes 9 RIGHT presses. Press RIGHT once per turn and never press RIGHT and A in the same turn. Count your RIGHT presses on this page using your previous turns, check that the picked option is showing, and press A only then.';

/** For the team: every menu with numbered options and how far each one is. */
export function sheetForTeam(sheet: GameSheet): string {
  const menus = sheet.menus.map((menu, i) => {
    const options = menu.options
      .map((option, n) => `${n + 1}. ${option} (${presses(n)})`)
      .join('\n');
    return `${i + 1}) "${menu.prompt}" — ${menu.options.length} options, in on-screen order:\n${options}`;
  });
  return [
    `${sheet.title} character creation. The game asks these in this order. You don't need to scroll through to discover the options: they are listed here in on-screen order. ${MENU_RULE}`,
    ...menus,
  ].join('\n\n');
}

