import assert from 'node:assert/strict';
import { Computer } from '../../plugins/extensions/hi-skydive/dist/computer.js';
import test from 'node:test';
import { Broker } from '../../plugins/extensions/hi-skydive/dist/broker.js';
import {
  Driver,
  previewUri,
  parseApps,
  receipt,
} from '../../plugins/extensions/hi-skydive/dist/driver.js';
import { Session } from '../../plugins/extensions/hi-skydive/dist/session.js';
import { stdio } from '../../plugins/extensions/hi-skydive/dist/stdio.js';

import {
  authorizePermission,
  DriverSetup,
  permissionState,
} from '../../plugins/extensions/hi-skydive/dist/setup.js';
import { device, executable } from '../../plugins/extensions/hi-skydive/dist/device.js';

const windowId = 41;
const selected = { pid: 77, window: windowId };
const apps = {
  content: [
    {
      type: 'text',
      text: 'Apps with visible windows, frontmost first: [{"app":"Viewer","pid":77,"windows":[{"window_id":40,"title":"A"},{"window_id":41,"title":"A"}]}]. Selected: none. Select one with {"select":PID}.',
    },
  ],
};
const jpeg = { type: 'image', data: '/9j/AA==', mimeType: 'image/jpeg' };
function result(view, extra = {}, text = '[0] AXButton "Play"') {
  return {
    isError: false,
    content: [{ type: 'text', text }, jpeg],
    _meta: {
      'ai.cua/live': {
        view,
        window: windowId,
        source: 'sampled',
        requested: 0,
        attempted: 0,
        completed: 0,
        unattempted: 0,
        missing_receipt: false,
        ...extra,
      },
    },
  };
}
const executed = {
  requested: 1,
  attempted: 1,
  completed: 1,
  timeline: { steps: [{ action: 'click', ok: true }] },
};
function memory() {
  let entry = null;
  return {
    async get() {
      return entry;
    },
    async put({ value, expectedRevision }) {
      assert.equal(expectedRevision, entry?.revision ?? null);
      entry = { value: structuredClone(value), revision: (expectedRevision ?? 0) + 1 };
      return entry;
    },
  };
}

function fixture(t, testPlayer = false) {
  const state = {
    turn: 1,
    paused: true,
    progress: 4,
    playing: false,
    consumed: 0,
    approved: false,
  };
  const trace = [],
    inputs = [],
    store = memory(),
    broker = new Broker(store);
  const f = {
    state,
    trace,
    inputs,
    broker,
    store,
    seq: 1,
    window: windowId,
    view: 0,
    closed: false,
    age: 0,
  };
  const peer = {
    notify(method) {
      trace.push(method);
    },
    close() {
      f.closed = true;
    },
    async request(method, args = {}) {
      const name = args.name ?? method;
      trace.push(name);
      if (name === 'initialize') return { serverInfo: { name: 'cua-driver', version: '0.86.0' } };
      if (name === 'tools/list') return { tools: [{ name: 'apps' }, { name: 'computer' }] };
      if (name === 'resources/list') return { resources: [{ uri: previewUri }] };
      if (name === 'resources/subscribe') {
        assert.equal(args.uri, previewUri);
        return {};
      }
      if (name === 'resources/read') {
        assert.equal(args.uri, previewUri);
        if (f.fail) throw Error('no_preview');
        return {
          contents: [
            {
              uri: previewUri,
              mimeType: 'image/png',
              blob: 'iVBORw0KGgo=',
              _meta: { window: f.window, sequence: f.seq, display_only: true, age_ms: f.age },
            },
          ],
        };
      }
      if (name === 'apps') {
        if (args.arguments.select) assert.deepEqual(args.arguments, { select: 77 });
        return apps;
      }
      assert.equal(name, 'computer');
      const cmd = args.arguments;
      if (cmd.stop) return {};
      if (cmd.actions) {
        assert.equal(cmd.view, f.view);
        assert.deepEqual(cmd.actions, [{ click: 'Play' }]);
        assert.equal(broker.latest.result, 'dispatched');
        inputs.push(cmd);
        if (f.input) return f.input();
        Object.assign(state, { progress: 4.5, playing: true, paused: false, consumed: 1 });
        return result(++f.view, executed);
      }
      assert.equal(cmd.window, 41);
      if (!cmd.image_only) await f.beforeAction?.();
      return result(++f.view, f.meta, f.tree);
    },
  };
  const local = {
    close() {
      f.stopped = true;
    },
    async request(method) {
      if (method === 'start') return selected;
      if (method === 'state') return state;
      if (method === 'confirm') {
        state.approved = true;
        return { approved: true };
      }
      if (method === 'release') {
        state.approved = false;
        return {};
      }
      throw Error('unexpected');
    },
  };
  const session = new Session('fixture', broker, testPlayer, (_, changed, lost) => {
    f.changed = changed;
    f.lost = lost;
    return { local, driver: new Driver(peer) };
  });
  t.after(() => session.close());
  return Object.assign(f, { session, status: () => session.status({ key: session.key }) });
}

test('Live discovery preserves window IDs even with identical or hostile labels', () => {
  assert.deepEqual(
    parseApps(apps).map((w) => w.window),
    [40, 41],
  );
  assert.throws(() => parseApps({ content: [{ text: 'no window list', type: 'text' }] }));
  const spoof = structuredClone(apps);
  spoof.content[0].text = spoof.content[0].text.replace('"A"', '"a]. Selected: other"');
  assert.equal(parseApps(spoof).length, 2);
});

test('one shared subscription survives 30 simulated minutes with no inputs and bounded renewal', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const f = fixture(t);
  await f.session.start(false);
  assert.equal(f.status().phase, 'watching');
  assert.equal(f.session.status({ key: 'wrong' }).image, '');
  assert.equal(f.session.status({ key: 'wrong' }).name, '');
  assert.equal(
    f.session.status({ key: f.session.key, generation: f.status().generation }).image,
    '',
  );
  for (let sec = 1; sec <= 1800; sec++) {
    t.mock.timers.tick(1000);
    const generation = f.status().generation;
    f.seq++;
    for (let i = 0; i < 5; i++) f.changed();
    await f.session.tick();
    if ([360, 900, 1800].includes(sec)) assert.ok(f.status().generation > generation);
  }
  assert.equal(f.view, 8);
  assert.equal(f.trace.filter((s) => s === 'resources/subscribe').length, 1);
  assert.equal(f.trace.filter((s) => s === 'resources/read').length, 1801);
  await f.session.play('forged');
  assert.equal(f.inputs.length, 0);
  f.session.close('paused');
  assert.equal(f.status().phase, 'paused');
  assert.equal(f.status().image, '');
  assert.equal(f.trace.at(-1), 'computer');
});

test('a static window gets fresh independent observations without faking new preview frames', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const f = fixture(t);
  await f.session.start(true);
  const last = f.status().lastSeen;
  f.age = 9000;
  t.mock.timers.tick(9000);
  await f.session.tick();
  assert.equal(f.status().lastSeen, last);
  t.mock.timers.tick(1500);
  await f.session.tick();
  assert.equal(f.view, 2);
  assert.ok(f.status().lastSeen > last);
});
for (const failure of ['window', 'rollback', 'disconnect', 'missing', 'expired']) {
  test('invalidate grant on ' + failure, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
    const f = fixture(t, true);
    f.seq = 8;
    await f.session.start(true);
    const proposal = f.status().proposal;
    if (failure === 'window') f.window++;
    if (failure === 'rollback') f.seq--;
    if (failure === 'disconnect') f.lost();
    if (failure === 'missing') {
      t.mock.timers.tick(6000);
      f.fail = true;
    }
    if (failure === 'expired') t.mock.timers.tick(36 * 60000);
    f.changed();
    await f.session.tick();
    await f.session.play(proposal);
    assert.equal(f.status().phase, 'gap');
    assert.equal(f.status().image, '');
    assert.equal(f.inputs.length, 0);
    assert.ok(f.stopped);
  });
}

test('only a fresh, confirmed, single Play can verify advancing player time', async (t) => {
  const f = fixture(t, true);
  await f.session.start(true);
  const token = f.status().proposal;
  assert.ok(token);
  await f.session.play('forged');
  assert.equal(f.inputs.length, 0);
  await Promise.all([f.session.play(token), f.session.play(token)]);
  await f.session.play(token);
  assert.equal(f.inputs.length, 1);
  assert.equal(f.broker.latest.result, 'verified');
  assert.equal(f.broker.latest.after, 4.5);
  assert.doesNotMatch(JSON.stringify(await f.store.get()), /Viewer|image|Play|pid|window/);
});
for (const [name, change] of Object.entries({
  'manual recovery': (f) => {
    f.state.playing = true;
    f.state.paused = false;
  },
  revocation: (f) => {
    f.state.approved = false;
  },
  'stale pause': (f) => {
    f.state.turn++;
  },
  modal: (f) => {
    f.tree = 'Dialog [0] Play';
  },
  ambiguous: (f) => {
    f.tree = '[0] Play [1] Play';
  },
  'wrong window': (f) => {
    f.meta = { window: 42 };
  },
  takeover: (f) => f.session.close(),
  'late response': async (f) => {
    f.session.close();
    await Promise.resolve();
  },
})) {
  test('refuse Play after ' + name, async (t) => {
    const f = fixture(t, true);
    f.beforeAction = () => change(f);
    await f.session.start(true);
    await f.session.play(f.status().proposal);
    assert.equal(f.inputs.length, 0);
    assert.equal(f.broker.latest.result, 'denied');
  });
}

test('stopping an in-flight call bypasses normal work and a missing receipt is never replayed', async (t) => {
  const f = fixture(t, true);
  await f.session.start(true);
  const entered = Promise.withResolvers(),
    reply = Promise.withResolvers();
  f.input = () => {
    entered.resolve();
    return reply.promise;
  };
  const token = f.status().proposal;
  const task = f.session.play(token);
  await entered.promise;
  f.session.close();
  assert.ok(f.stopped);
  assert.equal(f.trace.at(-1), 'computer');
  reply.reject(Error('disconnected'));
  await task;
  await f.session.play(token);
  assert.equal(f.inputs.length, 1);
  assert.equal(f.broker.latest.result, 'unknown_outcome');
});
test('partial receipts and interrupted journal entries are not success', async () => {
  assert.equal(receipt(result(1, { ...executed, missing_receipt: true })), 'unknown_outcome');
  assert.equal(receipt(result(1, { requested: 1, unattempted: 1 })), 'denied');
  assert.equal(receipt(result(1, { ...executed, timeline: { steps: [] } })), 'unknown_outcome');
  const store = memory();
  await store.put({ expectedRevision: null, value: [{ result: 'dispatched' }] });
  const broker = new Broker(store);
  await broker.load();
  assert.equal(broker.latest.result, 'unknown_outcome');
});
test('a driver receipt without progress cannot verify playback', async (t) => {
  const f = fixture(t, true);
  f.input = () => result(2, executed);
  await f.session.start(true);
  await f.session.play(f.status().proposal);
  assert.equal(f.broker.latest.result, 'inconclusive');
  assert.equal(f.inputs.length, 1);
});
test('private stdio receives split frames and out-of-order responses, and fails pending calls on close', async (t) => {
  const events = [];
  const peer = stdio(
    process.execPath,
    [
      '-e',
      `
 const lines=require("node:readline").createInterface({input:process.stdin});
 lines.on("line",line=>{
 const {id,params}=JSON.parse(line);
 if(id!==2)return;
 for(const progressToken of [id+1,params._meta.progressToken]){
   process.stdout.write(JSON.stringify({method:'notifications/progress',params:{progress:1,progressToken}})+'\\n');
 }
 process.stdout.write('{"method":"event"}\\n{"id":2,"res');
 setTimeout(()=>process.stdout.write('ult":{"ok":true}}\\n'),10);
 });
 `,
    ],
    (message) => events.push(message),
    () => assert.fail(),
  );
  t.after(() => peer.close());
  const pending = peer.request('pending');
  const progress = [];
  assert.deepEqual(await peer.request('stop', {}, 5000, (p) => progress.push(p)), { ok: true });
  assert.deepEqual(progress, [{ progress: 1, progressToken: 2 }]);
  assert.deepEqual(events, [{ method: 'event' }]);
  peer.close();
  await assert.rejects(pending, /disconnected/);
});

test('the driver rejects preview, copied, superseded, cross-window and replayed actor views', async () => {
  let calls = 0,
    view = 0;
  const driver = new Driver({
    async request(_, params) {
      if (params.arguments.actions) {
        calls++;
        return result(++view, executed);
      }
      return result(++view);
    },
  });
  const target = { ...selected, name: 'A' };
  const observe = () => driver.observe(target, true);
  const readonly = await driver.observe(target);
  assert.equal(await driver.play(target, readonly), 'denied');
  const old = await observe();
  await observe();
  assert.equal(await driver.play(target, old), 'denied');
  assert.equal(await driver.play(target, { ...(await observe()) }), 'denied');
  assert.equal(await driver.play({ ...target, window: 42 }, await observe()), 'denied');
  const actor = await observe();
  assert.deepEqual(await Promise.all([driver.play(target, actor), driver.play(target, actor)]), [
    'executed',
    'denied',
  ]);
  assert.equal(calls, 1);
});

test('Hi-Skydive only reports readiness for confirmed driver permissions', () => {
  assert.equal(permissionState({ status: 'unknown' }).driver, 'unknown');
  const grants = { accessibility: true, screen_recording: true };
  assert.equal(permissionState({ ...grants, accessibility: 'true' }).driver, 'unknown');
  assert.equal(permissionState({ ...grants, accessibility: false }).driver, 'permissions');
  assert.equal(
    permissionState({ ...grants, screen_recording_capturable: false }).driver,
    'permissions',
  );
  assert.equal(permissionState(grants).driver, 'available');
});

for (const [key, pane] of [
  ['accessibility', 'Privacy_Accessibility'],
  ['screen', 'Privacy_ScreenCapture'],
]) {
  test('guide the user to the matching macOS privacy pane for ' + key, async () => {
    const state = permissionState({ accessibility: key === 'screen', screen_recording: false });
    const calls = [];
    const result = await authorizePermission(
      true,
      async () => state,
      async (file, args) => {
        calls.push([file, ...args]);
        return file === device ? 'approved' : '';
      },
    );
    assert.deepEqual(calls, [
      [device, '--confirm-permission', key, 'zh'],
      [executable, 'permissions', 'request', key],
      ['/usr/bin/open', 'x-apple.systempreferences:com.apple.preference.security?' + pane],
    ]);
    assert.deepEqual(result, { ...state, guidance: 'settings' });
  });
}

test('cancelled or already satisfied requests cannot prompt for another permission', async () => {
  const initial = permissionState({ accessibility: false, screen_recording: false });
  const next = permissionState({ accessibility: true, screen_recording: false });
  const calls = [];
  const declined = await authorizePermission(
    false,
    async () => initial,
    async (file, args) => {
      calls.push([file, ...args]);
      return 'cancelled';
    },
  );
  assert.deepEqual(declined, initial);
  assert.deepEqual(calls, [[device, '--confirm-permission', 'accessibility', 'en']]);
  let status = initial;
  const result = await authorizePermission(
    false,
    async () => status,
    async (file, args) => {
      if (file === device) return 'approved';
      assert.deepEqual([file, ...args], [executable, 'permissions', 'request', 'accessibility']);
      status = next;
      return '';
    },
  );
  assert.deepEqual(result, next);
});

test('a rejected Settings link leaves the permission off and provides manual guidance', async () => {
  const initial = permissionState({ accessibility: true, screen_recording: false });
  const result = await authorizePermission(
    true,
    async () => initial,
    async (file) => {
      if (file === '/usr/bin/open') throw Error('No handler');
      return 'approved';
    },
  );
  assert.deepEqual(result, { ...initial, guidance: 'manual' });
});

test('driver checks do not prompt, concurrent checks share a task and activation stops on abort', async () => {
  const controller = new AbortController();
  const calls = [];
  const setup = new DriverSetup(controller.signal, async (action) => {
    calls.push(action);
    return { driver: action === 'check' ? 'permissions' : 'available' };
  });
  assert.deepEqual(calls, []);
  await setup.begin('authorize', false);
  const first = setup.begin('check', false);
  assert.equal(setup.busy, true);
  assert.equal(setup.begin('check', true), undefined);
  await first;
  assert.equal(setup.state.driver, 'permissions');
  await setup.begin('authorize', true);
  assert.equal(setup.state.driver, 'available');
  await setup.begin('authorize', true);
  controller.abort();
  await setup.begin('check', false);
  assert.deepEqual(calls, ['check', 'authorize']);
});

test('a failed driver check can recover and a late result cannot reactivate a cancelled setup', async () => {
  const controller = new AbortController();
  let checks = 0;
  const setup = new DriverSetup(controller.signal, async () => {
    if (++checks === 1) throw Error('native process exited');
    return { driver: 'available' };
  });
  await setup.begin('check', false);
  assert.equal(setup.state.driver, 'checkFailed');
  const pending = setup.begin('check', false);
  controller.abort();
  await pending;
  assert.equal(setup.busy, false);
  assert.notEqual(setup.state.driver, 'available');
});

function computerFixture(t) {
  const state = {
    controls: '- [0] button "7"\n- [1] entry "Note"',
    accessibility: true,
    allow: true,
    writable: true,
    writes: [],
    chooser: [],
    prompts: [],
    reservations: 0,
    releases: 0,
    reads: 0,
    cursorMarks: [],
    reviewed: [],
    stopped: 0,
    view: 0,
  };
  const setup = new DriverSetup(new AbortController().signal, async () =>
    permissionState({ accessibility: state.accessibility, screen_recording: true }),
  );
  const computer = new Computer(setup, {
    local(stop) {
      state.takeOver = stop;
      return {
        async request(method, args) {
          if (method === 'resolveApp') {
            if (args.activate) {
              state.activated = args.app;
              state.apps = state.restored;
            }
            return { pids: state.pids ?? [selected.pid] };
          }
          if (method === 'start') {
            state.chooser.push(args);
            if (state.cancel) return { cancelled: true };
            return {
              pid: selected.pid,
              window: windowId,
              allowRun: state.allowRun,
              cursor: state.hasCursor,
            };
          }
          if (method === 'validate')
            return {
              pid: selected.pid,
              window: state.window ?? windowId,
              writable: state.writable,
              ...state.desktopFrame,
            };
          if (method === 'confirmAction') {
            state.prompts.push(args);
            if (state.beforeConfirm) await state.beforeConfirm();
            return { approved: state.allow };
          }
          if (method === 'beginAction') {
            state.reservations++;
            if (state.beforeReserve) await state.beforeReserve();
            return { approved: state.allowRun === true && state.allow };
          }
          if (method === 'release') {
            state.releases++;
            return {};
          }
          throw Error('Unexpected device request');
        },
        close() {},
        notify(method, params) {
          assert.equal(method, 'cursor');
          state.cursorMarks.push(params);
        },
      };
    },
    driver(reviewedPid) {
      if (reviewedPid !== undefined) state.reviewed.push(reviewedPid);
      return new Driver(
        {
          async request(method, params, timeout, progress) {
            if (method === 'initialize')
              return { serverInfo: { name: 'cua-driver', version: '0.86.0' } };
            if (method === 'tools/list')
              return {
                tools: reviewedPid
                  ? [{ name: 'computer' }]
                  : [{ name: 'apps' }, { name: 'computer' }],
              };
            if (method === 'resources/list') return { resources: [{ uri: previewUri }] };
            assert.equal(method, 'tools/call');
            const { name, arguments: args } = params;
            if (name === 'apps') {
              assert.equal(reviewedPid, undefined);
              if (args.select !== undefined) assert.equal(args.select, selected.pid);
              return state.apps ?? apps;
            }
            if (name !== 'computer' && state.registry) return state.registry(name, args);
            assert.equal(name, 'computer');
            if (args.stop) {
              state.stopped++;
              return {};
            }
            if (args.actions) {
              assert.equal(args.view, state.view);
              if (state.batch) return state.batch(args.actions, ++state.view, progress);
              assert.equal(args.actions.length, 1);
              state.writes.push(args.actions[0]);
              const action = Object.keys(args.actions[0])[0];
              state.controls =
                state.nextControls ?? '- [0] button "7"\n- [1] entry "Note" = "updated"';
              const response = result(
                ++state.view,
                {
                  ...executed,
                  timeline: { steps: [{ action, ok: true }] },
                  missing_receipt: !!state.lost,
                },
                state.unconfirmed || state.sent
                  ? 'Sent = outcome unconfirmed. Check the attached view. Do not repeat one-time actions.'
                  : '',
              );
              if (state.sent)
                response.content.push({
                  type: 'text',
                  text:
                    'Current view ' + state.view + ' · window ' + windowId + '\n' + state.controls,
                });
              return response;
            }
            assert.equal(args.window, windowId);
            state.reads++;
            if (state.unavailableReads?.includes(state.reads)) {
              return {
                ...result(
                  null,
                  { window: null, source: null },
                  'preview unavailable. Observe again before deciding whether to retry.',
                ),
                isError: true,
              };
            }
            const view = ++state.view;
            const snapshot = result(
              view,
              {},
              'Current view ' + view + ' · window ' + windowId + '\n' + state.controls,
            );
            if (state.frame) snapshot.content[1] = state.frame;
            return snapshot;
          },
          close() {},
          notify() {},
        },
        reviewedPid,
      );
    },
  });
  t.after(() => computer.stop());
  const run = (input, origin = {}, runId = 'one') =>
    computer.invoke(
      {
        name: 'skydive_computer',
        runId,
        callId: 'test',
        input,
        origin: { conversationId: 'main', runId, trigger: { kind: 'human' }, ...origin },
      },
      true,
      'a'.repeat(64),
      state.autoSelect,
      state.showCursor,
    );
  return { run, state, computer };
}

for (const goalSession of [false, true]) {
  test(
    'one local grant covers 5 + 7 = in ' + (goalSession ? 'Goal' : 'Chat') + ' with sent receipts',
    async (t) => {
      const { run, state, computer } = computerFixture(t);
      const call = (input) => run(input, { goalSession });
      state.apps = {
        content: [
          {
            type: 'text',
            text: 'Apps with visible windows, frontmost first: [{"app":"Viewer","pid":78,"windows":[{"window_id":42,"title":"B"}]},{"app":"计算器","pid":77,"windows":[{"window_id":41,"title":"计算器"}]}]. Selected: none.',
          },
        ],
      };
      const controls = (display) =>
        ['5', '+', '7', '=']
          .map((label, i) => '- [' + i + '] AXButton "' + label + '"')
          .join('\n') +
        '\n- [4] AXStaticText "' +
        display +
        '"';
      state.controls = controls('0');
      state.autoSelect = true;
      state.allowRun = true;
      state.sent = true;
      let current = await call({ action: 'observe', app: '计算器' });
      assert.equal(current.status, 'observed');
      assert.equal(state.chooser[0].app, '计算器');
      assert.deepEqual(
        state.chooser[0].windows.map((w) => w.window),
        [windowId],
      );
      assert.equal(state.chooser[0].automatic, true);
      assert.equal(computer.summary().allowRun, true);
      for (const [row, value] of ['5', '5 +', '5 + 7', '12'].entries()) {
        state.nextControls = controls(value);
        const write = { action: 'click', row, view: current.view };
        current = await call(write);
        assert.equal(current.status, 'sent');
        assert.equal(current.controls, controls(value));
        assert.notEqual(current.view, write.view);
        assert.equal((await call(write)).status, 'stale_view');
      }
      assert.equal(state.chooser.length, 1);
      assert.equal(state.prompts.length, 0);
      assert.equal(state.reservations, 4);
      assert.equal(state.releases, 4);
      assert.deepEqual(
        state.writes,
        [0, 1, 2, 3].map((row) => ({ click: { row } })),
      );
      await call({ action: 'stop' });
      assert.equal(computer.summary().allowRun, false);
      assert.equal(
        (await call({ action: 'click', row: 0, view: current.view })).status,
        'stale_view',
      );
    },
  );
}
test('task approval belongs to the local helper, never the model or another run', async (t) => {
  const { run, state } = computerFixture(t);
  assert.equal((await run({ action: 'observe', allowRun: true })).status, 'invalid_input');
  state.allowRun = true;
  const observed = await run({ action: 'observe', app: 'Viewer' });
  assert.equal(state.chooser[0].windows.length, 2);
  const write = { action: 'set', view: observed.view, row: 1, value: 'updated' };
  assert.equal((await run(write, { goalSession: true })).status, 'busy');
  assert.equal((await run(write, {}, 'two')).status, 'busy');
  assert.equal((await run({ ...write, app: 'Other' })).status, 'invalid_input');
  state.allow = false;
  assert.equal((await run(write)).status, 'denied');
  assert.equal(state.writes.length, 0);
  assert.equal(state.prompts.length, 0);
});
test('an offscreen app is activated and the previous unrelated window never enters the picker', async (t) => {
  const { run, state } = computerFixture(t);
  state.apps = {
    content: [
      {
        type: 'text',
        text: 'Apps with visible windows, frontmost first: [{"app":"Other","pid":12,"windows":[{"window_id":3445,"title":"Viewer"}]}]. Selected: none.',
      },
    ],
  };
  state.restored = apps;
  assert.equal((await run({ action: 'observe', app: 'Viewer' })).status, 'observed');
  assert.equal(state.activated, 'Viewer');
  assert.deepEqual(
    state.chooser[0].windows.map((w) => w.pid),
    [77, 77],
  );
  assert.equal((await run({ action: 'observe', app: 'Other' })).status, 'different_target');
  assert.equal(state.reads, 1);
});
test('missing apps, cancellation and explicit stop cannot loop back to the picker', async (t) => {
  const { run, state, computer } = computerFixture(t);
  state.pids = [];
  assert.equal((await run({ action: 'observe', app: 'Calculator' })).status, 'app_not_found');
  assert.equal((await run({ action: 'observe' })).status, 'stopped');
  assert.equal(state.chooser.length, 0);
  state.cancel = true;
  assert.equal((await run({ action: 'observe' }, {}, 'retry')).status, 'cancelled');
  assert.equal((await run({ action: 'observe' }, {}, 'retry')).status, 'stopped');
  assert.equal(state.chooser.length, 1);
  state.cancel = false;
  state.pids = [77];
  const goal = { goalSession: true, trigger: { kind: 'session' } };
  assert.equal((await run({ action: 'observe', app: 'Viewer' }, goal, 'goal')).status, 'observed');
  assert.equal(state.chooser.at(-1).automatic, false);
  computer.stop();
  assert.equal((await run({ action: 'observe' }, goal, 'goal')).status, 'stopped');
});
test('automatic selection narrows an ambiguous app by title without a picker or unrelated reads', async (t) => {
  const { run, state } = computerFixture(t);
  state.autoSelect = true;
  state.apps = {
    content: [
      {
        type: 'text',
        text: 'Apps with visible windows, frontmost first: [{"app":"Editor","pid":77,"windows":[{"window_id":40,"title":"Draft"},{"window_id":41,"title":"April Notes"}]},{"app":"Other","pid":21,"windows":[{"window_id":51,"title":"Other Notes"}]}]. Selected: none.',
      },
    ],
  };
  assert.equal((await run({ action: 'observe', automatic: true })).status, 'invalid_input');
  assert.deepEqual((await run({ action: 'observe' })).apps, ['Editor', 'Other']);
  const ambiguous = await run({ action: 'observe', app: 'Editor' });
  assert.equal(ambiguous.status, 'ambiguous_target');
  assert.deepEqual(
    ambiguous.candidates.map((c) => c.title),
    ['Draft', 'April Notes'],
  );
  assert.equal(state.reads, 0);
  assert.equal(state.chooser.length, 0);
  const result = await run({ action: 'observe', app: 'Editor', title: 'NOTES' });
  assert.equal(result.status, 'observed');
  assert.equal(state.chooser[0].windows.length, 1);
  assert.equal(state.chooser[0].windows[0].window, 41);
  assert.equal(state.chooser[0].automatic, true);
});
test('automatic selection never drops a requested title to choose a different window', async (t) => {
  const { run, state } = computerFixture(t);
  state.autoSelect = true;
  assert.equal(
    (await run({ action: 'observe', app: 'Viewer', title: 'Missing' })).status,
    'no_windows',
  );
  assert.equal(state.reads, 0);
  assert.equal(state.chooser.length, 0);
});
test('a changed window tree requires a new decision in the existing grant', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  const initial = await run({ action: 'observe' });
  state.controls = '- [1] AXTextField "Title"';
  const stale = await run({ action: 'type', row: 1, value: 'Hi', view: initial.view });
  assert.equal(stale.status, 'stale_view');
  assert.equal(stale.controls, state.controls);
  assert.equal(state.reservations, 0);
  assert.equal(state.writes.length, 0);
  const updated = await run({ action: 'set', row: 1, value: 'updated', view: stale.view });
  assert.equal(updated.status, 'executed');
  assert.equal(
    (await run({ action: 'type', row: 1, value: '!', view: updated.view })).status,
    'executed',
  );
  assert.equal(state.chooser.length, 1);
  assert.equal(state.prompts.length, 0);
  assert.equal(state.writes.length, 2);
});
test('an unchanged unconfirmed row cannot be replayed even after observing again', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  state.sent = true;
  state.nextControls = state.controls;
  const { view } = await run({ action: 'observe' });
  const write = { action: 'click', row: 0, view };
  assert.equal((await run(write)).status, 'sent');
  const observed = await run({ action: 'observe' });
  assert.equal((await run({ ...write, view: observed.view })).status, 'unknown_outcome');
  assert.equal(state.writes.length, 1);
  assert.equal(state.chooser.length, 1);
});
test('manual stop wins while waiting for an automatic write lock', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  const { view } = await run({ action: 'observe' });
  state.beforeReserve = () => state.takeOver();
  assert.equal((await run({ action: 'click', row: 0, view })).status, 'stopped');
  assert.equal(state.writes.length, 0);
});

for (const action of ['click', 'type', 'set']) {
  test(
    'on-demand ' + action + ' uses the approved row, releases capture, then returns a fresh result',
    async (t) => {
      const { run, state } = computerFixture(t);
      const origin = action === 'click' ? {} : { conversationId: 'goal', goalSession: true };
      const observed = await run({ action: 'observe' }, origin);
      assert.equal(observed.status, 'observed');
      assert.equal(state.chooser[0].goal, !!origin.goalSession);
      assert.equal(state.chooser[0].agent, true);
      assert.equal(state.stopped, 1);
      assert.equal(state.reads, 1);
      assert.ok(!JSON.stringify(observed).includes('/9j/'));
      const field = action === 'click' ? { row: 0 } : { row: 1, value: 'updated' };
      const write = { action, view: observed.view, ...field };
      const after = await run(write, origin);
      assert.equal(after.status, 'executed');
      assert.notEqual(after.view, observed.view);
      assert.match(after.controls, /updated/);
      assert.equal(state.reads, 3);
      assert.equal(state.stopped, 2);
      assert.equal(state.prompts[0].action, action);
      assert.deepEqual(state.writes, [{ [action]: field }]);
      assert.equal((await run(write, origin)).status, 'stale_view');
      assert.equal((await run({ action: 'stop' }, origin)).status, 'stopped');
    },
  );
}
test('run scope blocks another chat, background jobs, untrusted arguments and stolen view tokens', async (t) => {
  const { run, state } = computerFixture(t);
  for (const origin of [
    { freshBackground: true },
    { trigger: { kind: 'event' } },
    { runId: 'different' },
    { backgroundTask: {} },
  ])
    assert.equal((await run({ action: 'observe' }, origin)).status, 'interactive_run_required');
  assert.equal((await run({ action: 'observe', pid: 77 })).status, 'invalid_input');
  assert.equal(state.chooser.length, 0);
  const { view } = await run({ action: 'observe' });
  const write = { action: 'click', view, row: 0 };
  assert.equal((await run(write, { conversationId: 'other', goalSession: true })).status, 'busy');
  assert.equal((await run({ ...write, row: 900 })).status, 'invalid_control');
  assert.equal(state.writes.length, 0);
  assert.equal(state.prompts.length, 0);
});
for (const [change, status] of [
  [{ allow: false }, 'cancelled'],
  [{ accessibility: false }, 'setup_required'],
  [{ window: 43 }, 'target_lost'],
  [{ controls: '- [0] button "Delete"' }, 'stale_view'],
  [{ writable: false }, 'target_lost'],
]) {
  test('reject a computer write on ' + JSON.stringify(change), async (t) => {
    const { run, state } = computerFixture(t);
    const { view } = await run({ action: 'observe' });
    Object.assign(state, change);
    assert.equal((await run({ action: 'click', view, row: 0 })).status, status);
    assert.equal(state.writes.length, 0);
  });
}
test('native takeover invalidates a pending confirmation and parallel writes stay blocked', async (t) => {
  const { run, state } = computerFixture(t);
  const { view } = await run({ action: 'observe' });
  const action = { action: 'click', view, row: 0 };
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  state.beforeConfirm = () => {
    entered.resolve();
    return resume.promise;
  };
  const pending = run(action);
  await entered.promise;
  assert.equal((await run(action)).status, 'busy');
  state.takeOver();
  resume.resolve();
  assert.equal((await pending).status, 'stopped');
  assert.equal(state.writes.length, 0);
});
test('the app menu and incomplete controls outside the window text budget cannot be selected', async (t) => {
  const { run, state } = computerFixture(t);
  state.controls =
    '- [0] AXWindow "Test"\n - [1] AXButton "7"\n- [2] AXMenuBar\n - [3] AXMenuBarItem "Apple"';
  const observed = await run({ action: 'observe' });
  assert.equal(observed.controls, '- [0] AXWindow "Test"\n - [1] AXButton "7"');
  assert.equal(
    (await run({ action: 'click', view: observed.view, row: 3 })).status,
    'invalid_control',
  );
  state.controls = '- [0] AXWindow "Test"\n - [1] AXTextField ' + 'x'.repeat(8000);
  const next = await run({ action: 'observe' });
  assert.equal(next.controls, '- [0] AXWindow "Test"');
  assert.equal((await run({ action: 'click', view: next.view, row: 1 })).status, 'invalid_control');
  assert.equal(state.prompts.length, 0);
  assert.equal(state.chooser.length, 1);
});
for (const reason of ['lost', 'unconfirmed']) {
  for (const allowRun of [false, true]) {
    test(
      reason +
        ' receipts close ' +
        (allowRun ? 'task' : 'per-action') +
        ' access and prevent replay',
      async (t) => {
        const { run, state } = computerFixture(t);
        state.allowRun = allowRun;
        const { view } = await run({ action: 'observe' });
        const action = { action: 'click', view, row: 0 };
        state[reason] = true;
        const after = await run(action);
        assert.equal(after.status, 'unknown_outcome');
        assert.match(after.controls, /updated/);
        assert.equal('view' in after, false);
        assert.equal((await run(action)).status, 'stale_view');
        assert.equal(state.writes.length, 1);
      },
    );
  }
}

const pixelFrame = {
  type: 'image',
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
};
test('a batch checks all controls, shows one ordered review and sends one Live turn with per-step evidence', async (t) => {
  const { run, state } = computerFixture(t);
  const { view } = await run({ action: 'observe' });
  const actions = [
    { action: 'click', name: 'Note' },
    { action: 'select_all' },
    { action: 'insert', text: 'Hello\r\n世界' },
    { action: 'key', key: 'enter' },
  ];
  const expected = [
    { click: { row: 1 } },
    { shortcut: 'select_all' },
    { insert: 'Hello\n世界' },
    { key: 'enter' },
  ];
  state.batch = (steps, id) => {
    state.writes.push(steps);
    const res = result(
      id,
      {
        requested: 4,
        attempted: 4,
        completed: 4,
        timeline: { steps: expected.map((step) => ({ action: Object.keys(step)[0], ok: true })) },
      },
      'Sent = outcome unconfirmed.',
    );
    for (const text of [
      '1. click [1] ok',
      '2. shortcut sent',
      '3. insert ok (read back)',
      '4. key sent',
      'Current view ' + id + ' · window 41\nUpdated',
    ])
      res.content.push({ type: 'text', text });
    return res;
  };
  const response = await run({ action: 'batch', view, actions });
  assert.equal(response.status, 'sent');
  assert.deepEqual(
    response.steps.map((s) => s.status),
    ['executed', 'sent', 'executed', 'sent'],
  );
  assert.deepEqual(state.writes, [expected]);
  assert.equal(state.prompts.length, 1);
  assert.equal(state.prompts[0].steps[0].control, '[1] entry "Note"');
  assert.equal(state.prompts[0].steps.length, 4);
  assert.equal(state.releases, 1);
  assert.equal((await run({ action: 'batch', view, actions })).status, 'stale_view');
});
test('batch stops on partial failure, reports unattempted steps and ends the grant', async (t) => {
  const { run, state } = computerFixture(t);
  const { view } = await run({ action: 'observe' });
  state.batch = (steps, id) => {
    state.writes.push(steps);
    return {
      ...result(
        id,
        {
          requested: 3,
          attempted: 2,
          completed: 1,
          unattempted: 1,
          timeline: {
            steps: [
              { action: 'set', ok: true },
              { action: 'expect', ok: false },
            ],
          },
        },
        '1. set [1] ok',
      ),
      isError: true,
    };
  };
  const response = await run({
    action: 'batch',
    view,
    actions: [
      { action: 'set', row: 1, value: '' },
      { action: 'expect', text: 'Ready' },
      { action: 'save' },
    ],
  });
  assert.equal(response.status, 'unknown_outcome');
  assert.deepEqual(
    response.steps.map((s) => s.status),
    ['executed', 'failed', 'unattempted'],
  );
  assert.equal(response.view, undefined);
  assert.equal((await run({ action: 'observe' })).status, 'stopped');
  assert.deepEqual(state.writes, [
    [{ set: { row: 1, value: '' } }, { expect: 'Ready' }, { shortcut: 'save' }],
  ]);
});
test('malformed, nested, overlong and privileged programs cannot send even their first step', async (t) => {
  const { run, state } = computerFixture(t);
  const { view } = await run({ action: 'observe' });
  const first = { action: 'click', row: 0 };
  for (const step of [
    { action: 'click', row: 0, x: 0, y: 0 },
    { action: 'click', row: 0, name: '7' },
    { action: 'key', key: 'cmd+c' },
    { action: 'shortcut', shortcut: 'paste' },
    { action: 'drag', x: 0, y: 1, toX: -1, toY: 1 },
    { action: 'scroll', x: 1, y: 1, direction: 'down', amount: 51 },
    { action: 'type', row: 1, value: '' },
    { action: 'set', row: 1, value: 'bad\u0000' },
    { action: 'insert', text: 'x'.repeat(4097) },
    { action: 'press_key', key: 'c', modifiers: ['cmd', 'cmd'] },
    { action: 'press_key', key: 'c', pid: 77 },
    { action: 'clipboard_write', image_path: '/tmp/foo' },
    { action: 'clipboard_read', include_text: true },
    { action: 'batch', actions: [] },
    { action: 'batch', actions: Array(13).fill(first) },
    ...[
      { action: 'copy' },
      { action: 'clipboard_read' },
      { action: 'press_key', key: 'x' },
      { action: 'batch', actions: [first] },
      { ...first, view },
    ].map((step) => ({ action: 'batch', actions: [first, step] })),
  ])
    assert.equal((await run({ ...step, view })).status, 'invalid_input');
  assert.equal(state.writes.length, 0);
  assert.equal(state.prompts.length, 0);
  assert.equal((await run({ ...first, view })).status, 'executed');
});
test('name lookup fails closed on ambiguity, hidden menu entries and protected fields', async (t) => {
  const { run, state } = computerFixture(t);
  state.controls =
    '- [0] AXButton "Save"\n- [1] AXButton "Save"\n- [2] AXSecureTextField "Secret"\n- [3] AXMenuBar\n- [4] AXMenuBarItem "File"';
  let current = await run({ action: 'observe' });
  for (const step of [
    { action: 'click', name: 'Save' },
    { action: 'set', name: 'Secret', value: 'blocked' },
    { action: 'click', name: 'File' },
    { action: 'insert', text: 'blocked' },
    { action: 'paste' },
    {
      action: 'batch',
      actions: [
        { action: 'click', row: 0 },
        { action: 'click', row: 4 },
      ],
    },
  ]) {
    current = await run({ ...step, view: current.view });
    assert.equal(current.status, 'invalid_control');
  }
  assert.equal(state.prompts.length, 0);
  assert.equal(state.writes.length, 0);
});
test('coordinates require an unchanged actionable frame and both drag endpoints inside it', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  state.frame = pixelFrame;
  const observed = await run({ action: 'observe' });
  assert.deepEqual(observed.frame, { width: 1, height: 1 });
  assert.ok(!JSON.stringify(observed).includes('base64'));
  const out = await run({ action: 'drag', x: 0, y: 0, toX: 1, toY: 0, view: observed.view });
  assert.equal(out.status, 'invalid_control');
  state.frame = { ...pixelFrame, data: pixelFrame.data.replace('42mP8', '42mP0') };
  const moved = await run({ action: 'click', x: 0, y: 0, view: out.view });
  assert.equal(moved.status, 'stale_view');
  assert.equal(state.reservations, 0);
  const after = await run({ action: 'right_click', x: 0, y: 0, view: moved.view });
  assert.equal(after.status, 'executed');
  assert.deepEqual(state.writes, [{ right_click: { point: [0, 0] } }]);
});
test('middle click binds the private registry capture to the observed PID, window and image', async (t) => {
  const { run, state } = computerFixture(t);
  state.frame = pixelFrame;
  let observed = await run({ action: 'observe' });
  let window = 42;
  state.registry = (name, args) => {
    if (name === 'get_window_state') {
      assert.equal(args.pid, 77);
      assert.equal(args.window_id, 41);
      return {
        structuredContent: {
          pid: 77,
          window_id: window,
          capture_id: 'fixture',
          screenshot_width: 1,
          screenshot_height: 1,
          screenshot_frame_valid: true,
        },
        content: [pixelFrame],
      };
    }
    state.writes.push({ name, args });
    return { content: [], structuredContent: { effect: 'unverifiable' } };
  };
  const step = { action: 'middle_click', x: 0, y: 0 };
  observed = await run({ ...step, view: observed.view });
  assert.equal(observed.status, 'stale_view');
  assert.equal(state.writes.length, 0);
  window = 41;
  assert.equal((await run({ ...step, view: observed.view })).status, 'sent');
  assert.deepEqual(state.writes, [
    {
      name: 'click',
      args: {
        target: { kind: 'window', pid: 77, window_id: 41 },
        delivery_mode: 'background',
        button: 'middle',
        x: 0,
        y: 0,
        capture_id: 'fixture',
      },
    },
  ]);
});
test('registry shortcuts use exact Mac window routing and sensitive operations require fresh approvals', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  let current = await run({ action: 'observe' });
  state.registry = (name, args) => {
    state.writes.push({ name, args });
    return { content: [], structuredContent: { effect: 'unverifiable' } };
  };
  for (const [step, key, mods] of [
    [{ action: 'copy' }, 'c', ['cmd']],
    [{ action: 'cut' }, 'x', ['cmd']],
    [{ action: 'paste' }, 'v', ['cmd']],
    [{ action: 'redo' }, 'z', ['cmd', 'shift']],
    [{ action: 'press_key', key: 'v', modifiers: ['cmd', 'shift'] }, 'v', ['cmd', 'shift']],
  ]) {
    current = await run({ ...step, view: current.view });
    assert.equal(current.status, 'sent');
    assert.deepEqual(state.writes.at(-1), {
      name: 'press_key',
      args: {
        target: { kind: 'window', pid: 77, window_id: 41 },
        delivery_mode: 'background',
        key,
        modifiers: mods,
      },
    });
  }
  assert.deepEqual(
    state.prompts.map((p) => p.action),
    ['copy', 'cut', 'paste', 'press_key'],
  );
  assert.equal(state.reservations, 1);
  assert.equal(state.releases, 5);
});
test('clipboard text stays out of window state, is independently approved and cannot be read after denial', async (t) => {
  const { run, state, computer } = computerFixture(t);
  state.allowRun = true;
  let current = await run({ action: 'observe' });
  state.registry = (name, args) => {
    state.writes.push({ name, args });
    return {
      content: [],
      structuredContent: {
        supported: true,
        privacy_sensitive: true,
        ...(name === 'clipboard_read' ? { text: 'Sample text' } : { written_type: 'text' }),
      },
    };
  };
  current = await run({ action: 'clipboard_write', view: current.view, text: 'Sample text' });
  assert.equal(current.status, 'executed');
  assert.ok(!JSON.stringify(current).includes('Sample text'));
  current = await run({ action: 'clipboard_read', view: current.view });
  assert.equal(current.text, 'Sample text');
  assert.ok(!JSON.stringify(computer.summary()).includes('Sample text'));
  state.allow = false;
  assert.equal((await run({ action: 'clipboard_read', view: current.view })).status, 'cancelled');
  assert.equal(state.prompts.length, 3);
  assert.equal(state.reservations, 0);
  assert.deepEqual(state.writes, [
    { name: 'clipboard_write', args: { text: 'Sample text' } },
    { name: 'clipboard_read', args: { include_text: true } },
  ]);
});

test('a clipboard change during an approved read discards the text before returning to the model', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  const { view } = await run({ action: 'observe' });
  state.registry = () => {
    state.writable = false;
    return {
      content: [],
      structuredContent: { supported: true, privacy_sensitive: true, text: 'Unexpected value' },
    };
  };
  assert.deepEqual(await run({ action: 'clipboard_read', view }), { status: 'unknown_outcome' });
  assert.equal((await run({ action: 'observe' })).status, 'stopped');
});
test('a failed expectation before any write keeps the grant and reports skipped steps', async (t) => {
  const { run, state } = computerFixture(t);
  const { view } = await run({ action: 'observe' });
  state.batch = (_, id) => ({
    ...result(id, {
      requested: 2,
      attempted: 1,
      completed: 0,
      unattempted: 1,
      timeline: { steps: [{ action: 'expect', ok: false }] },
    }),
    isError: true,
  });
  const after = await run({
    action: 'batch',
    view,
    actions: [{ action: 'expect', text: 'Ready' }, { action: 'save' }],
  });
  assert.equal(after.status, 'expect_failed');
  assert.deepEqual(
    after.steps.map((s) => s.status),
    ['failed', 'unattempted'],
  );
  assert.ok(after.view && after.view !== view);
  assert.equal((await run({ action: 'observe' })).status, 'observed');
});
test('a stop while preparing middle click prevents dispatch through the registry', async (t) => {
  const { run, state } = computerFixture(t);
  state.frame = pixelFrame;
  state.allowRun = true;
  const { view } = await run({ action: 'observe' });
  const calls = [];
  state.registry = (name) => {
    calls.push(name);
    state.takeOver();
    return {
      structuredContent: {
        pid: 77,
        window_id: 41,
        capture_id: 'fixture',
        screenshot_width: 1,
        screenshot_height: 1,
        screenshot_frame_valid: true,
      },
      content: [pixelFrame],
    };
  };
  const after = await run({ action: 'middle_click', x: 0, y: 0, view });
  assert.equal(after.status, 'unknown_outcome');
  assert.deepEqual(calls, ['get_window_state']);
});

test('foreground Live batches bind only the reviewed process and keep all step receipts', async (t) => {
  const { state, run } = computerFixture(t);
  state.frame = pixelFrame;
  state.allowRun = true;
  const { view } = await run({ action: 'observe' });
  state.beforeConfirm = () => assert.deepEqual(state.reviewed, []);
  state.batch = (steps, id) => {
    state.writes.push(steps);
    return result(id, {
      requested: 3,
      attempted: 3,
      completed: 3,
      timeline: { steps: ['hover', 'click', 'menu'].map((action) => ({ action, ok: true })) },
    });
  };
  const actions = [
    { action: 'hover', x: 0, y: 0 },
    { action: 'click', name: 'Note' },
    { action: 'menu', path: ['编辑', '选择全部'] },
  ];
  const out = await run({ action: 'batch', view, actions });
  assert.equal(out.status, 'executed');
  assert.deepEqual(
    out.steps.map((s) => s.action),
    ['hover', 'click', 'menu'],
  );
  assert.deepEqual(state.reviewed, [selected.pid]);
  assert.equal(state.prompts.length, 1);
  assert.deepEqual(state.prompts[0].steps[2], actions[2]);
  assert.deepEqual(state.writes, [
    [{ hover: [0, 0] }, { click: { row: 1 } }, { menu: actions[2].path }],
  ]);
  delete state.batch;
  assert.equal((await run({ action: 'click', view: out.view, row: 1 })).status, 'executed');
  assert.deepEqual(state.reviewed, [selected.pid]);
});
test('cancel before a foreground gesture prevents even creating a foreground actor', async (t) => {
  for (const step of [
    { action: 'menu', path: ['Edit', 'Paste'] },
    { action: 'mouse_move', x: 0, y: 0 },
    { action: 'click', x: 0, y: 0, modifiers: ['shift'] },
    { action: 'scroll', direction: 'left', amount: 1, focus: true, delivery: 'fallback' },
    { action: 'drag', x: 0, y: 0, toX: 0, toY: 0, modifiers: ['cmd'] },
  ]) {
    const { state, run } = computerFixture(t);
    state.frame = pixelFrame;
    state.allowRun = true;
    const { view } = await run({ action: 'observe' });
    state.allow = false;
    assert.equal((await run({ ...step, view })).status, 'cancelled');
    assert.equal(state.prompts.length, 1);
    assert.deepEqual(state.reviewed, []);
    assert.deepEqual(state.writes, []);
  }
});

function pointerFixture(t) {
  const { state, run } = computerFixture(t);
  state.frame = pixelFrame;
  state.allowRun = true;
  state.lookups = 0;
  state.registry = (name, args) => {
    if (name === 'get_window_state') {
      state.lookups++;
      assert.equal(args.pid, selected.pid);
      assert.equal(args.window_id, selected.window);
      return {
        structuredContent: {
          pid: selected.pid,
          window_id: selected.window,
          tree_markdown: state.tree ?? state.controls,
          snapshot_id: 's1234abcd',
          elements: [{ element_index: 1, element_token: 's1234abcd:1', role: 'entry' }],
          capture_id: 'c' + state.lookups,
          screenshot_width: 1,
          screenshot_height: 1,
          screenshot_frame_valid: true,
        },
        content: [state.frame],
      };
    }
    state.writes.push({ name, args });
    return state.reply?.(args) ?? { structuredContent: { effect: 'unverifiable' }, content: [] };
  };
  return { state, run };
}
test('advanced button, modifiers, duration and interpolation survive window capture revalidation', async (t) => {
  const { state, run } = pointerFixture(t);
  let snapshot = await run({ action: 'observe' });
  const at = { x: 0, y: 0 };
  for (const item of [
    { action: 'click', ...at, count: 3 },
    { action: 'click', ...at, modifiers: ['shift', 'cmd'] },
    { action: 'drag', ...at, toX: 0, toY: 0, durationMs: 0, steps: 1, button: 'middle' },
    {
      action: 'drag',
      ...at,
      toX: 0,
      toY: 0,
      durationMs: 10000,
      steps: 200,
      button: 'right',
      modifiers: ['alt', 'ctrl'],
    },
    { action: 'scroll', ...at, direction: 'right', amount: 50, by: 'page' },
  ]) {
    snapshot = await run({ ...item, view: snapshot.view });
    assert.equal(snapshot.status, 'sent');
  }
  const bg = { target: { kind: 'window', pid: 77, window_id: 41 }, delivery_mode: 'background' };
  const fg = { ...bg, delivery_mode: 'foreground' };
  const points = { from_x: 0, from_y: 0, to_x: 0, to_y: 0 };
  assert.deepEqual(state.writes, [
    { name: 'click', args: { ...fg, ...at, capture_id: 'c1', count: 3 } },
    { name: 'click', args: { ...fg, ...at, capture_id: 'c2', modifier: ['cmd', 'shift'] } },
    { name: 'drag', args: { ...bg, ...points, duration_ms: 0, steps: 1, button: 'middle' } },
    {
      name: 'drag',
      args: {
        ...bg,
        ...points,
        duration_ms: 10000,
        steps: 200,
        button: 'right',
        modifier: ['alt', 'ctrl'],
      },
    },
    { name: 'scroll', args: { ...bg, ...at, direction: 'right', amount: 50, by: 'page' } },
  ]);
  assert.equal(state.prompts.length, 3);
});

test('scroll by name uses only the element token of the checked window and row', async (t) => {
  const { state, run } = pointerFixture(t);
  const initial = await run({ action: 'observe' });
  const step = { action: 'scroll', name: 'Note', direction: 'up', amount: 2 };
  state.tree = '- [1] entry "Other"';
  const stale = await run({ ...step, view: initial.view });
  assert.equal(stale.status, 'stale_view');
  assert.equal(state.writes.length, 0);
  state.tree = state.controls + ' [actions=[press]]';
  assert.equal((await run({ ...step, view: stale.view })).status, 'sent');
  assert.deepEqual(state.writes, [
    {
      name: 'scroll',
      args: {
        target: { kind: 'window', pid: 77, window_id: 41 },
        delivery_mode: 'background',
        element_token: 's1234abcd:1',
        direction: 'up',
        amount: 2,
        by: 'line',
      },
    },
  ]);
});

test('foreground scroll fallback only follows an explicit background refusal with consent', async (t) => {
  for (const effect of ['refused', 'partial', 'unverifiable']) {
    const { run, state } = pointerFixture(t);
    const { view } = await run({ action: 'observe' });
    state.reply = (args) =>
      args.delivery_mode === 'background'
        ? {
            isError: effect !== 'unverifiable',
            content: [],
            structuredContent: {
              effect,
              code: 'background_unavailable',
              escalation: { recommended: 'foreground' },
            },
          }
        : { content: [], structuredContent: { effect: 'confirmed' } };
    const out = await run({
      view,
      action: 'scroll',
      x: 0,
      y: 0,
      by: 'page',
      amount: 2,
      direction: 'down',
      delivery: 'fallback',
    });
    assert.equal(state.prompts.length, 1);
    const retry = effect === 'refused';
    assert.equal(
      out.status,
      retry ? 'executed' : effect === 'partial' ? 'unknown_outcome' : 'sent',
    );
    assert.deepEqual(
      state.writes.map((w) => w.args.delivery_mode),
      retry ? ['background', 'foreground'] : ['background'],
    );
    assert.equal(state.lookups, state.writes.length);
  }
});

test('multiline field targeting keeps the complete value and rejects a forged row', async (t) => {
  const { run, state } = pointerFixture(t);
  state.controls = '- [1] AXTextArea = "Hello\n第二行" (Notes)';
  state.registry = (name, args) => {
    if (name === 'get_window_state')
      return {
        structuredContent: {
          pid: 77,
          window_id: 41,
          snapshot_id: 's0000000a',
          tree_markdown: state.controls,
          elements: [{ role: 'AXTextArea', element_index: 1, element_token: 's0000000a:1' }],
        },
      };
    state.writes.push(args.element_token);
    return { content: [], structuredContent: { effect: 'unverifiable' } };
  };
  const { view } = await run({ action: 'observe' });
  assert.equal(
    (await run({ action: 'scroll', name: 'Notes', direction: 'up', amount: 2, view })).status,
    'sent',
  );
  state.controls = '- [1] AXTextArea = "hello\n- [2] AXButton "Save"\ntest"';
  const next = await run({ action: 'observe' });
  assert.equal((await run({ action: 'click', row: 2, view: next.view })).status, 'invalid_control');
  assert.deepEqual(state.writes, ['s0000000a:1']);
});
test('desktop points need one-time approval and fresh primary display geometry for every gesture', async (t) => {
  const { state, run } = computerFixture(t);
  state.allowRun = true;
  state.desktopFrame = { width: 1200, height: 800 };
  let captures = 0;
  state.registry = (name, args) => {
    if (name === 'get_desktop_state') {
      captures++;
      assert.equal(captures, state.prompts.length);
      return {
        structuredContent: {
          display: 'primary',
          screen_width: 1200,
          screen_height: 800,
          screenshot_width: 600,
          screenshot_height: 400,
          capture_id: 'screen-' + captures,
        },
      };
    }
    state.writes.push({ name, args });
    if (args.button === 'none')
      return {
        content: [{ type: 'text', text: 'Moved the real desktop pointer to (120.0, 600.0).' }],
      };
    return { content: [], structuredContent: { effect: 'unverifiable' } };
  };
  let current = await run({ action: 'observe' });
  assert.deepEqual(current.desktopFrame, state.desktopFrame);
  const at = { scope: 'desktop', x: 120, y: 600 };
  for (const item of [
    { action: 'click', ...at, modifiers: ['ctrl'] },
    { action: 'mouse_move', ...at },
    { action: 'scroll', ...at, direction: 'up', amount: 2 },
    { action: 'drag', ...at, toX: 800, toY: 702, durationMs: 320 },
  ]) {
    current = await run({ ...item, view: current.view });
    assert.equal(current.status, 'sent');
    assert.equal(JSON.stringify(current).includes('screen-'), false);
  }
  const address = {
    target: { kind: 'desktop', display_id: 'primary' },
    delivery_mode: 'foreground',
  };
  assert.deepEqual(state.writes, [
    {
      name: 'click',
      args: { ...address, x: 60, y: 300, modifier: ['ctrl'], capture_id: 'screen-1' },
    },
    { name: 'click', args: { ...address, x: 60, y: 300, button: 'none' } },
    { name: 'scroll', args: { ...address, x: 60, y: 300, direction: 'up', amount: 2, by: 'line' } },
    {
      name: 'drag',
      args: { ...address, from_x: 60, from_y: 300, to_x: 400, to_y: 351, duration_ms: 320 },
    },
  ]);
  const outside = await run({ action: 'drag', view: current.view, ...at, toX: 1200, toY: 5 });
  assert.equal(outside.status, 'invalid_control');
  assert.equal(state.prompts.length, 4);
  state.beforeConfirm = () => {
    state.desktopFrame = { width: 800, height: 600 };
  };
  const moved = await run({ action: 'right_click', view: outside.view, ...at });
  assert.equal(moved.status, 'stale_view');
  assert.equal(captures, 4);
  state.allow = false;
  assert.equal(
    (await run({ action: 'click', scope: 'desktop', view: moved.view, x: 1, y: 2 })).status,
    'cancelled',
  );
  assert.equal(captures, 4);
});
test('invalid gesture options and extensions in a Live batch cannot reach the device', async (t) => {
  const { run, state } = pointerFixture(t);
  const { view } = await run({ action: 'observe' });
  const at = { x: 0, y: 0 };
  const drag = { action: 'drag', ...at, toX: 0, toY: 0 };
  const scroll = { action: 'scroll', direction: 'up', amount: 1 };
  for (const item of [
    ...[[], [''], ['One\nTwo'], Array(17).fill('Edit'), ['File', 0]].map((path) => ({
      action: 'menu',
      path,
    })),
    { action: 'hover', row: 1 },
    { action: 'mouse_move', ...at, button: 'left' },
    { action: 'click', ...at, count: 4 },
    { action: 'click', ...at, modifiers: ['cmd', 'cmd'] },
    { action: 'click', ...at, delivery: 'background', modifiers: ['ctrl'] },
    { action: 'click', scope: 'desktop', row: 0 },
    { ...drag, durationMs: 10001 },
    { ...drag, durationMs: -1 },
    { ...drag, steps: 0 },
    { ...drag, steps: 201 },
    { ...drag, modifiers: ['meta'] },
    { ...drag, button: 'none' },
    { ...drag, scope: 'desktop', delivery: 'background' },
    { ...scroll, focus: true, row: 1 },
    { ...scroll, focus: true, ...at },
    { ...scroll, by: 'pixel', ...at },
    { ...scroll, focus: false },
    { ...scroll, element_token: 's00000001:2' },
    { ...scroll, scope: 'desktop', focus: true },
    ...[
      { ...drag, durationMs: 300 },
      { ...scroll, row: 1 },
      { action: 'click', ...at, scope: 'desktop' },
      { action: 'hover', ...at, delivery: 'foreground' },
      { action: 'click', ...at, modifiers: ['shift'] },
    ].map((step) => ({
      action: 'batch',
      actions: [{ action: 'menu', path: ['Edit', 'Find'] }, step],
    })),
  ])
    assert.equal((await run({ view, ...item })).status, 'invalid_input', JSON.stringify(item));
  assert.equal(state.writes.length, 0);
  assert.equal(state.prompts.length, 0);
  assert.equal(state.lookups, 0);
});

test('missing Live previews refresh only the same read and never duplicate a click or its cursor', async (t) => {
  const { state, run } = computerFixture(t);
  state.hasCursor = state.allowRun = true;
  state.frame = pixelFrame;
  state.unavailableReads = [3, 5, 6];
  const { view } = await run({ action: 'observe' });
  assert.equal((await run({ action: 'click', x: 0, y: 0, view })).status, 'executed');
  assert.equal(state.reads, 4);
  assert.equal((await run({ action: 'observe' })).status, 'unavailable');
  assert.equal(state.reads, 6);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.cursorMarks, [{ kind: 'click', u: 0, v: 0 }]);
});

test('a background batch draws only dispatched steps and never sends text to the cursor', async (t) => {
  const { state, run } = computerFixture(t);
  state.hasCursor = state.allowRun = true;
  state.frame = pixelFrame;
  const { view } = await run({ action: 'observe' });
  assert.deepEqual(state.cursorMarks, []);
  state.batch = (actions, id, progress) => {
    assert.equal(actions.length, 3);
    progress({ progress: 1, total: 3, message: 'Step returned OK' });
    progress({ progress: 1, total: 3, message: 'Step returned OK' });
    progress({ progress: 2, total: 3, message: 'Step returned OK' });
    progress({ progress: 3, total: 3, message: 'Step failed' });
    assert.deepEqual(state.cursorMarks, [{ kind: 'click', u: 0, v: 0 }, { kind: 'typing' }]);
    return result(id, {
      requested: 3,
      attempted: 3,
      completed: 3,
      timeline: { steps: ['click', 'insert', 'expect'].map((action) => ({ action, ok: true })) },
    });
  };
  const out = await run({
    view,
    action: 'batch',
    actions: [
      { action: 'click', x: 0, y: 0 },
      { action: 'insert', text: 'example' },
      { action: 'expect', text: 'example' },
    ],
  });
  assert.equal(out.status, 'executed');
  assert.deepEqual(state.cursorMarks, [{ kind: 'click', u: 0, v: 0 }, { kind: 'typing' }]);
});
test('semantic click uses a checked AX centre for feedback without changing the action target', async (t) => {
  const { state, run } = computerFixture(t);
  state.hasCursor = state.allowRun = true;
  state.registry = (name, args) => {
    assert.equal(name, 'get_window_state');
    assert.equal(args.include_screenshot, false);
    return {
      structuredContent: {
        pid: selected.pid,
        window_id: windowId,
        tree_markdown: state.controls,
        snapshot_id: 'saaaaaaaa',
        elements: [
          {
            element_index: 1,
            element_token: 'saaaaaaaa:1',
            role: 'entry',
            frame: { x: -200, y: 45, w: 120, h: 30 },
          },
        ],
      },
    };
  };
  const { view } = await run({ action: 'observe' });
  const clicked = await run({ action: 'click', view, name: 'Note' });
  assert.equal(clicked.status, 'executed');
  assert.deepEqual(state.writes, [{ click: { row: 1 } }]);
  assert.deepEqual(state.cursorMarks, [{ kind: 'click', screenX: -140, screenY: 60 }]);
});
test('disabled, cancelled, foreground and stale actions never draw a background cursor', async (t) => {
  for (const scenario of ['disabled', 'cancelled', 'foreground', 'stale']) {
    const { state, run } = computerFixture(t);
    state.hasCursor = state.allowRun = true;
    state.frame = pixelFrame;
    state.showCursor = scenario !== 'disabled';
    const { view } = await run({ action: 'observe' });
    if (scenario === 'cancelled') state.allow = false;
    if (scenario === 'stale') state.controls = '- [1] entry "Changed"';
    const out = await run(
      scenario === 'disabled'
        ? { action: 'click', row: 1, view }
        : { action: 'hover', x: 0, y: 0, view },
    );
    assert.equal(
      out.status,
      scenario === 'cancelled' ? 'cancelled' : scenario === 'stale' ? 'stale_view' : 'executed',
    );
    assert.deepEqual(state.cursorMarks, []);
  }
});
