// Run only against a separately built checkout. No driver, device or remote model is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const cwd = resolve(process.argv[2]);
assert.equal(
  execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim(),
  '72524e4fa5beb60fcd5252292c1e0746e16eabcf',
);
const entry = pathToFileURL(resolve(cwd, 'dist/index.js'));
const {
  LiveSkydiveHost,
  LiveLoop,
  LiveTriggerRouter,
  createInMemoryCompanionTransportPair,
  BINARY_KIND_JPEG,
} = await import(entry);
const jpeg = createRequire(entry)('jpeg-js');
const width = 160,
  height = 100;
function picture(seq) {
  return jpeg.encode({ width, height, data: Buffer.alloc(width * height * 4, seq * 100) }).data;
}
const frame = {
  seq: 1,
  companionSeq: 1,
  frameGen: 1,
  width,
  height,
  jpeg: picture(1),
  ts: Date.now(),
};
const executor = {
  beginTask() {},
  async endTask() {},
  async releaseAll() {},
  async execute(command) {
    return { command, ok: true, startedAt: Date.now(), finishedAt: Date.now() };
  },
};
const idleModel = {
  async prefill() {},
  async detectMaxModelLen() {},
  async completeSlow() {
    throw Error('Unexpected slow call');
  },
};
async function watch(routed) {
  let calls = 0,
    now = Date.now();
  const loop = new LiveLoop({
    clock: () => now,
    model: {
      ...idleModel,
      async *streamFast() {
        calls++;
        yield 'noop\n';
      },
    },
    executor,
    frames: {
      latest: () => frame,
      capture: async () => frame,
      waitFresh: async () => ({ fresh: false }),
    },
  });
  const router = new LiveTriggerRouter({ loop, clock: () => now });
  const trace = [];
  try {
    for (let n = 1; n <= 9; n++) {
      now += n === 9 ? 3600000 : 10000;
      const next = { ...frame, ts: now, seq: n };
      const ratio = n <= 6 ? 0.25 : 0.95;
      if (routed) await router.onFrame(next, ratio).watchPromise;
      else await loop.submitScreenWatch(next, ratio);
      trace.push(calls);
    }
    assert.deepEqual(trace, [1, 2, 3, 4, 5, 6, 6, 6, 6]);
  } finally {
    await loop.close();
  }
}

async function probe(mode) {
  const pair = createInMemoryCompanionTransportPair();
  const client = pair.createCompanionClient();
  let calls = 0;
  const sent = [],
    accepted = [],
    raw = [];
  const custom = !mode.startsWith('original');
  const direct = mode.includes('direct');
  const rotate = mode.includes('rotate');
  const host = new LiveSkydiveHost({
    transport: pair.hostTransport,
    settings: { mode: 'drive' },
    enableHostDirectOpen: false,
    enableLocalScreenCaptureFallback: false,
    shellRunner: async () => {
      throw Error('Unexpected shell');
    },
    params: { fastTurnMaxActions: 4, postActionSettleMs: 1, postActionFreshTimeoutMs: 10 },
    liveModel: {
      ...idleModel,
      async *streamFast() {
        if (++calls === 1) {
          if (rotate) {
            sendFrame(2);
            await wait(20);
          }
          yield 'click 40 30\n';
          if (mode === 'speech' || mode === 'burst') yield 'click 60 40\n';
        }
        yield 'done "ok"\n';
      },
    },
    ...(custom && {
      liveExecutor: {
        ...executor,
        async execute(command, observed, signal) {
          const result = await executor.execute(command);
          if (command.verb !== 'click') return result;
          raw.push([command.args.x, command.args.y, observed.companionSeq]);
          const current = host.frameStore.latest();
          if (
            signal.aborted ||
            current.companionSeq !== observed.companionSeq ||
            current.frameGen !== observed.frameGen
          )
            return { ...result, ok: false, error: 'stale_context' };
          const point = [command.args.x, command.args.y].map((n, i) =>
            direct ? Math.round((n * [width, height][i]) / 1000) : n,
          );
          assert.ok(point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height);
          accepted.push(point);
          if (mode === 'speech') host.pushLiveSpeech('stop');
          return result;
        },
      },
    }),
  });
  function sendFrame(seq) {
    const rect = [0, 0, width, height];
    client.sendEnvelope('media.frame.meta', {
      seq,
      frame_gen: 1,
      width,
      height,
      scale: 1,
      display_id: 1,
      active_display_rect: rect,
      displays: [{ display_id: 1, rect, is_active: true }],
      frontmost_app: 'Fixture',
      frontmost_bundle_id: 'org.example.fixture',
      capture_pid: 4242,
      capture_bundle_id: 'org.example.fixture',
      cursor: { x: 10, y: 10 },
    });
    client.sendBinary(BINARY_KIND_JPEG, Date.now(), seq, picture(seq));
  }
  await host.start();
  try {
    host.setProactiveWatchEnabled(false);
    client.on('message', ({ type, data }) => {
      if (type !== 'computer.commands') return;
      sent.push([data.frame_seq, data.cmds]);
      queueMicrotask(() => {
        const retry = mode === 'original-retry' && sent.length === 1;
        if (retry) sendFrame(2);
        client.sendEnvelope('computer.command.results', {
          cmd_id: data.cmd_id,
          ok: !retry,
          status: retry ? 'failed' : 'succeeded',
          code: retry ? 'stale_context' : 'ok',
        });
      });
    });
    client.connect();
    client.sendEnvelope('auth', {
      token: host.authToken,
      protocol_version: 1,
      protocol_minor: 1,
      app_version: '1.0.0-test',
      pid: 7070,
      capabilities: ['protocol.v1.1', 'lease.actuator_epoch'],
    });
    sendFrame(1);
    await wait(25);
    assert.equal(host.frameStore.latest()?.companionSeq, 1);
    if (direct)
      await host.executeDirectActionLine('click 500 500', {
        modeOverride: 'drive',
        coordinateSpaceOverride: 'norm1000',
      });
    else await host.runTurn('Test the control');
    if (custom) assert.deepEqual(sent, []);
    if (direct) assert.equal(calls, 0);
    switch (mode) {
      case 'normal':
        assert.deepEqual(accepted, [[40, 30]]);
        break;
      case 'original-rotate':
        assert.deepEqual(
          sent.map(([seq]) => seq),
          [2],
        );
        break;
      case 'rotate':
        assert.deepEqual(raw, [[40, 30, 1]]);
        assert.deepEqual(accepted, []);
        break;
      case 'original-retry':
        assert.deepEqual(
          sent.map(([seq, cmds]) => [seq, cmds[0].line]),
          [
            [1, 'click 40 30'],
            [2, 'click 40 30'],
          ],
        );
        break;
      case 'burst':
        assert.deepEqual(accepted, [
          [40, 30],
          [60, 40],
        ]);
        break;
      case 'speech':
        assert.deepEqual(accepted, [[40, 30]]);
        break;
      case 'original-direct':
        assert.deepEqual(
          sent.map(([, cmds]) => cmds[0].args.slice(0, 2)),
          [[80, 50]],
        );
        break;
      case 'direct':
        assert.deepEqual(raw, [[500, 500, 1]]);
        assert.deepEqual(accepted, [[80, 50]]);
        break;
    }
    console.log(mode, 'passed');
  } finally {
    client.close();
    await host.stop('shutdown');
  }
}
await watch(false);
await watch(true);
for (const mode of [
  'normal',
  'original-rotate',
  'rotate',
  'original-retry',
  'burst',
  'speech',
  'original-direct',
  'direct',
])
  await probe(mode);
