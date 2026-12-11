import {
  configureDshReferenceChat,
  DshReferenceChat,
  verifyDshReferences,
} from './dsh-reference-acceptance.jsx';
import { configureOpenCodeChat, verifyOpenCodeModelPicker } from './opencode-model-acceptance.js';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { client, runtimeConnection } from '../src/renderer/host/chat-client.js';
import { saveDesktopLanguage, useDesktopLanguage } from '../src/renderer/i18n/locale.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';
import { ItemsPage } from '../src/renderer/pages/goals/items-page.js';
import { SkillsPanel } from '../src/renderer/pages/skills/skills.js';
import { HarnessSettingsPanel } from '../src/renderer/pages/harnesses/harness-settings.js';

const connected = { reconnecting: false, revision: 0 };
const scanRequests = [];
runtimeConnection.getSnapshot = () => connected;

const tasks = [
  ['open', 'human', '用户写的任务'],
  ['in_progress', 'human', 'In-flight task'],
  ['awaiting_confirmation', 'agent', 'Approval task'],
  ['open', 'agent', 'Agent task'],
  ['done', 'human', 'Completed task'],
  ['closed', 'agent', 'Closed task'],
].map(([state, worker, title], index) => ({
  taskId: String(index),
  state,
  worker,
  title,
  description: '用户写的描述',
  conversationId: 'fixture',
  goalId: null,
  blockedBy: [],
  dependsOn: [],
  doneWhen: [],
  revision: 1,
}));
const confirmationId = '636e3b59-f3ae-4eeb-aec3-7d32b9917889';
tasks[2].confirmation = {
  confirmationId,
  question: '批准发布说明？',
  context: '这是用户原文。',
  recommendation: '保留现有内容。',
  nextAction: '交给原任务继续处理。',
};
const mode = new URLSearchParams(location.search).get('case');
const taskRows = mode === 'empty' ? [] : tasks;
const taskGroups = {
  needs_me: { open: [2, 0, 1] },
  human: { open: [0, 1], done: [4] },
  agent: { open: [2, 3], closed: [5] },
  all: { open: [0, 1, 2, 3], done: [4], closed: [5] },
};
const taskRequests = [];
const confirmationRequests = [];
let failedOperations = 0;
const cliInstalled = {
  dsh: mode === 'acp-setup' || mode === 'acp-setup-remote',
};
let recheckGate;
let releaseInstall;
let releaseSwitch;
let openCodeConnected = false;
let openCodeLoginReads = 0;
let dshConfigured = false;
let dshConfigureRunning = false;
const acpSetupMode = mode === 'acp-setup' || mode === 'acp-setup-remote';
const acpLocal = mode === 'acp-setup';
const makeAcpSetup = () => ({
  kind: 'dsh',
  installed: true,
  canManage: true,
  localRuntime: acpLocal,
  host: acpLocal ? 'local-mac.local' : 'build-box.internal',
  user: acpLocal ? 'marc' : 'deploy',
  configHome: '/srv/dsh-home',
  commandHint: 'DSH_HOME=/srv/dsh-home dsh --profile web',
  providerConfigured: dshConfigured,
  modelReady: dshConfigured,
  actionPending: dshConfigureRunning,
});
const installRequests = [];
const profile = (kind, availability, profileId = kind) => ({ kind, profileId, availability });
Object.assign(client, {
  skills: async () => ({
    items: [
      {
        name: 'hh-goal',
        source: 'builtin',
        description:
          '管理目标的创建、推进、调整和汇报；持续托付、工作事件、协作请求与本人待办适用。按当前场景加载相关指南，查询和临时协作不要求创建目标。',
        enabled: true,
      },
      { name: 'hh-goal', source: 'workspace', description: '用户自定义技能说明', enabled: true },
      { name: 'imported-skill', source: 'workspace', description: '第三方技能说明', enabled: true },
    ],
  }),
  allTasks: async (cursor, limit, filter, group) => {
    taskRequests.push([cursor, limit, filter, group]);
    if (cursor !== undefined || limit !== 20 || !Object.hasOwn(taskGroups, filter))
      throw Error('Unexpected Tasks request');
    return {
      items: mode === 'empty' ? [] : (taskGroups[filter][group] ?? []).map((id) => tasks[id]),
    };
  },
  setTaskState: async () => {
    failedOperations += 1;
    throw Error('fixture');
  },
  confirmTask: async (taskId, reply) => {
    confirmationRequests.push([taskId, reply]);
    failedOperations += 1;
    throw Error('fixture');
  },
  taskCounts: async () => ({
    items: taskRows.map(({ worker, state }) => ({ worker, state, count: 1 })),
  }),
  profiles: async (kind) => {
    if (mode.startsWith('opencode-acp') && kind === 'opencode') {
      const legacy = { ...profile(kind, 'ready', 'legacy'), capabilities: { version: '1.19.5' } };
      const acp = { ...profile(kind, 'ready', 'local-acp'), capabilities: { version: '2.4.6' } };
      return openCodeConnected ? [legacy, acp] : [legacy];
    }
    if (mode === 'opencode-unsupported' && kind === 'opencode')
      return cliInstalled.opencode ? [profile(kind, 'ready')] : [];
    scanRequests.push('profiles/' + kind);
    if (kind === 'opencode' && mode === 'error') throw Error('fixture');
    if (mode === 'acp-profiles' && kind === 'dsh') {
      return [
        profile(kind, 'ready', kind + '-work'),
        profile(kind, 'ready', kind + '-personal'),
        profile(kind, 'unavailable', 'dsh-offline'),
      ];
    }
    if ((mode === 'acp' || mode === 'acp-member' || acpSetupMode) && kind === 'dsh') {
      if (mode === 'acp-member' && kind === 'dsh')
        return [profile(kind, 'ready', 'dsh-work'), profile(kind, 'unavailable', 'dsh-offline')];
      return [profile(kind, cliInstalled[kind] ? 'ready' : 'unavailable')];
    }
    if (kind === 'openclaw') return [];
    return [profile(kind, kind === 'opencode' ? 'unavailable' : 'ready')];
  },
  openCodeSetup: async () => ({
    hasCredentials: openCodeLoginReads++ > 0,
    command: 'env HOME=/fixture/opencode opencode auth login --standalone',
  }),
  harnessInstallations: async () => {
    scanRequests.push('installations');
    return {
      canManage: mode !== 'acp-member' && mode !== 'opencode-acp',
      ...cliInstalled,
      openclaw: false,
      ...(mode.startsWith('opencode-acp') && { openCodeAcpVersion: '2.4.6' }),
      opencode: mode !== 'opencode-unsupported' || !!cliInstalled.opencode,
      ...(mode === 'opencode-unsupported' &&
        !cliInstalled.opencode && {
          unsupportedOpenCode: { version: '3.0.0', managedVersion: '1.19.5' },
        }),
      pi: true,
      codex: true,
    };
  },
  harnessInstallation: async (kind) => {
    scanRequests.push('installation/' + kind);
    await recheckGate;
    return { canManage: mode !== 'acp-member', [kind]: cliInstalled[kind] };
  },
  codexInstallation: async () => ({
    cliAvailability: 'available',
    loginStatus: 'signedOut',
    currentVersion: '1.0.0',
    recommendedVersion: null,
    helperFailures: [],
  }),
  installHarness: async (kind) => {
    installRequests.push(kind);
    if (mode === 'opencode-unsupported' && kind === 'opencode') {
      cliInstalled.opencode = true;
      return { version: '1.19.5' };
    }
    if (mode === 'acp' && kind === 'dsh') {
      await new Promise((resolve) => {
        releaseInstall = resolve;
      });
      if (installRequests.length === 1) throw Error('harness_install_failed');
      cliInstalled[kind] = true;
      return { version: '0.2.2-rc.5' };
    }
    failedOperations += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw Error('harness_install_failed');
  },
  ...(mode.startsWith('opencode-acp') && {
    connectHarness: async (kind) => {
      assert(kind === 'opencode', 'Unexpected runtime');
      openCodeConnected = true;
      return { profileId: 'local-acp' };
    },
  }),
  ...(mode === 'opencode-unsupported' && {
    connectHarness: async (kind) => {
      assert(
        cliInstalled.opencode && kind === 'opencode',
        'Connected before installing a compatible CLI',
      );
      return { profileId: kind };
    },
  }),
  ...(acpSetupMode
    ? {
        harnessSetupStatus: async (kind) => makeAcpSetup(kind),
        startDshConfigure: async () => {
          dshConfigureRunning = true;
          return { status: 'started', setup: makeAcpSetup('dsh') };
        },
        cancelDshConfigure: async () => {
          dshConfigureRunning = false;
          return { status: 'cancelled', setup: makeAcpSetup('dsh') };
        },
        historySessions: async () => {
          scanRequests.push('historySessions');
          return { items: [], supportsTranscript: false };
        },
      }
    : {
        harnessSetupStatus: undefined,
        historySessions: undefined,
      }),
});

const root = document.querySelector('#root');
const screen = new URLSearchParams(location.search).get('screen') ?? 'tasks';
const referenceChat =
  screen === 'references'
    ? configureDshReferenceChat(mode)
    : screen === 'opencode-chat'
      ? configureOpenCodeChat()
      : null;
function App() {
  const language = useDesktopLanguage();
  const [currentProfileId, setCurrentProfileId] = useState('pi');
  const [pendingProfile, setPendingProfile] = useState(null);
  return (
    <main data-language={language}>
      <DesktopToastLayer />
      <button
        type="button"
        data-fixture-language
        onClick={() => void saveDesktopLanguage(language === 'en' ? 'zh-CN' : 'en')}
      >
        {language === 'en' ? '简体中文' : 'English'}
      </button>
      {referenceChat ? (
        <DshReferenceChat chat={referenceChat} />
      ) : screen === 'tasks' ? (
        <ItemsPage
          agentName="Nova"
          goals={[]}
          scopeKey="fixture"
          onOpenGoal={() => {}}
          goalDetailOpen={false}
          goalDetailError=""
          onCompose={() => {}}
          active
        />
      ) : screen === 'skills' ? (
        <SkillsPanel />
      ) : (
        <HarnessSettingsPanel
          scope={{ tenantId: 'fixture', accountId: 'fixture', agentId: 'fixture' }}
          initiallyExpandCodex={false}
          onConfigureModel={() => {}}
          onModelsChanged={() => {}}
          modelSettingsRevision={0}
          selection={{
            currentProfileId,
            pendingProfile,
            async onSelectProfile(profile, checkReady) {
              setPendingProfile(profile);
              await new Promise((resolve) => {
                releaseSwitch = resolve;
              });
              if (await checkReady()) setCurrentProfileId(profile.profileId);
              setPendingProfile(null);
            },
          }}
          countSlot={null}
        />
      )}
    </main>
  );
}

createRoot(root).render(<App />);

const text = () => document.body.innerText;
const match = (value, expected) => {
  if (!expected.test(value)) throw Error(`Expected ${expected}; observed: ${value}`);
};
async function waitFor(find) {
  for (let tries = 0; tries < 150; tries++) {
    const value = find();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error('UI state did not appear: ' + text());
}
const item = (selector, value) =>
  Array.from(root.querySelectorAll(selector)).find((node) => node.textContent.includes(value));

function assert(condition, message) {
  if (!condition) throw Error(message + ': ' + text());
}

async function changeLanguage(language) {
  root.querySelector('[data-fixture-language]').click();
  await waitFor(() => root.querySelector(`[data-language=${language}]`));
}

const taskTitles = () =>
  [...root.querySelectorAll('.task-state-open .item-title')].map((title) => title.textContent);

async function checkTaskFilter(label, id, titles) {
  const before = taskRequests.length;
  item('.items-switch button', label).click();
  await waitFor(
    () => taskRequests.length > before && taskRequests.at(-1).slice(2).join(':') === id + ':open',
  );
  await waitFor(() => taskTitles().join('|') === titles.join('|'));
}

function searchSkills(value) {
  const field = root.querySelector('.skills-search input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

const closeToast = () =>
  document.querySelector(
    'button[data-slot="toast-close-button"], button[data-slot="toast-close"], button[aria-label="Close toast"]',
  );

async function failTask() {
  if (!root.querySelector('dialog[open]'))
    root.querySelector('[aria-label="用户写的任务"]').click();
  const button = await waitFor(() =>
    root.querySelector('dialog[open] .item-actions .primary:not([disabled])'),
  );
  button.click();
}

async function failConfirmation() {
  if (!root.querySelector('dialog[open]')) item('button', 'Approval task').click();
  const button = await waitFor(() =>
    root.querySelector('dialog[open] .task-confirmation .item-actions button:not([disabled])'),
  );
  button.click();
}

async function failInstall() {
  const install = await waitFor(
    () =>
      root.querySelector('dialog[open] .channel-connect:not([disabled])') ??
      root.querySelector('button[aria-label="Connect OpenClaw"]:not([disabled])'),
  );
  match(install.textContent, /Install|安装/);
  install.click();
  await waitFor(() => /Downloading and installing|正在下载安装/.test(text()));
}

async function verifyToast(fail, en, zh) {
  await fail();
  await waitFor(() => en.test(text()));
  const englishClose = await waitFor(closeToast);
  await changeLanguage('zh-CN');
  await waitFor(() => zh.test(text()));
  assert(closeToast() === englishClose, 'An active toast was replaced on locale change');
  closeToast().click();
  await waitFor(() => !zh.test(text()));
  await changeLanguage('en');
  assert(!en.test(text()), 'A dismissed Chinese toast reappeared in English');

  await fail();
  await waitFor(() => en.test(text()));
  closeToast().click();
  await waitFor(() => !en.test(text()));
  await changeLanguage('zh-CN');
  assert(!zh.test(text()), 'A dismissed English toast reappeared in Chinese');

  await fail();
  await waitFor(() => zh.test(text()));
  const oldClose = await waitFor(closeToast);
  await fail();
  await waitFor(() => zh.test(text()) && closeToast() && closeToast() !== oldClose);
  oldClose.click();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert(zh.test(text()) && failedOperations === 4, 'The old dismissal consumed a new event');
}

async function verify() {
  if (screen === 'opencode-chat') return verifyOpenCodeModelPicker(waitFor, changeLanguage);
  if (screen === 'references') return verifyDshReferences(waitFor, changeLanguage, mode);
  await waitFor(() =>
    screen === 'tasks'
      ? item('button', mode === 'empty' ? '需我处理' : '用户写的任务')
      : screen === 'skills'
        ? text().includes('用户自定义技能说明')
        : item('button,span', '当前 Runtime'),
  );
  if (mode.startsWith('opencode-acp')) {
    const row = await waitFor(() => item('.settings-list-row', 'OpenCode'));
    row.click();
    await waitFor(() => item('dialog[open] footer button', '连接 OpenCode 2.4.6'));
    if (mode === 'opencode-acp-login') {
      await waitFor(() => text().includes('此配置尚未保存提供方凭据'));
      assert(text().includes('opencode auth login --standalone'), 'Missing scoped login command');
    } else assert(openCodeLoginReads === 0, 'Member requested host login metadata');
    await changeLanguage('en');
    if (mode === 'opencode-acp-login') {
      (await waitFor(() => item('dialog[open] button', 'Refresh sign-in status'))).click();
      await waitFor(() => text().includes('Provider credentials are saved.'));
    }
    const connect = await waitFor(() =>
      item('dialog[open] footer button', 'Connect OpenCode 2.4.6'),
    );
    connect.click();
    const option = await waitFor(() =>
      item('dialog[open] li', 'local-acp')?.querySelector('.runtime-profile-action'),
    );
    assert(
      item('dialog[open] li', '1.19.5') && item('dialog[open] li', '2.4.6'),
      'Missing connected profile versions',
    );
    assert(
      !item('dialog[open] footer button', 'Connect OpenCode 2.4.6') && !installRequests.length,
      'Unexpected setup action after connecting',
    );
    option.click();
    await waitFor(() => releaseSwitch);
    releaseSwitch();
    await waitFor(() =>
      row.closest('.settings-list-entry')?.textContent.includes('Current runtime'),
    );
    return;
  }
  if (mode === 'opencode-unsupported') {
    const row = () => item('.settings-list-row', 'OpenCode')?.closest('.settings-list-entry');
    await waitFor(() => row()?.textContent.includes('已检测到 OpenCode 3.0.0'));
    assert(row().textContent.includes('安装 1.19.5'), 'Missing compatible install action');
    row().querySelector('.settings-list-row').click();
    const drawer = () => root.querySelector('dialog[open]');
    await waitFor(() => drawer()?.textContent.includes('当前不支持此版本'));
    await changeLanguage('en');
    await waitFor(() => drawer()?.textContent.includes('Detected OpenCode 3.0.0'));
    const install = item('dialog[open] footer button', 'Install 1.19.5');
    assert(
      install && !install.disabled && installRequests.length === 0,
      'Missing explicit install action',
    );
    install.click();
    await waitFor(() => row().textContent.includes('Set as runtime'));
    assert(
      installRequests.join() === 'opencode' && !row().textContent.includes('3.0.0'),
      'Stale unsupported version after setup',
    );
    return;
  }
  if (screen === 'tasks') {
    assert(item('button', 'Nova负责'), 'The Chinese assistant filter label is missing');
  }
  if (mode === 'acp' || mode === 'acp-member' || mode === 'acp-profiles' || acpSetupMode) {
    const row = (name) => item('.settings-list-row', name)?.closest('.settings-list-entry');
    const action = (name) => row(name)?.querySelector('.channel-connect');
    const has = (name, copy) => row(name)?.textContent.includes(copy);
    const drawer = () => root.querySelector('dialog[open]');
    const clickFooter = async (label) => {
      const button = await waitFor(() =>
        Array.from(drawer()?.querySelectorAll('footer button:not([disabled])') ?? []).find((item) =>
          item.textContent.includes(label),
        ),
      );
      button.click();
    };
    assert(installRequests.length === 0, 'Detection triggered an installation');
    if (acpSetupMode) {
      row('DeepSeek Harness').querySelector('.settings-list-row').click();
      await waitFor(() => drawer()?.textContent.includes('/srv/dsh-home'));
      const assertNoHistory = (heading) => {
        assert(!drawer().textContent.includes(heading), 'DSH settings displayed session history');
        assert(!scanRequests.includes('historySessions'), 'DSH settings requested session history');
      };
      assertNoHistory('已有会话');
      if (mode === 'acp-setup-remote') {
        assert(
          drawer().textContent.includes('build-box.internal') &&
            drawer().textContent.includes('deploy') &&
            !item('dialog[open] button', '配置 DeepSeek'),
          'Remote DSH drawer did not show remote host/user guidance',
        );
        await changeLanguage('en');
        await waitFor(() => drawer().textContent.includes('build-box.internal'));
        assert(
          !item('dialog[open] button', 'Configure DeepSeek'),
          'Remote DSH drawer offered local configure button',
        );
        dshConfigured = true;
        item('dialog[open] button', 'Check again').click();
        await waitFor(
          () =>
            drawer().textContent.includes('Models ready') &&
            drawer().textContent.includes('Provider configured'),
        );
        assertNoHistory('Existing sessions');
        drawer().dispatchEvent(new Event('cancel', { cancelable: true }));
        await waitFor(() => !drawer());

        return;
      }

      assert(
        drawer().textContent.includes('尚未配置模型提供方') &&
          drawer().textContent.includes('暂无可用模型'),
        'Missing clean DSH setup states',
      );
      item('dialog[open] button', '配置 DeepSeek').click();
      await waitFor(() =>
        drawer().textContent.includes('已针对 /srv/dsh-home 启动 DeepSeek 配置界面'),
      );
      dshConfigured = true;
      window.dispatchEvent(new Event('focus'));
      await waitFor(
        () =>
          drawer().textContent.includes('模型提供方已配置') &&
          drawer().textContent.includes('模型已就绪'),
      );
      await changeLanguage('en');
      await waitFor(() => drawer().textContent.includes('Models ready'));
      assertNoHistory('Existing sessions');
      drawer().dispatchEvent(new Event('cancel', { cancelable: true }));
      await waitFor(() => !drawer());

      return;
    }
    if (mode === 'acp-profiles') {
      for (const [kind, name, choose, current] of [
        ['dsh', 'DeepSeek Harness', '设为 Runtime', '当前 Runtime'],
        ['dsh', 'DeepSeek Harness', 'Set as runtime', 'Current runtime'],
      ]) {
        if (choose === 'Set as runtime') await changeLanguage('en');
        const profileRow = (suffix) => item('dialog[open] li', kind + '-' + suffix);
        if (choose === 'Set as runtime') row(name).querySelector('.settings-list-row').click();
        else {
          await waitFor(() => action(name)?.textContent === choose);
          action(name).click();
        }
        await waitFor(() => profileRow('personal'));
        assert(
          !profileRow('offline')?.querySelector('button') && profileRow('offline'),
          'Unavailable profile was selectable',
        );
        for (const suffix of ['personal', 'work']) {
          const button = profileRow(suffix)?.querySelector('button:not([disabled])');
          assert(button?.textContent === choose, 'Missing action for ' + kind + '-' + suffix);
          button.click();
          releaseSwitch();
          await waitFor(() => has(name, current) && !drawer());
          row(name).querySelector('.settings-list-row').click();
          await waitFor(() => profileRow(suffix)?.textContent.includes(current));
        }
        drawer().dispatchEvent(new Event('cancel', { cancelable: true }));
        await waitFor(() => !drawer());
      }
      return;
    }
    if (mode === 'acp-member') {
      await waitFor(() => has('DeepSeek Harness', '设为 Runtime'));
      row('DeepSeek Harness').querySelector('.settings-list-row').click();
      const readyProfile = await waitFor(() => item('dialog[open] li', 'dsh-work'));
      const choices = [...drawer().querySelectorAll('button')].filter(
        (button) => button.textContent === '设为 Runtime',
      );
      assert(
        choices.length === 1 && readyProfile.contains(choices[0]),
        'Expected one Set Runtime button next to the ready profile',
      );
      drawer().dispatchEvent(new Event('cancel', { cancelable: true }));
      await waitFor(() => !drawer());
      action('DeepSeek Harness').click();
      releaseSwitch();
      await waitFor(() => has('DeepSeek Harness', '当前 Runtime'));
      assert(!drawer(), 'Selecting the only ready profile opened a chooser');
      return;
    }
    await waitFor(() => has('DeepSeek Harness', '可在这里安装'));
    match(action('DeepSeek Harness').textContent, /安装/);
    action('DeepSeek Harness').click();
    await waitFor(() => has('DeepSeek Harness', '正在服务主机上下载并安装'));
    releaseInstall();
    await changeLanguage('en');
    await waitFor(() => has('DeepSeek Harness', 'Installation did not finish'));
    await clickFooter('Install');
    await waitFor(() => has('DeepSeek Harness', 'Downloading and installing DeepSeek Harness'));
    releaseInstall();
    await changeLanguage('zh-CN');
    await waitFor(() => has('DeepSeek Harness', '已检测到 DeepSeek Harness'));
    await clickFooter('设为 Runtime');
    await waitFor(() => has('DeepSeek Harness', '正在检查 DeepSeek Harness 并切换'));
    releaseSwitch();
    await waitFor(() =>
      drawer().textContent.includes('当前会话的后续消息将由 DeepSeek Harness 处理'),
    );
    const before = scanRequests.length;
    let releaseRecheck;
    recheckGate = new Promise((resolve) => {
      releaseRecheck = resolve;
    });
    item('dialog[open] button', '重新检测').click();
    await waitFor(() => scanRequests.length > before);
    assert(
      scanRequests.slice(before).join() === 'installation/dsh',
      'Queried profiles before CLI discovery finished',
    );
    releaseRecheck();
    await waitFor(() => scanRequests.length === before + 2);
    await waitFor(() => has('DeepSeek Harness', '当前会话的后续消息'));
    assert(
      scanRequests.slice(before).join() === 'installation/dsh,profiles/dsh',
      'Rechecked unrelated runtimes',
    );
    assert(installRequests.join() === 'dsh,dsh', 'Unexpected installation requests');
    return;
  }
  await changeLanguage('en');
  if (screen === 'tasks') {
    match(
      text(),
      /Needs my attention[\s\S]*Assigned to me[\s\S]*Assigned to Nova[\s\S]*All[\s\S]*To do/,
    );
    if (mode === 'toast') {
      await verifyToast(
        failTask,
        /Couldn’t confirm task updates \(1\)/,
        /有 1 项任务未确认更新结果/,
      );
      return;
    }
    if (mode === 'confirmation') {
      await verifyToast(failConfirmation, /Couldn’t confirm submission/, /未确认提交结果/);
      assert(
        item('dialog[open] button', '重试同一答复'),
        'Dismissing a toast changed the retry action',
      );
      assert(
        confirmationRequests.length === 4 &&
          confirmationRequests.every(
            ([id, reply]) =>
              id === '2' &&
              reply.confirmationId === confirmationId &&
              reply.expectedRevision === 1 &&
              reply.decision === 'approve' &&
              reply.feedback === '',
          ),
        'Dismissing a toast or changing language changed the confirmation reply',
      );
      return;
    }
    if (mode === 'empty') match(text(), /No tasks yet/);
    else {
      match(text(), /In progress/);
      match(text(), /Awaiting confirmation/);
      assert(
        taskTitles().join('|') === 'Approval task|用户写的任务|In-flight task',
        'Unexpected default task order',
      );
      assert(
        taskRequests.some((request) => request.slice(2).join(':') === 'needs_me:open'),
        'Missing needs_me request',
      );
      root.querySelector('[aria-label="用户写的任务"]').click();
      const details = await waitFor(() => root.querySelector('dialog'));
      match(details.innerText, /Status[\s\S]*To do[\s\S]*Assigned to me[\s\S]*用户写的描述/);
      details.dispatchEvent(new Event('cancel', { cancelable: true }));
      await checkTaskFilter('Assigned to me', 'human', ['用户写的任务', 'In-flight task']);
      await checkTaskFilter('Assigned to Nova', 'agent', ['Approval task', 'Agent task']);
      assert(
        [...root.querySelectorAll('.task-state-open .item-assignee')].every(
          (row) => row.textContent.trim() === 'Assigned to Nova',
        ),
        'Task rows must show the current agent name',
      );
      item('button', 'Agent task').click();
      const agentDetail = await waitFor(() => root.querySelector('dialog[open]'));
      match(agentDetail.innerText, /Assigned to Nova/);
      agentDetail.dispatchEvent(new Event('cancel', { cancelable: true }));
      await checkTaskFilter('All', 'all', [
        'Approval task',
        '用户写的任务',
        'In-flight task',
        'Agent task',
      ]);
      for (const [group, label] of [
        ['done', 'Completed'],
        ['closed', 'Closed'],
      ]) {
        const summary = root.querySelector(`.task-state-${group} summary`);
        assert(summary.textContent.trim().startsWith(label), 'Unexpected task group label');
        summary.click();
        await waitFor(() =>
          taskRequests.some((request) => request.slice(2).join(':') === 'all:' + group),
        );
      }
      await waitFor(() => text().includes('Completed task') && text().includes('Closed task'));
      const before = taskTitles().join('|');
      const reads = taskRequests.length;
      await changeLanguage('zh-CN');
      assert(
        !taskRequests.slice(reads).some((request) => request[2] !== 'all'),
        'Locale changed the requested task filter',
      );
      assert(
        root.querySelector('.items-switch button[data-selected=true]')?.textContent.trim() ===
          '全部',
        'Locale changed selection',
      );
      assert(taskTitles().join('|') === before, 'Locale changed the task order or membership');
      return;
    }
  } else if (screen === 'skills') {
    match(text(), /用户自定义技能说明/);
    match(text(), /第三方技能说明/);
    searchSkills('第三方技能说明');
    await waitFor(
      () => text().includes('imported-skill') && !text().includes('用户自定义技能说明'),
    );
    searchSkills('');
    await waitFor(() => text().includes('用户自定义技能说明'));
    item('[role=tab]', 'Official').click();
    await waitFor(() => root.querySelector('.skill-row')?.textContent.includes('hh-goal'));
    if (mode !== 'search')
      match(
        root.querySelector('.skill-description').textContent,
        /^Queries and one-off collaboration do not require creating a goal\. Create, advance, update, and report on goals\./,
      );
    async function findGoalSkill() {
      searchSkills('no-such-skill-description');
      await waitFor(() => !root.querySelector('.skill-row'));
      searchSkills('临时协作');
      await waitFor(() => root.querySelector('.skill-row')?.textContent.includes('hh-goal'));
    }
    await findGoalSkill();
    await changeLanguage('zh-CN');
    await findGoalSkill();
    if (mode !== 'search') match(text(), /查询和临时协作不要求创建目标/);
    return;
  } else {
    for (const [kind, expected] of [
      ['Pi', /Select a model/],
      ['Claude Code', /Uses your installed Claude Code CLI/],
      ['OpenClaw', /OpenClaw CLI/],
      ['OpenCode', /OpenCode CLI/],
    ]) {
      const row = item('.settings-list-row', kind);
      assert(row, 'Missing Runtime ' + kind);
      match(row.textContent, expected);
    }
    match(text(), /Current runtime/);
    if (/\p{Script=Han}/u.test(text().replace('简体中文', ''))) throw Error(text());
    await verifyToast(failInstall, /Installation did not finish/, /安装未完成，请重试/);
    return;
  }
  await changeLanguage('zh-CN');
  match(text(), /需我处理/);
}

if (new URLSearchParams(location.search).has('verify')) {
  verify().then(
    () => (document.body.dataset.verification = 'passed'),
    (error) => {
      document.body.dataset.verification = 'failed';
      document.querySelector('#result').textContent = error.message;
    },
  );
}
