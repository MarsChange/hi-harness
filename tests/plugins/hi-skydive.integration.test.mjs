import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { runtime } from '../support/npm-runtime.mjs';
import { testDirectory } from '../support/test-directory.mjs';
import { pnpmCommand } from '../../scripts/dev/workspaces.mjs';
import { loadInstalledPlugins } from '../../packages/plugin-sdk/dist/index.js';

const id = 'hi-skydive';
const noInstall = async () => assert.fail('No dependency installation');

test('the public catalog exposes an opt-in Hi-Skydive page and interactive computer, vision and watch tools', async (t) => {
  const service = await runtime(t, noInstall);
  const chat = service.chat();
  const page = async () => (await chat.pluginUi('desktop')).items.find((p) => p.pluginId === id);
  const plugin = async () => (await chat.plugins()).items.find((p) => p.manifest.id === id);
  const request = (path, body = {}) => chat.pluginRequest(id, 'POST', path, body);
  assert.equal(
    (await chat.pluginCatalog()).find((p) => p.manifest.id === id)?.manifest.name,
    'Hi-Skydive',
  );
  assert.equal((await plugin()).desiredEnabled, false);
  assert.equal((await plugin()).manifest.version, '0.1.0');
  assert.equal(await page(), undefined);
  assert.equal((await chat.setPluginEnabled(id, true)).state, 'enabled');
  assert.ok(
    (await page()).definition.contributions.some(
      (p) => p.kind === 'page' && p.target === 'app.navigation',
    ),
  );
  const catalog = async () =>
    (await service.gateway().request('GET', '/v1/runtime-extension')).tools.find(
      (t) => t.name === 'skydive_computer',
    );
  const tool = await catalog();
  assert.equal(tool.interactiveOnly, true);
  assert.equal(tool.inputSchema.properties.open.type, 'boolean');
  assert.equal(tool.inputSchema.properties.vision.type, 'boolean');
  assert.deepEqual(tool.inputSchema.properties.action.enum, [
    'status',
    'task',
    'observe',
    'list_apps',
    'list_windows',
    'open_app',
    'focus_window',
    'restore_window',
    'switch_display',
    'click',
    'double_click',
    'right_click',
    'hover',
    'menu',
    'drag',
    'scroll',
    'type',
    'set',
    'insert',
    'key',
    'shortcut',
    'select_all',
    'find',
    'save',
    'undo',
    'expect',
    'middle_click',
    'triple_click',
    'mouse_move',
    'press_key',
    'copy',
    'cut',
    'paste',
    'redo',
    'clipboard_read',
    'clipboard_write',
    'batch',
    'stop',
  ]);
  const tools = (await service.gateway().request('GET', '/v1/runtime-extension')).tools;
  for (const name of ['skydive_inspect', 'skydive_watch']) {
    assert.equal(tools.find((t) => t.name === name)?.interactiveOnly, true);
    assert.equal(
      (await service.invoke(name, name === 'skydive_watch' ? { action: 'list' } : {})).output
        .status,
      'interactive_run_required',
    );
  }
  assert.deepEqual((await request('/state')).watches, []);
  await assert.rejects(request('/watch', { action: 'start', change: true, durationSeconds: 90 }));
  await assert.rejects(request('/watch', { action: 'stop', watchId: 'unknown' }));
  assert.equal((await request('/state')).phase, 'idle');
  assert.equal((await request('/state')).autoSelect, false);
  assert.equal((await request('/state')).showCursor, true);
  for (const [route, key] of [
    ['/drive', 'drive'],
    ['/images', 'shareImages'],
  ]) {
    assert.equal((await request('/state'))[key], false);
    await assert.rejects(request(route, { [key]: 'yes' }));
    assert.equal((await request(route, { [key]: true }))[key], true);
    assert.equal((await request(route, { [key]: false }))[key], false);
  }
  await assert.rejects(request('/cursor', { showCursor: 0 }));
  assert.equal((await request('/cursor', { showCursor: false })).showCursor, false);
  await assert.rejects(request('/selection', { autoSelect: 'yes' }));
  assert.equal((await request('/selection', { autoSelect: true })).autoSelect, true);
  for (const old of ['/start', '/pause', '/play', '/settings']) await assert.rejects(request(old));
  assert.equal(
    (await service.invoke('skydive_computer', { action: 'status' })).output.phase,
    'idle',
  );
  assert.deepEqual((await service.invoke('skydive_computer', { action: 'observe' })).output, {
    status: 'interactive_run_required',
  });
  await service.restart();
  assert.equal((await plugin()).state, 'enabled');
  assert.equal((await request('/state')).autoSelect, true);
  assert.equal((await request('/state')).showCursor, false);
  assert.equal((await request('/selection', { autoSelect: false })).autoSelect, false);
  assert.equal((await catalog()).name, 'skydive_computer');
  assert.equal((await request('/state')).phase, 'idle');
  await chat.setPluginEnabled(id, false);
  assert.equal(await page(), undefined);
  await assert.rejects(request('/state'));
});

test('Hi-Skydive hot-loads from an archive, publishes its page, and offers discovery without granting window access', async (t) => {
  const dest = await testDirectory('hh-skydive-');
  const folder = fileURLToPath(new URL('../../plugins/extensions/hi-skydive/', import.meta.url));
  const exec = promisify(execFile);
  await exec(process.execPath, ['package.mjs'], { cwd: folder });
  const [cmd, args] = pnpmCommand(['pack', '--pack-destination', dest]);
  await exec(cmd, args, { cwd: join(folder, 'dist/npm') });
  const archive = (await readFile(join(dest, 'hi-harness-plugin-hi-skydive-0.1.0.tgz'))).toString(
    'base64',
  );
  // A distribution can offer either a bundled extension or an npm trial with this ID.
  const base = process.env.HH_PLUGIN_CATALOG;
  const data = JSON.parse(await readFile(base, 'utf8'));
  data.plugins = data.plugins.filter((p) => p.manifest.id !== id);
  await mkdir(join(dest, 'dist'));
  await symlink(resolve(dirname(base), '../node_modules'), join(dest, 'node_modules'), 'junction');
  const catalog = join(dest, 'dist/plugin-catalog.json');
  await writeFile(catalog, JSON.stringify(data));
  const installedPlugins = await loadInstalledPlugins(catalog, () =>
    assert.fail('Expected local modules'),
  );
  const service = await runtime(t, noInstall, undefined, { installedPlugins });
  const chat = service.chat();
  assert.equal((await chat.inspectPluginTrial({ archive })).pluginId, id);
  assert.equal((await chat.startPluginTrial({ archive })).state, 'enabled');
  assert.ok((await chat.pluginUi('desktop')).items.some((row) => row.pluginId === id));
  const request = (path, body = {}) => chat.pluginRequest(id, 'POST', path, body);
  let state = await request('/state');
  for (let i = 0; state.configuring && i < 60; i++) {
    await delay(80);
    state = await request('/state');
  }
  assert.equal(state.configuring, false);
  const mac = process.platform === 'darwin' && parseInt(release(), 10) >= 23;
  assert.equal(state.driver, mac ? 'unavailable' : 'unsupported');
  assert.equal(state.phase, 'idle');
  await assert.rejects(request('/install'));
  const tools = (await service.invoke('plugins_discover', { pluginId: id })).output;
  assert.deepEqual(
    tools.map((t) => t.name),
    ['skydive_computer', 'skydive_inspect'],
  );
  const invoke = (action) =>
    service.invoke('plugins_execute', {
      pluginId: id,
      name: 'skydive_computer',
      arguments: { action },
    });
  assert.equal((await invoke('status')).output.phase, 'idle');
  assert.equal((await invoke('observe')).output.status, 'interactive_run_required');
  await chat.stopPluginTrial(id);
  assert.deepEqual((await service.invoke('plugins_discover', { pluginId: id })).output, []);
  assert.ok(!(await chat.pluginUi('desktop')).items.some((row) => row.pluginId === id));
});

test('Runtime records reviewed plugin alerts in unified output with one identity per match', async (t) => {
  const pluginId = 'watch-receipt-test';
  let reviews = 0;
  const service = await runtime(t, noInstall, undefined, {
    accountModelProviders: [
      {
        id: 'fixture',
        name: 'Fixture',
        runtimes: {},
        inferenceProtocol: 'chat-completions',
        models: async () => [{ id: 'local-review', name: 'Local review', source: 'custom' }],
        async forward(_, request) {
          assert.equal(request.namespace, 'output-review');
          reviews++;
          return Response.json({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    decision: 'inapp',
                    reason: 'User requested this alert',
                    category: 'other',
                  }),
                },
              },
            ],
          });
        },
      },
    ],
    plugins: [
      {
        definition: {
          manifest: {
            id: pluginId,
            version: '1.0.0',
            kind: 'extension',
            contractVersion: 1,
            implementation: 'experimental',
            capabilities: ['conversation:push', 'http:register'],
          },
          async create(ctx) {
            ctx.http.register({
              method: 'POST',
              path: '/fixture',
              async handle() {
                return {
                  body: await ctx.conversations.notify({
                    messageKey: 'fixture',
                    text: 'Build status changed.',
                  }),
                };
              },
            });
            return { async stop() {} };
          },
        },
        grants: ['conversation:push', 'http:register'],
      },
    ],
  });
  const chat = service.chat();
  await chat.setPluginEnabled(pluginId, true);
  await service.gateway().request('POST', '/v1/outputs/settings', {
    reviewModel: { model: 'local-review', accountProviderId: 'fixture' },
    quietEnabled: false,
  });
  const send = () => chat.pluginRequest(pluginId, 'POST', '/fixture', {});
  const first = await send();
  assert.ok(first.requestId && first.status);
  assert.equal((await send()).requestId, first.requestId);
  let receipt;
  for (let attempt = 0; attempt < 80; attempt++) {
    receipt = await service.gateway().request('GET', '/v1/outputs/' + first.requestId);
    if (receipt.status === 'written') break;
    await delay(50);
  }
  assert.equal(receipt.requestId, first.requestId);
  assert.equal(receipt.status, 'written', receipt.reason);
  assert.equal(reviews, 1);
  assert.equal(receipt.decision, 'inapp');
  assert.equal(receipt.reviewReason, 'User requested this alert');
});
