import { channel } from 'node:diagnostics_channel';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarnessRuntime, runHarnessInference } from '@hi-harness/execution';
import { createRuntimeHost } from '../../apps/runtime-service/dist/harnesses.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { probeChat } from '../../plugins/extensions/hi-skydive/probes/chat.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Opt in only. A real model receives disposable fixture frames. Its outer
// tool can start one task on this bundle and can never reach another app.
const selected = process.env.HH_SKYDIVE_MODEL;
const scene = process.env.HH_SKYDIVE_SCENE ?? 'window';
const goal = process.env.HH_SKYDIVE_GOAL === '1';
test(
  'a real managed run navigates a disposable chat and verifies one local submission',
  {
    skip: process.platform !== 'darwin' || !selected,
    timeout: 260000,
  },
  async (t) => {
    const measurements = channel('hi-skydive.inference');
    const report = (value) => t.diagnostic(JSON.stringify(value));
    measurements.subscribe(report);
    t.after(() => measurements.unsubscribe(report));
    const root = await mkdtemp(join(tmpdir(), 'hh-live-'));
    const storage = await openSqliteStorage({ dataRoot: join(root, 'storage') });
    t.after(async () => {
      await storage.close();
      await rm(root, { recursive: true, force: true });
    });
    await probeChat({
      stage: scene === 'stage',
      dock: scene === 'dock',
      async exercise({ id, tool, invoke }) {
        const ctx = {
          scope: { tenantId: 'test', accountId: 'test', agentId: 'test' },
          principalId: 'fixture',
          requestId: 'r',
          traceId: 'v',
        };
        const instruction =
          '打开 ' +
          id +
          (process.env.HH_SKYDIVE_SEARCH === '1'
            ? '，点击 Search 搜索框，输入“文件传输助手”，点击匹配的结果。'
            : '，滚动左侧联系人列表，点击“文件传输助手”。') +
          '核对右侧会话标题，在输入框输入“测试中”，按一次回车提交，确认消息区显示“测试中”。这是独立测试窗口。';
        let receipt,
          started = false;
        const host = createRuntimeHost({
          storage,
          bindRuntime: createHarnessRuntime,
          completeInference: runHarnessInference,
          systemPrompt:
            'Use skydive_computer for this simulated Mac app. Use the exact bundle ID from the request. No external tools or other apps.',
          profiles: [
            {
              profileId: 'codex',
              hostId: 'test',
              kind: 'codex',
              driver: {
                kind: 'codex',
                options: {
                  cwd: root,
                  model: selected,
                  timeoutMs: 210000,
                  disableMcpServers: true,
                  ephemeral: true,
                  sandbox: 'read-only',
                  networkAccess: false,
                  approvalPolicy: 'never',
                  config: {
                    'features.shell_tool': false,
                    'features.plugins': false,
                    'features.apps': false,
                    'features.hooks': false,
                    'features.multi_agent': false,
                    'features.memories': false,
                    'features.image_generation': false,
                    'features.view_image': false,
                    'features.skip_host_skill_discovery': true,
                    web_search: 'disabled',
                  },
                },
              },
            },
          ],
          tools: {
            list: async () => [tool],
            invoke() {
              throw Error('unbound');
            },
          },
          async invokeBoundTool(context, call, origin) {
            assert.equal(call.name, tool.name);
            assert.equal(!!origin.goalSession, goal);
            const bound = { ...call, runId: origin.runId, origin };
            const inference = host.visualInference(context, bound);
            assert.equal(inference?.requestText, instruction);
            const input = call.input;
            if (input.action !== 'status') {
              assert.ok(!started && ['task', 'open_app'].includes(input.action));
              assert.ok(input.app === id && (!input.title || input.title === id));
              started = true;
            }
            // Hold the model, driver and fixture constant for the isolated baseline.
            const isolated = process.env.HH_SKYDIVE_CONTEXT === 'isolated';
            if (!isolated) assert.equal(typeof inference.withSession, 'function');
            const output = await invoke(
              bound,
              () => assert.fail('image in outer tool'),
              isolated ? { ...inference, withSession: undefined } : inference,
            );
            if (input.action !== 'status') receipt = output;
            assert.doesNotMatch(JSON.stringify(output), /base64|AXWindow/);
            t.diagnostic(
              JSON.stringify({
                action: input.action,
                available: output.taskAvailable,
                status: output.status,
                route: output.route,
                steps: output.steps,
                totalMs: output.totalMs,
                actions: output.actions,
                decisions: output.decisions,
                reason: output.reason,
                usage: output.usage,
              }),
            );
            return { callId: call.callId, output, isError: false };
          },
        });
        try {
          const model = { id: selected, reasoningEffort: 'low' };
          const adapter = await host.acquire(ctx, host.list(ctx)[0], {
            model,
            conversationId: 'fixture',
          });
          const context = {
            scope: ctx.scope,
            owner: { kind: 'conversation', conversationId: 'fixture' },
            instruction,
            historyUserRange: { start: 0, length: instruction.length },
            runtime: { model },
            runTrigger: { kind: 'human' },
          };
          const session = await adapter.createSession({
            context,
            sessionBindingId: 'fixture',
            tools: [tool],
            ...(goal && { purpose: 'goal_run' }),
          });
          const handle = await adapter.send({
            context,
            runId: 'fixture',
            attemptId: 'attempt',
            runtimeSessionId: session.runtimeSessionId,
          });
          let state;
          for await (const event of adapter.observe(handle)) {
            state = event.state;
          }
          assert.equal(state, 'succeeded');
          await adapter.closeSession(session);
          assert.ok(receipt, 'model did not start the task');
          return receipt;
        } finally {
          await host.close();
        }
      },
    });
  },
);
