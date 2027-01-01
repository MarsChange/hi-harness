import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Harness } from '../../packages/harness-adapter/dist/index.js';
import { CodexDriver } from '../../packages/harness-driver-codex/dist/index.js';
import {
  deliverCard,
  createOutputToolService,
  conversationToolDefinitions,
} from '../../packages/tools/dist/index.js';
import { sendSyntheticResponse } from '../../packages/harness-adapter/tests/responses-fixture.mjs';

test(
  'real Codex delivers both card types through request_output, returns full payload and accepts an in-flight card steer',
  { skip: process.env.HH_NATIVE_CODEX !== '1', timeout: 60000 },
  async () => {
    const root = await mkdtemp(tmpdir() + '/hh-codex-cards-');
    const received = [],
      errors = [];
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        received.push(body);
        assert.ok(body.tools.some((t) => t.name === 'request_output'));
        assert.ok(!body.tools.some((t) => t.name === 'hi_a2ui_invoke'));
        assert.ok(!body.tools.some((t) => t.name === 'hi_a2ui_discover'));
        const outputs = body.input.filter((i) => i.type === 'function_call_output');
        const n = received.length;
        const item = !outputs.length
          ? {
              type: 'function_call',
              id: 'fc_' + n,
              call_id: 'call_' + n,
              name: 'request_output',
              arguments: JSON.stringify({
                reason: 'direct_reply',
                content: {
                  type: 'questionnaire',
                  data: {
                    questions: [
                      { title: '偏好', description: 'x'.repeat(17000), options: ['甲', '乙'] },
                    ],
                  },
                },
              }),
            }
          : outputs.length === 1
            ? {
                type: 'function_call',
                id: 'fc_' + n,
                call_id: 'call_' + n,
                name: 'request_output',
                arguments: JSON.stringify({
                  reason: 'direct_reply',
                  content: {
                    type: 'form',
                    data: {
                      input: {
                        formTitle: '补充信息',
                        questionList: [{ id: 'detail', questionType: 'input', title: '补充说明' }],
                      },
                    },
                  },
                }),
              }
            : {
                type: 'message',
                id: 'msg_' + n,
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: '卡片流程完成', annotations: [] }],
              };
        sendSyntheticResponse(res, item, 'response_' + n);
      } catch (error) {
        errors.push(error.message);
        res.writeHead(500);
        res.end('Synthetic model failed');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await writeFile(
      root + '/config.toml',
      `model="fixture"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="Card protocol fixture"\nbase_url="http://127.0.0.1:${server.address().port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\nsupports_websockets=false\n`,
    );
    const service = createOutputToolService({
      channels: async () => [],
      request: async (_ctx, input, call) => {
        const delivery = deliverCard(input.content.type, input.content.data, {
          ...call,
          deliveryId: call.callId,
        });
        assert.equal(delivery.state, 'written');
        return { status: 'written', output: delivery.output };
      },
    });
    const h = new Harness(
      new CodexDriver({
        cwd: root,
        env: { ...process.env, CODEX_HOME: root },
        model: 'fixture',
        modelProvider: 'fixture',
        timeoutMs: 30000,
      }),
    );
    h.mount({
      id: 'cards',
      version: '1',
      tools: conversationToolDefinitions.map((t) => ({
        ...t,
        execute: async (input, call) => {
          const result = await service.invoke(
            {
              scope: { tenantId: 'test', accountId: 'test', agentId: 'test' },
              principalId: 'test',
            },
            {
              ...call,
              name: t.name,
              input,
              runId: call.sessionId,
              origin: { runId: 'synthetic-run', conversationId: 'synthetic-chat' },
            },
          );
          if (result.isError) throw Error(JSON.stringify(result.output));
          return result.output;
        },
      })),
    });
    let run;
    try {
      const session = await h.createConversation();
      run = h.startRun(session.id, '展示两种卡片');
      const cards = [];
      for await (const event of run.events()) {
        if (event.type === 'tool.completed' && event.source === 'sdk') {
          cards.push(event);
          if (cards.length === 1) {
            assert.equal(
              event.result.output.card.initData.questionnaire.questions[0].description.length,
              17000,
            );
            assert.match(event.output, /已截断/);
            assert.equal(
              (await h.steer(run.id, '已提交卡片 CARD_STEER_MARKER')).status,
              'accepted',
            );
          }
        }
      }
      assert.equal((await run.result).status, 'completed');
      assert.deepEqual(
        cards.map((c) => c.name),
        ['request_output', 'request_output'],
      );
      assert.ok(received.some((r) => JSON.stringify(r.input).includes('CARD_STEER_MARKER')));
      assert.deepEqual(errors, []);
    } finally {
      if (run) {
        try {
          await h.interrupt(run.id);
        } catch {}
        await run.result.catch(() => {});
      }
      await h.dispose();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  },
);
