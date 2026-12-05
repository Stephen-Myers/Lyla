/**
 * Run a mock Emulator AI on http://127.0.0.1:8765 so the Lyla plugin and UI
 * can be exercised without the real app.
 *
 *   npm run mock:emulator-ai
 *   (token: EMULATOR_AI_TOKEN, default "test-token"; port: EMULATOR_AI_PORT)
 *
 * While a run is active it produces a team turn every few seconds, and every
 * so often falls into an "A A A A" loop so supervision has something to catch.
 */
import { MockEmulatorAi } from './server';

const port = Number(process.env.EMULATOR_AI_PORT || 8765);
const token = process.env.EMULATOR_AI_TOKEN || 'test-token';
const mock = new MockEmulatorAi({ token });

const SCRIPT = [
  { instruction: 'Talk to Professor Oak', buttons: ['A'], outcome: 'Dialog advanced.' },
  { instruction: 'Walk to the Poke Ball table', buttons: ['UP'], outcome: 'Moved one tile up.' },
  { instruction: 'Pick the fire starter', buttons: ['A'], outcome: 'Starter chosen.' },
  { instruction: 'Leave the lab', buttons: ['DOWN'], outcome: 'Moved toward the door.' },
];
let tick = 0;

setInterval(() => {
  if (!mock.run?.active || mock.run.state === 'paused' || mock.run.state === 'waiting_for_step') return;
  tick++;
  const looping = Math.floor(tick / 6) % 2 === 1;
  if (looping) {
    mock.simulateTurn({ instruction: 'Advance the dialog', buttons: ['A'], outcome: 'No change on screen.' });
    if (tick % 6 === 5) mock.loopWarning();
  } else {
    mock.simulateTurn(SCRIPT[tick % SCRIPT.length]);
  }
  mock.updateScreenshot();
  if (mock.run && mock.run.current_step >= 60) mock.finishRun('completed', 'Step limit reached');
}, 3000);

void mock.listen(port).then(() => {
  console.log(`Mock Emulator AI listening on http://127.0.0.1:${port} (token: ${token})`);
});
