import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHarness } from '@hi-harness/harness-adapter';

const fixture = fileURLToPath(new URL('./fixtures/qodercn.mjs', import.meta.url));
async function driver(t, scenario = 'ready', extraOptions = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-qodercn-'));
  const h = createHarness('qodercn', {
    cwd,
    command: process.execPath,
    commandArgs: [fixture, cwd, scenario],
    ...extraOptions,
  });
  t.after(async () => {
    await h.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  return { h, cwd };
}

test('Qoder CN rejects the international peer, a signed-out CLI, and non-auth RPC failures without throwing', async (t) => {
  for (const scenario of ['wrong', 'signed-out', 'rpc-error', 'forbidden-403', 'quota-403']) {
    const { h } = await driver(t, scenario);
    assert.equal((await h.describe()).availability, 'unavailable');
  }
  // An ordinary 403 during discovery yields an empty model list, while 403 + pricingUrl propagates quota exhaustion.
  const { h: forbidden } = await driver(t, 'forbidden-403');
  assert.deepEqual(await forbidden.listModels(), []);
  const { h: quota } = await driver(t, 'quota-403');
  await assert.rejects(quota.listModels(), /pricingUrl/);
});

test('Qoder CN maps quota 403 before auth 403 and classifies rate limit, 503, 404 and context errors', async (t) => {
  const { h } = await driver(t, 'ready');
  const session = await h.createConversation({ permission: 'ask' });
  for (const [prompt, expectedReason] of [
    ['FAIL_QUOTA_403', 'model_quota_exhausted'],
    ['FAIL_FORBIDDEN_403', 'model_authorization_failed'],
    ['FAIL_RATE_429', 'model_rate_limited'],
    ['FAIL_UNAVAILABLE_503', 'model_service_unavailable'],
    ['FAIL_NOT_FOUND_404', 'model_request_rejected'],
    ['FAIL_CONTEXT', 'model_context_exceeded'],
  ]) {
    const result = await h.run(session.id, prompt);
    assert.equal(result.status, 'failed');
    assert.equal(result.failureReason, expectedReason, `Mismatch for ${prompt}`);
  }
});

test('Qoder CN handles non-1.2.3 versions, auto/full permissions, and setModel guards and rollback', async (t) => {
  const { h: v2 } = await driver(t, 'v2');
  const v2Models = await v2.listModels();
  assert.equal(v2Models.find((m) => m.id === 'qfmodel').reasoningEfforts, undefined);

  const { h, cwd } = await driver(t, 'ready');
  const autoSession = await h.createConversation({
    permission: 'auto',
    model: { id: 'qfmodel', reasoningEffort: 'low' },
  });
  assert.equal((await h.run(autoSession.id, 'check-auto')).text, 'qfmodel low auto');

  // Calling setModel before any prompt persists the session preserves the mapped error when rollback also fails.
  const fresh = await h.createConversation({
    permission: 'full',
    model: { id: 'qfmodel', reasoningEffort: 'low' },
  });
  await assert.rejects(
    h.setSessionModel(fresh.id, { id: 'ignored' }),
    /runtime_session_validation_unavailable/,
  );

  // Quarantine after disconnect prevents setModel from silently reopening the session.
  const full = await h.createConversation({
    permission: 'full',
    model: { id: 'dfmodel', reasoningEffort: 'high' },
  });
  assert.equal((await h.run(full.id, 'ok')).text, 'dfmodel high default');
  const lost = await h.run(full.id, 'HH_SIMULATE_DISCONNECT');
  assert.equal(lost.status, 'unknown');
  await assert.rejects(
    h.setSessionModel(full.id, { id: 'qfmodel', reasoningEffort: 'low' }),
    /Native execution reconciliation required|retired after cancellation/,
  );
  const methods = await readFile(join(cwd, 'methods'), 'utf8');
  assert.doesNotMatch(methods, /session\/set_/);
});

test('Qoder CN checks the applied settings, preserves the session and never changes global preferences', async (t) => {
  const { h, cwd } = await driver(t);
  const models = await h.listModels();
  assert.equal(models.find((m) => m.isDefault).id, 'auto');
  assert.deepEqual(models.find((m) => m.id === 'qfmodel').reasoningEfforts, [
    'xhigh',
    'low',
    'medium',
    'none',
  ]);
  const session = await h.createConversation({
    permission: 'ask',
    model: { id: 'qfmodel', reasoningEffort: 'low' },
  });
  const run = (text) => h.run(session.id, text);
  assert.equal((await run('first')).text, 'qfmodel low default');
  const next = await h.setSessionModel(session.id, { id: 'dfmodel', reasoningEffort: 'high' });
  assert.equal(next.nativeId, session.nativeId);
  assert.equal((await run('next')).text, 'dfmodel high default');
  await assert.rejects(h.setSessionModel(session.id, { id: 'ignored' }), /requested model/);
  await assert.rejects(
    h.setSessionModel(session.id, { id: 'dfmodel', reasoningEffort: 'invalid' }),
    /requested reasoning/,
  );
  assert.equal((await run('restored')).text, 'dfmodel high default');
  const methods = await readFile(join(cwd, 'methods'), 'utf8');
  assert.doesNotMatch(methods, /session\/set_/);
  assert.match(methods, /session\/resume/);
});

test('Qoder CN asks for HTTP MCP approval, cancels streaming and never resubmits a disconnected write', async (t) => {
  const { h, cwd } = await driver(t);
  let writes = 0;
  h.mount({
    id: 'marker',
    version: '1.0.0',
    tools: [
      {
        name: 'record_marker',
        description: 'Record marker',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ receipt: ++writes }),
      },
    ],
  });
  const session = await h.createConversation({ permission: 'ask' });
  async function mark(input, decision) {
    const turn = h.startRun(session.id, input);
    for await (const event of turn.events()) {
      if (event.type === 'approval.requested') {
        assert.equal(event.request.details.toolName, 'mcp__hh__record_marker');
        await h.respondApproval(turn.id, event.request.id, decision);
      }
    }
    return turn.result;
  }
  assert.equal((await mark('MARK', 'deny')).text, 'denied');
  assert.equal(writes, 0);
  assert.equal((await mark('MARK', 'allow')).text, '{"receipt":1}');
  assert.equal(writes, 1);
  const stream = h.startRun(session.id, 'STREAM');
  for await (const event of stream.events())
    if (event.type === 'text.delta') {
      await h.interrupt(stream.id);
      break;
    }
  const stopped = await stream.result;
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.text, 'partial');
  const lost = await mark('DISCONNECT', 'allow');
  assert.equal(lost.status, 'unknown');
  assert.equal(lost.failureReason, 'runtime_connection_lost');
  assert.equal(writes, 2);
  assert.equal(h.getSession(session.id).outcomeUnknown, true);
  await assert.rejects(h.continueConversation(session.nativeId), /awaiting reconciliation/);
  await h.dispose();
  const recovered = createHarness('qodercn', {
    cwd,
    command: process.execPath,
    commandArgs: [fixture, cwd, 'ready'],
  });
  t.after(() => recovered.dispose());
  const resumed = await recovered.continueConversation(session.nativeId, { permission: 'ask' });
  assert.equal((await recovered.run(resumed.id, 'read only')).status, 'completed');
  assert.equal(
    (await readFile(join(cwd, 'methods'), 'utf8')).split('session/prompt').length - 1,
    5,
  );
  assert.equal(writes, 2);
});

test('Qoder CN preserves unknown outcome on ignored cancellation and disconnect-on-cancel and retires the session', async (t) => {
  const { h } = await driver(t, 'ready', { timeoutMs: 250 });

  for (const [prompt, expectedReason] of [
    ['IGNORE_CANCEL', 'runtime_timeout'],
    ['DISCONNECT_ON_CANCEL', 'runtime_connection_lost'],
  ]) {
    const session = await h.createConversation({ permission: 'ask' });
    const run = h.startRun(session.id, prompt);
    for await (const event of run.events()) {
      if (event.type === 'text.delta') {
        await h.interrupt(run.id);
        break;
      }
    }
    const result = await run.result;
    assert.equal(result.status, 'unknown', `Expected unknown for ${prompt}`);
    assert.equal(result.failureReason, expectedReason, `Expected ${expectedReason} for ${prompt}`);
    assert.equal(h.getSession(session.id).outcomeUnknown, true);
    await assert.rejects(
      h.run(session.id, 'after-forced-stop'),
      /Native execution reconciliation required/,
    );

    // A fresh session on the same driver remains usable after the forced stop.
    const fresh = await h.createConversation({ permission: 'ask' });
    assert.notEqual(fresh.nativeId, session.nativeId);
    const next = await h.run(fresh.id, 'healthy');
    assert.equal(next.status, 'completed');
  }
});
