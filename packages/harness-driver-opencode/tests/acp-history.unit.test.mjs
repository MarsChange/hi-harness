import test from 'node:test';
import { Harness } from '@hi-harness/harness-adapter';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDriver } from '@hi-harness/harness-driver-opencode/build';

test('OpenCode archive reads are scoped, paginated newest first and reconcile only the matching terminal turn', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-opencode-archive-'));
  const nativeId = 'ses_fixture';
  const turn = randomUUID(),
    next = randomUUID();
  const command = fileURLToPath(new URL('./fixtures/history-api.mjs', import.meta.url));
  const data = join(directory, 'session.json');
  const driver = createDriver({
    transport: 'acp',
    directory,
    command: process.execPath,
    commandArgs: [command],
  });
  t.after(async () => {
    await driver.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const user = (id, text) => ({
    id: randomUUID(),
    type: 'user',
    time: { created: 1 },
    text:
      '[hi-harness turn ' +
      id +
      ']\nRuntime instructions:\nprivate\n[hi-harness input ' +
      id +
      ']\n<system-reminder>\n[Turn initiated directly by the user]\n</system-reminder>\n\n' +
      text,
  });
  const messages = [
    user(turn, 'first'),
    {
      id: 'a',
      type: 'assistant',
      time: { created: 2, completed: 2 },
      content: [
        { type: 'reasoning', text: 'private' },
        { type: 'text', text: 'answer' },
      ],
    },
    { id: 'i', type: 'idle', outcome: 'succeeded', time: { created: 3 } },
    user(next, 'pending'),
  ];
  const fixture = {
    info: { id: nativeId, title: 'Sample', location: { directory }, time: { updated: 3 } },
    messages,
  };
  await writeFile(data, JSON.stringify(fixture));
  const page = await driver.readHistorySession(nativeId, undefined, 1);
  assert.equal(page.session.cwd, directory);
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ['pending'],
  );
  const older = await driver.readHistorySession(nativeId, page.nextCursor, 3);
  assert.deepEqual(
    older.messages.map((m) => m.text),
    ['first', 'answer'],
  );
  assert.deepEqual(
    (await driver.readHistoryReference(nativeId)).messages.map((m) => m.text),
    ['first', 'answer', 'pending'],
  );
  assert.deepEqual(await driver.reconcilePersisted(nativeId, turn), {
    nativeId: turn,
    status: 'completed',
    text: 'answer',
  });
  for (const id of [next, randomUUID()])
    assert.equal((await driver.reconcile(nativeId, id)).status, 'unknown');
  await assert.rejects(driver.readHistorySession('--help'), /Invalid OpenCode session/);
  await assert.rejects(driver.readHistorySession('ses_other'), /unavailable/);
  const receipt = {
    status: 'written',
    expression: { conversation: 'Delivered reply' },
    deliveries: [{ channelId: 'conversation', state: 'written' }],
  };
  await writeFile(
    data,
    JSON.stringify({
      ...fixture,
      messages: [
        ...messages.slice(0, 2),
        {
          ...messages[1],
          id: 'delivery',
          content: [
            {
              type: 'tool',
              state: {
                status: 'completed',
                metadata: { toolCalls: [{ tool: 'hh.request_output', status: 'completed' }] },
                content: [{ type: 'text', text: JSON.stringify(receipt) }],
              },
            },
          ],
        },
        { ...messages[1], id: 'ack', content: [{ type: 'text', text: 'Already sent.' }] },
        messages[2],
      ],
    }),
  );
  const delivered = await driver.readHistorySession(nativeId, undefined, 1);
  assert.deepEqual(
    delivered.messages.map((m) => [m.text, m.nativeRunId]),
    [['Delivered reply', turn]],
  );
  assert.deepEqual(
    (await driver.readHistorySession(nativeId, delivered.nextCursor, 2)).messages.map(
      (m) => m.text,
    ),
    ['first', 'answer'],
  );
  const literal =
    '<system-reminder>literal markup</system-reminder>\n<system-reminder>another</system-reminder>\nPlease explain it.';
  const latest = user(next, literal);
  messages.push(latest);
  for (const size of [1, 17]) {
    messages[1].toolBytes = size * 1024 * 1024;
    await writeFile(data, JSON.stringify(fixture));
    await writeFile(join(directory, 'pages.jsonl'), '');
    const recent = await driver.readHistorySession(nativeId, undefined, 1);
    assert.deepEqual(
      recent.messages.map((m) => m.text),
      [literal],
    );
    const reads = JSON.parse((await readFile(join(directory, 'pages.jsonl'), 'utf8')).trim());
    assert.deepEqual(reads.ids, [latest.id]);
    assert.ok(reads.bytes < 1024);
  }
  assert.deepEqual(
    (await driver.readHistoryReference(nativeId)).messages.map((m) => m.text),
    ['first', 'pending', literal],
  );
  messages.push({
    id: 'legacy',
    type: 'user',
    time: { created: 4 },
    text: 'Runtime instructions:\nprivate\n<system-reminder>\n[Turn initiated directly by the user]\n</system-reminder>\n\nOriginal user message',
  });
  fixture.info.time.updated++;
  messages.push(user(turn, 'duplicate'));
  await writeFile(data, JSON.stringify(fixture));
  await assert.rejects(driver.readHistorySession(nativeId, page.nextCursor, 1), /stale/);
  assert.equal((await driver.reconcile(nativeId, turn)).status, 'unknown');
  assert.equal(
    (await driver.readHistoryReference(nativeId)).messages.find((m) => m.id === 'legacy')?.text,
    'Original user message',
  );
});

test('ACP delivers only owned child events, records turn usage and honors ask and full permissions', async (t) => {
  const h = new Harness(
    createDriver({
      transport: 'acp',
      directory: process.cwd(),
      command: process.execPath,
      commandArgs: [
        fileURLToPath(
          new URL('../../harness-adapter/tests/fixtures/acp-agent.mjs', import.meta.url),
        ),
        'OpenCode',
      ],
    }),
  );
  t.after(() => h.dispose());
  const parent = await h.createConversation({ permission: 'full' });
  const children = [];
  const stop = h.subscribeSubagents((event) => children.push(event));
  const run = h.startRun(parent.id, 'child-session');
  const events = await Array.fromAsync(run.events());
  assert.equal((await run.result).status, 'completed');
  assert.deepEqual(
    children.map((e) => [e.parentThreadId, e.childThreadId, e.kind]),
    [
      [parent.nativeId, 'ses_child', 'started'],
      [parent.nativeId, 'ses_child', 'completed'],
    ],
  );
  assert.deepEqual(events.find((e) => e.type === 'usage.updated')?.usage, {
    inputTokens: 8,
    outputTokens: 4,
    totalTokens: 12,
  });
  stop();
  const write = h.startRun(parent.id, 'cache-write');
  const written = await Array.fromAsync(write.events());
  assert.equal((await write.result).status, 'completed');
  assert.deepEqual(written.find((event) => event.type === 'usage.updated')?.usage, {
    inputTokens: 9,
    cachedInputTokens: 0,
    cacheWriteTokens: 3,
    outputTokens: 10,
    reasoningOutputTokens: 6,
    totalTokens: 19,
  });
  const full = h.startRun(parent.id, 'read');
  const fullEvents = await Array.fromAsync(full.events());
  assert.ok(!fullEvents.some((e) => e.type === 'approval.requested'));
  assert.match((await full.result).text, / one$/);
  const ask = await h.createConversation({ permission: 'ask' });
  const pending = h.startRun(ask.id, 'read');
  let approvals = 0;
  for await (const event of pending.events()) {
    if (event.type === 'approval.requested') {
      approvals++;
      await h.respondApproval(pending.id, event.request.id, 'deny');
    }
  }
  assert.equal(approvals, 1);
  assert.match((await pending.result).text, / never$/);
});
