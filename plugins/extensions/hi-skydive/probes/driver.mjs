// Metadata only. Do not enumerate applications, select targets or send input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { release } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { Driver, previewUri } from '../dist/driver.js';
import { deviceEnv, stdio } from '../dist/stdio.js';

const executable = process.argv[2];
assert.ok(executable && isAbsolute(executable), 'Provide the absolute path to the pinned driver');
const helper = resolve(dirname(executable), '../../../hi-skydive-device');
execFileSync('/usr/bin/codesign', [
  '--verify',
  '--deep',
  '--strict',
  '-R',
  '=identifier "dev.hh.hi-skydive"',
  resolve(dirname(executable), '../..'),
]);
for (const file of [executable, helper])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', file]);
const run = (...args) =>
  execFileSync(executable, args, { encoding: 'utf8', env: deviceEnv(), timeout: 10000 });
const status = JSON.parse(run('permissions', 'status'));
assert.equal(status.driver, 'hi-skydive');
assert.equal(status.version, '0.86.0');
assert.equal(status.revision, 'c0d4b49c851fc27859d9ecf39e6e3782900fb264');
assert.equal(typeof status.accessibility, 'boolean');
const [major, minor] = release().split('.').map(Number);
assert.equal(
  status.accessibility_scope,
  major > 27 || (major === 27 && minor >= 3) ? 'all_apps' : 'legacy',
);
assert.equal(typeof status.screen_recording, 'boolean');
assert.throws(() => run('--help'), { status: 64 });
assert.throws(() => run('permissions', 'request'), { status: 64 });
const local = stdio(
  helper,
  [],
  () => {},
  () => {},
);
try {
  assert.deepEqual(await local.request('start', { code: '123456', windows: [] }), {
    cancelled: true,
  });
  assert.deepEqual(await local.request('start', { agent: true, windows: [] }), { cancelled: true });
  assert.deepEqual(await local.request('beginAction', { allowRun: true }), { approved: false });
  assert.deepEqual(
    await local.request('confirmAction', { action: 'click', control: '[0] Click' }),
    { approved: false },
  );
} finally {
  local.close();
}
const peer = stdio(
  executable,
  ['mcp', '--direct'],
  () => {},
  () => {},
);
try {
  const driver = new Driver(peer);
  await driver.initialize();
  await driver.subscribe();
  await assert.rejects(peer.request('resources/read', { uri: previewUri }), /no_preview/);
  await peer.request('resources/unsubscribe', { uri: previewUri });
  console.log(
    'Native signatures, version, permission status, tools and preview isolation verified.',
  );
} finally {
  peer.close();
}
assert.throws(() => run('mcp', '--foreground'), { status: 64 });
assert.throws(() => run('mcp', '--reviewed-pid', '0'), { status: 64 });
const scoped = stdio(
  executable,
  ['mcp', '--reviewed-pid', String(process.pid)],
  () => {},
  () => {},
);
try {
  const actor = new Driver(scoped, process.pid);
  await actor.initialize();
  const { tools } = await scoped.request('tools/list');
  assert.deepEqual(
    tools.map((t) => t.name),
    ['computer'],
  );
  const names = Object.keys(tools[0].inputSchema.properties.actions.items.properties);
  assert.deepEqual(names.sort(), [
    'click',
    'double_click',
    'drag',
    'expect',
    'hover',
    'insert',
    'key',
    'menu',
    'right_click',
    'scroll',
    'set',
    'shortcut',
    'type',
  ]);
  await assert.rejects(actor.select(process.pid + 1), /target_lost/);
  console.log('PID-bound Live actor exposes all 13 actions and rejects retargeting.');
} finally {
  scoped.close();
}
