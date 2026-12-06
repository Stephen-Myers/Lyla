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
  { instruction: 'Advance the intro', buttons: ['A'], outcome: 'Dialog advanced.', observation: 'Professor Oak is welcoming you to the world of Pokemon.' },
  { instruction: 'Answer the question', buttons: ['A'], outcome: 'Waiting for an answer.', observation: 'Oak asks: Are you a boy or a girl? A choice menu is open.' },
  { instruction: 'Enter a name', buttons: ['A'], outcome: 'Name entry opened.', observation: 'The naming screen asks: Your name? Letters are shown in a grid.' },
  { instruction: "Name the rival", buttons: ['A'], outcome: 'Name entry opened.', observation: "Oak asks for your rival's name on the naming screen." },
  { instruction: 'Walk to the Poke Ball table', buttons: ['UP'], outcome: 'Moved one tile up.', observation: 'Three Poke Balls sit on the table. Oak says choose your starter.' },
  { instruction: 'Leave the lab', buttons: ['DOWN'], outcome: 'Moved toward the door.', observation: 'The lab exit is below.' },
  { instruction: 'Walk north', buttons: ['UP'], outcome: 'Entered Route 1.', observation: 'Tall grass on Route 1.' },
  { instruction: 'Fight', buttons: ['A'], outcome: 'Battle started.', observation: 'A wild Pidgey appeared! The battle menu is open.' },
];
let tick = 0;

setInterval(() => {
  if (!mock.run?.active || mock.run.state === 'paused' || mock.run.state === 'waiting_for_step') return;
  tick++;
  // Every 16 turns, four turns of "A, A, A" with no progress so supervision and the director have something to catch.
  const looping = tick % 16 >= 12;
  if (looping) {
    mock.simulateTurn({ instruction: 'Advance the dialog', buttons: ['A'], outcome: 'No change on screen.' });
    if (tick % 16 === 15) mock.loopWarning();
  } else {
    mock.simulateTurn(SCRIPT[(tick - 1) % SCRIPT.length]);
  }
  mock.updateScreenshot();
  if (mock.run && mock.run.current_step >= 60) mock.finishRun('completed', 'Step limit reached');
}, 3000);

void mock.listen(port).then(() => {
  console.log(`Mock Emulator AI listening on http://127.0.0.1:${port} (token: ${token})`);
});
