import { createHash } from 'node:crypto';
import type { PluginDefinition } from '@hi-harness/plugin-sdk';
import { Computer, computerTool } from './computer.js';
import { DriverSetup } from './setup.js';
import { object } from './stdio.js';

export default {
  manifest: {
    id: 'hi-skydive',
    kind: 'extension',
    contractVersion: 1,
    version: '0.1.0',
    implementation: 'experimental',
    name: 'Hi-Skydive',
    description:
      '让主聊和 Goal 中的助手按你的描述选择已打开的 Mac 窗口，读取控件、操作键鼠和编辑文本。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Hi-Skydive',
          description:
            'Let Chat or Goal agents select an open Mac window from your request, read controls, use the mouse and keyboard, and edit text.',
        },
      },
    },
    capabilities: ['http:register', 'tools:register', 'storage:read', 'storage:write'],
  },
  tools: [computerTool],
  async create(ctx) {
    const setup = new DriverSetup(ctx.signal);
    const computer = new Computer(setup);
    let zh = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh');
    const scopeKey = () => {
      const { scope, principalId } = ctx.request;
      return createHash('sha256')
        .update(JSON.stringify([scope.tenantId, scope.accountId, scope.agentId, principalId]))
        .digest('hex');
    };
    const stop = () => computer.stop();
    ctx.signal.addEventListener('abort', stop, { once: true });
    const preferences = async (key: string) => {
      const [selection, cursor] = await Promise.all([
        ctx.storage.get('auto-select-' + key),
        ctx.storage.get('cursor-' + key),
      ]);
      return { autoSelect: selection?.value === true, showCursor: cursor?.value !== false };
    };
    ctx.tools.register(computerTool, async (call) => {
      const key = scopeKey();
      const { autoSelect, showCursor } = await preferences(key);
      return computer.invoke(call, zh, key, !ctx.request.delegationRef && autoSelect, showCursor);
    });
    for (const path of ['/state', '/check', '/authorize', '/stop', '/selection', '/cursor']) {
      ctx.http.register({
        method: 'POST',
        path,
        async handle({ body }) {
          const request = object(body);
          if (typeof request.zh === 'boolean') zh = request.zh;
          if (path === '/stop') stop();
          else if (path === '/cursor' || path === '/selection') {
            const cursor = path === '/cursor';
            const value = cursor ? request.showCursor : request.autoSelect;
            if (typeof value !== 'boolean' || ctx.request.delegationRef)
              return { status: 400, body: { error: 'invalid_preference' } };
            if (!cursor && !value) stop();
            const id = (cursor ? 'cursor-' : 'auto-select-') + scopeKey();
            const current = await ctx.storage.get(id);
            await ctx.storage.put({ id, expectedRevision: current?.revision ?? null, value });
          } else if (!computer.summary().busy && !setup.busy) {
            if (path === '/authorize') void setup.begin('authorize', zh);
            else if (path === '/check' || setup.state.driver === 'loading')
              void setup.begin('check', zh);
          }
          const settings = await preferences(scopeKey());
          return {
            body: {
              ...computer.summary(),
              ...setup.state,
              configuring: setup.busy,
              ...settings,
            },
          };
        },
      });
    }
    return {
      async stop() {
        stop();
        ctx.signal.removeEventListener('abort', stop);
      },
    };
  },
} satisfies PluginDefinition;
