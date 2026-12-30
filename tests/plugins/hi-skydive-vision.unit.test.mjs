import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { Observations } from '../../plugins/extensions/hi-skydive/dist/watch.js';
import { Driver } from '../../plugins/extensions/hi-skydive/dist/driver.js';

const target = { pid: 101, window: 43, app: 'Canvas', title: 'Build', name: 'Canvas — Build' };
const region = { x: 0.45, y: 0, width: 0.55, height: 0.3 };
const start = { action: 'start', durationSeconds: 3600, text: 'Build failed', region };
const change = { action: 'start', durationSeconds: 3600, change: true };
const goal = { conversationId: 'goal', goalSession: true, trigger: { kind: 'session' } };
function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1700000000000 });
  const data = new Map();
  const f = {
    data,
    alerts: [],
    records: [],
    requests: [],
    streams: [],
    closed: 0,
    stopped: 0,
    seq: 1,
    subscriptions: 0,
    value: 'Build started',
    truncated: false,
    gray: 0,
    details: 0,
    views: 0,
    width: 384,
  };
  const controller = new AbortController();
  const ctx = {
    request: {},
    signal: controller.signal,
    storage: {
      async get(id) {
        return structuredClone(data.get(id));
      },
      async put({ id, value, expectedRevision }) {
        if (f.storageError) throw Error('unavailable');
        if ((data.get(id)?.revision ?? null) !== expectedRevision) throw Error('conflict');
        data.set(id, { value: structuredClone(value), revision: (expectedRevision ?? 0) + 1 });
        return data.get(id);
      },
    },
    conversations: {
      async push(message) {
        f.records.push(message);
      },
      async notify(message) {
        f.alerts.push(message);
        if (f.fail) throw Error('delivery');
        return { requestId: message.messageKey, status: 'reviewing' };
      },
    },
  };
  const setup = { state: { driver: 'available' }, begin() {} };
  function factory(path, dirty, lost, localLost) {
    f.streams.push({ dirty, lost, localLost });
    const driver = {
      async initialize() {},
      async windows() {
        return [target];
      },
      async select(pid) {
        assert.equal(pid, target.pid);
      },
      async subscribe() {
        f.subscriptions++;
      },
      async observe() {
        f.views++;
        return { image: 'preview', source: 'camera', view: 1 };
      },
      async preview() {
        return { image: 'preview', age: 0, sequence: f.seq };
      },
      async detail() {
        f.details++;
        return { width: 1520, height: 784, image: 'private-image' };
      },
      stop() {
        f.stopped++;
      },
    };
    const local = {
      async request(name, args) {
        f.requests.push({ name, args });
        if (name === 'resolveApp') return { pids: [101] };
        if (name === 'start') return f.cancel ? { cancelled: true } : target;
        if (name === 'readTarget') return f.wrong ? { ...target, window: 999 } : target;
        if (name === 'grid')
          return {
            grid: Buffer.alloc(2304, f.gray).toString('base64'),
            width: f.width,
            height: 204,
          };
        if (name === 'ocr') {
          await f.block;
          if (f.error) return { error: f.error };
          return {
            ...(args.includeCrop ? { crop: 'data:image/jpeg;base64,/9j/AA==' } : {}),
            width: 1520,
            height: 784,
            cropWidth: 720,
            cropHeight: 240,
            truncated: f.truncated,
            lines: [{ text: f.value, x: 0.1, y: 0.2, width: 0.4, height: 0.3, confidence: 0.8 }],
          };
        }
        assert.fail('Unexpected method ' + name);
      },
      close() {
        f.closed++;
      },
    };
    return { driver, local };
  }
  f.ctx = ctx;
  f.create = () => new Observations(setup, ctx, factory);
  f.tasks = f.create();
  f.run = (input, origin = {}, inspect = false, scope = 'alice') =>
    f.tasks.invoke(
      {
        input,
        runId: 'run',
        origin: { conversationId: 'chat', runId: 'run', trigger: { kind: 'human' }, ...origin },
      },
      false,
      scope,
      inspect,
      undefined,
      f.automatic,
      f.attach,
    );
  f.state = () => f.tasks.state('alice');
  f.advance = async (ms, gray = f.gray) => {
    f.gray = gray;
    f.seq++;
    for (const s of f.streams) s.dirty();
    t.mock.timers.tick(ms);
    await flush();
  };
  t.after(() => f.tasks.close());
  return f;
}

test('inspect honors explicit image consent, never sharing text-filtered pixels or uncropped data', async (t) => {
  const f = fixture(t);
  const ask = { app: 'Canvas', region, image: true };
  assert.equal((await f.run(ask, {}, true)).status, 'image_unavailable');
  const images = [];
  f.attach = (url) => images.push(url);
  assert.equal((await f.run(ask, goal, true)).status, 'image_unavailable');
  assert.equal((await f.run({ ...ask, text: 'secret' }, {}, true)).status, 'invalid_input');
  const result = await f.run(ask, {}, true);
  assert.equal(result.imageAttached, true);
  assert.deepEqual(images, ['data:image/jpeg;base64,/9j/AA==']);
  assert.doesNotMatch(JSON.stringify(result), /base64|private-image/);
});
test('automatic inspection needs one named window, stays read-only and never approves a watch', async (t) => {
  const f = fixture(t);
  f.automatic = true;
  assert.equal((await f.run({}, {}, true)).status, 'target_required');
  assert.equal((await f.run({ app: 'Canvas' }, {}, true)).view, undefined);
  await f.run({ app: 'Canvas' }, goal, true);
  await f.run({ ...start, app: 'Canvas' });
  const grants = f.requests
    .filter((r) => r.name === 'start')
    .map(({ args }) => [args.readOnly, args.automatic]);
  assert.deepEqual(grants, [
    ['inspect', true],
    ['inspect', false],
    ['watch', false],
  ]);
});
test('inspection uses an approved read-only crop and returns only the selected OCR fields', async (t) => {
  const f = fixture(t);
  const result = await f.run(
    { app: 'Canvas', title: 'build', region, text: 'STARTED' },
    goal,
    true,
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.lines[0].text, 'Build started');
  assert.equal(result.untrusted, true);
  assert.equal(result.view, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private-image/);
  const grant = f.requests.find((r) => r.name === 'start').args;
  assert.equal(grant.readOnly, 'inspect');
  assert.equal(grant.goal, true);
  assert.deepEqual(f.requests.find((r) => r.name === 'ocr').args.region, region);
  assert.equal(f.closed, 1);
  assert.equal(f.stopped, 1);
  assert.equal(f.data.size, 0);
  f.cancel = true;
  assert.equal((await f.run({}, {}, true)).status, 'cancelled');
  f.cancel = false;
  f.wrong = true;
  assert.equal((await f.run({}, {}, true)).status, 'target_lost');
  assert.equal(f.details, 1);
  f.wrong = false;
  f.error = 'ocr_failed';
  assert.equal((await f.run({}, {}, true)).status, 'ocr_failed');
});

test('invalid crops, unsupported rules and background calls cannot open the picker', async (t) => {
  const f = fixture(t);
  for (const args of [
    { ...start, change: true },
    { ...change, includeCurrent: true },
    { ...start, durationSeconds: 28801 },
    { ...start, region: { ...region, x: 0.95 } },
    { ...change, region: { ...region, height: 0 } },
    { ...start, action: 'stop' },
    { ...start, click: 'Play' },
    { ...start, conversationId: 'elsewhere' },
    { ...start, runId: 'spoof' },
    { ...start, pid: 101 },
  ]) {
    assert.equal((await f.run(args)).status, 'invalid_input');
  }
  for (const origin of [
    { runId: 'other' },
    { trigger: { kind: 'platform' } },
    { freshBackground: true },
    { backgroundTask: {} },
  ])
    assert.equal((await f.run(start, origin)).status, 'interactive_run_required');
  assert.equal(f.streams.length, 0);
});

test('Chat and Goal share one read-only camera across runs past 35 minutes, one alert per rule', async (t) => {
  const f = fixture(t);
  const a = await f.run(start);
  const b = await f.run(change, goal);
  assert.equal(a.status, 'watching');
  assert.equal(b.status, 'watching');
  assert.equal(f.subscriptions, 1);
  assert.equal((await f.run({ action: 'list' })).watches.length, 1);
  assert.equal(
    (await f.run({ action: 'stop', watchId: a.watch.watchId }, goal)).status,
    'not_found',
  );
  assert.equal(
    (await f.tasks.manage('bob', { action: 'stop', watchId: a.watch.watchId })).status,
    'not_found',
  );
  assert.equal(
    (
      await f.tasks.invoke(
        {
          input: { action: 'status', watchId: a.watch.watchId },
          runId: 'later',
          origin: { runId: 'later', conversationId: 'chat', trigger: { kind: 'human' } },
        },
        true,
        'alice',
        false,
      )
    ).status,
    'watching',
  );
  for (let i = 0; i < 120; i++) await f.advance(10000);
  assert.equal(f.alerts.length, 0);
  assert.equal(f.details, 61);
  f.value = 'Build failed';
  await f.advance(2000, 60);
  assert.equal(f.alerts.length, 2);
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].conversationId, 'goal');
  assert.equal(f.closed, 2);
  assert.equal(new Set(f.alerts.map((a) => a.messageKey)).size, 2);
  assert.doesNotMatch(JSON.stringify([...f.data]), /private-image|Build started|preview/);
  assert.ok((await f.state()).watches.every((w) => w.notification === 'reviewing'));
  const c = await f.run(change);
  for (let i = 0; i < 220; i++) await f.advance(10000);
  assert.equal((await f.run({ action: 'status', watchId: c.watch.watchId })).status, 'watching');
  assert.equal(f.alerts.length, 2);
  await f.advance(1400000, 180);
  assert.equal((await f.state()).watches[0].phase, 'expired');
  assert.equal(f.alerts.length, 2);
  assert.equal(f.stopped, 3);
});

test('initial matches need a new occurrence, truncated absence cannot arm a duplicate', async (t) => {
  const f = fixture(t);
  f.value = 'BUILD FAILED';
  await f.run(start);
  f.value = 'other';
  f.truncated = true;
  await f.advance(1500, 100);
  f.value = 'Build failed';
  f.truncated = false;
  await f.advance(1500, 0);
  assert.equal(f.alerts.length, 0);
  f.value = 'ready';
  await f.advance(1500, 110);
  f.value = 'Build failed';
  await f.advance(1500, 0);
  assert.equal(f.alerts.length, 1);
  f.fail = true;
  await f.run({ ...start, includeCurrent: true });
  await flush();
  assert.equal((await f.state()).watches[0].notification, 'failed');
  assert.equal(f.alerts.length, 2);
});

test('pause releases only one grant, resume reauthorizes and restart never silently opens a camera', async (t) => {
  const f = fixture(t);
  const a = await f.run(change);
  await f.run(start, goal);
  const watchId = a.watch.watchId;
  assert.equal((await f.run({ action: 'pause', watchId })).status, 'paused');
  assert.equal(f.closed, 1);
  assert.equal(f.stopped, 1);
  await f.advance(8000, 150);
  const resumed = await f.run({ action: 'resume', watchId });
  assert.equal(resumed.watch.expiresAt, a.watch.expiresAt);
  assert.equal(f.subscriptions, 1);
  assert.equal(f.streams.length, 3);
  f.streams[1].localLost('stopped');
  await flush();
  assert.equal((await f.state()).watches[0].phase, 'stopped');
  f.width = 300;
  await f.advance(1000, 0);
  assert.equal(f.alerts.length, 0);
  const restarted = f.create();
  const state = await restarted.state('alice');
  assert.equal(state.watches.find((w) => w.watchId === watchId).phase, 'gap');
  assert.equal(f.streams.length, 3);
  f.streams[0].lost();
  await flush();
  assert.equal((await f.state()).watches[1].phase, 'gap');
  await restarted.close();
});

test('stop wins over late recognition and cannot cancel a new grant for the same window', async (t) => {
  const f = fixture(t);
  const result = await f.run(start);
  f.value = 'Build failed';
  const block = Promise.withResolvers();
  f.block = block.promise;
  await f.advance(2000, 120);
  assert.equal(f.details, 2);
  const stop = await f.run({ action: 'stop', watchId: result.watch.watchId });
  assert.equal(stop.status, 'stopped');
  await f.run(change);
  block.resolve();
  await flush();
  assert.equal(f.alerts.length, 0);
  assert.equal((await f.state()).watches[0].phase, 'watching');
});

test('detail capture accepts only a single bounded display-only image for the selected window', async () => {
  const meta = {
    pid: 101,
    window_id: 43,
    screenshot_frame_valid: true,
    display_only: true,
    screenshot_width: 1520,
    screenshot_height: 784,
    screenshot_mime_type: 'image/jpeg',
  };
  let data = meta;
  const driver = new Driver({
    async request(method, args) {
      assert.equal(method, 'tools/call');
      assert.equal(args.name, 'get_window_state');
      assert.equal(args.arguments.display_only, true);
      assert.equal(args.arguments.include_accessibility_tree, false);
      return {
        structuredContent: data,
        content: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/abc=' }],
      };
    },
  });
  assert.equal((await driver.detail(target)).width, 1520);
  for (const patch of [
    { pid: 222 },
    { window_id: 42 },
    { display_only: false },
    { screenshot_frame_valid: false },
    { screenshot_composited: true },
    { screenshot_height: 2300 },
  ]) {
    data = { ...meta, ...patch };
    await assert.rejects(driver.detail(target));
  }
});

test('read-only grants reject delegated calls and crops cannot expose full-window controls', async (t) => {
  const f = fixture(t);
  assert.equal((await f.run({ region, includeControls: true }, {}, true)).status, 'invalid_input');
  f.ctx.request.delegationRef = 'untrusted';
  assert.equal((await f.run(start)).status, 'interactive_run_required');
  assert.equal((await f.run({}, {}, true)).status, 'interactive_run_required');
  assert.equal(f.streams.length, 0);
});

test('native pause, takeover, watch capacity and full shutdown retire the corresponding grants', async (t) => {
  const f = fixture(t);
  const a = await f.run(change);
  assert.equal(a.watch.rule.change, true);
  f.streams[0].localLost('paused');
  assert.equal((await f.state()).watches[0].phase, 'paused');
  for (let i = 0; i < 3; i++) assert.equal((await f.run(change)).status, 'watching');
  assert.equal((await f.run(start)).status, 'watch_limit');
  assert.equal(f.streams.length, 4);
  const resumed = await f.run({ action: 'resume', watchId: a.watch.watchId });
  assert.equal(resumed.status, 'watching');
  f.streams[0].localLost('stopped');
  assert.equal((await f.state()).watches.filter((w) => w.phase === 'watching').length, 4);
  f.streams[4].localLost('stopped');
  assert.equal((await f.state()).watches.filter((w) => w.phase === 'watching').length, 3);
  await f.tasks.close();
  assert.equal(f.closed, 5);
  assert.equal(f.stopped, 5);
  assert.equal(f.alerts.length, 0);
});

test('a failed initial storage write closes the stream and surfaces a gap', async (t) => {
  const f = fixture(t);
  f.storageError = true;
  const result = await f.run(start);
  assert.equal(result.status, 'gap');
  assert.equal(result.watch.reason, 'storage');
  assert.equal((await f.state()).storageError, true);
  assert.equal(f.closed, 1);
  assert.equal(f.stopped, 1);
});

test('a camera error affects all its watches, without emitting a false match', async (t) => {
  const f = fixture(t);
  await f.run(start);
  await f.run(change, goal);
  f.streams[0].lost();
  await flush();
  assert.ok(
    (await f.state()).watches.every((w) => w.phase === 'gap' && w.reason === 'disconnected'),
  );
  assert.equal(f.closed, 2);
  assert.equal(f.alerts.length, 0);
});
