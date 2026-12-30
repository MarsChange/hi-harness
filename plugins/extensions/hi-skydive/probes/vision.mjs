// Run with the compiled Canvas probe. Only its own PID and window are eligible.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Driver, previewUri } from '../dist/driver.js';
import { stdio } from '../dist/stdio.js';
import { Observations } from '../dist/watch.js';

const canvas = stdio(
  process.argv[2],
  [],
  () => {},
  () => {},
);
const target = await canvas.request('start');
const alerts = [];
let subscriptions = 0,
  stored;
const ctx = {
  signal: new AbortController().signal,
  request: {},
  storage: { get: async () => stored, put: async (data) => (stored = { ...data, revision: 1 }) },
  conversations: {
    notify: async (message) => {
      alerts.push(message);
      return { status: 'submitted', requestId: 'fixture' };
    },
  },
};
const setup = { state: { driver: 'available' }, begin() {} };
const tasks = new Observations(setup, ctx, (path, dirty, lost) => {
  const driver = new Driver(
    stdio(
      path,
      ['mcp', '--direct'],
      (e) => {
        if (e.method === 'notifications/resources/updated' && e.params.uri === previewUri) dirty();
      },
      lost,
    ),
  );
  const windows = driver.windows.bind(driver);
  driver.windows = async () =>
    (await windows()).filter((w) => w.pid === target.pid && w.window === target.window);
  const subscribe = driver.subscribe.bind(driver);
  driver.subscribe = () => {
    subscriptions++;
    return subscribe();
  };
  return { driver, local: { ...canvas, close() {} } };
});
const run = (input, inspect = false) =>
  tasks.invoke(
    {
      runId: 'probe',
      origin: { runId: 'probe', conversationId: 'fixture', trigger: { kind: 'human' } },
      input,
    },
    false,
    'probe',
    inspect,
  );
try {
  await delay(850);
  const result = await run(
    { includeControls: true, question: 'What is the current status?' },
    true,
  );
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.doesNotMatch(result.controls.text, /Build ready|构建状态/);
  assert.ok(result.lines.some((l) => l.text === 'Build ready'));
  assert.ok(result.lines.some((l) => l.text === '构建状态'));
  const region = { x: 0, y: 0, width: 1, height: 0.55 };
  const crop = await run({ region }, true);
  assert.ok(crop.lines.some((l) => l.text === 'Build ready'));
  assert.ok(!crop.lines.some((l) => l.text.includes('构建')));
  const rule = { action: 'start', durationSeconds: 60 };
  const first = await run({ ...rule, text: 'Build failed', region });
  assert.equal(first.status, 'watching', JSON.stringify(first));
  const second = await run({ ...rule, change: true });
  assert.equal(second.status, 'watching', JSON.stringify(second));
  assert.equal(subscriptions, 1);
  assert.equal(alerts.length, 0);
  await canvas.request('change');
  for (let n = 0; n < 40 && alerts.length !== 2; n++) await delay(500);
  const { watches } = await run({ action: 'list' });
  assert.equal(alerts.length, 2, JSON.stringify(watches));
  assert.equal(new Set(alerts.map((a) => a.messageKey)).size, 2);
  assert.ok(watches.every((w) => w.phase === 'matched'));
  console.log({
    width: result.width,
    height: result.height,
    cropHeight: crop.cropHeight,
    subscriptions,
    alerts: alerts.length,
  });
} finally {
  await tasks.close();
  canvas.close();
}
