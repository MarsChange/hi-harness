import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { testDirectory } from '../support/test-directory.mjs';
import { createRuntimeModelSettings } from '../../packages/runtime/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'one', agentId: 'assistant' },
  principalId: 'owner',
  requestId: 'r',
  traceId: 'v',
};
const target = { kind: 'codex', protocols: ['responses'] };
const input = {
  prompt: 'Read the sample',
  image: 'data:image/jpeg;base64,/9j/AA==',
  signal: AbortSignal.timeout(30000),
};
async function setup(t, providers) {
  const storage = await openSqliteStorage({ dataRoot: await testDirectory('hh-visual-') });
  const settings = createRuntimeModelSettings({ storage, providers });
  t.after(async () => {
    await settings.close();
    await storage.close();
  });
  return settings;
}
function events(...data) {
  const bytes = Buffer.from(data.map((x) => 'data: ' + JSON.stringify(x) + '\r\n\r\n').join(''));
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
test('the selected account model streams split UTF-8 and charges usage without forwarding tools or retention callbacks', async (t) => {
  const calls = [];
  const terminal = {
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '窗口' }] }],
      usage: { input_tokens: 25, output_tokens: 3 },
    },
  };
  const delta = (value) => ({ type: 'response.output_text.delta', delta: value });
  let respond = () => events(delta('窗'), delta('口'), terminal);
  const { registry } = await setup(t, [
    {
      id: 'test',
      name: 'Test',
      runtimes: { codex: ['responses'] },
      models: async () => [{ id: 'vision', name: 'V' }],
      forward: async (owner, request) => {
        calls.push({ owner, request });
        return respond();
      },
    },
  ]);
  const [model] = await registry.list(context, target);
  const deltas = [];
  const result = await registry.visual(context, target, model, {
    ...input,
    onDelta: (text) => deltas.push(text),
  });
  assert.deepEqual(result, { text: '窗口', usage: { inputTokens: 25, outputTokens: 3 } });
  assert.deepEqual(deltas, ['窗', '口']);
  const { request, owner } = calls[0];
  assert.deepEqual(owner, context);
  assert.equal(request.namespace, 'visual-inference');
  assert.equal(request.model, 'vision');
  assert.equal(request.body.store, false);
  assert.equal(request.onModelRequest, undefined);
  assert.equal(request.body.tools, undefined);
  assert.deepEqual(request.body.input[0].content, [
    { type: 'input_text', text: input.prompt },
    { type: 'input_image', image_url: input.image },
  ]);
  await assert.rejects(registry.visual(context, target, { ...model, id: 'other' }, input), {
    code: 'conflict',
  });
  assert.equal(calls.length, 1);
  await registry.visual(context, target, model, { prompt: 'AX rows', signal: input.signal });
  assert.deepEqual(calls.at(-1).request.body.input[0].content, [
    { type: 'input_text', text: 'AX rows' },
  ]);
  for (const invalid of [
    [delta('click 10 10')],
    [delta('wrong'), terminal],
    [{ type: 'response.failed' }],
    [{ ...terminal, response: { ...terminal.response, output: [{ type: 'function_call' }] } }],
  ]) {
    respond = () => events(...invalid);
    await assert.rejects(registry.visual(context, target, model, input), { code: 'unavailable' });
  }
  let cancelled = false;
  respond = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            Buffer.from('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'),
          );
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const abort = new AbortController();
  await assert.rejects(
    registry.visual(context, target, model, {
      ...input,
      signal: abort.signal,
      onDelta: () => abort.abort(),
    }),
    { name: 'AbortError' },
  );
  assert.equal(cancelled, true);
});
test('saved chat-completions selection uses its scoped transport and rejects a truncated turn', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const data = [];
    for await (const piece of req) data.push(piece);
    requests.push({ path: req.url, body: JSON.parse(Buffer.concat(data).toString()) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n');
    send({ choices: [{ index: 0, delta: { content: 'ok' } }] });
    send({
      choices: [{ index: 0, delta: {}, finish_reason: requests.length === 2 ? 'length' : 'stop' }],
    });
    send({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { registry, api } = await setup(t, []);
  await api.save(context, {
    id: randomUUID(),
    name: 'Vision',
    model: 'local-test',
    expectedRevision: null,
    protocol: 'chat-completions',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
  });
  const chat = { kind: 'pi', protocols: ['chat-completions'] };
  const [model] = await registry.list(context, chat);
  const answer = await registry.visual(context, chat, model, input);
  assert.deepEqual(answer, { text: 'ok', usage: { inputTokens: 3, outputTokens: 2 } });
  assert.equal(requests[0].path, '/v1/chat/completions');
  assert.deepEqual(requests[0].body.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: input.image },
  });
  await assert.rejects(registry.visual(context, chat, model, input), { code: 'unavailable' });
  await assert.rejects(registry.visual({ ...context, principalId: 'other' }, chat, model, input));
  await assert.rejects(registry.visual(context, target, model, input));
  assert.equal(requests.length, 2);
  await registry.visual(context, chat, model, { prompt: 'AX rows', signal: input.signal });
  assert.deepEqual(requests.at(-1).body.messages[0].content, [{ type: 'text', text: 'AX rows' }]);
});
