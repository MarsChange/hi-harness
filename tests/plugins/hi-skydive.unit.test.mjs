import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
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
import { LiveLedger } from '../../plugins/extensions/hi-skydive/dist/live/ledger.js';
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
const uniqueApp = {
  content: [
    {
      type: 'text',
      text: 'Apps with visible windows, frontmost first: [{"app":"Viewer","pid":77,"windows":[{"window_id":41,"title":"A"}]}]. Selected: none.',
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
    cursorEvents: [],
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
      let bound;
      return {
        async request(method, args) {
          if (method === 'resolveApp') {
            if (bound) throw Error('disconnected');
            if (args.activate) {
              state.open = args.open;
              state.activated = args.app;
              state.apps = state.restored;
            }
            return { pids: state.pids ?? [selected.pid], ...state.resolve?.(args) };
          }
          if (method === 'boundApp') {
            assert.ok(bound?.automatic && bound.agent);
            assert.deepEqual(args, {
              ...selected,
              bundle: appIdentity.bundle,
              activate: !!args.activate,
            });
            return { pids: [selected.pid], ...state.resolve(args) };
          }
          if (method === 'startDesktop') {
            state.desktop = true;
            return { ready: true };
          }
          if (method === 'ocr' && state.ocr) {
            return state.ocr(args);
          }
          if (method === 'sameRegion' && state.sameRegion) return state.sameRegion(args);
          if (method === 'overlay' && state.overlay) return state.overlay(args);
          if (method === 'start') {
            state.chooser.push(args);
            if (state.cancel) return { cancelled: true };
            bound = args;
            if (args.taskCursor && state.hasCursor) state.cursorEvents.push('start');
            return {
              pid: selected.pid,
              window: windowId,
              allowRun: state.allowRun,
              cursor: state.hasCursor,
              taskCursor: args.taskCursor && state.hasCursor,
            };
          }
          if (method === 'finishCursor') {
            assert.ok(bound?.taskCursor && state.hasCursor);
            state.cursorEvents.push('finish');
            return {};
          }
          if (method === 'followWindow' && state.follow) {
            assert.ok(bound?.automatic && bound.followWindows && bound.shareImage);
            return state.follow(args);
          }
          if (method === 'validate' && state.offscreen) return { error: 'window_not_ready' };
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
        close() {
          if (bound?.taskCursor && state.hasCursor) state.cursorEvents.push('close');
        },
        notify(method, params) {
          assert.equal(method, 'cursor');
          state.cursorMarks.push(params);
        },
      };
    },
    driver(reviewedPid, lost) {
      state.disconnected = lost;
      state.connections = (state.connections ?? 0) + 1;
      if (reviewedPid !== undefined) state.reviewed.push(reviewedPid);
      const driver = new Driver(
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
              if (args.select !== undefined) {
                assert.equal(args.select, selected.pid);
                (state.bindings ??= []).push(args.select);
              }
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
            if (state.panelRead && args.window !== windowId)
              return state.panelRead(args.window, ++state.view);
            assert.equal(args.window, windowId);
            state.reads++;
            if (state.unavailableReads?.includes(state.reads)) {
              return {
                ...result(
                  null,
                  { window: null, source: null },
                  state.unavailableReason ??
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
            if (state.liveBounds)
              snapshot.content.unshift({
                type: 'text',
                text: 'Windows: ' + JSON.stringify({ [windowId]: { bounds: state.liveBounds } }),
              });
            return snapshot;
          },
          close() {},
          notify() {},
        },
        reviewedPid,
      );
      driver.surface = async (...args) => {
        assert.ok(state.surface, 'A native surface requires a test fixture');
        return state.surface(...args);
      };
      return driver;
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
      state.direct,
      undefined,
      state.access,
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
test('a Stage Manager thumbnail is restored and the same window must settle before reading', async (t) => {
  const { run, state } = computerFixture(t);
  state.autoSelect = true;
  state.apps = state.restored = uniqueApp;
  let polls = 0;
  state.resolve = () => {
    if (!state.activated) return { thumbnails: [windowId] };
    return { sizes: { [windowId]: ++polls < 3 ? [312, 225] : [800, 552] } };
  };
  const result = await run({ action: 'observe', app: 'Viewer' });
  assert.equal(state.activated, 'Viewer');
  assert.equal(state.open, undefined);
  assert.ok(polls >= 4);
  assert.equal(result.status, 'observed');
  assert.equal(state.chooser.length, 1);
  assert.equal(state.reads, 1);
});
test('opening an app needs an explicit name and human origin and cannot follow another process', async (t) => {
  const { state, run } = computerFixture(t);
  const observe = { action: 'observe', app: 'Viewer', open: true };
  assert.equal((await run({ action: 'observe', open: true })).status, 'invalid_input');
  assert.equal((await run({ ...observe, vision: 'true' })).status, 'invalid_input');
  assert.equal(
    (await run(observe, { goalSession: true, trigger: { kind: 'session' } })).status,
    'interactive_run_required',
  );
  assert.equal(state.activated, undefined);
  state.restored = uniqueApp;
  state.resolve = (args) => (args.open ? {} : { pids: [999] });
  assert.equal((await run(observe)).status, 'target_lost');
  assert.equal(state.open, true);
  assert.equal(state.chooser.length, 0);
  assert.equal(state.reads, 0);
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
test('long window views preserve complete rows while app menus and oversized individual inputs stay restricted', async (t) => {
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
  assert.equal(next.controls, state.controls);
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
function chatFixture(t) {
  const fixture = computerFixture(t);
  const { state, computer } = fixture;
  state.autoSelect = state.allowRun = true;
  state.restored = state.apps = uniqueApp;
  const pixels = Buffer.from(pixelFrame.data, 'base64');
  pixels.writeUInt32BE(384, 16);
  pixels.writeUInt32BE(192, 20);
  state.frame = { ...pixelFrame, data: pixels.toString('base64') };
  state.registry = (name, args) => {
    assert.equal(name, 'get_window_state');
    assert.equal(args.display_only, true);
    assert.equal(args.pid, selected.pid);
    assert.equal(args.window_id, windowId);
    return {
      content: [jpeg],
      structuredContent: {
        window_id: windowId,
        pid: selected.pid,
        display_only: true,
        screenshot_frame_valid: true,
        screenshot_width: 1600,
        screenshot_height: 800,
        screenshot_mime_type: jpeg.mimeType,
      },
    };
  };
  state.ocr = ({ region }) => ({
    width: 1600,
    height: 800,
    cropWidth: region ? 800 : 1600,
    cropHeight: region ? 400 : 800,
    truncated: false,
    lines: [
      { text: '文件传输助手', x: 0.125, y: 0.125, width: 0.25, height: 0.25, confidence: 0.95 },
    ],
  });
  const inspect = (query, runId = 'one') =>
    computer.inspectBound(
      { runId, origin: { conversationId: 'main', runId, trigger: { kind: 'human' } } },
      false,
      'a'.repeat(64),
      query,
    );
  return { ...fixture, inspect };
}
test('Drive requires separate consent and a human run and releases stale views on app switches', async (t) => {
  const { state, run } = chatFixture(t);
  const images = [];
  const open = { action: 'open_app', app: 'Viewer' };
  assert.equal((await run(open)).status, 'drive_required');
  assert.equal((await run({ action: 'observe', scope: 'desktop' })).status, 'drive_required');
  assert.equal(state.chooser.length, 0);
  state.access = { drive: true, attachImage: (image) => images.push(image) };
  assert.equal(
    (await run(open, { goalSession: true, trigger: { kind: 'session' } })).status,
    'drive_required',
  );
  state.direct = false;
  assert.equal((await run(open)).status, 'drive_required');
  state.direct = true;
  assert.equal((await run({ action: 'switch_display', displayId: 0 })).status, 'invalid_input');
  assert.equal((await run({ action: 'open_app' })).status, 'invalid_input');
  const observed = await run(open, { goalSession: true });
  assert.equal(observed.vision.imageAttached, true);
  assert.equal(images.length, 1);
  assert.doesNotMatch(JSON.stringify(observed), /base64/);
  const result = await run(
    { action: 'insert', text: 'Test', view: observed.view },
    { goalSession: true },
  );
  assert.equal(result.verifyEffect, true);
  assert.equal(result.vision.imageAttached, true);
  assert.equal(images.length, 2);
  const focus = await run(
    { action: 'focus_window', app: 'Viewer', title: 'A' },
    { goalSession: true },
  );
  assert.equal(focus.status, 'observed');
  assert.equal(
    (await run({ action: 'key', key: 'enter', view: result.view }, { goalSession: true })).status,
    'stale_view',
  );
  assert.equal(state.writes.length, 1);
});
const appIdentity = { pid: selected.pid, bundle: 'test.chat' };
const standardWindow = { window: windowId, title: 'A', width: 800, height: 552, standard: true };
function cgWindow(id, width = 800, height = 552) {
  return {
    window_id: id,
    pid: selected.pid,
    app_name: 'Viewer',
    layer: 0,
    is_on_screen: true,
    title: id === windowId ? 'A' : 'B',
    bounds: { x: 0, y: 40, width, height },
  };
}
function appWindows(state, ax, cg) {
  const registry = state.registry;
  state.access = { ...state.access, drive: true };
  state.resolve = () => ({ bundle: appIdentity.bundle, active: true });
  state.registry = (name, args) => {
    if (name !== 'list_windows') return registry(name, args);
    assert.deepEqual(args, { pid: selected.pid, on_screen_only: false });
    return { structuredContent: { windows: cg() } };
  };
  state.raises = [];
  state.surface = (method, args) => {
    if (method === 'windows') {
      assert.deepEqual(args, appIdentity);
      return { ...appIdentity, windows: ax() };
    }
    assert.equal(method, 'restore');
    assert.deepEqual(args, { ...appIdentity, window: windowId });
    state.raises.push(args.window);
    return { pid: args.pid, window: args.window };
  };
}
test('Drive restores only the same bundle, PID and minimized AX window absent from CG', async (t) => {
  const { state, run } = chatFixture(t);
  const empty = {
    content: [
      { type: 'text', text: 'Apps with visible windows, frontmost first: []. Selected: none.' },
    ],
  };
  state.restored = state.apps = empty;
  appWindows(
    state,
    () => [
      { ...standardWindow, minimized: !state.raises.length },
      { ...standardWindow, window: 43, title: 'B', focused: !state.raises.length },
    ],
    () => {
      if (!state.raises.length) return [cgWindow(43)];
      state.apps = uniqueApp;
      return [cgWindow(windowId), cgWindow(43)];
    },
  );
  const result = await run({ action: 'restore_window', app: 'Viewer', title: 'A' });
  assert.equal(result.status, 'observed');
  assert.equal(result.vision.imageAttached, undefined);
  assert.deepEqual(state.raises, [windowId]);
  assert.equal(state.open, undefined);
  assert.equal(state.writes.length, 0);
});
test('task open waits for active Stage Manager tiles and ignores auxiliary window churn', async (t) => {
  const { state, run } = liveFixture(t, ({ fast }) => (fast ? 'done "found"' : verified));
  let polls = 0;
  appWindows(
    state,
    () => [{ ...standardWindow, main: true }],
    () => [
      ++polls <= 3 ? cgWindow(windowId, 217, 147) : cgWindow(windowId),
      cgWindow(100 + polls, 800, 40),
    ],
  );
  const result = await run({ ...taskInput, open: true });
  assert.equal(result.status, 'completed');
  assert.ok(polls >= 5);
  assert.deepEqual(
    state.chooser[0].windows.map((w) => w.window),
    [windowId],
  );
  assert.equal(state.writes.length, 0);
});
test('a window that shrinks to a Stage Manager tile after selection cannot receive input', async (t) => {
  const { state, run } = chatFixture(t);
  appWindows(
    state,
    () => [standardWindow],
    () => [cgWindow(windowId)],
  );
  const first = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(first.status, 'observed');
  state.liveBounds = { width: 92, height: 111 };
  const denied = await run({ action: 'key', key: 'enter', view: first.view });
  assert.equal(denied.status, 'window_not_ready');
  assert.equal(denied.stage, 'controls');
  assert.equal(denied.view, undefined);
  assert.equal(state.reservations, 0);
  assert.equal(state.writes.length, 0);
  assert.equal((await run({ action: 'list_windows', app: 'Viewer' })).status, 'listed');
});

test('mid-turn recovery checks the original ID and pixels before any input', async (t) => {
  for (const scenario of ['same', 'changed', 'replaced']) {
    const { state, run } = chatFixture(t);
    const currentID = () => (state.liveBounds && scenario === 'replaced' ? 42 : windowId);
    appWindows(
      state,
      () => [{ ...standardWindow, window: currentID(), focused: true }],
      () => [state.liveBounds ? cgWindow(currentID(), 92, 111) : cgWindow(currentID())],
    );
    const first = await run({ action: 'open_app', app: 'Viewer' });
    assert.equal(first.status, 'observed');
    state.liveBounds = { width: 92, height: 111 };
    const surface = state.surface;
    state.surface = (method, args) => {
      const result = surface(method, args);
      if (method === 'restore') {
        delete state.liveBounds;
        if (scenario === 'changed') {
          const bytes = Buffer.from(state.frame.data, 'base64');
          bytes[bytes.length - 1] ^= 1;
          state.frame = { ...state.frame, data: bytes.toString('base64') };
        }
      }
      return result;
    };
    const action = await run({ action: 'key', key: 'enter', view: first.view });
    assert.equal(
      action.status,
      { same: 'executed', changed: 'stale_view', replaced: 'target_lost' }[scenario],
    );
    assert.deepEqual(state.raises, scenario === 'replaced' ? [] : [windowId]);
    assert.equal(state.writes.length, scenario === 'same' ? 1 : 0);
    assert.equal(state.chooser.length, 1);
  }
});

test('an offscreen AX target must return to the same grant before a row click', async (t) => {
  const { state, run } = liveFixture(t, ({ turn, fast }) => {
    if (turn === 1) {
      state.offscreen = true;
      return 'click_row 1';
    }
    return fast ? 'done "selected"' : verified;
  });
  state.controls = '- [1] AXButton "Inbox"';
  appWindows(
    state,
    () => [standardWindow],
    () => (state.offscreen ? [] : [cgWindow(windowId)]),
  );
  const surface = state.surface;
  state.surface = (method, args) => {
    const result = surface(method, args);
    if (method === 'restore') state.offscreen = false;
    return result;
  };
  const result = await run({ ...taskInput, goal: 'Select Inbox' });
  assert.equal(result.status, 'completed');
  assert.deepEqual(state.raises, [windowId]);
  assert.deepEqual(state.writes, [{ click: { row: 1 } }]);
  assert.equal(state.chooser.length, 1);
});

test('task observation restores only the bound window when it shrinks after an AX click', async (t) => {
  for (const change of ['before', 'during', 'replaced', 'persistent']) {
    const { state, run, frames } = liveFixture(t, ({ turn }) => {
      if (turn === 1) return 'click_row 1';
      if (turn === 2) {
        if (change !== 'during') shrink();
        return 'vision';
      }
      return 'pause "checked"';
    });
    const shrink = () => (state.liveBounds = { width: 92, height: 111 });
    const current = () => (state.liveBounds && change === 'replaced' ? 42 : windowId);
    state.controls = state.nextControls = '- [1] AXTextField "Search"';
    state.sent = true;
    appWindows(
      state,
      () => [{ ...standardWindow, window: current() }],
      () => [
        state.liveBounds && !state.raises.length
          ? cgWindow(current(), 92, 111)
          : cgWindow(current()),
      ],
    );
    const surface = state.surface,
      ocr = state.ocr;
    state.surface = (method, args) => {
      const result = surface(method, args);
      if (method === 'restore' && change !== 'persistent') delete state.liveBounds;
      return result;
    };
    state.ocr = (args) => {
      if (change === 'during' && !state.raises.length) shrink();
      return ocr(args);
    };
    const result = await run({ ...taskInput, goal: 'Search for Example' });
    const recovered = change === 'before' || change === 'during';
    assert.equal(
      result.reason,
      recovered ? 'model_pause' : change === 'replaced' ? 'target_lost' : 'window_not_ready',
      change,
    );
    assert.equal(frames.filter((f) => f.image).length, recovered ? 1 : 0);
    assert.deepEqual(state.raises, change === 'replaced' ? [] : [windowId]);
    assert.deepEqual(state.writes, [{ click: { row: 1 } }]);
    assert.equal(state.chooser.length, 1);
  }
});

test('a failed mid-task restore reports the stage and safe cause without reserving input', async (t) => {
  const { state, run } = liveFixture(t, () => {
    state.liveBounds = { width: 92, height: 111 };
    return 'click 400 200';
  });
  appWindows(
    state,
    () => [standardWindow],
    () => [cgWindow(windowId)],
  );
  state.resolve = () => {
    if (state.liveBounds) throw Error('disconnected');
    return { bundle: appIdentity.bundle, active: true };
  };
  const result = await run(taskInput);
  assert.equal(result.reason, 'unavailable');
  assert.equal(result.stage, 'restore');
  assert.equal(result.cause, 'disconnected');
  assert.equal(result.lastDispatch, 'unattempted');
  assert.equal(state.reservations, 0);
  assert.deepEqual(state.writes, []);
});

test('a thumbnail returned during high-resolution capture is never attached or used for OCR', async (t) => {
  const { state, run } = chatFixture(t);
  const get = state.registry;
  let attached = 0;
  state.registry = (...args) => {
    const result = get(...args);
    result.structuredContent.window_bounds = { width: 92, height: 111 };
    return result;
  };
  state.access = { attachImage: () => attached++ };
  appWindows(
    state,
    () => [standardWindow],
    () => [cgWindow(windowId)],
  );
  const result = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(result.status, 'window_not_ready');
  assert.equal(result.stage, 'vision');
  assert.equal(result.view, undefined);
  assert.equal(attached, 0);
  assert.equal(state.writes.length, 0);
});

test('application selection follows AX focus, then main, without guessing between documents', async (t) => {
  for (const preference of ['focused', 'main', 'neither']) {
    const { state, run } = chatFixture(t);
    appWindows(
      state,
      () => [
        { ...standardWindow, window: 42, title: 'B', main: preference === 'focused' },
        { ...standardWindow, [preference]: true },
      ],
      () => [cgWindow(42), cgWindow(windowId)],
    );
    const result = await run({ action: 'observe', app: 'Viewer' });
    if (preference === 'neither') {
      assert.equal(result.status, 'ambiguous_target');
      assert.equal(state.chooser.length, 0);
    } else {
      assert.equal(result.status, 'observed');
      assert.deepEqual(
        state.chooser[0].windows.map((w) => w.window),
        [windowId],
      );
    }
    assert.equal(state.raises.length, 0);
  }
});
test('app discovery finds running apps without visible windows and filters installed names without launching', async (t) => {
  const { state, run } = chatFixture(t);
  assert.equal((await run({ action: 'list_apps' })).status, 'drive_required');
  state.access = { drive: true };
  assert.equal((await run({ action: 'list_apps', open: true })).status, 'invalid_input');
  state.registry = (name, args) => {
    assert.equal(name, 'list_apps');
    assert.deepEqual(args, {});
    return {
      structuredContent: {
        apps: [
          {
            name: 'Hidden Viewer',
            bundle_id: 'test.viewer',
            running: true,
            active: false,
            pid: 7,
            launch_path: '/private/app',
          },
          { name: 'Notes', bundle_id: 'test.editor', running: false, last_used: 'private' },
        ],
      },
    };
  };
  assert.deepEqual((await run({ action: 'list_apps' })).apps, [
    { name: 'Hidden Viewer', bundleId: 'test.viewer', running: true, active: false },
  ]);
  assert.deepEqual((await run({ action: 'list_apps', app: 'EDITOR' })).apps, [
    { name: 'Notes', bundleId: 'test.editor', running: false, active: false },
  ]);
  state.resolve = ({ app, activate, lookupInstalled }) => {
    assert.equal(activate, false);
    if (app === '笔记本' && lookupInstalled) return { bundle: 'test.editor', pids: [] };
    return app === '预览工具' ? { bundle: 'test.viewer' } : {};
  };
  assert.deepEqual((await run({ action: 'list_apps', app: '笔记本' })).apps, [
    { name: 'Notes', bundleId: 'test.editor', running: false, active: false },
  ]);
  assert.deepEqual((await run({ action: 'list_apps', app: '预览工具' })).apps, [
    { name: 'Hidden Viewer', bundleId: 'test.viewer', running: true, active: false },
  ]);
  assert.equal(state.activated, undefined);
  assert.equal(state.chooser.length, 0);
  assert.equal(state.reads, 0);
});
test('hidden apps are unhidden by PID before AX discovery and never reopened as empty', async (t) => {
  const { state, run } = chatFixture(t);
  let hidden = true;
  appWindows(
    state,
    () => (hidden ? [] : [{ ...standardWindow, focused: true }]),
    () => [cgWindow(windowId)],
  );
  state.resolve = ({ pid, activate, open }) => {
    if (activate) {
      assert.equal(open, undefined);
      assert.equal(pid, selected.pid);
      hidden = false;
    }
    return { ...appIdentity, active: !hidden, hidden };
  };
  assert.equal((await run({ action: 'observe', app: 'Viewer' })).status, 'observed');
  assert.equal(hidden, false);
  assert.deepEqual(state.raises, []);
  assert.equal(state.chooser.length, 1);
});
test('scoped inventory lists minimized and off-Space windows without activating or granting access', async (t) => {
  const { state, run } = chatFixture(t);
  appWindows(
    state,
    () => [
      { ...standardWindow, minimized: true },
      { ...standardWindow, window: 42, title: 'B', main: true },
      { ...standardWindow, window: 43, title: 'Floating', standard: false },
    ],
    () => [{ ...cgWindow(42), on_current_space: false }, cgWindow(43)],
  );
  const list = await run({ action: 'list_windows', app: 'Viewer' });
  assert.equal(list.status, 'listed');
  assert.equal(list.running, true);
  assert.deepEqual(
    list.windows.map((w) => [w.window, w.minimized, w.main, w.ready]),
    [
      [windowId, true, false, false],
      [42, false, true, false],
    ],
  );
  assert.equal(state.activated, undefined);
  assert.deepEqual(state.raises, []);
  assert.equal(state.chooser.length, 0);
  assert.equal(state.reads, 0);
});
test('open refreshes an inactive CG-only inventory before selecting among same-title windows', async (t) => {
  for (const moved of [false, true]) {
    const { state, run } = chatFixture(t);
    let reopens = 0;
    appWindows(
      state,
      () => (reopens ? [{ ...standardWindow, focused: true }] : []),
      () => [
        { ...cgWindow(42, 200, 390), title: 'A', is_on_screen: false },
        { ...cgWindow(windowId), is_on_screen: !!reopens },
      ],
    );
    state.resolve = ({ pid, open }) => {
      if (pid && open) {
        assert.equal(pid, selected.pid);
        reopens++;
      }
      return {
        bundle: reopens && moved ? 'another.bundle' : appIdentity.bundle,
        active: !!reopens,
      };
    };
    const output = await run({ action: 'open_app', app: 'Viewer' });
    assert.equal(output.status, moved ? 'target_lost' : 'observed');
    assert.equal(reopens, 1);
    assert.deepEqual(
      state.chooser.flatMap((c) => c.windows.map((w) => w.window)),
      moved ? [] : [windowId],
    );
    assert.equal(state.writes.length, 0);
  }
});

test('a true small window and a sparse AX application can each be observed', async (t) => {
  for (const sparse of [true, false]) {
    const { state, run } = chatFixture(t);
    appWindows(
      state,
      () => (sparse ? [] : [{ ...standardWindow, width: 210, height: 140 }]),
      () => [
        sparse ? cgWindow(windowId) : cgWindow(windowId, 210, 140),
        { ...cgWindow(88), kind: 'passive_popup' },
        { ...cgWindow(89), pid: 999 },
        { ...cgWindow(90), layer: 12 },
      ],
    );
    assert.equal((await run({ action: 'observe', app: 'Viewer' })).status, 'observed');
    assert.deepEqual(
      state.chooser[0].windows.map((w) => w.window),
      [windowId],
    );
    assert.deepEqual(state.raises, []);
  }
});
test('duplicate exact titles stay ambiguous even if one of the documents has focus', async (t) => {
  const { state, run } = chatFixture(t);
  appWindows(
    state,
    () => [
      { ...standardWindow, focused: true },
      { ...standardWindow, window: 42 },
    ],
    () => [cgWindow(windowId), cgWindow(42)],
  );
  assert.equal(
    (await run({ action: 'focus_window', app: 'Viewer', title: 'A' })).status,
    'ambiguous_target',
  );
  assert.deepEqual(state.raises, []);
  assert.equal(state.chooser.length, 0);
});
test('an automatic open reopens a running app with no windows once, before binding a window', async (t) => {
  const { state, run } = chatFixture(t);
  let reopens = 0;
  appWindows(
    state,
    () => (reopens ? [{ ...standardWindow, focused: true }] : []),
    () => (reopens ? [cgWindow(windowId)] : []),
  );
  state.resolve = ({ open, pid }) => {
    if (open && pid === selected.pid) reopens++;
    return { ...appIdentity, active: true };
  };
  assert.equal((await run({ action: 'open_app', app: 'Viewer' })).status, 'observed');
  assert.equal(reopens, 1);
  assert.equal(state.chooser.length, 1);
});
test('a changed bundle or mismatched restore receipt cannot authorize a replacement window', async (t) => {
  for (const changed of ['bundle', 'receipt']) {
    const { state, run } = chatFixture(t);
    appWindows(
      state,
      () => [{ ...standardWindow, minimized: true }],
      () => [],
    );
    if (changed === 'bundle')
      state.resolve = () => ({ bundle: state.raises.length ? 'another.app' : appIdentity.bundle });
    else {
      const request = state.surface;
      state.surface = (method, args) =>
        method === 'restore' ? { pid: args.pid, window: 999 } : request(method, args);
    }
    assert.equal((await run({ action: 'restore_window', app: 'Viewer' })).status, 'target_lost');
    assert.equal(state.chooser.length, 0);
    assert.equal(state.reads, 0);
  }
});
test('a window replaced during a Space switch cannot inherit the observation', async (t) => {
  const { state, run } = chatFixture(t);
  appWindows(
    state,
    () => [{ ...standardWindow, main: true, window: state.raises.length ? 99 : windowId }],
    () =>
      state.raises.length ? [cgWindow(99)] : [{ ...cgWindow(windowId), on_current_space: false }],
  );
  assert.equal((await run({ action: 'focus_window', app: 'Viewer' })).status, 'target_lost');
  assert.deepEqual(state.raises, [windowId]);
  assert.equal(state.chooser.length, 0);
  assert.equal(state.reads, 0);
});
test('desktop views use point coordinates, isolate alternate displays and reject stale keyboard input', async (t) => {
  const { state, run } = chatFixture(t);
  const images = [];
  state.access = { drive: true, attachImage: (image) => images.push(image) };
  state.desktopFrame = { width: 800, height: 400, primary: 2 };
  state.surface = async (method, { displayId = 2 }) => {
    assert.equal(method, 'display');
    return {
      displayId,
      primary: displayId === 2,
      displays: [
        { id: 2, x: 0, y: 0, width: 800, height: 400 },
        { id: 4, x: -800, y: 0, width: 800, height: 400 },
      ],
      displayWidth: 800,
      displayHeight: 400,
      width: 1600,
      height: 800,
      image: 'data:image/jpeg;base64,' + jpeg.data,
    };
  };
  const list = await run({ action: 'list_windows', app: 'Viewer' });
  assert.deepEqual(list.windows, [{ app: 'Viewer', window: windowId, title: 'A' }]);
  const desktop = await run({ action: 'observe', scope: 'desktop' });
  assert.equal(desktop.status, 'observed');
  assert.deepEqual(desktop.desktopFrame, { width: 800, height: 400 });
  assert.deepEqual(desktop.lines[0].point, { x: 200, y: 100 });
  assert.equal(images.length, 1);
  assert.doesNotMatch(JSON.stringify(desktop), /base64/);
  const secondary = await run({ action: 'switch_display', displayId: 4 });
  assert.equal(secondary.displayId, 4);
  assert.equal(secondary.lines[0].point, undefined);
  assert.equal(secondary.desktopFrame, undefined);
  assert.equal(
    (await run({ action: 'click', scope: 'desktop', x: 50, y: 100, view: desktop.view })).status,
    'stale_view',
  );
  assert.equal(
    (await run({ action: 'key', key: 'enter', view: secondary.view })).status,
    'stale_view',
  );
  assert.equal(state.prompts.length, 0);
  assert.equal(state.writes.length, 0);
});
test('unavailable and protected displays fail closed without a model image', async (t) => {
  const { state, run } = chatFixture(t);
  const sent = [];
  state.access = { drive: true, attachImage: (url) => sent.push(url) };
  state.surface = () => ({ error: 'protected_app' });
  assert.equal((await run({ action: 'observe', scope: 'desktop' })).status, 'protected_app');
  assert.deepEqual(sent, []);
  assert.equal(state.writes.length, 0);
});
test('temporary empty window inventories during navigation retry only reads', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  state.unavailableReads = [1, 2, 5];
  state.unavailableReason =
    'authorized app has no visible windows. Observe again before deciding whether to retry.';
  const first = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(first.status, 'observed');
  const typed = await run({ action: 'insert', text: 'draft', view: first.view });
  assert.equal(typed.status, 'executed');
  assert.equal(typed.verifyEffect, true);
  assert.equal(state.writes.length, 1);
  assert.equal(state.chooser.length, 1);
});
test('a stopped Live selection after a Space switch rebinds only the same PID for a read', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true, shareImages: true };
  state.unavailableReason = 'authorized app has no visible windows. Use apps to select an app.';
  state.unavailableReads = [1];
  const first = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(first.status, 'observed');
  assert.equal(first.vision.aligned, true);
  assert.equal(state.chooser.length, 1);
  assert.deepEqual(state.bindings, [selected.pid, selected.pid]);
  assert.equal(state.writes.length, 0);
  const status = await run({ action: 'status' });
  assert.equal(status.driver, 'available');
  assert.equal(status.taskAvailable, false);
  assert.equal(status.taskUnavailableReason, 'visual_model_unavailable');
  assert.equal(status.imageAvailable, false);
  assert.equal(status.imageUnavailableReason, 'tool_image_unsupported');
  assert.match(status.help, /individual calls/);
  state.access.attachImage = () => {};
  const attached = await run({ action: 'status' });
  assert.equal(attached.imageAvailable, true);
  assert.equal(attached.taskAvailable, false);
  assert.equal(attached.imageUnavailableReason, undefined);
});

test('exhausted window recovery permits inventory in the same run without replaying input', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  state.unavailableReason = 'authorized app has no visible windows. Use apps to select an app.';
  state.unavailableReads = [1, 2, 3];
  const opened = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(opened.status, 'window_not_ready');
  assert.equal(opened.view, undefined);
  assert.equal(state.reads, 3);
  state.registry = (name) => {
    assert.equal(name, 'list_apps');
    return { structuredContent: { apps: [{ name: 'Viewer', running: true }] } };
  };
  assert.equal((await run({ action: 'list_apps', app: 'Viewer' })).status, 'listed');
  assert.equal(state.writes.length, 0);
});

test('a redraw during OCR discards its first image while preserving the single window grant', async (t) => {
  const { state, run } = chatFixture(t);
  const images = [];
  state.access = { drive: true, attachImage: (url) => images.push(url) };
  const recognize = state.ocr;
  let reads = 0;
  state.ocr = (args) => {
    const result = recognize(args);
    if (++reads === 1) {
      const bytes = Buffer.from(state.frame.data, 'base64');
      bytes[bytes.length - 1] ^= 1;
      state.frame = { ...state.frame, data: bytes.toString('base64') };
      result.lines[0].text = 'old';
    }
    return result;
  };
  const result = await run({ action: 'observe', app: 'Viewer', vision: true });
  assert.equal(result.vision.aligned, true);
  assert.equal(result.vision.lines[0].text, '文件传输助手');
  assert.equal(reads, 2);
  assert.equal(images.length, 1);
  assert.equal(state.chooser.length, 1);
  assert.equal(state.writes.length, 0);
});
test('Drive can inspect the inventory after a missing app but cannot reopen after cancellation', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  state.pids = [];
  assert.equal((await run({ action: 'open_app', app: 'Viewer' })).status, 'app_not_found');
  assert.equal((await run({ action: 'list_windows' })).status, 'listed');
  state.pids = [selected.pid];
  state.cancel = true;
  assert.equal((await run({ action: 'focus_window', app: 'Viewer' })).status, 'cancelled');
  assert.equal((await run({ action: 'list_windows' })).status, 'stopped');
  assert.equal(state.writes.length, 0);
});
test('a changed visual frame blocks Enter even when the AX tree is unchanged', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  const first = await run({ action: 'open_app', app: 'Viewer' });
  assert.equal(first.vision.aligned, true);
  const bytes = Buffer.from(state.frame.data, 'base64');
  bytes[bytes.length - 1] ^= 1;
  state.frame = { ...state.frame, data: bytes.toString('base64') };
  assert.equal((await run({ action: 'key', key: 'enter', view: first.view })).status, 'stale_view');
  assert.equal(state.writes.length, 0);
  assert.equal(state.reservations, 0);
});
test('focus refuses an ambiguous AX target and does not reuse an existing thumbnail', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  state.restored = apps;
  state.resolve = () => ({ bundle: 'test.chat' });
  state.surface = () => ({ error: 'ambiguous_target' });
  assert.equal(
    (await run({ action: 'focus_window', app: 'Viewer', title: 'A' })).status,
    'ambiguous_target',
  );
  assert.equal(state.chooser.length, 0);
  assert.equal(state.writes.length, 0);
});
test('a desktop-only view needs approval and is consumed by a single scaled click', async (t) => {
  const { state, run } = chatFixture(t);
  state.access = { drive: true };
  state.desktopFrame = { width: 800, height: 400, primary: 2 };
  state.surface = () => ({
    displayId: 2,
    primary: true,
    displays: [{ id: 2, x: 0, y: 0, width: 800, height: 400 }],
    displayWidth: 800,
    displayHeight: 400,
    width: 1600,
    height: 800,
    image: 'data:image/jpeg;base64,' + jpeg.data,
  });
  state.registry = (name, args) => {
    assert.equal(state.prompts.length, 1);
    if (name === 'get_desktop_state')
      return {
        structuredContent: {
          display: 'primary',
          screen_width: 800,
          screen_height: 400,
          screenshot_width: 400,
          screenshot_height: 200,
          capture_id: 'test',
        },
      };
    state.writes.push({ name, args });
    return { content: [], structuredContent: { effect: 'unverifiable' } };
  };
  const observed = await run({ action: 'observe', scope: 'desktop' });
  const click = {
    action: 'click',
    scope: 'desktop',
    ...observed.lines[0].point,
    view: observed.view,
  };
  const result = await run(click);
  assert.equal(result.status, 'sent');
  assert.notEqual(result.view, observed.view);
  assert.equal((await run(click)).status, 'stale_view');
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].args.x, 100);
  assert.equal(state.writes[0].args.y, 50);
  assert.equal(state.chooser.length, 0);
});
test('a visual read and filtered inspection reuse the task grant and map a crop to the latest click view', async (t) => {
  const { run, state, inspect } = chatFixture(t);
  const opened = await run({ action: 'observe', app: 'Viewer', open: true, vision: true });
  assert.equal(opened.status, 'observed');
  assert.equal(state.open, true);
  assert.deepEqual(opened.vision.lines[0].point, { x: 96, y: 48 });
  assert.equal((await inspect({ app: 'Other' })).status, 'different_target');
  assert.equal((await inspect({}, 'other')).status, 'busy');
  const read = await inspect({
    app: 'Viewer',
    text: '文件传输助手',
    region: { x: 0.5, y: 0.25, width: 0.5, height: 0.5 },
  });
  assert.equal(read.status, 'ok');
  assert.equal(read.controls, undefined);
  assert.equal(read.aligned, true);
  assert.deepEqual(read.lines[0].point, { x: 240, y: 72 });
  assert.deepEqual(read.mapping, { left: 800, top: 200, scaleX: 0.24, scaleY: 0.24 });
  assert.doesNotMatch(JSON.stringify(read), /digest|base64|AXButton/);
  const click = { action: 'click', ...read.lines[0].point };
  assert.equal((await run({ ...click, view: opened.view })).status, 'stale_view');
  assert.equal((await run({ ...click, view: read.view })).status, 'executed');
  assert.equal(state.writes.length, 1);
  assert.equal(state.chooser.length, 1);
  assert.equal(state.prompts.length, 0);
  await run({ action: 'stop' });
  assert.equal((await inspect({})).status, 'stopped');
});
test('changed controls during recognition suppress OCR points and a read does not elevate task permissions', async (t) => {
  const { run, state, inspect } = chatFixture(t);
  state.autoSelect = state.allowRun = false;
  const opened = await run({ action: 'observe', app: 'Viewer' });
  const recognize = state.ocr;
  state.ocr = (args) => {
    state.controls = '- [0] AXWindow "Different conversation"';
    return recognize(args);
  };
  const read = await inspect({ text: '文件传输助手' });
  assert.equal(read.aligned, false);
  assert.equal(read.lines[0].point, undefined);
  assert.equal((await run({ action: 'key', view: read.view, key: 'enter' })).status, 'stale_view');
  assert.equal(state.prompts.length, 0);
  assert.equal((await run({ action: 'click', view: opened.view, row: 0 })).status, 'stale_view');
  assert.equal(state.chooser.length, 1);
  assert.equal(state.writes.length, 0);
});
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
test('typed click receipts preserve explicit counts and reject inconsistent delivery evidence', async (t) => {
  for (const action of ['click', 'double_click', 'right_click']) {
    const { run, state } = computerFixture(t);
    const { view } = await run({ action: 'observe' });
    const requestedCount = action === 'double_click' ? 2 : 1;
    const invalid = action === 'right_click';
    const click = {
      requestedCount: invalid ? 2 : requestedCount,
      delivery: 'pointer',
      dispatch: 'verified',
      axOutcomeUnknown: false,
      title: 'private',
    };
    state.batch = (actions, id) => {
      state.writes.push(...actions);
      return result(
        id,
        { ...executed, timeline: { steps: [{ action, ok: true, click }] } },
        '1. ' + action + ' ok',
      );
    };
    const output = await run({ action, view, row: 0 });
    assert.equal(output.status, invalid ? 'unknown_outcome' : 'executed');
    assert.equal(output.click.requestedCount, requestedCount);
    assert.equal(output.click.dispatch, invalid ? 'unknown' : 'verified');
    assert.equal(output.click.requiresVerification, invalid);
    assert.equal(state.writes.length, 1);
    assert.doesNotMatch(JSON.stringify(output.click), /private/);
  }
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

const taskInput = {
  action: 'task',
  app: 'Viewer',
  goal: 'Open the fixture row and verify its heading',
};
function withAX(state) {
  const registry = state.registry;
  state.axReads = [];
  let last,
    revision = 0;
  state.registry = (name, args) => {
    if (name !== 'get_window_state' || args.include_screenshot !== false)
      return registry(name, args);
    assert.deepEqual(args, {
      pid: selected.pid,
      window_id: windowId,
      tree_format: 'both',
      include_accessibility_tree: true,
      include_screenshot: false,
      ...(args.since && { since: args.since }),
    });
    state.axReads.push(args.since);
    const snapshot_id = 's' + state.axReads.length.toString(16).padStart(8, '0');
    const unchanged = state.controls === last;
    if (!unchanged) revision++;
    last = state.controls;
    const reply =
      state.axReply?.(args, snapshot_id) ??
      (unchanged && args.since
        ? { since: args.since, since_status: 'no_change', tree_diff: 'no change', elements: [] }
        : { tree_markdown: state.controls });
    return {
      structuredContent: {
        pid: selected.pid,
        window_id: windowId,
        snapshot_id,
        ui_tree_revision: revision,
        ...reply,
      },
    };
  };
}

function liveFixture(t, decide) {
  const fixture = chatFixture(t),
    { state } = fixture;
  const registry = state.registry;
  state.registry = (...args) => {
    const r = registry(...args);
    // Minimal SOF metadata. The mocked local OCR operates on the same 1600x800 fixture.
    r.content = [
      {
        ...jpeg,
        data: Buffer.from([
          255,
          216,
          255,
          192,
          0,
          8,
          8,
          3,
          32,
          6,
          64,
          state.view % 256,
          255,
          217,
        ]).toString('base64'),
      },
    ];
    return r;
  };
  withAX(state);
  const frames = [];
  const inference = {
    signal: new AbortController().signal,
    async complete({ prompt, image, signal, onDelta }) {
      const {
        untrustedWindow,
        mode,
        goal,
        history,
        target,
        receipt,
        panelEvents,
        navigationEvidence,
      } = JSON.parse(prompt.split('\n\n').at(-1));
      frames.push({
        frame: untrustedWindow,
        image,
        mode,
        goal,
        history,
        target,
        receipt,
        panelEvents,
        navigationEvidence,
      });
      const text = await decide({
        frame: untrustedWindow,
        mode,
        state,
        fast: !!onDelta,
        signal,
        turn: frames.length,
      });
      onDelta?.(text.slice(0, 3));
      onDelta?.(text.slice(3));
      return { text, usage: { inputTokens: 6, outputTokens: 2 } };
    },
  };
  state.access = { drive: true, shareImages: true, inference };
  return { ...fixture, frames, inference };
}
const verified = JSON.stringify({
  goal_met: true,
  keep_running: false,
  next_plan: '',
  user_reply: 'Verified',
});
test('a window task maps image pixels, reuses one grant, and reviews the new frame without exposing it', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
    fast
      ? turn === 1
        ? 'scroll 400 200 0 3'
        : turn === 2
          ? 'click 1200 400'
          : 'done "found"'
      : verified,
  );
  state.hasCursor = state.sent = true;
  const result = await run(taskInput, { goalSession: true });
  assert.deepEqual(state.cursorEvents, ['start', 'finish', 'close']);
  assert.deepEqual(
    state.cursorMarks.map((mark) => mark.kind),
    ['scroll', 'click'],
  );
  assert.equal(result.status, 'completed');
  assert.equal(result.lastDispatch, 'sent');
  assert.equal(result.actions, 2);
  assert.equal(result.summary, 'Verified');
  assert.deepEqual(result.usage, { tokens: 32, calls: 4, measured: 4 });
  assert.deepEqual(
    frames.map((row) => row.frame.seq),
    [1, 2, 3, 3],
  );
  assert.equal(new Set(frames.map((row) => row.image)).size, 3);
  assert.equal(state.chooser.length, 1);
  assert.deepEqual(state.writes, [
    { scroll: { x: 96, y: 48, direction: 'down', amount: 3 } },
    { click: { point: [288, 96] } },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /base64|文件传输助手|controls|view"/);
  assert.equal((await run(taskInput, { goalSession: true })).status, 'stopped');
});
test('disabling the task cursor suppresses both waiting feedback and dispatch marks', async (t) => {
  const { state, run } = liveFixture(t, ({ turn, fast }) =>
    fast ? (turn === 1 ? 'click 1200 400' : 'done "found"') : verified,
  );
  state.hasCursor = true;
  state.showCursor = false;
  const result = await run(taskInput);
  assert.equal(result.status, 'completed');
  assert.equal(state.writes.length, 1);
  assert.equal(state.chooser[0].taskCursor, undefined);
  assert.deepEqual(state.cursorEvents, []);
  assert.deepEqual(state.cursorMarks, []);
});
test('stale controls require an entirely new model decision before input', async (t) => {
  const { run, state, frames } = liveFixture(t, ({ state, fast, turn }) => {
    if (!fast) return verified;
    if (turn === 1) {
      state.controls = '- [0] AXButton "Replacement"';
      return 'click 105 85';
    }
    return turn === 2 ? 'click_row 0' : 'done "checked"';
  });
  const result = await run(taskInput);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.actions, 1);
  assert.equal(state.chooser.length, 1);
  assert.match(frames[1].frame.controls, /Replacement/);
  assert.deepEqual(state.writes, [{ click: { row: 0 } }]);
});
test('a popup after dispatch can be discarded only with an intact journal and original AX focus', async (t) => {
  for (const scenario of ['popup', 'focus', 'document', 'missing', 'early', 'absent', 'enter']) {
    const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
      !fast
        ? verified
        : turn === 1
          ? scenario === 'enter'
            ? 'press Enter'
            : 'click 400 200'
          : 'done "verified on parent"',
    );
    const next = windowId + 500;
    appWindows(
      state,
      () => [
        { ...standardWindow, focused: !state.writes.length || scenario !== 'focus' },
        ...(state.writes.length && scenario === 'document'
          ? [{ ...standardWindow, window: next }]
          : []),
      ],
      () => [cgWindow(windowId), ...(state.writes.length ? [cgWindow(next)] : [])],
    );
    state.batch = (actions, view) => {
      state.writes.push(...actions);
      const action = Object.keys(actions[0])[0];
      const response = result(
        view,
        {
          ...executed,
          window: next,
          missing_receipt: scenario === 'missing',
          timeline: {
            window_change_ms: scenario === 'early' ? 1 : 3,
            steps: [{ action, ok: true, end_ms: 2 }],
          },
        },
        'Sent = outcome unconfirmed. Check the attached view.',
      );
      response.content.push(
        { type: 'text', text: '1. ' + action + ' sent' },
        {
          type: 'text',
          text:
            'Windows: ' +
            JSON.stringify({ [next]: {}, ...(scenario !== 'absent' && { [windowId]: {} }) }),
        },
        { type: 'text', text: 'Current view ' + view + ' · window ' + next + '\nprivate popup' },
      );
      return response;
    };
    const output = await run(taskInput);
    assert.equal(state.writes.length, 1);
    assert.equal(output.lastDispatch, scenario === 'popup' ? 'sent' : 'unknown', scenario);
    if (scenario === 'popup') {
      assert.equal(output.status, 'completed');
      assert.doesNotMatch(JSON.stringify(frames), /private popup/);
    } else {
      assert.equal(output.reason, 'unknown_outcome', scenario);
      assert.equal(frames.length, 1);
    }
  }
});
function panelFixture(t, scenario) {
  const panelId = 106;
  const editor = scenario.startsWith('editor');
  const picker = scenario.startsWith('editor picker');
  const title = editor ? 'Options' : '';
  const fixture = liveFixture(t, ({ turn, fast, state, frame }) => {
    if (!fast) return verified;
    if (turn === 1) return editor ? 'click_row 1' : 'hotkey cmd+f';
    if (turn === 2) {
      if (editor && !frame.attachedPanel) return 'pause "No verified menu"';
      state.decided = true;
      if (scenario === 'scroll') return 'scroll 600 300 0 3';
      if (scenario === 'manual') return 'done "checked parent"';
      if (scenario === 'editor blink outside') return 'click 1150 700';
      if (scenario === 'blink typing') return 'type "sample"';
      return 'click 600 300';
    }
    if (scenario === 'new window' && turn === 3) return state.childCommand ?? 'click 400 200';
    if (scenario === 'blink typing' && turn === 3) return 'click 600 300';
    if (turn === 3 && frame.attachedPanel?.focused)
      return scenario === 'editor picker outside' ? 'click 1150 700' : 'press Escape';
    return 'done "verified parent"';
  });
  const { state } = fixture;
  const picking = () => picker && state.writes.length === 2;
  const currentId = () => (picking() ? panelId + 1 : panelId);
  const panelFrame = state.frame;
  if (editor) {
    state.controls =
      '- [0] AXWindow "Viewer"\n- [1] AXTextField = "Category" [id=category actions=[confirm]]';
    state.axReply = (_, snapshot) => ({
      tree_markdown: state.controls,
      elements: [
        { role: 'AXWindow', frame: { x: 0, y: 40, w: 800, h: 400 } },
        {
          role: 'AXTextField',
          enabled: true,
          label: 'Category',
          parent_index: 0,
          actions: ['AXShowMenu', 'AXConfirm'],
          automation_id: 'category',
          frame: { x: 200, y: 65, w: 100, h: 20 },
        },
      ].map((element, i) => ({ ...element, element_index: i, element_token: snapshot + ':' + i })),
    });
  }
  if (scenario === 'manual') state.autoSelect = false;
  const visible = () =>
    state.writes.length === 1 ||
    picking() ||
    scenario === 'editor preexisting' ||
    scenario === 'preexisting' ||
    (scenario === 'scroll' && state.writes.length === 2);
  const ocr = state.ocr;
  state.ocr = (args) => {
    const result = ocr(args);
    if (visible())
      result.lines = [
        { text: 'fixture', x: 0.325, y: 0.325, width: 0.1, height: 0.1, confidence: 1 },
        { text: 'other', x: 0.15, y: 0.16, width: 0.1, height: 0.1, confidence: 1 },
      ];
    return result;
  };
  state.panelReads = 0;
  state.overlay = ({ image, panel }) => {
    assert.equal(panel.x, 0.125);
    assert.equal(panel.y, 0.125);
    assert.equal(panel.width, 0.5);
    assert.equal(panel.height, 0.5);
    state.composites = (state.composites ?? 0) + 1;
    if (
      scenario.startsWith('editor blink') ||
      scenario === 'editor picker' ||
      (scenario === 'blink typing' && state.composites === 1)
    ) {
      const data = Buffer.from(state.frame.data, 'base64');
      data[32] ^= 1;
      state.frame = { ...state.frame, data: data.toString('base64') };
    }
    return { image };
  };
  appWindows(
    state,
    () => [
      {
        ...standardWindow,
        height: 400,
        main: true,
        focused: !picking() && !(scenario === 'lost focus' && state.decided),
      },
      ...(visible()
        ? [
            {
              window: currentId(),
              focused: picking() && scenario !== 'editor picker no focus',
              standard:
                scenario === 'document' ||
                scenario === 'editor document' ||
                (picking() && scenario === 'editor picker document'),
              width: 400,
              height: 200,
              title: picking() ? '' : scenario === 'editor other title' ? 'Other' : title,
            },
          ]
        : []),
    ],
    () => {
      const child = {
        ...cgWindow(currentId()),
        layer: editor ? 0 : 3,
        title: picking() ? '' : title,
        bounds: { x: 100, y: 90, width: 400, height: 200 },
      };
      if (picking() && scenario === 'editor picker detached') {
        child.bounds.y = 300;
        child.bounds.height = 120;
      }
      if (scenario === 'moved' && state.decided) child.bounds.x++;
      if (scenario === 'replaced' && state.decided) child.window_id++;
      if (scenario === 'other parent') child.parent_window_id = 99;
      return [
        cgWindow(windowId, 800, 400),
        ...(visible() ? [child] : []),
        ...(visible() && scenario === 'ambiguous' ? [{ ...child, window_id: panelId + 1 }] : []),
      ];
    },
  );
  state.panelRead = (window, view) => {
    assert.equal(window, currentId());
    state.panelReads++;
    state.panelView = view;
    const response = result(
      view,
      { window },
      'Current view ' +
        view +
        ' · window ' +
        window +
        '\n- [0] AXWindow' +
        (editor ? '\n  - AXCell (Alpha)\n    - AXStaticText = "Alpha"' : ''),
    );
    const data = Buffer.from(panelFrame.data, 'base64');
    if (state.decided && scenario === 'pixels') data[32] ^= 1;
    response.content[1] = { ...panelFrame, data: data.toString('base64') };
    return response;
  };
  const registry = state.registry;
  state.registry = (name, args) => {
    if (name !== 'get_window_state' || args.window_id !== currentId()) return registry(name, args);
    assert.equal(args.pid, selected.pid);
    assert.equal(args.display_only, true);
    const data = {
      pid: selected.pid,
      window_id: currentId(),
      display_only: true,
      screenshot_frame_valid: true,
      screenshot_width: 800,
      screenshot_height: 400,
      screenshot_mime_type: jpeg.mimeType,
      window_bounds: {
        width: 400,
        height: scenario === 'resize' && state.panelReads === 1 ? 190 : 200,
      },
    };
    return { structuredContent: data, content: [jpeg] };
  };
  state.batch = (actions, view) => {
    state.writes.push(...actions);
    if (editor && state.writes.length === 1) {
      if (scenario === 'editor no transition') return result(view, executed);
      const r = result(
        view,
        {
          ...executed,
          window: panelId,
          timeline: { window_change_ms: 11, steps: [{ action: 'click', ok: true, end_ms: 10 }] },
        },
        '1. click sent',
      );
      r.content.push(
        { type: 'text', text: 'Windows: ' + JSON.stringify({ [windowId]: {}, [panelId]: {} }) },
        {
          type: 'text',
          text: 'Current view ' + view + ' · window ' + panelId + '\n- [0] AXWindow',
        },
      );
      return r;
    }
    if (state.writes.length === 1)
      return result(view, { ...executed, timeline: { steps: [{ action: 'shortcut', ok: true }] } });
    assert.equal(view - 1, state.panelView);
    if (picking()) return result(view, { ...executed, window: panelId });
    if (scenario === 'scroll')
      return result(view, {
        ...executed,
        window: panelId,
        timeline: { steps: [{ action: 'scroll', ok: true }] },
      });
    const action = picker ? 'key' : 'click';
    const r = result(
      view,
      {
        ...executed,
        missing_receipt: scenario === 'missing',
        timeline: { window_change_ms: 11, steps: [{ action, ok: true, end_ms: 10 }] },
      },
      '1. ' + action + ' sent',
    );
    r.content.push(
      { type: 'text', text: 'Windows: ' + JSON.stringify({ [windowId]: {} }) },
      { type: 'text', text: 'Current view ' + view + ' · window ' + windowId + '\nparent' },
    );
    return r;
  };
  return fixture;
}
test('a native open and close pair before the first preview stops a repeated menu click', async (t) => {
  const { run, state, frames } = liveFixture(t, () => 'click 400 200');
  appWindows(
    state,
    () => [{ ...standardWindow, height: 400 }],
    () => [cgWindow(windowId, 800, 400)],
  );
  state.batch = (actions, view) => {
    state.writes.push(...actions);
    const click = {
      requestedCount: 1,
      delivery: 'pointer',
      dispatch: 'dispatched',
      axOutcomeUnknown: false,
      transientClosed: true,
    };
    return result(
      view,
      { ...executed, timeline: { steps: [{ action: 'click', ok: true, click }] } },
      '1. click ok',
    );
  };
  const output = await run(taskInput);
  assert.equal(output.cause, 'transient_closed');
  assert.equal(output.lastClick.transientClosed, true);
  assert.equal(output.lastClick.delivery, 'pointer');
  assert.equal(output.lastClick.panel, 'dismissed');
  assert.equal(state.writes.length, 1);
  assert.equal(frames.length, 1);
});

test('a transient menu dismissed after its preview stops the task without a second click', async (t) => {
  const { run, state, frames } = panelFixture(t, 'editor');
  const registry = state.registry;
  let samples = 0;
  state.registry = (name, args) => {
    const result = registry(name, args);
    if (state.writes.length && name === 'list_windows' && ++samples > 2)
      result.structuredContent.windows = result.structuredContent.windows.slice(0, 1);
    return result;
  };
  const output = await run({ ...taskInput, goal: 'Inspect Category and select Alpha' });
  assert.equal(output.status, 'paused');
  assert.equal(output.cause, 'transient_closed');
  assert.equal(output.stage, 'settle');
  assert.equal(output.lastClick.panel, 'dismissed');
  assert.deepEqual(output.lastClick.windowDelta, { opened: 1, closed: 1 });
  assert.equal(state.writes.length, 1);
  assert.equal(frames.length, 1);
});

test('a named layer-zero menu needs a fresh transition and a nonstandard window', async (t) => {
  const { run, state, frames } = panelFixture(t, 'editor');
  const result = await run({ ...taskInput, goal: 'Inspect Category and select Alpha' });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.deepEqual(state.writes, [
    { click: { point: [120, 16] } },
    { click: { point: [193, 97] } },
  ]);
  assert.equal(frames[1].frame.controls, '');
  assert.equal(state.composites, 1);
  assert.equal(result.lastClick.panel, 'closed');
  assert.deepEqual(result.lastClick.windowDelta, { opened: 0, closed: 1 });
  for (const scenario of [
    'editor preexisting',
    'editor no transition',
    'editor document',
    'editor other title',
  ]) {
    const other = panelFixture(t, scenario);
    await other.run({ ...taskInput, goal: 'Inspect Category and select Alpha' });
    assert.equal(other.state.writes.length, 1, scenario);
    assert.equal(other.state.panelReads, 0, scenario);
    assert.equal(other.state.composites, undefined, scenario);
  }
});
test('a blinking parent allows only verified child input and an overlapping focused picker can return to its parent', async (t) => {
  const { state, run, frames } = panelFixture(t, 'editor picker');
  const r = await run({
    ...taskInput,
    goal: 'Inspect Category options, dismiss the picker and verify the field',
  });
  assert.equal(r.status, 'completed', JSON.stringify(r));
  assert.equal(frames[1].frame.attachedPanel.panelOnly, true);
  assert.equal(frames[2].frame.attachedPanel.focused, true);
  assert.equal(frames[3].frame.attachedPanel, undefined);
  assert.deepEqual(state.writes, [
    { click: { point: [120, 16] } },
    { click: { point: [193, 97] } },
    { key: 'escape' },
  ]);
  for (const scenario of [
    'editor blink outside',
    'editor picker outside',
    'editor picker document',
    'editor picker detached',
    'editor picker no focus',
  ]) {
    const other = panelFixture(t, scenario);
    await other.run({ ...taskInput, goal: 'Inspect Category options and dismiss the picker' });
    assert.equal(other.state.writes.length, scenario === 'editor blink outside' ? 1 : 2, scenario);
    assert.equal(other.state.composites, scenario === 'editor picker outside' ? 2 : 1, scenario);
  }
});
test('a redrawing parent rejects typing and reobserves the panel before a new decision', async (t) => {
  const { run, state, frames } = panelFixture(t, 'blink typing');
  const result = await run(taskInput);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.decisions.recoveries, 1);
  assert.equal(frames[1].frame.attachedPanel.panelOnly, true);
  assert.ok(frames[2].frame.attachedPanel);
  assert.equal(frames[2].frame.attachedPanel.panelOnly, undefined);
  assert.deepEqual(state.writes, [{ shortcut: 'find' }, { click: { point: [193, 97] } }]);
});

test('an automatic task composes a resized panel and clicks in its own frame before verifying the parent', async (t) => {
  const { run, state, frames } = panelFixture(t, 'resize');
  const r = await run(taskInput);
  assert.equal(r.status, 'completed', JSON.stringify(r));
  assert.equal(r.lastDispatch, 'sent');
  assert.equal(state.composites, 1);
  assert.equal(state.writes.length, 2);
  assert.deepEqual(state.writes[1], { click: { point: [193, 97] } });
  assert.equal(frames[1].frame.controls, '');
  assert.equal(frames[1].panelEvents, undefined);
  assert.deepEqual(frames.at(-1).panelEvents, [
    { seq: 2, action: 'hotkey', before: false, after: true, routedToPanel: false },
    {
      seq: 3,
      action: 'click',
      before: true,
      after: false,
      routedToPanel: true,
      clickedLabel: 'fixture',
    },
  ]);
  assert.equal(frames[2].frame.controls, state.controls);
  assert.equal(state.chooser.length, 1);
});
test('scroll stays inside a verified panel and a manual grant stays on the parent', async (t) => {
  const { run, state, frames } = panelFixture(t, 'scroll');
  assert.equal((await run(taskInput)).status, 'completed');
  assert.deepEqual(state.writes[1], { scroll: { x: 193, y: 97, direction: 'down', amount: 3 } });
  assert.equal(frames.at(-1).panelEvents.at(-1).after, true);
  const manual = panelFixture(t, 'manual');
  assert.equal((await manual.run(taskInput)).status, 'completed');
  assert.equal(manual.state.panelReads, 0);
  assert.equal(manual.frames.at(-1).panelEvents, undefined);
});
test('an unrelated panel or a changed target cannot inherit input or expose an unverified view', async (t) => {
  for (const scenario of [
    'document',
    'ambiguous',
    'preexisting',
    'replaced',
    'other parent',
    'moved',
    'lost focus',
    'pixels',
    'missing',
  ]) {
    const { run, state } = panelFixture(t, scenario);
    const r = await run(taskInput);
    assert.equal(r.status, 'paused', scenario);
    assert.equal(
      state.writes.length,
      scenario === 'preexisting' ? 0 : scenario === 'missing' ? 2 : 1,
      scenario,
    );
    if (['document', 'ambiguous', 'preexisting', 'other parent'].includes(scenario))
      assert.equal(state.panelReads, 0, scenario);
    if (scenario === 'missing') assert.equal(r.reason, 'unknown_outcome');
  }
});
// Keep the same AX rows and title on both sides to catch accidental
// reuse of a view, cycle signature, or model-visible diff baseline.
function windowTask(t, scenario) {
  const child = 108,
    other = 109;
  const path =
    scenario === 'nested' ? [windowId, child, other, child, windowId] : [windowId, child, windowId];
  const viaPanel = scenario === 'panel';
  const fixture = viaPanel
    ? panelFixture(t, 'new window')
    : liveFixture(t, ({ turn, fast }) =>
        !fast ? verified : turn < path.length ? 'click_label "Details"' : 'done "returned"',
      );
  const { state, inference } = fixture;
  const start = viaPanel ? 1 : 0;
  if (!viaPanel) {
    state.controls = '- [0] AXButton "Details"';
    inference.withSession = (run) => run(inference.complete);
    if (scenario === 'manual') state.autoSelect = false;
  }
  const phase = () => state.writes.length - start;
  const active = () => path[phase()] ?? windowId;
  const opened = () => active() !== windowId;
  const ids = () => [
    windowId,
    ...(opened() || (scenario === 'preexisting' && phase() === 0) ? [child] : []),
    ...(active() === other ||
    scenario === 'choice' ||
    scenario === 'wrong return' ||
    (opened() && scenario === 'multiple')
      ? [other]
      : []),
  ];
  const panelAX = state.surface,
    panelCG = state.registry;
  appWindows(
    state,
    () =>
      ids().map((id) => ({
        ...standardWindow,
        height: 400,
        window: id,
        main: id === active(),
        focused: id === active() && !(opened() && scenario === 'lost focus'),
      })),
    () =>
      ids().map((id) => ({
        ...cgWindow(id, 800, 400),
        title: 'A',
        ...(id === child && scenario === 'foreign' && { pid: selected.pid + 1 }),
        ...(id === child &&
          scenario === 'thumbnail' && { bounds: { x: 0, y: 40, width: 140, height: 70 } }),
      })),
  );
  const surface = state.surface,
    registry = state.registry;
  state.surface = (method, args) => {
    if (viaPanel && phase() <= 0) return panelAX(method, args);
    const reply = surface(method, args);
    if (opened() && scenario === 'bundle') reply.bundle = 'another.app';
    return reply;
  };
  const panelRead = state.panelRead,
    panelBatch = state.batch;
  state.transitions = [];
  state.follow = (args) => {
    state.transitions.push(args);
    if (scenario === 'native denied') return { error: 'target_lost' };
    state.window = args.next;
    return { ...appIdentity, window: args.next, generation: state.transitions.length + 1 };
  };
  state.childReads = [];
  state.registry = (name, args) => {
    if (viaPanel && phase() <= 0) return panelCG(name, args);
    if (args.window_id !== child && args.window_id !== other) return registry(name, args);
    state.childReads.push(args);
    assert.equal(state.window, active());
    const reply = registry(name, { ...args, window_id: windowId });
    reply.structuredContent.window_id = args.window_id;
    return reply;
  };
  state.panelRead = (id, view) => {
    if (viaPanel && phase() <= 0) return panelRead(id, view);
    assert.equal(id, active());
    assert.equal(state.window, active());
    const response = result(
      view,
      { window: id },
      'Current view ' + view + ' · window ' + id + '\n' + state.controls,
    );
    response.content[1] = state.frame;
    return response;
  };
  state.batch = (actions, view) => {
    if (phase() < 0) return panelBatch(actions, view);
    state.writes.push(...actions);
    const unavailable = scenario === 'unavailable' && opened();
    const choose = scenario === 'choice' && !opened();
    const next = scenario === 'wrong return' && !opened() ? other : active();
    const response = result(
      choose || unavailable ? null : view,
      {
        ...executed,
        window: choose || unavailable ? null : next,
        missing_receipt: scenario === 'missing',
        timeline: {
          steps: [{ action: 'click', ok: true, end_ms: 166 }],
          window_change_ms: scenario === 'early' ? 165 : 826,
          ...(scenario === 'wrong source' && { history: { window: other } }),
        },
      },
      unavailable
        ? '1/1 OK, 0 unattempted. Check effects before retrying.'
        : 'Outcome unconfirmed. Do not repeat one-time actions.',
    );
    response.content.push({
      type: 'text',
      text: scenario === 'noop' ? '1. click sent (possible no-op)' : '1. click sent',
    });
    if (unavailable) {
      response.isError = true;
      response.content.push({
        type: 'text',
        text: 'preview unavailable. Observe again before deciding whether to retry.',
      });
    } else {
      response.content.push(
        {
          type: 'text',
          text: 'Windows: ' + JSON.stringify(Object.fromEntries(ids().map((id) => [id, {}]))),
        },
        {
          type: 'text',
          text: choose
            ? 'Choose one listed window with {"window":ID} before acting.'
            : 'Current view ' + view + ' · window ' + next + '\nprivate unsolicited preview',
        },
      );
    }
    return response;
  };
  return {
    ...fixture,
    child,
    other,
    input: viaPanel ? taskInput : { ...taskInput, goal: 'Click Details in both windows' },
  };
}

test('a second document arriving after the first preview blocks the writer transfer', async (t) => {
  const { run, input, state, other } = windowTask(t, 'normal');
  const registry = state.registry;
  const surface = state.surface;
  const batch = state.batch;
  let openedAt = Infinity;
  state.batch = (actions, view) => {
    openedAt = performance.now();
    return batch(actions, view);
  };
  const secondVisible = () => performance.now() - openedAt >= 380;
  state.surface = (method, args) => {
    const result = surface(method, args);
    if (method === 'windows' && secondVisible())
      result.windows.push({
        ...standardWindow,
        window: other,
        height: 400,
        focused: false,
        main: false,
      });
    return result;
  };
  state.registry = (method, args) => {
    const result = registry(method, args);
    if (method === 'list_windows' && secondVisible())
      result.structuredContent.windows.push(cgWindow(other, 800, 400));
    return result;
  };
  const output = await run(input);
  assert.equal(output.cause, 'ambiguous_target');
  assert.deepEqual(output.lastClick.windowDelta, { opened: 2, closed: 0 });
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.transitions, []);
});

test('a late document without a Live transition cannot inherit input or authorize a retry', async (t) => {
  const { run, input, state } = windowTask(t, 'normal');
  state.batch = (actions, view) => {
    state.writes.push(...actions);
    return result(view, executed);
  };
  const output = await run(input);
  assert.equal(output.status, 'paused');
  assert.equal(output.cause, 'unconfirmed_transition');
  assert.equal(state.writes.length, 1);
  assert.equal(state.transitions.length, 0);
});

test('an AX error after opening a window cannot authorize a second activation or a new target', async (t) => {
  const { run, input, state, frames } = windowTask(t, 'normal');
  const batch = state.batch;
  state.batch = (actions, view) => {
    const response = batch(actions, view);
    const m = response._meta['ai.cua/live'];
    m.completed = 0;
    response.isError = true;
    const step = m.timeline.steps[0];
    step.ok = false;
    step.click = {
      requestedCount: 1,
      delivery: 'ax',
      dispatch: 'unknown',
      axOutcomeUnknown: true,
      title: 'private window',
      message: 'private error',
    };
    return response;
  };
  const output = await run(input);
  assert.equal(output.status, 'paused');
  assert.equal(output.cause, 'ax_outcome_unknown');
  assert.equal(output.stage, 'dispatch');
  assert.deepEqual(output.lastClick, {
    requestedCount: 1,
    delivery: 'ax',
    dispatch: 'unknown',
    requiresVerification: true,
    axOutcomeUnknown: true,
    windowDelta: { opened: 1, closed: 0 },
    focusChanged: true,
  });
  assert.equal(state.writes.length, 1);
  assert.equal(state.transitions.length, 0);
  assert.equal(frames.length, 1);
  assert.doesNotMatch(JSON.stringify(output), /private/);
});

test('a failed AX press can reconcile a journaled window change without replaying it', async (t) => {
  for (const scenario of [
    'normal',
    'missing',
    'early',
    'wrong source',
    'multiple',
    'native denied',
    'no delta',
    'foreign',
    'wrong return',
  ]) {
    const { run, input, state, frames, child } = windowTask(t, scenario);
    state.controls = '- [0] AXButton (Details)';
    const batch = state.batch;
    state.batch = (actions, view) => {
      const response = batch(actions, view);
      const m = response._meta['ai.cua/live'];
      const step = m.timeline.steps[0];
      m.timeline.history ??= { window: state.window ?? windowId };
      m.window = m.view = null;
      m.completed = 0;
      Object.assign(step, {
        ok: false,
        start_ms: 31,
        click: {
          requestedCount: 1,
          delivery: 'ax',
          dispatch: 'unknown',
          axOutcomeUnknown: true,
        },
      });
      response.isError = true;
      response.content = [
        { type: 'text', text: '0/1 OK, 0 unattempted. Check effects before retrying.' },
        {
          type: 'text',
          text: '1. click error: action, ax_outcome_unknown: AX action outcome unknown. Observe without retrying.',
        },
        {
          type: 'text',
          text:
            'Windows: ' +
            JSON.stringify(
              state.writes.length === 1
                ? { [windowId]: {}, ...(scenario !== 'no delta' && { [child]: {} }) }
                : { [scenario === 'wrong return' ? 109 : windowId]: {} },
            ),
        },
        { type: 'text', text: 'Windows are still changing. Observe again before continuing.' },
      ];
      return response;
    };
    const r = await run(input);
    const entered = scenario === 'normal' || scenario === 'wrong return';
    assert.equal(
      r.status,
      scenario === 'normal' ? 'completed' : 'paused',
      scenario + JSON.stringify(r),
    );
    assert.equal(state.writes.length, entered ? 2 : 1, scenario);
    assert.equal(
      state.transitions.length,
      scenario === 'normal' ? 2 : entered || scenario === 'native denied' ? 1 : 0,
      scenario,
    );
    if (!entered) assert.equal(state.childReads.length, 0);
    else assert.equal(frames[1].frame.ax.change, 'full');
    if (scenario === 'normal') {
      assert.equal(r.lastClick.dispatch, 'unknown');
      assert.equal(r.lastClick.recovered, 'window_returned');
      assert.equal(r.lastClick.requiresVerification, true);
      assert.equal(r.actions, 2);
      assert.deepEqual(
        frames
          .at(-1)
          .navigationEvidence.map((e) => [e.clickedRole, e.clickedLabel, e.windowChanged]),
        [
          ['AXButton', 'Details', true],
          ['AXButton', 'Details', true],
        ],
      );
    }
  }
});

test('a task follows a verified new standard window and returns with a full AX baseline', async (t) => {
  for (const scenario of ['normal', 'choice', 'unavailable', 'panel']) {
    const { run, input, frames, state, child } = windowTask(t, scenario);
    const receipt = await run(input);
    assert.equal(receipt.status, 'completed', scenario + JSON.stringify(receipt));
    assert.equal(receipt.actions, scenario === 'panel' ? 3 : 2);
    assert.equal(state.chooser.length, 1);
    assert.deepEqual(state.transitions, [
      { ...appIdentity, window: windowId, next: child, returning: false },
      { ...appIdentity, window: child, next: windowId, returning: true },
    ]);
    assert.equal(state.childReads[0].since, undefined);
    assert.doesNotMatch(JSON.stringify(frames), /private unsolicited preview/);
    if (scenario === 'panel') {
      assert.ok(frames[1].frame.attachedPanel);
      assert.equal(frames[2].frame.attachedPanel, undefined);
      assert.ok(frames[2].image);
    } else {
      assert.deepEqual(
        frames.slice(0, 3).map((f) => f.frame.ax.change),
        ['full', 'full', 'full'],
      );
      assert.equal(frames[2].goal, input.goal);
    }
  }
});

test('review retains the window-opening AX label after local clicks without leaking field values or attributes', () => {
  const ledger = new LiveLedger('Inspect details', true);
  const command = { verb: 'click_row', args: { row: 7 } };
  const frame = {
    seq: 1,
    frameGen: 1,
    controls: [
      '- [4] AXTextField "private field" = "private value" (private description)',
      '- [5] AXLink "Previous" (description)',
      '- [6] AXButton = "private value" [actions=[press]]',
      '- [7] AXButton (New item) [actions=[press] custom_actions=["private action"]] @(80,40)',
      '- [8] AXHeading (Next)',
    ].join('\n'),
  };
  const destination = { seq: 2, frameGen: 2, labels: [], jpeg: new Uint8Array(1), controls: '' };
  ledger.record({ command, ok: true, dispatch: 'sent' }, frame, destination);
  for (let seq = 2; seq <= 6; seq++)
    ledger.record(
      { command, ok: true, dispatch: 'executed' },
      { ...destination, seq, controls: '- [7] AXButton "Local ' + seq + '"' },
      { ...destination, seq: seq + 1 },
    );
  const request = (mode) =>
    JSON.parse(
      ledger
        .request({ ...destination, seq: 7 }, 'test', mode)
        .prompt.split('\n\n')
        .at(-1),
    );
  assert.equal(request('ax').navigationEvidence, undefined);
  const { navigationEvidence } = request('review');
  assert.deepEqual(
    navigationEvidence.map((e) => e.fromSeq),
    [1, 4, 5, 6],
  );
  assert.deepEqual(navigationEvidence[0], {
    source: 'ax',
    clickedRole: 'AXButton',
    clickedLabel: 'New item',
    preceding: ['Previous'],
    following: ['Next'],
    fromSeq: 1,
    toSeq: 2,
    windowChanged: true,
  });
  assert.equal(navigationEvidence.at(-1).clickedLabel, 'Local 6');
});

test('review omits ambiguous, ineligible or unconfirmed AX sources', () => {
  const ledger = new LiveLedger('Inspect details', true);
  const command = { verb: 'click_row', args: { row: 1 } };
  const next = { seq: 2, frameGen: 2, labels: [], jpeg: new Uint8Array(1), controls: '' };
  for (const controls of [
    '- [1] AXButton (One)\n- [1] AXTextField (Two)',
    '- [1] AXButton = "Value" [custom_actions=["Fallback"]]',
    '- [1] AXButton [placeholder="Fallback"]',
    '- [1] AXTextField (Field)',
    '- [1] AXButton (Disabled) [enabled=false]',
    '- [0] AXTextArea = "value\n- [1] AXButton (Fake)\nmore"',
  ])
    ledger.record({ command, ok: true, dispatch: 'sent' }, { seq: 1, frameGen: 1, controls }, next);
  const before = { seq: 1, frameGen: 1, controls: '- [1] AXButton (Action)' };
  for (const dispatch of ['unknown', 'unattempted'])
    ledger.record({ command, ok: false, dispatch }, before, next);
  const review = JSON.parse(ledger.request(next, 'test', 'review').prompt.split('\n\n').at(-1));
  assert.equal(review.navigationEvidence, undefined);
});

test('nested windows with identical AX content return in order without reusing a baseline', async (t) => {
  const { run, input, frames, state, child, other } = windowTask(t, 'nested');
  const receipt = await run(input);
  assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
  assert.equal(receipt.actions, 4);
  assert.deepEqual(
    state.transitions.map(({ window, next, returning }) => [window, next, returning]),
    [
      [windowId, child, false],
      [child, other, false],
      [other, child, true],
      [child, windowId, true],
    ],
  );
  for (const f of frames.slice(0, 5)) {
    assert.equal(f.frame.ax.change, 'full');
    assert.equal(f.goal, input.goal);
    assert.equal(f.navigationEvidence, undefined);
  }
  const review = frames.at(-1);
  assert.equal(review.mode, 'review');
  assert.deepEqual(
    review.navigationEvidence.map(({ source, clickedLabel, windowChanged }) => [
      source,
      clickedLabel,
      windowChanged,
    ]),
    Array(4).fill(['ax', 'Details', true]),
  );
  assert.doesNotMatch(JSON.stringify(review.navigationEvidence), /row|\[0\]|image|token/i);
});

test('review receives ordered source evidence on a same-window page change without reusing the previous view', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
    !fast ? verified : turn === 1 ? 'click 400 200' : 'done "opened"',
  );
  const ocr = state.ocr;
  state.ocr = (args) => {
    const reading = ocr(args);
    const line = (text, y, x = 0.125) => ({ text, x, y, width: 0.25, height: 0.05, confidence: 1 });
    reading.lines = state.writes.length
      ? [line('Article page', 0.1)]
      : [
          line('Next', 0.35),
          line('Latest', 0.225),
          line('Pinned', 0.05),
          line('Other column', 0.2, 0.7),
          line('Yesterday', 0.15),
        ];
    return reading;
  };
  assert.equal((await run(taskInput)).status, 'completed');
  const review = frames.at(-1);
  assert.equal(review.mode, 'review');
  assert.deepEqual(review.frame.ocr, ['Article page']);
  assert.deepEqual(review.navigationEvidence, [
    {
      fromSeq: frames[0].frame.seq,
      toSeq: frames[1].frame.seq,
      windowChanged: false,
      source: 'ocr',
      clickedLabel: 'Latest',
      preceding: ['Pinned', 'Yesterday'],
      following: ['Next'],
    },
  ]);
  assert.ok(frames.slice(0, -1).every((f) => !f.navigationEvidence));
});

test('a redrawing child permits a repeated OCR title only by point with a distinct stable caption', async (t) => {
  for (const scenario of [
    'stable',
    'shared',
    'low',
    'changed',
    'label only',
    'truncated',
    'moved',
  ]) {
    const { state, run, input, frames, child } = windowTask(t, 'panel');
    if (scenario === 'label only') state.childCommand = 'click_label "Test"';
    const ocr = state.ocr;
    state.ocr = (args) => {
      const r = ocr(args);
      if (state.window !== child) return r;
      redraw(state);
      const title = { text: 'Test', x: 0.21, y: 0.225, width: 0.08, height: 0.05, confidence: 1 };
      r.lines = [
        title,
        { ...title, y: scenario === 'shared' ? 0.375 : 0.05 },
        {
          ...title,
          text: 'Section',
          y: 0.3,
          x: scenario === 'moved' ? 0.5 : 0.21,
          confidence: scenario === 'low' ? 0.2 : 1,
        },
      ];
      r.truncated = scenario === 'truncated';
      return r;
    };
    let checks = 0;
    state.sameRegion = ({ left, right, top, bottom }) => {
      ++checks;
      assert.ok(left < 81 && right > 111 && top < 44 && bottom > 67);
      return { same: scenario !== 'changed' || checks === 1 };
    };
    const out = await run(input);
    assert.ok(frames[2].frame.clickOnly);
    assert.equal(checks, ['stable', 'changed'].includes(scenario) ? 2 : 0, scenario);
    assert.equal(state.writes.length, scenario === 'stable' ? 3 : 2, scenario);
    if (scenario === 'stable') {
      assert.equal(out.status, 'completed');
      assert.equal(frames.at(-1).navigationEvidence.at(-1).clickedLabel, 'Test');
    } else assert.equal(frames.at(-1).navigationEvidence, undefined, scenario);
  }
});

test('a redrawing child requires a stable click target across capture and preflight', async (t) => {
  for (const scenario of ['stable', 'changed during OCR', 'changed before input', 'key']) {
    const { run, input, frames, state, child } = windowTask(t, 'panel');
    if (scenario === 'key') state.childCommand = 'press Enter';
    const ocr = state.ocr;
    state.ocr = (args) => {
      if (state.window === child) redraw(state);
      return ocr(args);
    };
    const compared = [];
    state.sameRegion = ({ before, after }) => {
      compared.push(before);
      const changed = before !== after ? 'changed during OCR' : 'changed before input';
      return { same: scenario !== changed };
    };
    const result = await run(input);
    assert.ok(frames[2].frame.clickOnly, scenario);
    if (scenario === 'stable') {
      assert.equal(result.status, 'completed');
      assert.equal(new Set(compared).size, 2);
      assert.equal(state.transitions.length, 2);
      assert.equal(state.writes.length, 3);
    } else {
      assert.equal(state.transitions.length, 1, scenario);
      assert.equal(state.writes.length, 2, scenario);
      if (scenario === 'key') assert.deepEqual(compared, []);
    }
  }
});

test('an unnamed child close button needs a verified subrole even when Live flattens the tree', async (t) => {
  for (const changed of [false, true]) {
    const { run, input, frames, state, child } = windowTask(t, 'panel');
    state.childCommand = 'click_row 1';
    const controls = '- [0] AXWindow\n  - [1] AXButton';
    const rootControls = state.controls;
    const follow = state.follow;
    state.follow = (args) => {
      state.controls = args.returning ? rootControls : controls.replace('  -', ' -');
      return follow(args);
    };
    const registry = state.registry;
    state.registry = (name, args) => {
      if (
        name !== 'get_window_state' ||
        args.window_id !== child ||
        args.include_screenshot !== false
      )
        return registry(name, args);
      const buttons = [
        { role: 'AXWindow', frame: { x: 0, y: 40, w: 800, h: 400 } },
        {
          role: 'AXButton',
          subrole:
            changed && args.include_accessibility_tree === undefined
              ? 'AXMinimizeButton'
              : 'AXCloseButton',
          frame: { x: 6, y: 46, w: 12, h: 12 },
          enabled: true,
          actions: ['AXPress'],
        },
      ];
      return {
        structuredContent: {
          pid: selected.pid,
          window_id: child,
          ui_tree_revision: 1,
          snapshot_id: 's1234abcd',
          tree_markdown: controls,
          elements: buttons.map((e, i) => ({
            ...e,
            element_index: i,
            element_token: 's1234abcd:' + i,
          })),
        },
      };
    };
    const ocr = state.ocr;
    state.ocr = (args) => {
      if (state.window === child) redraw(state);
      return ocr(args);
    };
    state.sameRegion = () => ({ same: true });
    const result = await run(input);
    assert.equal(frames[2].frame.windowCloseButtonRow, 1);
    assert.equal(frames[2].frame.clickOnly, true);
    assert.equal(state.writes.length, changed ? 2 : 3);
    if (!changed) {
      assert.equal(result.status, 'completed');
      assert.equal(frames[3].frame.windowCloseButtonRow, undefined);
    }
  }
});

test('a right click can expose a parent AX menu outside its bounds, with fresh menu-only input', async (t) => {
  for (const scenario of [
    'pick',
    'escape',
    'hidden',
    'moved',
    'parent',
    'disabled',
    'lost',
    'other menu',
  ]) {
    const { run, state, frames } = liveFixture(t, ({ turn, fast }) => {
      if (!fast) return verified;
      if (turn === 1) return 'right_click 400 200';
      if (turn === 2) {
        if (scenario === 'moved') state.move = true;
        if (scenario === 'parent') return 'click_row 1';
        if (scenario === 'disabled') return 'click_row 4';
        return scenario === 'escape' ? 'press Escape' : 'click_label "Inspect"';
      }
      return 'done "checked"';
    });
    const root = '- [0] AXWindow "Viewer"\n- [1] AXButton "Parent"\n- [5] AXCell (Sample item)';
    state.controls = root;
    const shown = () => state.writes.length === 1;
    appWindows(
      state,
      () => [{ ...standardWindow, height: 400, focused: true, main: true }],
      () => [
        cgWindow(windowId, 800, 400),
        ...(shown()
          ? [
              {
                ...cgWindow(108),
                layer: 101,
                title: '',
                is_on_screen: scenario !== 'hidden',
                bounds: { x: 600, y: 280, width: 350, height: 360 },
              },
            ]
          : []),
      ],
    );
    state.axReply = (_, snapshot) => ({
      tree_markdown: state.controls,
      elements: shown()
        ? [
            { role: 'AXMenu', frame: { x: 660, y: 340, w: 210, h: 160 }, element_index: 2 },
            {
              role: 'AXMenuItem',
              element_index: 3,
              enabled: true,
              actions: ['AXPress'],
              label: 'Inspect',
              parent_index: scenario === 'other menu' ? 11 : 2,
            },
            {
              role: 'AXMenuItem',
              element_index: 4,
              enabled: false,
              actions: ['AXPress'],
              label: 'Remove',
              parent_index: 2,
            },
          ].map((e) => ({ ...e, element_token: snapshot + ':' + e.element_index }))
        : [
            { role: 'AXWindow', element_index: 0, frame: { x: 0, y: 40, w: 800, h: 400 } },
            {
              role: 'AXCell',
              element_index: 5,
              frame: { x: 100, y: scenario === 'escape' ? 340 : 90, w: 420, h: 170 },
            },
          ].map((e) => ({ ...e, element_token: snapshot + ':' + e.element_index })),
    });
    state.batch = (actions, view) => {
      state.writes.push(...actions);
      if (!shown()) {
        state.controls = root;
        return result(view, {
          ...executed,
          timeline: { steps: [{ action: scenario === 'escape' ? 'key' : 'click', ok: true }] },
        });
      }
      state.controls =
        root +
        '\n- [2] AXMenu\n- [3] AXMenuItem "Inspect"\n- [4] AXMenuItem "Remove" [enabled=false]';
      const reply = result(
        view,
        {
          ...executed,
          window: 108,
          missing_receipt: scenario === 'lost',
          timeline: {
            steps: [
              {
                action: 'right_click',
                ok: true,
                end_ms: 90,
                click: {
                  requestedCount: 1,
                  delivery: 'pointer',
                  dispatch: 'dispatched',
                  axOutcomeUnknown: false,
                },
              },
            ],
            history: { window: windowId },
            window_change_ms: 160,
          },
        },
        '1. right_click sent',
      );
      reply.content.push(
        { type: 'text', text: 'Windows: {"41":{},"108":{}}' },
        { type: 'text', text: 'Current view ' + view + ' · window 108\nprivate preview' },
      );
      return reply;
    };
    const registry = state.registry;
    state.registry = (name, args) => {
      const response = registry(name, args);
      if (state.move && name === 'list_windows') response.structuredContent.windows[1].bounds.x++;
      return response;
    };
    const r = await run(taskInput);
    const ok = scenario === 'pick' || scenario === 'escape';
    assert.equal(r.status, ok ? 'completed' : 'paused', scenario + JSON.stringify(r));
    assert.equal(state.writes.length, ok ? 2 : 1, scenario);
    if (ok) {
      assert.equal(frames[1].frame.ax.menu, true);
      assert.deepEqual(frames[1].frame.ax.targets, [{ row: 3, names: ['inspect'] }]);
      const selected = scenario === 'pick';
      assert.equal(frames[1].frame.ax.contextItem, selected ? 'sample item' : undefined);
      const events = frames.at(-1).panelEvents;
      assert.equal(events.length, 2);
      assert.equal(events[0].contextItem, selected ? 'sample item' : undefined);
      assert.equal(events[1].menuChoice, selected ? 'inspect' : undefined);
      assert.equal(events[1].after, false);
      assert.doesNotMatch(JSON.stringify(events), /Parent|Remove|token|\[5\]/);
      assert.doesNotMatch(frames[1].frame.controls, /Parent|private preview/);
      assert.deepEqual(
        state.writes[1],
        scenario === 'escape' ? { key: 'escape' } : { click: { row: 3 } },
      );
    }
  }
});

test('independent window access fails closed without replaying an uncertain click', async (t) => {
  for (const scenario of [
    'manual',
    'missing',
    'early',
    'noop',
    'wrong source',
    'preexisting',
    'foreign',
    'thumbnail',
    'multiple',
    'lost focus',
    'bundle',
    'native denied',
    'wrong return',
  ]) {
    const { run, input, frames, state } = windowTask(t, scenario);
    const receipt = await run(input);
    const returning = scenario === 'wrong return';
    assert.equal(receipt.status, 'paused', scenario);
    assert.equal(receipt.lastDispatch, 'unknown', scenario);
    if (scenario === 'missing') {
      assert.equal(receipt.cause, 'missing_receipt');
      assert.equal(receipt.lastClick.missingReceipt, true);
    }
    if (scenario === 'multiple') {
      assert.equal(receipt.cause, 'ambiguous_target');
      assert.deepEqual(receipt.lastClick.windowDelta, { opened: 2, closed: 0 });
    }
    assert.equal(state.writes.length, returning ? 2 : 1, scenario);
    assert.equal(
      state.transitions.length,
      returning || scenario === 'native denied' ? 1 : 0,
      scenario,
    );
    assert.equal(frames.length, returning ? 2 : 1, scenario);
    if (!returning) assert.equal(state.childReads.length, 0, scenario);
  }
});

test('preview loss after a confirmed dispatch refreshes the parent without resending text', async (t) => {
  for (const scenario of ['refresh', 'repeat', 'lost', 'different error', 'focus changed']) {
    const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
      !fast ? verified : turn === 1 || scenario === 'repeat' ? 'type "query"' : 'done "verified"',
    );
    appWindows(
      state,
      () => [{ ...standardWindow, focused: scenario !== 'focus changed' || !state.writes.length }],
      () => [cgWindow(windowId)],
    );
    state.batch = (actions) => {
      state.writes.push(...actions);
      const r = result(
        null,
        {
          ...executed,
          window: null,
          missing_receipt: scenario === 'lost',
          timeline: { steps: [{ action: 'insert', ok: true, end_ms: 44 }] },
        },
        '1/1 OK, 0 unattempted. Check effects before retrying.',
      );
      r.isError = true;
      r.content.push(
        { type: 'text', text: '1. insert sent' },
        {
          type: 'text',
          text:
            scenario === 'different error'
              ? 'window lost'
              : 'preview unavailable. Observe again before deciding whether to retry.',
        },
      );
      return r;
    };
    const output = await run(taskInput);
    assert.deepEqual(state.writes, [{ insert: 'query' }], scenario);
    assert.equal(output.status, scenario === 'refresh' ? 'completed' : 'paused', scenario);
    if (scenario === 'refresh') assert.equal(output.lastDispatch, 'sent');
    else assert.equal(output.reason, 'unknown_outcome', scenario);
    if (!['refresh', 'repeat'].includes(scenario)) assert.equal(frames.length, 1);
  }
});
test('lost input receipt ends the task without a second command or a second model call', async (t) => {
  const { state, run, frames } = liveFixture(t, () => 'type "draft"');
  state.lost = true;
  const result = await run(taskInput);
  assert.equal(result.reason, 'unknown_outcome');
  assert.equal(result.lastDispatch, 'unknown');
  assert.equal(frames.length, 1);
  assert.equal(state.writes.length, 1);
  assert.equal((await run(taskInput)).status, 'stopped');
});
test('window tasks reject out-of-bounds clicks, cross-app commands, secure fields and bundled commands', async (t) => {
  for (const [cmd, reason] of [
    ['click 1600 0', 'invalid_point'],
    ['click 200 400\npress Enter', 'invalid_command'],
    ['open_app "Other"', 'invalid_command'],
    ['click 5 6', 'secure_input'],
  ]) {
    const { state, run } = liveFixture(t, () => cmd);
    if (reason === 'secure_input') {
      state.controls = '- [0] AXSecureTextField';
      state.ocr = () => assert.fail('unexpected visual read');
    }
    const result = await run(taskInput);
    assert.equal(result.reason, reason);
    if (reason === 'secure_input') assert.equal(state.reads, 0);
    assert.deepEqual(state.writes, []);
  }
});
test('window tasks require direct intent, image sharing, Drive and a scoped inference handle before capture', async (t) => {
  const { run, state, inference } = liveFixture(t, () => assert.fail('unexpected inference'));
  assert.equal(
    (await run(taskInput, { trigger: { kind: 'session' }, goalSession: true })).status,
    'drive_required',
  );
  assert.equal(
    (await run(taskInput, { freshBackground: true })).status,
    'interactive_run_required',
  );
  assert.equal((await run({ ...taskInput, model: 'untrusted' })).status, 'invalid_input');
  state.access = { drive: true, inference };
  assert.equal((await run(taskInput)).status, 'image_sharing_required');
  state.access = { drive: true, shareImages: true };
  assert.equal((await run(taskInput)).status, 'visual_model_unavailable');
  assert.equal(state.chooser.length, 0);
});
test('takeover while thinking aborts model work and blocks late writes and overlapping observations', async (t) => {
  const pending = Promise.withResolvers();
  const { state, run } = liveFixture(t, async ({ signal }) => {
    pending.resolve(signal);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    return 'click 400 200';
  });
  state.hasCursor = true;
  const result = run(taskInput);
  const signal = await pending.promise;
  assert.deepEqual(state.cursorEvents, ['start']);
  assert.equal((await run({ action: 'observe' })).status, 'busy');
  state.takeOver();
  assert.deepEqual(state.cursorEvents, ['start', 'close']);
  assert.ok(signal.aborted);
  assert.equal((await result).status, 'cancelled');
  assert.deepEqual(state.writes, []);
});

test('repeated stale observations pause at the guard with zero dispatched input', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ state, turn, fast }) => {
    if (!fast)
      return JSON.stringify({
        goal_met: false,
        keep_running: true,
        next_plan: 'Verify new control',
      });
    state.controls = '- [0] AXButton "Changed ' + turn + '"';
    return 'click 105 85';
  });
  const result = await run(taskInput);
  assert.equal(result.status, 'paused');
  assert.equal(result.reason, 'stale_context');
  assert.equal(result.lastDispatch, 'unattempted');
  assert.deepEqual(
    frames.map((f) => f.mode),
    ['vision', 'vision', 'review', 'vision'],
  );
  assert.deepEqual(state.writes, []);
});

test('repeated GUI actions force review and halt even when the reviewer asks to continue', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ fast }) =>
    fast
      ? 'scroll 400 200 0 3'
      : JSON.stringify({ goal_met: false, keep_running: true, next_plan: 'scroll again' }),
  );
  const result = await run(taskInput);
  assert.equal(result.reason, 'cycle', JSON.stringify(result));
  assert.equal(frames.length, 3);
  assert.equal(state.writes.length, 2);
});

test('a complete-looking provisional line is never dispatched after a failed or divergent stream', async (t) => {
  for (const truncated of [true, false]) {
    const { state, run, inference } = liveFixture(t, () => assert.fail());
    inference.complete = async ({ onDelta }) => {
      onDelta('click 105 85\n');
      if (truncated) throw Error('lost connection');
      return { text: 'click 205 185' };
    };
    const result = await run(taskInput);
    assert.equal(result.reason, 'model_failed');
    assert.deepEqual(state.writes, []);
  }
});

test('a missing OS grant keeps its native setup reason and never reaches the model', async (t) => {
  const { state, run } = liveFixture(t, () => assert.fail());
  state.accessibility = false;
  const result = await run(taskInput);
  assert.equal(result.status, 'paused');
  assert.equal(result.reason, 'setup_required');
  assert.deepEqual(state.writes, []);
});

test(
  'takeover also interrupts a pending review without waiting on the model',
  { timeout: 3000 },
  async (t) => {
    const blocked = Promise.withResolvers(),
      entered = Promise.withResolvers();
    const { state, run } = liveFixture(t, ({ fast, signal }) => {
      if (fast) return 'done "check"';
      entered.resolve(signal);
      return blocked.promise;
    });
    const result = run(taskInput);
    const signal = await entered.promise;
    state.takeOver();
    assert.equal((await result).status, 'cancelled');
    assert.ok(signal.aborted);
    blocked.resolve(verified);
    assert.deepEqual(state.writes, []);
  },
);

const richTree = '- [1] AXButton "Inbox"\n- [2] AXButton "Archive"\n- [3] AXButton "Drafts"';
test('menu-first AX trees preserve nested lists and resolve duplicate names by their parent', async (t) => {
  const { run, state, frames } = liveFixture(t, ({ turn, fast }) =>
    !fast ? verified : turn === 1 ? 'click_label "Archive"' : 'done "verified"',
  );
  state.controls = [
    '- [0] AXMenuBar',
    '  - [1] AXMenuBarItem "Archive"',
    '- [2] AXWindow "Viewer"',
    '  - [3] AXRow "Personal"',
    '    - [4] AXCell (Archive)',
    '  - [5] AXRow "Work"',
    '    - [6] AXCell',
    '      - AXStaticText = "Archive"',
  ].join('\n');
  const result = await run({ ...taskInput, goal: 'Open Archive under Work' });
  assert.equal(result.status, 'completed');
  assert.equal(frames[0].mode, 'ax');
  assert.doesNotMatch(frames[0].frame.controls, /AXMenu/);
  assert.deepEqual(state.writes, [{ click: { row: 6 } }]);
});

test('flat or partial lists require visual disambiguation, even with a matching heading', async (t) => {
  for (const partial of [true, false]) {
    const { run, state, frames } = liveFixture(t, ({ turn, fast }) =>
      !fast ? verified : turn === 1 ? 'click_row 4' : 'done "verified"',
    );
    state.controls =
      '- [0] AXWindow "Viewer"\n  - [1] AXCell (Personal)\n  - [2] AXCell (Archive)\n  - [3] AXCell (Work)\n  - [4] AXCell (Archive)';
    if (partial) {
      state.controls = state.controls.replace('  - [2] AXCell (Archive)\n', '');
      state.axReply = () => ({ tree_markdown: state.controls, truncated: true });
    }
    const receipt = await run({ ...taskInput, goal: 'Open Archive under Work' });
    assert.equal(frames[0].mode, 'vision');
    assert.ok(frames[0].image);
    assert.equal(receipt.status, 'completed');
    assert.deepEqual(state.writes, [{ click: { row: 4 } }]);
  }
});

test('only the same named list row can survive a redraw outside its column', async (t) => {
  for (const scenario of ['outside', 'child', 'renamed', 'inside', 'pixel']) {
    const child = scenario === 'child' || scenario === 'renamed';
    const shouldSend = scenario === 'outside' || scenario === 'child';
    let compared = 0;
    const { run, state } = liveFixture(t, ({ turn, fast }) => {
      if (!fast) return verified;
      if (turn > 1) return state.writes.length ? 'done "selected"' : 'pause "changed"';
      const bytes = Buffer.from(state.frame.data, 'base64');
      bytes[bytes.length - 1] ^= 1;
      state.frame = { ...state.frame, data: bytes.toString('base64') };
      return scenario === 'pixel' ? 'click 100 140' : 'click_row 1';
    });
    appWindows(
      state,
      () => [standardWindow],
      () => [cgWindow(windowId)],
    );
    state.controls =
      '- [0] AXWindow "Viewer"\n  - [1] ' +
      (child ? 'AXRow\n    - AXCell (Archive)' : 'AXCell (Archive)');
    const registry = state.registry;
    state.registry = (name, args) => {
      if (name !== 'get_window_state' || args.include_accessibility_tree !== undefined)
        return registry(name, args);
      const elements = [
        { role: 'AXWindow', frame: { x: 0, y: 40, w: 800, h: 552 } },
        { role: child ? 'AXRow' : 'AXCell', frame: { x: 10, y: 90, w: 180, h: 30 } },
      ].map((item, i) => ({ ...item, element_index: i, element_token: 's1234abcd:' + i }));
      return {
        structuredContent: {
          pid: selected.pid,
          window_id: windowId,
          snapshot_id: 's1234abcd',
          tree_markdown:
            scenario === 'renamed' ? state.controls.replace('Archive', 'Other') : state.controls,
          elements,
        },
      };
    };
    state.sameRegion = ({ before, after, left, right }) => {
      compared++;
      assert.notEqual(before, after);
      assert.equal(left, 0);
      assert.ok(right >= 92 && right < 384);
      return { same: scenario !== 'inside' };
    };
    const result = await run(taskInput);
    assert.equal(compared, scenario === 'pixel' || scenario === 'renamed' ? 0 : 1);
    assert.equal(result.status, shouldSend ? 'completed' : 'paused');
    assert.deepEqual(state.writes, shouldSend ? [{ click: { row: 1 } }] : []);
    assert.doesNotMatch(JSON.stringify(result), /base64|AXWindow/);
  }
});
const replan = JSON.stringify({
  goal_met: false,
  keep_running: true,
  next_plan: 'Use an alternative visible control',
});
test('AX-only decisions omit pixels and OCR, resolve one current row and review the complete image', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
    !fast ? verified : turn === 1 ? 'click_label "Inbox"' : 'done "Inbox opened"',
  );
  state.controls = richTree;
  const result = await run({ ...taskInput, goal: 'Open Inbox' });
  assert.equal(result.status, 'completed');
  assert.deepEqual(state.writes, [{ click: { row: 1 } }]);
  assert.deepEqual(
    frames.map((f) => f.mode),
    ['ax', 'vision', 'review'],
  );
  assert.equal(frames[0].image, undefined);
  assert.equal(frames[0].frame.ocr, undefined);
  assert.ok(frames[2].image.startsWith('data:image/jpeg;'));
  assert.equal(result.decisions.ax, 1);
});
test('ambiguous AX targets and ungrounded pixel commands switch to vision before any dispatch', async (t) => {
  for (const first of ['vision', 'click_label "Archive"', 'click 800 200']) {
    const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
      !fast
        ? verified
        : turn === 1
          ? first
          : turn === 2
            ? 'click_label "文件传输助手"'
            : 'done "opened"',
    );
    state.controls = richTree + '\n- [4] AXButton "Archive"';
    const result = await run({ ...taskInput, goal: 'Open Inbox' });
    assert.equal(result.status, 'completed');
    assert.deepEqual(
      frames.map((f) => f.mode),
      ['ax', 'vision', 'vision', 'review'],
    );
    assert.equal(frames[0].frame.seq, frames[1].frame.seq);
    assert.deepEqual(state.writes, [{ click: { point: [96, 48] } }]);
  }
});

test('a private session stays visual after an explicit request until a new matching AX target appears', async (t) => {
  for (const changed of [false, true]) {
    const { state, run, frames, inference } = liveFixture(t, ({ turn, fast }) => {
      if (!fast) return verified;
      if (turn === 1) return 'vision';
      if (turn === 2) return 'click 200 200';
      return 'done "checked"';
    });
    inference.withSession = (use) => use((input) => inference.complete(input));
    state.controls = richTree;
    state.nextControls =
      richTree + (changed ? '\n- [4] AXButton "Report"' : '\n- [4] AXButton "Other"');
    const goal = 'Open Inbox and check Report';
    const result = await run({ ...taskInput, goal });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(
      frames.map((f) => f.mode),
      ['ax', 'vision', changed ? 'ax' : 'vision', 'review'],
    );
    assert.equal(state.writes.length, 1);
    if (changed) {
      assert.equal(frames[2].frame.ax.change, 'full');
      assert.match(frames[2].frame.controls, /Report/);
      assert.equal(frames[2].goal, goal);
    }
  }
});

function enableCrop(state, { tiny = false, mismatch = false } = {}) {
  const read = state.ocr;
  state.ocr = (args) => {
    const base = read(args);
    if (!args.region) {
      if (tiny) base.lines[0].height = 0.02;
      return base;
    }
    assert.equal(args.includeCrop, true);
    assert.ok(args.image.startsWith('data:image/jpeg;base64,'));
    const bytes = Buffer.from(args.image.split(',')[1], 'base64');
    bytes.writeUInt16BE(384, 7);
    bytes.writeUInt16BE(512, 9);
    return {
      ...base,
      cropWidth: mismatch ? 511 : 512,
      cropHeight: 384,
      crop: 'data:image/jpeg;base64,' + bytes.toString('base64'),
    };
  };
}

test('small text automatically requests a crop, whose point maps to the original frame exactly once', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ mode, turn }) =>
    mode === 'crop'
      ? 'click 300 190'
      : mode === 'review'
        ? verified
        : turn === 1
          ? 'click 400 108'
          : 'done "verified"',
  );
  enableCrop(state, { tiny: true });
  const { inference } = state.access;
  const sharedModes = [];
  inference.withSession = (use) =>
    use((input) => {
      sharedModes.push(JSON.parse(input.prompt.split('\n\n').at(-1)).mode);
      return inference.complete(input);
    });
  const result = await run(taskInput);
  assert.deepEqual(sharedModes, ['vision', 'vision']);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.decisions.crop, 1);
  assert.equal(frames[1].target, '文件传输助手');
  assert.equal(frames[1].frame.controls, '');
  assert.equal(frames[1].frame.width, 512);
  assert.deepEqual(state.writes, [{ click: { point: [106, 45] } }]);
  assert.equal(state.chooser.length, 1);
});
test('a zoom cannot change the operation or authorize input after a crop mismatch', async (t) => {
  for (const [reply, reason] of [
    ['press enter', 'invalid_grounding'],
    ['click 512 100', 'invalid_point'],
    ['click 12 23', 'invalid_crop'],
  ]) {
    const { state, run } = liveFixture(t, ({ mode }) =>
      mode === 'crop' ? reply : 'locate 1580 798 "arrow"',
    );
    enableCrop(state, { mismatch: reason === 'invalid_crop' });
    const result = await run(taskInput);
    assert.equal(result.reason, reason, JSON.stringify(result));
    assert.deepEqual(state.writes, []);
  }
});
test('a missing crop target and an invalid AX row replan from new evidence without blind replay', async (t) => {
  for (const first of ['locate 1200 100 "small arrow"', 'click_row 999']) {
    const { run, state, frames } = liveFixture(t, ({ mode, turn }) =>
      turn === 1
        ? first
        : mode === 'crop'
          ? 'noop'
          : mode === 'review'
            ? state.writes.length
              ? verified
              : replan
            : state.writes.length
              ? 'done "verified"'
              : 'click_row 0',
    );
    enableCrop(state);
    const result = await run(taskInput);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.decisions.recoveries, 1);
    assert.ok(frames.find((f) => f.mode === 'review').frame.seq > 1);
    assert.deepEqual(state.writes, [{ click: { row: 0 } }]);
    assert.ok(frames.some((f) => f.history?.includes('Plan: Use an alternative visible control')));
  }
});
test('a changing list permits repeated scrolling and idle waiting triggers slow review', async (t) => {
  const { run, state } = liveFixture(t, ({ turn, mode }) =>
    mode === 'review' ? verified : turn <= 3 ? 'scroll 500 300 0 3' : 'wait 50',
  );
  const original = state.ocr;
  state.ocr = (args) => {
    const response = original(args);
    response.lines[0].text = 'Contact ' + state.writes.length;
    return response;
  };
  const result = await run(taskInput);
  assert.equal(result.status, 'completed');
  assert.equal(result.steps, 6);
  assert.equal(result.actions, 3);
  assert.equal(result.decisions.slow, 1);
});

test('Chat and Goal promote a matching launch with follow-up actions using only the current request', async (t) => {
  for (const [goalSession, requestText] of [
    [false, '你帮我打开下Viewer，给文件传输助手发送一句“测试中”'],
    [true, 'Open Viewer and find Inbox'],
  ]) {
    const { state, run, frames, inference } = liveFixture(t, ({ fast }) =>
      fast ? 'done "verified"' : verified,
    );
    inference.requestText = requestText;
    const result = await run({ action: 'open_app', app: 'Viewer' }, { goalSession });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.route, 'navigation');
    assert.equal(frames[0].goal, requestText);
    assert.equal(state.chooser.length, 1);
  }
});
test('a launch alone, an unrelated request, a question and a read-only observation never start the loop', async (t) => {
  for (const requestText of [
    '打开Viewer',
    '请打开Viewer，不要发送消息',
    'open Other and click Inbox',
    '打开Viewer，点击哪里？',
    '打开Viewer，点击 Inbox',
  ]) {
    const { run, inference, state } = liveFixture(t, () =>
      assert.fail('unexpected model invocation'),
    );
    inference.requestText = requestText;
    const action = requestText.endsWith(' Inbox') ? 'observe' : 'open_app';
    assert.equal((await run({ action, app: 'Viewer' })).status, 'observed');
    assert.deepEqual(state.writes, []);
    await run({ action: 'stop' });
  }
});

test('window tasks continue through review after 120,000 reported tokens and retain usage', async (t) => {
  const { state, run, inference } = liveFixture(t, () =>
    assert.fail('unexpected model invocation'),
  );
  const modes = [];
  inference.complete = async ({ prompt }) => {
    const { mode } = JSON.parse(prompt.split('\n\n').at(-1));
    modes.push(mode);
    if (mode === 'review') return { text: verified, usage: { inputTokens: 200, outputTokens: 12 } };
    return { text: 'escalate "verify"', usage: { inputTokens: 119999, outputTokens: 5 } };
  };
  const result = await run(taskInput);
  assert.equal(result.status, 'completed');
  assert.deepEqual(modes, ['vision', 'review']);
  assert.deepEqual(result.usage, { tokens: 120216, measured: 2, calls: 2 });
  assert.deepEqual(state.writes, []);
});

test('long serialized window evidence reaches the model without truncation', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ fast }) => (fast ? 'done "checked"' : verified));
  // JSON escaping can make a bounded OCR result much larger on the wire.
  const label = '\u0001'.repeat(100) + ' end';
  state.ocr = () => ({
    width: 1600,
    height: 800,
    cropWidth: 1600,
    cropHeight: 800,
    truncated: false,
    lines: Array.from({ length: 90 }, () => ({
      text: label,
      x: 0,
      y: 0,
      width: 0.1,
      height: 0.1,
      confidence: 0.95,
    })),
  });
  const result = await run(taskInput);
  assert.equal(result.status, 'completed');
  assert.ok(JSON.stringify(frames[0].frame).length > 48000);
  assert.deepEqual(frames[0].frame.ocr, Array(90).fill(label));
  assert.deepEqual(state.writes, []);
});

test('a target change during crop reasoning invalidates the original point and requires a fresh decision', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, mode, state }) => {
    if (turn === 1) return 'locate 800 300 "small button"';
    if (mode === 'crop') {
      state.controls = '- [0] AXButton "New destination"';
      return 'click 256 192';
    }
    return 'pause "different destination"';
  });
  enableCrop(state);
  const result = await run(taskInput);
  assert.equal(result.reason, 'model_pause');
  assert.equal(result.lastDispatch, 'unattempted');
  assert.equal(result.decisions.recoveries, 1);
  assert.deepEqual(
    frames.map((f) => f.frame.seq),
    [1, 1, 2],
  );
  assert.deepEqual(state.writes, []);
});

const observeAX = { action: 'observe', mode: 'ax' };

test('one authorized window reuses its driver, rotates views and releases the baseline on disconnect', async (t) => {
  const { run, state } = computerFixture(t);
  withAX(state);
  state.allowRun = true;
  state.controls =
    '- [1] AXButton "Inbox" [actions=[press]]\n- [2] AXMenuBar\n  - [3] AXButton "Menu"';
  const first = await run(observeAX);
  assert.equal(first.controls, '- [1] AXButton "Inbox"');
  assert.deepEqual(first.ax, { change: 'full', revision: 1, partial: false });
  assert.equal(first.frame, undefined);
  const next = await run(observeAX);
  assert.notEqual(next.view, first.view);
  assert.equal(next.controls, '');
  assert.equal(next.ax.change, 'no_change');
  assert.equal((await run({ action: 'click', row: 1, view: first.view })).status, 'stale_view');
  assert.equal((await run(observeAX, {}, 'other')).status, 'busy');
  const reset = await run({ ...observeAX, disableDiffing: true });
  assert.equal(reset.controls, first.controls);
  assert.equal(reset.ax.change, 'full');
  assert.deepEqual(state.axReads, [undefined, 's00000001', undefined]);
  assert.deepEqual(state.bindings, [selected.pid]);
  assert.equal(state.connections, 1);
  assert.equal(state.stopped, 0);
  assert.equal(state.reads, 0);
  const lost = state.disconnected;
  lost();
  assert.equal(state.stopped, 1);
  assert.equal((await run(observeAX)).status, 'stopped');
  assert.equal((await run(observeAX, {}, 'other')).ax.change, 'full');
  lost();
  assert.equal(state.connections, 2);
  assert.equal((await run(observeAX, {}, 'other')).ax.change, 'no_change');
  await run({ action: 'stop' }, {}, 'other');
  assert.equal(state.stopped, 2);
});

test('per-action review never carries native AX snapshots into another call', async (t) => {
  const { run, state } = computerFixture(t);
  withAX(state);
  await run(observeAX);
  const next = await run(observeAX);
  assert.equal(next.ax.change, 'full');
  assert.deepEqual(state.axReads, [undefined, undefined]);
  assert.equal(state.connections, 2);
  assert.equal(state.stopped, 2);
  assert.equal((await run({ action: 'click', view: next.view, row: 0 })).status, 'executed');
  assert.equal(state.prompts.length, 1);
  assert.equal(state.stopped, 3);
  assert.equal(state.bindings.length, 3);
});

test('native AX replacements keep local rows for name resolution without exposing registry tokens', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  withAX(state);
  state.controls =
    '- AXStaticText "Background content"\n'.repeat(360) +
    '- [1] AXButton "Inbox"\n  - [2] AXTextField [placeholder="Search" actions=[confirm]]';
  const before = await run(observeAX);
  assert.equal(before.controls, state.controls);
  state.controls = state.controls.replace('Inbox', 'Archive');
  state.axReply = ({ since }, snapshot) =>
    since === 's00000001'
      ? {
          since,
          since_status: 'diff',
          tree_diff: 'since s00000001\n~ [1] AXButton "Archive"',
          diff_counts: { added: 0, removed: 0, changed: 1 },
          elements: [{ element_index: 1, role: 'AXButton', element_token: snapshot + ':1' }],
        }
      : since
        ? { since, since_status: 'no_change', focused_element: '[2] AXTextField', elements: [] }
        : undefined;
  const changed = await run(observeAX);
  assert.equal(changed.ax.change, 'diff');
  assert.equal(changed.controls, '~ [1] AXButton "Archive"');
  assert.doesNotMatch(JSON.stringify(changed), /s0000|element_token|Search/);
  const same = await run(observeAX);
  assert.equal(same.ax.focused, '[2] AXTextField [placeholder="Search" actions=[confirm]]');
  assert.equal(same.controls, '');
  state.axReply = undefined;
  const written = await run({ action: 'click', name: 'Search', view: same.view });
  assert.equal(written.status, 'executed');
  assert.deepEqual(state.writes, [{ click: { row: 2 } }]);
  assert.equal(state.reads, 1);
  assert.equal(state.connections, 1);
});

test('ambiguous AX deltas and revision changes refresh once, partial reads cannot anchor a write', async (t) => {
  const { run, state } = computerFixture(t);
  withAX(state);
  state.allowRun = true;
  await run(observeAX);
  for (const change of [
    {
      since_status: 'diff',
      tree_diff: 'header\n+ [1] AXButton "Edit"',
      diff_counts: { added: 1, removed: 0, changed: 0 },
      elements: [],
    },
    {
      since_status: 'diff',
      tree_diff: 'header\n~ [0] button "Other"',
      diff_counts: { added: 0, removed: 0, changed: 1 },
      elements: [{ element_index: 0, role: 'button', element_token: 'different:0' }],
    },
    { since_status: 'diff', tree_diff: 'invalid' },
    { since_status: 'no_change' },
    { since_status: 'unknown_snapshot' },
  ]) {
    const before = state.axReads.length;
    state.controls += '\n- [' + before + '0] AXButton "Inbox"';
    state.axReply = ({ since }) => (since ? { since, ...change } : undefined);
    const full = await run(observeAX);
    assert.equal(full.ax.change, 'full');
    assert.equal(full.controls, state.controls);
    assert.equal(state.axReads.length, before + 2);
    assert.equal(state.axReads.at(-1), undefined);
  }
  state.axReply = () => ({ tree_markdown: state.controls, truncated: true });
  const partial = await run(observeAX);
  assert.equal(partial.ax.partial, true);
  assert.equal((await run({ action: 'click', row: 0, view: partial.view })).status, 'stale_view');
  assert.equal(state.axReads.at(-1), undefined);
  state.axReply = () => ({ degraded: true });
  assert.equal((await run(observeAX)).status, 'ax_unavailable');
  state.axReply = () => ({ window_id: windowId + 1, tree_markdown: state.controls });
  assert.equal((await run(observeAX)).status, 'target_lost');
  assert.equal(state.writes.length, 0);
});

test('window observation modes require image consent, skip OCR for screenshots and reset AX after visual reads', async (t) => {
  const { run, state } = chatFixture(t);
  withAX(state);
  const shot = { action: 'observe', mode: 'screenshot' };
  for (const input of [
    { ...observeAX, vision: false },
    { ...shot, disableDiffing: true },
    { ...shot, scope: 'desktop' },
    { ...shot, mode: 'other' },
  ])
    assert.equal((await run(input)).status, 'invalid_input');
  assert.equal((await run(shot)).status, 'image_unavailable');
  assert.equal(state.chooser.length, 0);
  let images = 0,
    calls = 0;
  const recognize = state.ocr;
  state.ocr = (args) => {
    calls++;
    return recognize(args);
  };
  state.access = { attachImage: () => images++ };
  await run({ ...observeAX, app: 'Viewer' });
  assert.equal(state.reads, 0);
  const image = await run(shot);
  assert.equal(image.controls, undefined);
  assert.equal(image.vision.aligned, true);
  assert.equal(images, 1);
  assert.equal(calls, 0);
  assert.equal(
    (await run({ action: 'click', view: image.view, row: 0 })).status,
    'invalid_control',
  );
  assert.equal((await run(observeAX)).ax.change, 'full');
  const both = await run({ action: 'observe', mode: 'combined' });
  assert.equal(both.controls, state.controls);
  assert.equal(both.vision.lines.length, 1);
  assert.equal(images, 2);
  assert.equal(calls, 1);
  assert.equal((await run(observeAX)).ax.change, 'full');
  assert.deepEqual(state.axReads, [undefined, undefined, undefined]);
  assert.equal(state.writes.length, 0);
});

test('a single named field inside a web area can drive multiple decisions without JPEG or OCR until review', async (t) => {
  let reads = 0;
  const { run, state, frames } = liveFixture(t, ({ turn, fast, state }) => {
    if (!fast) return verified;
    assert.equal(reads, 0);
    assert.equal(state.reads, turn - 1);
    return turn === 1 ? 'click_label "Search"' : 'done "selected"';
  });
  state.controls = state.nextControls =
    '- [0] AXWebArea\n  - [1] AXTextField [placeholder="Search" actions=[confirm]]';
  const ocr = state.ocr;
  state.ocr = (args) => {
    reads++;
    return ocr(args);
  };
  const result = await run({ ...taskInput, goal: 'Click Search' });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.deepEqual(
    frames.map((f) => f.mode),
    ['ax', 'ax', 'review'],
  );
  assert.equal(frames[1].frame.ax.change, 'no_change');
  assert.match(frames[1].frame.controls, /Search/);
  assert.equal(reads, 1);
  assert.deepEqual(state.writes, [{ click: { row: 1 } }]);
  assert.equal(state.stopped, 1);
});

test('a changed AX revision before dispatch skips the old row and replans on a new image', async (t) => {
  const { run, state, frames } = liveFixture(t, ({ turn, fast, state }) => {
    if (!fast) return verified;
    if (turn === 1) {
      state.controls = '- [1] AXButton "Other"\n- [2] AXButton "Inbox"';
      return 'click_row 1';
    }
    return turn === 2 ? 'click_row 2' : 'done "checked"';
  });
  state.controls = '- [1] AXButton "Inbox"';
  const result = await run({ ...taskInput, goal: 'Open Inbox' });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(frames[0].mode, 'ax');
  assert.equal(frames[1].mode, 'vision');
  assert.equal(result.decisions.recoveries, 1);
  assert.deepEqual(state.writes, [{ click: { row: 2 } }]);
});

test('a private decision session observes focus-only and replacement deltas with independent review', async (t) => {
  const { run, state, frames, inference } = liveFixture(t, ({ turn, fast, state }) => {
    if (!fast) return verified;
    if (turn === 1) return 'click_label "Search"';
    if (turn === 2) {
      state.nextControls = state.controls.replace('(Search)', '= "Example" (Search)');
      return 'type "Example"';
    }
    return 'done "field checked"';
  });
  const events = [];
  const metrics = channel('hi-skydive.inference');
  const record = (event) => events.push(event);
  metrics.subscribe(record);
  t.after(() => metrics.unsubscribe(record));
  let fastTurns = 0;
  inference.withSession = (use) =>
    use(async (input) => {
      fastTurns++;
      const reply = await inference.complete(input);
      return {
        ...reply,
        usage: { ...reply.usage, cachedInputTokens: 4, reasoningOutputTokens: 1 },
      };
    });
  state.sent = true;
  state.controls = state.nextControls =
    '- [1] AXTextField (Search) [placeholder="Search" actions=[confirm]]\n' +
    Array.from({ length: 75 }, (_, i) => '- [' + (i + 2) + '] AXStaticText "Item ' + i + '"').join(
      '\n',
    );
  state.axReply = ({ since }) =>
    since && !state.controls.includes('Example')
      ? { since, since_status: 'no_change', focused_element: '[1] AXTextField', elements: [] }
      : undefined;
  const goal = 'Enter Example in Search';
  const result = await run({ ...taskInput, goal });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.deepEqual(state.writes, [{ click: { row: 1 } }, { type: { row: 1, value: 'Example' } }]);
  assert.equal(fastTurns, 3);
  const [first, focused, entered, review] = frames;
  assert.equal(first.goal, goal);
  assert.equal(first.frame.ax.change, 'full');
  assert.equal(focused.frame.ax.baseSeq, first.frame.seq);
  assert.equal(focused.frame.ax.change, 'no_change');
  assert.match(focused.frame.ax.focused, /Search/);
  assert.equal(focused.frame.controls, '');
  assert.equal(focused.receipt.controlsChanged, false);
  assert.equal(focused.receipt.action, 'click_row');
  assert.equal(entered.frame.ax.change, 'diff');
  assert.equal(entered.frame.ax.baseSeq, focused.frame.seq);
  assert.match(entered.frame.controls, /^~ \[1\] AXTextField = "Example"/);
  assert.doesNotMatch(entered.frame.controls, /Item/);
  assert.equal(entered.receipt.controlsChanged, true);
  assert.equal(review.mode, 'review');
  assert.ok(review.image);
  assert.equal(review.goal, goal);
  assert.equal(review.history.length, 3);
  assert.deepEqual(
    events.map((e) => e.session),
    ['start', 'continue', 'continue', 'isolated'],
  );
  assert.ok(events.every((e) => e.taskId === result.taskId));
  assert.equal(events[1].cachedInputTokens, 4);
  assert.equal(events[1].reasoningOutputTokens, 1);
  assert.ok(events[1].promptBytes < events[0].promptBytes / 2);
  assert.ok(events[3].imageBytes > 0);
  assert.doesNotMatch(JSON.stringify(events), /Search|Example|base64|AXTextField/);
});

test('AX typing is bound to the focused named field and a focus-only change prevents dispatch', async (t) => {
  for (const moved of [false, true]) {
    let focused = 1;
    const { run, state, frames } = liveFixture(t, ({ turn, fast, state }) => {
      if (!fast) return verified;
      if (turn === 1) return 'click_label "Search"';
      if (turn === 2) {
        if (moved) focused = 2;
        state.nextControls = '- [1] AXTextField = "Example" (Search)\n- [2] AXTextField "Other"';
        return 'type "Example"';
      }
      return moved ? 'pause "focus lost"' : 'done "field checked"';
    });
    state.sent = true;
    state.controls = state.nextControls =
      '- [1] AXTextField (Search) [placeholder="Search" actions=[confirm]]\n- [2] AXTextField "Other"';
    state.axReply = ({ since }) =>
      since && !state.controls.includes('Example')
        ? {
            since,
            since_status: 'no_change',
            focused_element: '[' + focused + '] AXTextField',
            elements: [],
          }
        : undefined;
    const result = await run({ ...taskInput, goal: 'Enter Example in Search' });
    assert.equal(result.status, moved ? 'paused' : 'completed', JSON.stringify(result));
    assert.equal(frames[1].mode, 'ax');
    assert.match(frames[1].frame.ax.focused, /Search/);
    assert.equal(frames[2].mode, moved ? 'vision' : 'ax');
    assert.deepEqual(state.writes, [
      { click: { row: 1 } },
      ...(moved ? [] : [{ type: { row: 1, value: 'Example' } }]),
    ]);
  }
});

test('a focus-only click allows one targeted type and never replays an unconfirmed input', async (t) => {
  for (const retry of ['click', 'type']) {
    const { state, run } = liveFixture(t, ({ turn }) => {
      if (turn === 1 || retry === 'click') return 'click_row 44';
      return 'type "Example"';
    });
    searchWindow(state, 'full');
    state.sent = true;
    state.nextControls = state.controls;
    const result = await run({ ...taskInput, goal: 'Search for Example' });
    assert.equal(result.reason, 'unknown_outcome');
    assert.deepEqual(state.writes, [
      { click: { row: 44 } },
      ...(retry === 'type' ? [{ type: { row: 44, value: 'Example' } }] : []),
    ]);
  }
});

test('a native AX row cannot authorize a differently labelled Live control at the same index', async (t) => {
  const { run, state } = computerFixture(t);
  state.allowRun = true;
  withAX(state);
  state.controls = '- [1] AXButton "Inbox"';
  const first = await run(observeAX);
  state.axReply = ({ since }) => {
    state.controls = '- [1] AXButton "Other"';
    return { since, since_status: 'no_change', elements: [] };
  };
  const result = await run({ action: 'click', row: 1, view: first.view });
  assert.equal(result.status, 'stale_view');
  assert.equal(state.reservations, 0);
  assert.equal(state.writes.length, 0);
  state.axReply = undefined;
  assert.equal((await run(observeAX)).ax.change, 'full');
  assert.equal(state.axReads.at(-1), undefined);
});

function redraw(state) {
  const bytes = Buffer.from(state.frame.data, 'base64');
  bytes[bytes.length - 1] ^= 1;
  state.frame = { ...state.frame, data: bytes.toString('base64') };
}

test('a single redraw during a task capture is settled before the first visual decision', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
    !fast ? verified : turn === 1 ? 'click 400 200' : 'done "confirmed"',
  );
  const read = state.ocr;
  let captures = 0;
  state.ocr = (args) => {
    const out = read(args);
    if (++captures === 1) {
      redraw(state);
      out.lines[0].text = 'discarded';
    }
    return out;
  };
  const output = await run(taskInput);
  assert.equal(output.status, 'completed');
  assert.equal(output.decisions.recoveries, 0);
  assert.equal(state.writes.length, 1);
  assert.doesNotMatch(JSON.stringify(frames), /discarded/);
});

test('a changing window supplies read-only images for decisions and review, never input', async (t) => {
  for (const change of ['controls', 'pixels', 'missing']) {
    const { state, run, frames } = liveFixture(t, ({ fast, turn }) =>
      !fast ? verified : turn === 1 ? 'click 200 400' : 'done "checked"',
    );
    const original = state.ocr;
    state.ocr = (args) => {
      if (change === 'pixels') redraw(state);
      if (change === 'controls') state.controls = '- [1] AXButton "Refresh ' + state.reads + '"';
      return original(args);
    };
    if (change === 'missing') delete state.frame;
    const result = await run(taskInput);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(
      frames.map((f) => f.mode),
      ['vision', 'vision', 'review'],
    );
    assert.ok(frames.every((f) => f.image && f.frame.readOnly === true));
    assert.equal(result.decisions.recoveries, 1);
    assert.equal(result.lastDispatch, 'unattempted');
    assert.equal(state.reservations, 0);
    assert.deepEqual(state.writes, []);
  }
});

function searchWindow(state, scenario) {
  appWindows(
    state,
    () => [standardWindow],
    () => [cgWindow(windowId)],
  );
  const field =
    '- [44] AXTextField (Places and items) [id=Box placeholder="Places and items" actions=[press,cancel]]';
  const root = '- [0] AXWindow "Viewer"\n';
  const prefix = scenario === 'long' ? '- AXStaticText "long"\n'.repeat(450) : '';
  state.controls = root + prefix + field + '\n- AXStaticText "before"';
  state.axReply = ({ since }, snapshot) => {
    if (since && state.writes.length)
      return {
        since,
        since_status: 'no_change',
        focused_element: '[44] AXTextField',
        elements: [],
      };
    const fresh = state.axReads.length > 1;
    const element = {
      element_index: 44,
      role: 'AXTextField',
      subrole: 'AXSearchField',
      enabled: scenario !== 'disabled',
      frame: { x: fresh && scenario === 'moved' ? 165 : 15, y: 120, w: 230, h: 32 },
      label: 'Places and items',
      placeholder: 'Places and items',
      parent_index: 0,
      automation_id: fresh && scenario === 'replaced' ? 'Other' : 'Box',
      actions: ['AXPress', 'AXCancel'],
    };
    return {
      tree_markdown: state.controls,
      truncated: scenario !== 'long' && scenario !== 'full',

      elements: [
        { element_index: 0, role: 'AXWindow', frame: { x: 0, y: 40, w: 800, h: 552 } },
        element,
        { element_index: 46, role: 'AXButton', parent_index: 44, enabled: true, label: 'Search' },
        ...(scenario === 'duplicate' ? [{ ...element, element_index: 45 }] : []),
      ].map((e) => ({
        ...e,
        element_token: (scenario === 'bad-token' ? 's00000000' : snapshot) + ':' + e.element_index,
      })),
    };
  };
}
test('native search roles survive extra attributes, long views and unrelated AX changes with focused typing', async (t) => {
  for (const scenario of ['full', 'partial', 'long']) {
    const { state, run, frames } = liveFixture(t, ({ fast, state, turn }) => {
      if (!fast) return verified;
      if (turn === 1) {
        state.controls = state.nextControls = state.controls.replace('before', 'after');
        return 'click_label "搜索"';
      }
      if (turn === 2) return 'type "Example"';
      return 'done "checked"';
    });
    const { inference } = state.access;
    inference.withSession = (use) => use((input) => inference.complete(input));
    searchWindow(state, scenario);
    const initial = state.controls;
    const result = await run({ ...taskInput, goal: '搜索 Example' });
    assert.equal(result.status, 'completed', scenario + JSON.stringify(result));
    assert.deepEqual(
      frames.map((f) => f.mode),
      ['ax', 'ax', 'ax', 'review'],
    );
    assert.equal(frames[0].frame.controls, initial);
    if (scenario === 'partial') {
      assert.equal(frames[1].frame.ax.change, 'full');
      assert.match(frames[1].frame.controls, /AXTextField/);
    }
    assert.equal(!!frames[0].frame.ax.partial, scenario === 'partial');
    assert.match(frames[1].frame.ax.focused, /^\[44\] AXTextField/);
    assert.ok(frames[0].frame.ax.targets[0].names.includes('search'));
    assert.doesNotMatch(JSON.stringify(frames[0]), /s00000001|element_token|identity/);
    assert.deepEqual(state.writes, [
      { click: { row: 44 } },
      { type: { row: 44, value: 'Example' } },
    ]);
  }
});

test('a trailing toolbar button remains actionable after long multiline content and a large AX name index', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, fast }) =>
    !fast ? verified : turn === 1 ? 'click_label "New item"' : 'done "checked"',
  );
  appWindows(
    state,
    () => [standardWindow],
    () => [cgWindow(windowId)],
  );
  const buttons = Array.from({ length: 240 }, (_, i) => ({
    element_index: i + 1,
    role: 'AXButton',
    enabled: true,
    label: 'Document action ' + i,
    parent_index: 0,
    frame: { x: (i % 20) * 38, y: 100 + Math.floor(i / 20) * 30, w: 32, h: 25 },
  }));
  state.controls = [
    '- [0] AXWindow "Viewer"',
    '  - [241] AXTextArea = "first line\n' + '文'.repeat(9000) + '\nlast line"',
    ...buttons.map((b) => '  - [' + b.element_index + '] AXButton "' + b.label + '"'),
    '  - [242] AXToolbar',
    '    - [243] AXButton (New item) [actions=[press] custom_actions=["Move","Remove"]]',
  ].join('\n');
  state.axReply = (_, snapshot) => ({
    tree_markdown: state.controls,
    truncated: true,
    elements: [
      { element_index: 0, role: 'AXWindow', frame: { x: 0, y: 40, w: 800, h: 552 } },
      ...buttons,
      { element_index: 242, role: 'AXToolbar', parent_index: 0 },
      {
        element_index: 243,
        role: 'AXButton',
        parent_index: 242,
        label: 'New item',
        enabled: true,
        frame: { x: 30, y: 50, w: 32, h: 25 },
      },
    ].map((e) => ({ ...e, element_token: snapshot + ':' + e.element_index })),
  });
  const initial = state.controls;
  const result = await run({ ...taskInput, goal: 'Click New item' });
  assert.equal(result.status, 'completed');
  assert.equal(frames[0].mode, 'ax');
  assert.equal(frames[0].frame.ax.partial, true);
  assert.equal(frames[0].frame.ax.targets.length, buttons.length + 1);
  assert.equal(frames[0].frame.controls, initial);
  assert.deepEqual(state.writes, [{ click: { row: 243 } }]);
  const evidence = frames.at(-1).navigationEvidence;
  assert.equal(evidence[0].clickedLabel, 'New item');
  assert.doesNotMatch(JSON.stringify(evidence), /Move|Remove|actions|first line|last line|243/);
});

test('late thumbnail detection rechecks AX focus after restore before dispatching any text', async (t) => {
  for (const focusLost of [false, true]) {
    const { state, run, frames } = liveFixture(t, ({ turn }) => {
      if (turn === 1) return 'click_row 44';
      if (turn === 2) {
        // AX still reports a focused editor. Only the Live writer sees the tile.
        state.liveBounds = { width: 92, height: 111 };
        return 'type "Example"';
      }
      return 'pause "inspected"';
    });
    searchWindow(state, 'full');
    state.sent = true;
    state.nextControls = state.controls;
    const surface = state.surface,
      axReply = state.axReply;
    state.surface = (method, args) => {
      if (method === 'restore') delete state.liveBounds;
      return surface(method, args);
    };
    state.axReply = (...args) => {
      const reply = axReply(...args);
      if (focusLost && state.raises.length) delete reply.focused_element;
      return reply;
    };
    const result = await run({ ...taskInput, goal: 'Search for Example' });
    assert.equal(result.reason, 'model_pause', JSON.stringify(result));
    assert.deepEqual(state.raises, [windowId]);
    assert.deepEqual(state.writes, [
      { click: { row: 44 } },
      ...(focusLost ? [] : [{ type: { row: 44, value: 'Example' } }]),
    ]);
    assert.equal(frames[2].mode, focusLost ? 'vision' : 'ax');
  }
});

test('a fresh partial AX observation after waiting probes current field focus before typing', async (t) => {
  const { state, run, frames } = liveFixture(t, ({ turn, mode }) => {
    if (mode !== 'ax') return 'pause "missing focus"';
    if (turn === 1) return 'click_row 44';
    if (turn === 2) return 'wait 50';
    if (turn === 3) return 'type "Example"';
    return 'pause "checked"';
  });
  searchWindow(state, 'partial');
  state.sent = true;
  state.nextControls = state.controls;
  const result = await run({ ...taskInput, goal: 'Search for Example' });
  assert.equal(result.reason, 'model_pause');
  assert.match(frames[2].frame.ax.focused, /^\[44\] AXTextField/);
  assert.deepEqual(state.writes, [{ click: { row: 44 } }, { type: { row: 44, value: 'Example' } }]);
});

test('incomplete AX evidence cannot authorize ambiguous, disabled, moved or substituted controls', async (t) => {
  for (const scenario of ['disabled', 'duplicate', 'bad-token', 'moved', 'replaced']) {
    const { state, run, frames } = liveFixture(t, ({ mode }) =>
      mode === 'ax' ? 'click_row 44' : 'pause "check"',
    );
    searchWindow(state, scenario);
    const result = await run({ ...taskInput, goal: 'Search for an item' });
    assert.equal(result.status, 'paused', scenario + JSON.stringify(result));
    assert.equal(frames[0].mode, ['moved', 'replaced'].includes(scenario) ? 'ax' : 'vision');
    assert.equal(frames.at(-1).mode, 'vision');
    assert.equal(state.reservations, 0);
    assert.deepEqual(state.writes, []);
  }
});

test('a visual click may survive a redraw only over a verified stable OCR target and header', async (t) => {
  for (const scenario of [
    'outside',
    'inside',
    'duplicate',
    'low',
    'truncated',
    'keyboard',
    'restored',
    'restoredChanged',
  ]) {
    const restore = scenario.startsWith('restored');
    const safe = scenario === 'outside' || scenario === 'restored';
    const { state, run } = liveFixture(t, ({ state, turn, fast }) => {
      if (!fast) return verified;
      if (turn > 1) return state.writes.length ? 'done "verified"' : 'pause "changed"';
      redraw(state);
      if (restore) state.offscreen = true;
      return scenario === 'keyboard' ? 'press Enter' : 'click 400 200';
    });
    appWindows(
      state,
      () => [standardWindow],
      () => (state.offscreen ? [] : [cgWindow(windowId)]),
    );
    const surface = state.surface;
    state.surface = (method, args) => {
      const response = surface(method, args);
      if (method === 'restore') state.offscreen = false;
      return response;
    };
    const original = state.ocr;
    state.ocr = (args) => {
      const reading = original(args);
      if (scenario === 'duplicate') reading.lines.push({ ...reading.lines[0], x: 0.55 });
      if (scenario === 'low') reading.lines[0].confidence = 0.2;
      if (scenario === 'truncated') reading.truncated = true;
      return reading;
    };
    let compared = 0;
    state.sameRegion = ({ left, right, top, bottom }) => {
      compared++;
      assert.ok(left < 48 && right > 144 && right < 384 && top < 24 && bottom > 72 && bottom < 192);
      return { same: safe };
    };
    const result = await run(taskInput);
    assert.equal(compared, restore || ['outside', 'inside'].includes(scenario) ? 1 : 0, scenario);
    assert.deepEqual(state.raises, restore ? [windowId] : []);
    assert.equal(result.status, safe ? 'completed' : 'paused');
    assert.deepEqual(state.writes, safe ? [{ click: { point: [96, 48] } }] : []);
  }
});

test('a downscaled OCR label tolerates rounding only inside its verified bounds', async (t) => {
  for (const y of [200, 208]) {
    const { state, run } = liveFixture(t, ({ fast, turn, state, mode }) => {
      if (mode === 'crop') return 'click 256 192';
      if (!fast) return verified;
      if (turn > 1) return state.writes.length ? 'done "checked"' : 'pause "changed"';
      redraw(state);
      return 'click 400 ' + y;
    });
    appWindows(
      state,
      () => [standardWindow],
      () => [cgWindow(windowId)],
    );
    enableCrop(state);
    const original = state.ocr;
    state.ocr = (args) => {
      const r = original(args);
      Object.assign(r.lines[0], { y: 0.242, height: 0.013 });
      return r;
    };
    state.sameRegion = () => ({ same: true });
    const out = await run(taskInput);
    assert.equal(out.status, y === 200 ? 'completed' : 'paused', JSON.stringify(out));
    assert.equal(state.writes.length, y === 200 ? 1 : 0);
  }
});
