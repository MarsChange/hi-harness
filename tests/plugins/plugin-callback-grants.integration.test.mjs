import { testDirectory } from '../support/test-directory.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createToolExtension } from '../../packages/runtime/dist/index.js';
import { createPluginHost } from '../../packages/plugin-sdk/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const alice = {
  scope: { tenantId: 't', accountId: 'alice', agentId: 'default' },
  principalId: 'alice',
  requestId: 'request',
  traceId: 'trace',
};
async function eventually(check) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await delay(20);
  }
  throw new Error('Expected state was not reached');
}
async function directory(t) {
  const directory = await testDirectory('hh-plugins-');

  return path.join(directory, 'state.sqlite');
}
async function fixture(t, registrations, notify) {
  const storage = await openSqliteStorage(await directory(t));
  const host = createPluginHost({
    storage,
    notify,
    pushMessage: async () => {
      throw new Error('Not configured');
    },
  });
  for (const registration of registrations) host.register(registration);
  t.after(async () => {
    await host.close();
    await storage.close();
  });
  return { storage, host, hooked: host.wrapStorage(storage) };
}
function registration(id, capabilities, create, extra = {}) {
  return {
    definition: {
      manifest: {
        id,
        kind: 'extension',
        version: '1.0.0',
        contractVersion: 1,
        implementation: 'experimental',
        capabilities,
      },
      create,
    },
    grants: capabilities,
    ...extra,
  };
}

test('disabling drains existing callbacks, aborts the activation and revokes old host APIs after re-enable', async (t) => {
  let api;
  let finish;
  let started;
  let stops = 0;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const f = await fixture(t, [
    registration('lifecycle', ['http:register', 'storage:write'], async (context) => {
      api = context;
      context.http.register({
        method: 'GET',
        path: '/slow',
        async handle() {
          started();
          await new Promise((resolve) => {
            finish = resolve;
          });
          return { body: 'finished' };
        },
      });
      return {
        async stop() {
          stops++;
        },
      };
    }),
  ]);
  await f.host.enable(alice, 'lifecycle');
  const oldApi = api;
  const running = f.host.handleHttp(alice, 'lifecycle', 'GET', '/slow', { query: {}, body: null });
  await entered;
  let disabled = false;
  const disabling = f.host.disable(alice, 'lifecycle').then(() => {
    disabled = true;
  });
  await eventually(() => oldApi.signal.aborted);
  assert.equal(disabled, false);
  await assert.rejects(
    f.host.handleHttp(alice, 'lifecycle', 'GET', '/slow', { query: {}, body: null }),
    { code: 'not_found' },
  );
  finish();
  await running;
  await disabling;
  assert.equal(stops, 1);
  await f.host.enable(alice, 'lifecycle');
  assert.throws(
    () => oldApi.storage.put({ id: 'bad', expectedRevision: null, value: 'bad' }),
    /revoked/,
  );
  assert.equal(
    (await api.storage.put({ id: 'ok', expectedRevision: null, value: 'ok' })).revision,
    1,
  );
});

test('reviewed plugin updates require the grant and bind source and idempotency to the plugin', async (t) => {
  const calls = [],
    contexts = {};
  const create = (id) => async (ctx) => {
    contexts[id] = ctx;
    return { async stop() {} };
  };
  const { host } = await fixture(
    t,
    ['one', 'two', 'none'].map((id) =>
      registration(id, id === 'none' ? [] : ['conversation:push'], create(id)),
    ),
    async (context, input) => {
      calls.push({ context, input });
      return { status: 'reviewing', requestId: 'output' };
    },
  );
  for (const id of ['one', 'two', 'none']) await host.enable(alice, id);
  const message = {
    messageKey: 'match',
    text: 'Update',
    conversationId: 'ignored',
    sourceRef: 'spoof',
  };
  assert.throws(() => contexts.none.conversations.notify(message));
  assert.throws(() => contexts.one.conversations.notify({ ...message, text: ' '.repeat(2) }));
  assert.throws(() => contexts.one.conversations.notify({ ...message, text: 'x'.repeat(2001) }));
  for (const id of ['one', 'one', 'two'])
    assert.equal((await contexts[id].conversations.notify(message)).status, 'reviewing');
  const [first, retry, other] = calls;
  assert.equal(first.context.principalId, alice.principalId);
  assert.deepEqual(first.input, {
    messageKey: retry.input.messageKey,
    text: 'Update',
    sourceRef: 'plugin:one',
  });
  assert.notEqual(first.input.messageKey, other.input.messageKey);
});

test('tool images reach only an opted-in managed driver and never enter the JSON result', async (t) => {
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const definition = {
    name: 'visual_probe',
    description: 'Returns a test frame',
    inputSchema: { type: 'object' },
  };
  const { host } = await fixture(t, [
    registration('media', ['tools:register'], async (ctx) => {
      ctx.tools.register(definition, async (call, attach) => {
        attach?.(call.input.url ?? image);
        if (call.input.twice) attach?.(image);
        return { attached: !!attach };
      });
      return { stop() {} };
    }),
  ]);
  await host.enable(alice, 'media');
  const origin = { runId: 'one', conversationId: 'main', trigger: { kind: 'human' } };
  const extension = createToolExtension(
    { version: '1', systemPrompt: '', tools: [definition] },
    (call) => host.tools.invoke(alice, { ...call, origin }),
  );
  const context = { sessionId: 'one', callId: 'test' };
  const execute = extension.tools[0].execute;
  assert.deepEqual(await execute({}, context), { attached: false });
  const received = [];
  const capable = { ...context, attachImage: (url) => received.push(url) };
  assert.deepEqual(await execute({}, capable), { attached: true });
  for (const input of [
    { url: 'https://example.com/screen.png' },
    { twice: true },
    { url: image + '+'.repeat(4194304) },
  ]) {
    await assert.rejects(execute(input, capable), /invalid_request/);
  }
  assert.deepEqual(received, [image]);
  const bare = {
    name: definition.name,
    callId: 'test',
    runId: 'one',
    input: {},
    acceptsToolImage: true,
  };
  assert.deepEqual((await host.tools.invoke(alice, bare)).output, { attached: false });
  const delegated = await host.tools.invoke(
    { ...alice, delegationRef: 'test' },
    { ...bare, origin },
  );
  assert.deepEqual(delegated.output, { attached: false });
  assert.equal(delegated.image, undefined);
});
