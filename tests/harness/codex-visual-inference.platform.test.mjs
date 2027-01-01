import { createHarnessRuntime, runHarnessInference } from '@hi-harness/execution';
import { createPluginHost } from '../../packages/plugin-sdk/dist/index.js';
import { createRuntimeHost } from '../../apps/runtime-service/dist/harnesses.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { sendSyntheticResponse } from '../../packages/harness-adapter/tests/responses-fixture.mjs';
import { test } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

test(
  'Codex binds isolated visual inference to one managed plugin call without leaking its frame',
  { skip: process.env.HH_NATIVE_CODEX !== '1', timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(tmpdir() + '/hh-codex-visual-');
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwNfJTnayrSH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYB2kghHmimakAAAAAASUVORK5CYII=';
    const prompt = 'Read fixture ' + 'evidence '.repeat(5500) + 'end of fixture';
    const requests = [],
      deltas = [],
      events = [],
      failures = [];
    const server = createServer(async (req, res) => {
      if (req.url !== '/v1/responses') {
        res.writeHead(200).end('{}');
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      const inner = JSON.stringify(body.input).includes('Read fixture');
      const output = body.input.some((item) => item.type === 'function_call_output');
      const n = requests.length;
      const item =
        inner || output || n > 2
          ? {
              type: 'message',
              id: 'msg_' + n,
              status: 'completed',
              role: 'assistant',
              content: [
                { type: 'output_text', text: inner ? 'window ready' : 'finished', annotations: [] },
              ],
            }
          : {
              type: 'function_call',
              id: 'fc_' + n,
              call_id: 'visual-call',
              name: 'visual_probe',
              arguments: '{}',
              status: 'completed',
            };
      sendSyntheticResponse(res, item, 'response_' + n);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/v1';
    await writeFile(
      root + '/config.toml',
      'model="fixture"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="' +
        base +
        '"\nwire_api="responses"\nrequires_openai_auth=false\nsupports_websockets=false\n',
    );
    const storage = await openSqliteStorage({ dataRoot: root + '/storage' });
    const ctx = {
      scope: { tenantId: 't', accountId: 'a', agentId: 'p' },
      principalId: 'owner',
      requestId: 'r',
      traceId: 'v',
    };
    const tool = {
      name: 'visual_probe',
      description: 'Test the selected model',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    };
    let captured, reply;
    const plugins = createPluginHost({
      storage,
      visualInference: (id, context, call) => {
        assert.equal(id, 'fixture');
        assert.equal(host.visualInference({ ...context, principalId: 'another' }, call), undefined);
        assert.equal(host.visualInference(context, { ...call, callId: 'other' }), undefined);
        return host.visualInference(context, call);
      },
    });
    plugins.register({
      definition: {
        manifest: {
          id: 'fixture',
          version: '1.0.0',
          kind: 'extension',
          contractVersion: 1,
          implementation: 'experimental',
          capabilities: ['tools:register'],
        },
        async create(context) {
          context.tools.register(tool, async (_call, _attach, inference) => {
            try {
              assert.ok(inference);
              captured = inference;
              assert.equal(inference.requestText, 'Check the tool');
              const input = {
                prompt,
                signal: AbortSignal.timeout(20000),
                image,
                onDelta: (text) => deltas.push(text),
              };
              await assert.rejects(inference.complete({ ...input, image: 'https://example.com' }), {
                code: 'invalid_request',
              });
              // Private decisions share their own thread. Independent observations
              // and the outer tool must never acquire its history.
              let retained;
              await inference.withSession(async (next) => {
                retained = next;
                await assert.rejects(next({ ...input, image: 'https://example.com' }), {
                  code: 'invalid_request',
                });
                const first = next({ prompt: 'Read fixture baseline', signal: input.signal });
                await assert.rejects(next(input), { code: 'invalid_request' });
                await first;
                const second = await next({ prompt: 'delta only', signal: input.signal });
                assert.equal(second.text, 'window ready');
                assert.equal(second.usage.inputTokens, 100);
                reply = await inference.complete(input);
              });
              await assert.rejects(retained(input), { name: 'AbortError' });
              return { success: true };
            } catch (error) {
              failures.push(error);
              throw error;
            }
          });
        },
      },
      grants: ['tools:register'],
    });
    const host = createRuntimeHost({
      storage,
      bindRuntime: createHarnessRuntime,
      completeInference: runHarnessInference,
      systemPrompt: 'Use the probe.',
      profiles: [
        {
          profileId: 'codex',
          hostId: 'test',
          kind: 'codex',
          driver: {
            kind: 'codex',
            options: {
              cwd: root,
              env: { ...process.env, CODEX_HOME: root },
              model: 'fixture',
              modelProvider: 'fixture',
              timeoutMs: 20000,
            },
          },
        },
      ],
      tools: plugins.tools,
      invokeBoundTool: (context, call, origin) =>
        plugins.tools.invoke(context, { ...call, runId: origin.runId, origin }),
    });
    t.after(async () => {
      await host.close();
      await plugins.close();
      await storage.close();
      server.close();
      await rm(root, { recursive: true, force: true });
    });
    await plugins.enable(ctx, 'fixture');
    const model = { id: 'fixture' };
    const adapter = await host.acquire(ctx, host.list(ctx)[0], { model, conversationId: 'main' });
    const context = {
      scope: ctx.scope,
      owner: { kind: 'conversation', conversationId: 'main' },
      instruction: 'internal header\nCheck the tool\nunrelated text',
      historyUserRange: { start: 16, length: 14 },
      runtime: { model },
      runTrigger: { kind: 'human' },
    };
    const session = await adapter.createSession({
      context,
      sessionBindingId: 'session',
      tools: [tool],
    });
    const handle = await adapter.send({
      context,
      runId: 'run',
      attemptId: 'attempt',
      runtimeSessionId: session.runtimeSessionId,
    });
    for await (const event of adapter.observe(handle)) events.push(event);
    assert.deepEqual(failures, []);
    assert.equal(events.at(-1)?.state, 'succeeded');
    assert.equal(captured?.signal.aborted, true);
    assert.equal(reply.text, 'window ready');
    assert.equal(reply.usage.inputTokens, 100);
    assert.deepEqual(deltas, ['window ready']);
    assert.equal(requests.length, 5);
    const [, first, continuation, inner] = requests;
    assert.match(JSON.stringify(first.input), /Read fixture baseline/);
    assert.match(
      JSON.stringify(continuation.input),
      /Read fixture baseline.*window ready.*delta only/,
    );
    assert.doesNotMatch(JSON.stringify(inner.input), /Read fixture baseline|delta only/);
    assert.ok(
      inner.input.some((i) =>
        i.content?.some?.((p) => p.type === 'input_text' && p.text.includes(prompt)),
      ),
    );
    assert.ok(
      inner.input.some((i) =>
        i.content?.some?.((p) => p.type === 'input_image' && p.image_url === image),
      ),
    );
    assert.equal(
      inner.tools.some((t) => t.name === tool.name),
      false,
    );
    assert.doesNotMatch(
      JSON.stringify([events, requests[0], requests[4]]),
      /base64|Read fixture|delta only/,
    );
    await adapter.closeSession(session);
  },
);
