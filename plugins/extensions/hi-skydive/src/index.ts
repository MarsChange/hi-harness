import { createHash } from 'node:crypto';
import type { PluginDefinition } from '@hi-harness/plugin-sdk';
import { Computer, computerTool } from './computer.js';
import { DriverSetup } from './setup.js';
import { Observations } from './watch.js';
import { inspectTool, watchTool } from './vision.js';
import { bundled } from './workspace.js';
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
      '让主聊和 Goal 中的助手按你的描述打开 Mac 应用或选择窗口，识别文字、读取控件、操作键鼠和编辑文本。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Hi-Skydive',
          description:
            'Let Chat or Goal agents open a Mac app or select a window at your request, recognize text, read controls, use the mouse and keyboard, and edit text.',
        },
      },
    },
    capabilities: [
      'conversation:push',
      'http:register',
      'tools:register',
      'storage:read',
      'storage:write',
    ],
  },
  tools: [computerTool, inspectTool, ...(bundled ? [watchTool] : [])],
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
    const observations = new Observations(setup, ctx);
    const stop = () => {
      computer.stop();
      observations.stop();
    };
    ctx.signal.addEventListener('abort', stop, { once: true });
    const switches = {
      '/selection': ['autoSelect', 'auto-select-'],
      '/cursor': ['showCursor', 'cursor-'],
      '/drive': ['drive', 'drive-'],
      '/images': ['shareImages', 'share-images-'],
    } as const;
    const preferences = async (key: string) => {
      const [selection, cursor, drive, images] = await Promise.all([
        ctx.storage.get('auto-select-' + key),
        ctx.storage.get('cursor-' + key),
        ctx.storage.get('drive-' + key),
        ctx.storage.get('share-images-' + key),
      ]);
      return {
        drive: drive?.value === true,
        shareImages: images?.value === true,
        autoSelect: selection?.value === true,
        showCursor: cursor?.value !== false,
      };
    };
    ctx.tools.register(computerTool, async (call, attachImage, inference) => {
      const key = scopeKey();
      const { autoSelect, showCursor, drive, shareImages } = await preferences(key);
      return computer.invoke(
        call,
        zh,
        key,
        !ctx.request.delegationRef && autoSelect,
        showCursor,
        !ctx.request.delegationRef,
        undefined,
        {
          drive,
          shareImages,
          inference: bundled && !ctx.request.delegationRef ? inference : undefined,
          attachImage: shareImages && !ctx.request.delegationRef ? attachImage : undefined,
        },
      );
    });
    ctx.tools.register(inspectTool, async (call, attachImage) => {
      const key = scopeKey();
      const { autoSelect, shareImages } = await preferences(key);
      return observations.invoke(
        call,
        zh,
        key,
        true,
        computer,
        !ctx.request.delegationRef && autoSelect,
        shareImages && !ctx.request.delegationRef ? attachImage : undefined,
      );
    });
    if (bundled)
      ctx.tools.register(watchTool, (call) => observations.invoke(call, zh, scopeKey(), false));
    for (const path of [
      ...(bundled ? ['/watch'] : []),
      '/state',
      '/check',
      '/authorize',
      '/stop',
      ...Object.keys(switches),
    ]) {
      ctx.http.register({
        method: 'POST',
        path,
        async handle({ body }) {
          const request = object(body);
          if (typeof request.zh === 'boolean') zh = request.zh;
          const key = scopeKey();
          if ((path === '/stop' || path === '/watch') && ctx.request.delegationRef)
            return { status: 403, body: { error: 'interactive_run_required' } };
          if (path === '/stop') {
            computer.stop();
            observations.stop(key);
          } else if (path === '/watch') {
            if (!['pause', 'stop', 'resume'].includes(String(request.action)))
              return { status: 400, body: { error: 'invalid_watch' } };
            const result = object(
              await observations.manage(key, { action: request.action, watchId: request.watchId }),
            );
            if (
              !['watching', 'stopped', 'expired', 'paused', 'matched', 'gap'].includes(
                String(result.status),
              )
            )
              return { status: 400, body: { error: result.status as string } };
          } else if (Object.hasOwn(switches, path)) {
            const [field, prefix] = switches[path as keyof typeof switches];
            const value = request[field];
            if (typeof value !== 'boolean' || ctx.request.delegationRef)
              return { status: 400, body: { error: 'invalid_preference' } };
            if (path !== '/cursor' && !value) {
              computer.stop();
              if (path === '/images') observations.cancelRead(key);
            }
            const id = prefix + key;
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
              ...(bundled && !ctx.request.delegationRef ? await observations.state(key) : {}),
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
        computer.stop();
        await observations.close();
        ctx.signal.removeEventListener('abort', stop);
      },
    };
  },
} satisfies PluginDefinition;
