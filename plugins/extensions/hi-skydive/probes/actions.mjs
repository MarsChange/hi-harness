// Run only against the generated AppKit window. Never inspect clipboard data.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Computer } from '../dist/computer.js';
import { Driver } from '../dist/driver.js';
import { DriverSetup } from '../dist/setup.js';
import { device, executable } from '../dist/device.js';
import { stdio } from '../dist/stdio.js';

const dir = mkdtempSync(join(tmpdir(), 'skydive-actions-'));
const title = 'SkyTest-' + randomUUID().slice(0, 12);
const foreground = process.argv.includes('--foreground');
const desktop = process.argv.includes('--desktop');
const setup = new DriverSetup(new AbortController().signal);
let child, state;
const cursor = [];
const computer = new Computer(setup, {
  driver(reviewedPid) {
    if (reviewedPid !== undefined) assert.equal(reviewedPid, child.pid);
    const driver = new Driver(
      stdio(
        executable,
        reviewedPid === undefined
          ? ['mcp', '--direct']
          : ['mcp', '--reviewed-pid', String(reviewedPid)],
        () => {},
        () => {},
      ),
      reviewedPid,
    );
    const windows = driver.windows.bind(driver);
    driver.windows = async () =>
      (await windows()).filter(
        (w) => w.pid === child.pid && w.window === state.window && w.title === title,
      );
    return driver;
  },
  local(stop) {
    const peer = stdio(
      device,
      [],
      (event) => {
        if (event.method === 'takeover') stop();
      },
      stop,
    );
    return {
      ...peer,
      notify(method, params) {
        if (method === 'cursor') cursor.push(params);
        peer.notify(method, params);
      },
      request(method, args, timeout) {
        if (method === 'confirmAction') {
          if (args.steps[0]?.scope === 'desktop') {
            assert.ok(desktop && state.pad);
            assert.equal(args.steps.length, 1);
            const step = args.steps[0];
            assert.equal(step.x, state.pad.x);
            assert.equal(step.y, state.pad.y);
            if (step.action === 'drag') {
              assert.equal(step.toX, state.pad.toX);
              assert.equal(step.toY, state.pad.y);
            }
            return peer.request(method, args, timeout);
          }
          // Fixture-only approval. The test window binds these menu commands
          // to its own named pasteboard. Never approve a system clipboard call.
          if (['copy', 'cut', 'paste'].includes(args.action)) {
            assert.deepEqual(args.steps, [{ action: args.action }]);
          } else if (args.action === 'drag') {
            assert.deepEqual(args.steps[0].modifiers, ['shift']);
            assert.equal(args.steps[0].delivery, undefined);
            assert.equal(args.steps[0].scope, undefined);
          } else if (['hover', 'menu', 'click', 'triple_click'].includes(args.action)) {
            // Foreground input always goes through real interactive approval.
            return peer.request(method, args, timeout);
          } else {
            assert.deepEqual(args.steps, [
              { action: 'press_key', key: 'left', modifiers: ['shift'] },
            ]);
          }
          return peer.request('beginAction');
        }
        return peer.request(method, args, timeout);
      },
    };
  },
});
const runId = randomUUID();
const invoke = (input) =>
  computer.invoke(
    {
      name: 'skydive_computer',
      runId,
      callId: randomUUID(),
      input,
      origin: { conversationId: 'fixture', runId, trigger: { kind: 'human' } },
    },
    false,
    'fixture',
    true,
  );
try {
  await setup.begin('check', false);
  assert.equal(setup.state.driver, 'available');
  const bin = join(dir, 'SkyAuditTest');
  execFileSync('/usr/bin/xcrun', ['swiftc', join(import.meta.dirname, 'Window.swift'), '-o', bin]);
  child = spawn(bin, foreground || desktop ? [title, '--pointer'] : [title], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    state = JSON.parse(line);
  });
  for (let i = 0; i < 50 && !state; i++) await delay(100);
  assert.equal(state?.pid, child.pid);
  await delay(300);
  let snapshot = await invoke({ action: 'observe', title });
  assert.equal(snapshot.status, 'observed');
  assert.ok(snapshot.controls.includes(title));
  assert.ok(snapshot.frame.width > 0 && snapshot.frame.height > 0);
  const { width, height } = snapshot.frame;
  const write = async (step) => {
    const input = { view: snapshot.view, ...step };
    snapshot = await invoke(input);
    await delay(170);
    console.log(
      step.action,
      snapshot.status,
      snapshot.steps?.map((s) => s.status),
    );
    assert.ok(['executed', 'sent'].includes(snapshot.status), JSON.stringify({ snapshot, state }));
    assert.equal((await invoke(input)).status, 'stale_view');
  };
  const x = Math.floor(width / 3),
    y = Math.floor(height * 0.8);
  if (foreground) {
    await write({ action: 'triple_click', x, y });
    assert.ok(state.events.includes('down_3'));
    await write({ action: 'click', modifiers: ['shift'], x, y });
    assert.deepEqual(state.events.slice(-3), ['shift', 'down_1', 'up']);
    await write({ action: 'menu', path: ['Edit', 'Find'] });
    assert.equal(state.events.at(-1), 'find');
    // A menu can change the frontmost app and redraw the title bar.
    await delay(600);
    snapshot = await invoke({ action: 'observe' });
    assert.equal(snapshot.status, 'observed');
    await write({ action: 'hover', x, y });
    assert.equal(state.insidePad, true);
  } else if (desktop) {
    assert.ok(state.pad, 'Keep the test pad visible on the primary display');
    const { x, y, toX } = state.pad;
    const at = { scope: 'desktop', x, y };
    await write({ action: 'mouse_move', ...at });
    assert.equal(state.insidePad, true);
    await write({ action: 'click', ...at });
    assert.deepEqual(state.events.slice(-2), ['down_1', 'up']);
    await write({ action: 'scroll', ...at, direction: 'down', amount: 1 });
    assert.equal(state.events.at(-1), 'scrollY');
    await write({ action: 'drag', ...at, toX, toY: y, steps: 12, durationMs: 330 });
    assert.deepEqual(state.events.slice(-3), ['down_1', 'drag', 'up']);
  } else {
    const guarded = await invoke({
      view: snapshot.view,
      action: 'batch',
      actions: [
        { action: 'expect', text: 'MissingTestLabel' },
        { action: 'click', name: 'Check' },
      ],
    });
    assert.equal(guarded.status, 'expect_failed');
    assert.deepEqual(
      guarded.steps.map((s) => s.status),
      ['failed', 'unattempted'],
    );
    assert.equal(state.label, 'Unchanged');
    assert.equal(cursor.length, 0);
    snapshot = guarded;
    await write({ action: 'click', name: 'Check' });
    assert.equal(state.label, 'Confirmed');
    assert.equal(cursor[0]?.kind, 'click');
    assert.ok(
      Number.isFinite(cursor[0].screenX) && Number.isFinite(cursor[0].screenY),
      JSON.stringify(cursor),
    );
    for (const action of ['copy', 'cut', 'paste', 'find', 'save', 'undo', 'redo']) {
      await write({ action });
      assert.ok(state.events.includes(action), JSON.stringify(state));
      assert.equal(state.label, action === 'cut' ? '' : 'Confirmed');
    }
    await write({ action: 'double_click', x, y });
    assert.ok(state.events.includes('down_2'));
    await write({ action: 'right_click', x, y });
    assert.ok(state.events.includes('right'));
    await write({ action: 'middle_click', x, y });
    assert.ok(state.events.includes('middle'));
    await write({ action: 'drag', x, y, toX: 2 * x, toY: y });
    assert.deepEqual(state.events.slice(-3), ['down_1', 'drag', 'up']);
    for (const button of ['right', 'middle']) {
      await write({ action: 'drag', x, y, toX: 2 * x, toY: y, button, steps: 12, durationMs: 320 });
      assert.deepEqual(state.events.slice(-3), [button, button + '_drag', button + '_up']);
    }
    await write({
      action: 'drag',
      x,
      y,
      toX: 2 * x,
      toY: y,
      modifiers: ['shift'],
      steps: 15,
      durationMs: 460,
    });
    assert.deepEqual(state.events.slice(-4), ['shift', 'down_1', 'drag', 'up']);
    await write({ action: 'scroll', direction: 'down', by: 'page', x, y, amount: 2 });
    const page = state.scrollDeltas.reduce((a, b) => a + b, 0);
    assert.ok(page > 0);
    for (const [direction, event] of [
      ['down', 'scrollY'],
      ['right', 'scrollX'],
    ]) {
      await write({ action: 'scroll', direction, amount: 2, x, y });
      assert.ok(state.events.includes(event));
      if (direction === 'down') {
        const line = state.scrollDeltas.reduce((a, b) => a + b, 0) - page;
        assert.ok(line > 0 && page > line, JSON.stringify(state.scrollDeltas));
      }
    }
    await write({
      action: 'batch',
      actions: [
        { action: 'click', x, y: Math.floor(height * 0.22) },
        { action: 'select_all' },
        { action: 'insert', text: 'SkyBatch' },
        { action: 'key', key: 'enter' },
      ],
    });
    assert.equal(snapshot.steps.length, 4);
    assert.equal(state.field, 'SkyBatch');
    assert.ok(state.events.includes('Enter'));
    await write({
      action: 'batch',
      actions: Array.from({ length: 12 }, () => ({ action: 'expect', text: 'SkyBatch' })),
    });
    assert.equal(snapshot.steps.length, 12);
    assert.ok(snapshot.steps.every((step) => step.status === 'executed'));
    await write({ action: 'set', name: 'AuditField', value: '' });
    assert.equal(state.field, '');
    await write({ action: 'type', name: 'AuditField', value: 'Hello' });
    assert.equal(state.field, 'Hello');
    await write({ action: 'key', key: 'right' });
    await write({ action: 'press_key', key: 'left', modifiers: ['shift'] });
    assert.equal(state.selected, 1);
    const notes = snapshot.controls.match(/\[(\d+)\] AXTextArea/);
    assert.ok(notes, snapshot.controls);
    await write({ action: 'set', row: Number(notes[1]), value: 'First\n第二行' });
    assert.equal(state.notes, 'First\n第二行');
    await write({ action: 'scroll', direction: 'down', amount: 1, by: 'page', focus: true });
    assert.ok(state.events.includes('pageDown'));
    await write({ action: 'scroll', direction: 'down', amount: 1, name: 'Notes' });
  }
  if (foreground || desktop) assert.equal(cursor.length, 0);
  else {
    assert.ok(cursor.some((c) => c.kind === 'drag' && c.toU > c.u));
    assert.ok(cursor.some((c) => c.kind === 'scroll' && c.direction === 'down'));
    assert.ok(cursor.some((c) => c.kind === 'typing'));
  }
  assert.equal((await invoke({ action: 'stop' })).status, 'stopped');
  console.log('AppKit fixture and receipts verified.');
} finally {
  computer.stop();
  child?.stdin.end();
  rmSync(dir, { recursive: true, force: true });
}
