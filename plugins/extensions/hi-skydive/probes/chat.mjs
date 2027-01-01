import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
// Drive only a disposable app with a random bundle ID and matching window title.
// The local Return handler copies the draft into a label. There is no network client.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyFileSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import plugin from '../dist/index.js';
export async function probeChat({
  exercise,
  stage = process.argv.includes('--stage'),
  dock = process.argv.includes('--dock'),
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hh-chat-')),
    name = 'SkyDialog' + randomUUID().slice(0, 8),
    id = 'dev.fixture.' + name;
  const path = dir + '/' + name + '.app/Contents';
  process.on('exit', () => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(path + '/MacOS', { recursive: true });
  writeFileSync(
    path + '/Info.plist',
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleName</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
  );
  execFileSync('/usr/bin/swiftc', [
    import.meta.dirname + '/Chat.swift',
    '-o',
    path + '/MacOS/' + name,
  ]);
  const controller = new AbortController(),
    handlers = new Map();
  const host = await plugin.create({
    signal: controller.signal,
    request: {
      scope: { tenantId: 'test', accountId: 'test', agentId: 'test' },
      principalId: 'fixture',
    },
    tools: {
      register(tool, fn) {
        handlers.set(tool.name, fn);
      },
    },
    http: { register() {} },
    storage: {
      async get(k) {
        return { value: /^(auto-select|drive|share-images)-/.test(k) };
      },
    },
  });
  let attached = 0;
  const call = (name, input, inference) =>
    handlers.get('skydive_' + name)(
      {
        name: 'skydive_' + name,
        runId: 'fixture',
        origin: { conversationId: 'fixture', runId: 'fixture', trigger: { kind: 'human' } },
        input,
      },
      (url) => {
        assert.ok(url.startsWith('data:image/jpeg;base64,'));
        attached++;
      },
      inference,
    );
  const run = async (input, tool = 'computer') => {
    const result = await call(tool, input);
    console.log(input.action ?? tool, result.status);
    return result;
  };
  let child, cover;
  const check = async () => {
    child.stdin.write('status\n');
    const [data] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) });
    const [mini, active, visible, w, h] = data.toString().trim().split(' ');
    console.log({ mini, active, visible, w, h });
    return {
      mini: mini === 'true',
      active: active === 'true',
      visible: visible === 'true',
      width: Number(w),
    };
  };
  try {
    const deadline = Date.now() + 30000;
    let status;
    while ((status = await call('computer', { action: 'status' })).configuring) {
      assert.ok(Date.now() < deadline, 'Driver setup timed out');
      await wait(300);
    }
    assert.equal(
      status.driver,
      'available',
      'The fixture requires an authorized Hi-Skydive driver',
    );
    const handoff = process.argv.includes('--handoff');
    child = spawn(path + '/MacOS/' + name, handoff ? ['--handoff'] : [], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    await wait(1200);
    if (dock) {
      child.stdin.write('minimize\n');
      await wait(1200);
      assert.ok(
        (await check()).mini,
        'The test window did not minimize into the Dock. Stage Manager can redirect it to the sidebar.',
      );
    }
    const coverWindow = async () => {
      // Another test app takes the foreground without inspecting any user window.
      const other = name + 'Cover';
      const contents = dir + '/' + other + '.app/Contents';
      mkdirSync(contents + '/MacOS', { recursive: true });
      writeFileSync(
        contents + '/Info.plist',
        readFileSync(path + '/Info.plist', 'utf8').replaceAll(name, other),
      );
      copyFileSync(path + '/MacOS/' + name, contents + '/MacOS/' + other);
      cover = spawn(contents + '/MacOS/' + other, [], { stdio: ['pipe', 'ignore', 'inherit'] });
      await wait(1800);
      const before = await check();
      assert.ok(
        !before.active && (!before.visible || before.width <= 200),
        'Enable Stage Manager before using --stage',
      );
    };
    if (stage) await coverWindow();
    if (exercise) {
      const receipt = await exercise({
        id,
        tool: plugin.tools.find((t) => t.name === 'skydive_computer'),
        invoke: handlers.get('skydive_computer'),
      });
      assert.equal(receipt?.status, 'completed', JSON.stringify(receipt));
      assert.ok(receipt.decisions.slow > 0);
      child.stdin.write('verify\n');
      const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) });
      assert.equal(line.toString().trim(), 'verified');
    } else if (handoff) {
      const receipt = await call(
        'computer',
        {
          action: 'task',
          app: id,
          open: true,
          goal: 'Click Open details, then Return to list and verify Returned once.',
        },
        {
          signal: controller.signal,
          async complete({ prompt }) {
            const { mode, untrustedWindow: view } = JSON.parse(prompt.split('\n\n').at(-1));
            console.log(mode, view.seq);
            if (view.seq === 1 || view.seq === 2) {
              const label = view.seq === 1 ? 'Open details' : 'Return to list';
              assert.ok(view.controls.includes(label));
              return { text: 'click_label ' + JSON.stringify(label) };
            }
            if (mode !== 'review') assert.equal(view.seq, 3);
            assert.match(view.controls, /Returned once/);
            return {
              text:
                mode === 'review'
                  ? JSON.stringify({
                      goal_met: true,
                      keep_running: false,
                      next_plan: '',
                      user_reply: 'Returned once',
                    })
                  : 'done "Returned once"',
            };
          },
        },
      );
      assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
      assert.equal(receipt.actions, 2);
      assert.equal(receipt.summary, 'Returned once');
    } else if (process.argv.includes('--windows')) {
      const listed = await run({ action: 'list_apps', app: id });
      assert.ok(listed.apps.some((app) => app.bundleId === id && app.running));
      const inventory = await run({ action: 'list_windows', app: id });
      const original = inventory.windows.find((w) => w.title === id);
      assert.ok(original);
      if (stage || dock) assert.equal(original.ready, false);
      if (dock) assert.equal(original.minimized, true);
      assert.equal(attached, 0);
      const result = await run({ action: 'open_app', app: id });
      assert.equal(result.status, 'observed');
      assert.ok(result.window.endsWith(id) && result.controls.includes('Search'));
      const after = await check();
      assert.ok(after.active && !after.mini && after.visible && after.width >= 800);
      const current = await run({ action: 'list_windows', app: id });
      assert.ok(
        current.windows.some(
          (w) => w.window === original.window && w.ready && (w.focused || w.main),
        ),
      );
    } else if (process.argv.includes('--ax') && process.argv.includes('--loop')) {
      const midStage = process.argv.includes('--mid-stage');
      const receipt = await call(
        'computer',
        {
          action: 'task',
          app: id,
          title: id,
          open: true,
          goal: 'Click Search and enter Local fixture. Check the Search field.',
        },
        {
          signal: controller.signal,
          async complete({ image, prompt }) {
            const { mode, untrustedWindow: window } = JSON.parse(prompt.split('\n\n').at(-1));
            if (mode === 'review') {
              assert.match(image, /^data:image\/jpeg/);
              assert.match(window.controls, /Local fixture/);
              return {
                text: JSON.stringify({
                  goal_met: true,
                  keep_running: false,
                  next_plan: '',
                  user_reply: 'Field verified',
                }),
              };
            }
            assert.equal(mode, 'ax');
            assert.equal(image, undefined);
            // AppKit may focus the field on launch. Exercise the click even then.
            if (window.seq === 1) return { text: 'click_label "Search"' };
            if (window.controls.includes('Local fixture')) return { text: 'done "Field updated"' };
            assert.match(window.ax.focused ?? '', /Search/);
            if (midStage && !cover) {
              // Let the click finish activating the editor before switching apps.
              await wait(2200);
              await coverWindow();
              return { text: 'wait 200' };
            }
            return { text: 'type "Local fixture"' };
          },
        },
      );
      console.log(receipt);
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.decisions.ax, midStage ? 4 : 3);
      assert.equal(receipt.decisions.vision, 0);
      if (midStage) {
        assert.ok(cover);
        const restored = await check();
        assert.ok(restored.active && restored.visible && restored.width >= 800);
      }
      assert.equal(receipt.actions, 2);
      assert.equal(attached, 0);
    } else if (process.argv.includes('--ax')) {
      const observe = { action: 'observe', mode: 'ax' };
      const initial = await run({ ...observe, app: id, title: id });
      assert.equal(initial.ax?.change, 'full', JSON.stringify(initial));
      const search = initial.controls.match(/\[(\d+)\] AXTextField .*Search/);
      assert.ok(search);
      const row = Number(search[1]);
      const stable = await run(observe);
      assert.equal(stable.ax.change, 'no_change');
      assert.equal(stable.ax.revision, initial.ax.revision);
      assert.equal(stable.controls, '');
      assert.notEqual(stable.view, initial.view);
      const click = await run({ action: 'click', row, view: stable.view });
      assert.match(click.ax?.focused ?? '', /Search/);
      const type = await run({ action: 'type', row, value: 'Local fixture', view: click.view });
      assert.ok(type.ax?.revision > initial.ax.revision, JSON.stringify(type));
      assert.match(type.controls, /Local fixture/);
      assert.equal(attached, 0);
      const shot = await run({ action: 'observe', mode: 'screenshot' });
      assert.equal(shot.vision?.aligned, true);
      assert.equal(shot.controls, undefined);
      assert.equal(attached, 1);
      const reset = await run(observe);
      assert.equal(reset.ax?.change, 'full');
      assert.match(reset.controls, /Local fixture/);
      const combined = await run({ action: 'observe', mode: 'combined' });
      assert.ok(combined.vision?.lines.some((line) => line.text.includes('Local fixture')));
      assert.equal(attached, 2);
      assert.equal((await run({ action: 'stop' })).status, 'stopped');
    } else if (process.argv.includes('--loop')) {
      const seen = [];
      const zoom = process.argv.includes('--crop');
      const midStage = process.argv.includes('--mid-stage');
      const receipt = await call(
        'computer',
        {
          action: 'task',
          app: id,
          title: id,
          open: true,
          goal: 'Scroll the fixture contacts and open File Transfer. Stop at the composer.',
        },
        {
          signal: controller.signal,
          async complete({ image, prompt, onDelta }) {
            const { mode, untrustedWindow: window } = JSON.parse(prompt.split('\n\n').at(-1));
            if (mode === 'ax') {
              assert.equal(image, undefined);
              assert.equal(window.ocr, undefined);
              assert.match(window.controls, /Composer/);
              return { text: 'done "Composer visible"' };
            }
            assert.ok(image.startsWith('data:image/jpeg;base64,'));
            if (mode === 'crop') {
              assert.ok(zoom);
              assert.equal(window.width, 512);
              assert.equal(window.height, 384);
              assert.ok(window.ocr.includes('文件传输助手'));
              return { text: 'click 240 192' };
            }
            const { width, height, seq, controls, ocr } = window;
            const point = Math.floor(width * 0.15) + ' ' + Math.floor(height * 0.34);
            const found = ocr.includes('文件传输助手');
            const phase = found ? (controls.includes('Composer') ? 'header' : 'row') : 'list';
            console.log('Loop frame', seq, phase);
            seen.push(phase);
            if (!found) assert.ok(ocr.includes('Contacts'));
            if (!onDelta) {
              assert.equal(phase, 'header');
              return {
                text: JSON.stringify({
                  goal_met: true,
                  keep_running: false,
                  next_plan: '',
                  user_reply: 'Composer verified',
                }),
              };
            }
            if (midStage && phase === 'row' && !cover) await coverWindow();
            const text =
              phase === 'list'
                ? 'scroll ' + point + ' 0 3'
                : phase === 'row'
                  ? zoom
                    ? 'locate ' + point + ' "文件传输助手"'
                    : 'click ' + point
                  : 'done "Composer visible"';
            onDelta(text.slice(0, 2));
            onDelta(text.slice(2));
            return { text };
          },
        },
      );
      console.log(receipt);
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.actions, 2);
      if (midStage) {
        assert.ok(cover);
        const restored = await check();
        assert.ok(restored.active && restored.visible && restored.width >= 800);
      }
      assert.equal(receipt.decisions.crop, Number(zoom));
      assert.equal(receipt.decisions.ax, 1);
      assert.deepEqual([...new Set(seen)], ['list', 'row', 'header']);
      assert.equal(attached, 0);
      assert.doesNotMatch(JSON.stringify(receipt), /base64|AXWindow/);
    } else {
      const open = { action: 'open_app', app: id, title: id };
      let r = await run(open);
      assert.equal(r.status, 'observed');
      assert.ok(r.window.endsWith(id));
      assert.equal(attached, 1);
      assert.ok(r.controls.includes('Search'));
      const step = async (input) => {
        r = await run({ view: r.view, ...input });
        assert.ok(['sent', 'executed'].includes(r.status));
        assert.equal(r.verifyEffect, true);
        assert.equal(r.vision?.imageAttached, true);
        await wait(500);
      };
      const after = await check();
      assert.ok(!after.mini && after.visible && after.width >= 800);
      if (process.argv.includes('--scroll')) {
        const list = r.vision.lines.find((l) => l.text === 'Contacts');
        assert.ok(list?.point);
        await step({ action: 'scroll', direction: 'down', amount: 3, ...list.point });
      } else {
        await step({ action: 'find' });
        await step({ action: 'insert', text: '文件传输助手' });
      }
      r = await run(
        { app: id, text: '文件传输助手', region: { x: 0, y: 0.19, width: 0.45, height: 0.52 } },
        'inspect',
      );
      assert.equal(r.lines?.length, 1);
      assert.equal(r.lines[0].text, '文件传输助手');
      assert.ok(r.lines[0].point);
      await step({ action: 'click', ...r.lines[0].point });
      assert.ok(r.vision?.lines.some((l) => l.text === '文件传输助手' && l.x > 0.4));
      assert.ok(r.controls.includes('Composer'));
      await step({ action: 'insert', text: '测试中' });
      assert.ok(r.vision.lines.some((l) => l.text === '测试中' && l.y > 0.65));
      await step({ action: 'key', key: 'enter' });
      assert.ok(r.vision.lines.some((l) => l.text === '测试中' && l.y < 0.65));
      assert.equal((await run({ action: 'stop' })).status, 'stopped');
    }
    console.log('Verified the simulated chat locally.');
  } finally {
    await host.stop();
    controller.abort();
    cover?.stdin.end();
    cover?.kill();
    child?.stdin.end();
    child?.kill();
  }
}
if (import.meta.main) await probeChat();
