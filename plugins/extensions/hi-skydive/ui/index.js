const labels = {
  loading: ['正在检查驱动…', 'Checking driver…'],
  builtin: ['内置 CUA 驱动', 'Built-in CUA driver'],
  building: ['正在准备内置驱动…', 'Preparing the built-in driver…'],
  buildHint: [
    '首次使用需要联网获取 Rust 工具链和源码，编译可能需要几分钟。可离开此页，稍后再回来。',
    'The first build downloads the Rust toolchain and sources. It can take a few minutes. You can leave this page and return later.',
  ],
  buildFailed: [
    '内置驱动编译失败。请检查 pnpm dev 终端日志、网络连接和 Xcode 命令行工具，然后重试。',
    'Driver build failed. Check the pnpm dev log, network access and Xcode Command Line Tools, then retry.',
  ],
  unavailable: [
    '此 Runtime 缺少有效的内置驱动，请检查 Hi-Harness 构建。',
    'The built-in driver is missing or invalid. Check the Hi-Harness build on the Runtime Mac.',
  ],
  authorize: ['设置辅助功能', 'Set up Accessibility'],
  authorizeScreen: ['设置屏幕录制', 'Set up Screen Recording'],
  authorizing: ['请在运行 Runtime 的 Mac 上确认…', 'Confirm on the Runtime Mac…'],
  permissions: ['请为 Hi-Skydive 开启辅助功能。', 'Allow Accessibility for Hi-Skydive.'],
  screenPermission: ['请为 Hi-Skydive 开启屏幕录制。', 'Allow Screen Recording for Hi-Skydive.'],
  awaitingPermission: [
    '正在等待系统授权。返回此页后会自动检查。',
    'Waiting for permission. We’ll check again when you return.',
  ],
  manual: [
    '无法打开系统设置，请手动前往「隐私与安全性」。',
    'Open Privacy & Security manually. System Settings could not be opened.',
  ],
  unknown: ['无法确认驱动权限。请重新检查。', 'Could not confirm driver permissions. Check again.'],
  screen: ['屏幕录制', 'Screen Recording'],
  accessibility: ['辅助功能', 'Accessibility'],
  allowed: ['已授权', 'Allowed'],
  blocked: ['未授权或不可用', 'Off or unavailable'],
  grantHint: [
    '在「系统设置 → 隐私与安全性 → 辅助功能」中开启 Hi-Skydive。',
    'Enable Hi-Skydive under System Settings → Privacy & Security → Accessibility.',
  ],
  screenHint: [
    '在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中开启 Hi-Skydive 的屏幕录制权限。',
    'Enable screen recording for Hi-Skydive under System Settings → Privacy & Security → Screen & System Audio Recording.',
  ],
  addHint: [
    '如果列表里没有它，可在确认框中点「在访达中显示」，再用系统设置中的「+」添加 Hi-Skydive.app。',
    'If missing, choose Show in Finder in the confirmation dialog and use + in System Settings to add Hi-Skydive.app.',
  ],
  checkFailed: [
    '无法启动内置驱动，请重新检查。',
    'Could not start the built-in driver. Check again.',
  ],
  unsupported: [
    '此版本需要 macOS 14 或更高版本的 Runtime。',
    'Requires a Runtime on macOS 14 or later.',
  ],
  title: ['电脑操作', 'Computer use'],
  intro: [
    '在主聊或 Goal 中描述要操作的应用或窗口。助手只使用已打开的窗口。操作期间可回到此页，点击「停止本次操作」。',
    'Describe an app or window in Chat or a Goal. The agent only uses open windows. Return here and select “Stop computer use” to stop the task.',
  ],
  fullAccess: ['系统与 App 保护覆盖', 'System & App Protection Override'],
  fullHint: [
    '在「系统设置 → 隐私与安全性 → 系统与 App 保护覆盖」中选择 Hi-Skydive，确认「控制整台 Mac 和所有 App」。这项权限允许访问所有 App 的数据，需你本人批准。',
    'In System Settings → Privacy & Security → System & App Protection Override, select Hi-Skydive and confirm control of the entire Mac and all apps. This grants access to data across apps and needs your approval.',
  ],
  fullPermission: [
    '请确认 Hi-Skydive 的全局辅助功能权限。',
    'Confirm Accessibility for Hi-Skydive across all apps.',
  ],
  startHere: ['在主聊或 Goal 中使用', 'Use in Chat or a Goal'],
  prompt: [
    '请用 Hi-Skydive 在计算器中依次点击 5、+、7、=，核对显示结果后停止。',
    'Use Hi-Skydive in Calculator to press 5, +, 7 and = in order. Check the display and stop.',
  ],
  how: [
    '打开计算器，把下面的示例发给助手。关闭自动选窗后，可在弹窗中选择「允许本次任务操作」或「逐次确认」。',
    'Open Calculator and send this example. With automatic selection off, choose “Allow for this task” or “Ask each time” in the picker.',
  ],
  tool: ['工具', 'Tool'],
  retry: ['重新检查', 'Check again'],
  stop: ['停止本次操作', 'Stop computer use'],
  cursor: ['显示助手光标', 'Show agent cursor'],
  cursorHint: [
    '后台操作时，彩色光标标出助手的目标，不会拦截你的点击或按键。前台和桌面操作仍可能移动系统指针或切换焦点。',
    'A colored pointer shows background actions without intercepting your clicks or keystrokes. Foreground and desktop actions can still move the system pointer or change focus.',
  ],
  selection: ['自动选窗并操作', 'Automatically select and control a window'],
  selectionHint: [
    '开启后，你直接发起的任务可以按应用名和窗口标题匹配目标，无需逐次确认即可读取、点击、拖动、滚动、编辑和按键，包括批量操作。剪贴板操作和自定义按键仍需单独确认。菜单、带修饰键的手势、前台和桌面操作也会要求确认。桌面操作可能超出所选窗口。候选应用名、匹配的标题和控件文本可能发送给模型，请避开敏感内容。',
    'For tasks you start, the agent can match an app or title, then read, click, drag, scroll, edit and use keys in batches without prompts. Clipboard actions and custom keys still require approval. Menus, modified gestures, foreground and desktop input also require approval. Desktop input can affect other windows. Candidate app names, matching titles and control text may go to the model. Avoid sensitive content.',
  ],
  available: ['已就绪', 'Ready'],
  idle: ['未使用', 'Idle'],
  ready: ['已选窗', 'Window selected'],
  taskAccess: ['本次任务可操作', 'Task access'],
  choosing: ['等待选窗', 'Choose a window'],
  confirming: ['等待操作确认', 'Awaiting approval'],
  reading: ['正在读取', 'Reading'],
  acting: ['正在操作', 'Acting'],
  error: ['无法连接 Runtime，请重试。', 'Cannot reach the Runtime. Try again.'],
  version: [
    '内置驱动版本不匹配，请重新构建。',
    'Rebuild the built-in driver to match this version.',
  ],
};

export function mount(element, context) {
  const zh = context.locale !== 'en';
  const t = (id) => (labels[id] ?? labels.error)[zh ? 0 : 1];
  const root = element.attachShadow({ mode: 'open' });
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./style.css', import.meta.url).href;
  const page = document.createElement('section');
  page.innerHTML = `<header><h2>${t('title')}</h2><span role="status"></span></header>
    <p>${t('intro')}</p>
    <div class="setup"><h3>${t('builtin')}</h3><p class="notice"></p><p class="hint"></p></div>
    <dl><div><dt class="accessLabel"></dt><dd class="accessibility"></dd></div>
    <div><dt>${t('screen')}</dt><dd class="screen"></dd></div></dl>
    <div class="controls"><button id="authorize" type="button" hidden></button><button id="retry" type="button" hidden>${t('retry')}</button><button id="stop" type="button" hidden>${t('stop')}</button></div>
    <div class="guide"><label><input id="cursor" type="checkbox" checked aria-describedby="cursorHint"> ${t('cursor')}
      <span class="cursorSample" aria-hidden="true"><svg viewBox="0 0 24 28" width="19" height="22"><path d="M2 2L22 16L13 17L8 25Z" stroke="white" stroke-width="2.5" stroke-linejoin="round" fill="#5654e8"/></svg>Hi-Skydive</span>
    </label><p id="cursorHint">${t('cursorHint')}</p></div>
    <div class="guide"><label><input id="selection" type="checkbox" aria-describedby="selectionHint"> ${t('selection')}</label><p id="selectionHint">${t('selectionHint')}</p></div>
    <div class="guide"><h3>${t('startHere')}</h3><p>${t('how')}</p><blockquote>${t('prompt')}</blockquote><p>${t('tool')} · <code>skydive_computer</code></p></div>`;
  root.append(style, page);
  const find = (selector) => page.querySelector(selector);
  const set = (selector, value) => {
    if (find(selector).textContent !== value) find(selector).textContent = value;
  };
  let ended = false,
    working = false,
    timer,
    warning = '',
    checkOnReturn = false,
    revision = 0;
  const selection = find('#selection');
  const cursor = find('#cursor');
  const request = (path) =>
    context.client.request(
      'POST',
      '/' + path,
      path === 'selection'
        ? { zh, autoSelect: selection.checked }
        : path === 'cursor'
          ? { zh, showCursor: cursor.checked }
          : { zh },
    );
  function show(state) {
    const { driver, phase } = state;
    const busy = state.configuring || driver === 'loading';
    const active = phase !== 'idle' || state.busy;
    const ready = driver === 'available';
    const missing = driver === 'permissions';
    const screen = missing && state.accessibility === true;
    const notice = missing
      ? t(screen ? 'screenPermission' : state.requiresAllApps ? 'fullPermission' : 'permissions')
      : ready
        ? ''
        : t(driver);
    if (!busy && notice !== warning) {
      if (notice) context.showFeedback?.(page, notice, 'danger', true);
      else if (warning)
        context.showFeedback?.(page, t('builtin') + ' · ' + t('available'), 'default');
      warning = notice;
    }
    checkOnReturn = missing && !busy;
    const phaseLabel = phase === 'ready' && state.allowRun ? 'taskAccess' : phase;
    set('[role=status]', t(active ? phaseLabel : ready ? 'available' : 'idle'));
    set(
      '.notice',
      state.guidance === 'manual'
        ? t('manual')
        : state.guidance === 'settings'
          ? t('awaitingPermission')
          : notice,
    );
    set(
      '.hint',
      driver === 'building'
        ? t('buildHint')
        : missing
          ? t(screen ? 'screenHint' : state.requiresAllApps ? 'fullHint' : 'grantHint') +
            ' ' +
            t('addHint')
          : '',
    );
    set('.accessLabel', t(state.requiresAllApps ? 'fullAccess' : 'accessibility'));
    find('dl').hidden = state.accessibility == null || state.screen == null;
    for (const id of ['accessibility', 'screen'])
      set('.' + id, t(state[id] ? 'allowed' : 'blocked'));
    set('#authorize', t(screen ? 'authorizeScreen' : 'authorize'));
    find('#authorize').hidden = !missing || active;
    find('#retry').hidden = busy || active || driver === 'unsupported';
    find('#stop').hidden = !active;
    if (typeof state.showCursor === 'boolean') cursor.checked = state.showCursor;
    cursor.disabled = busy || active;
    if (typeof state.autoSelect === 'boolean') selection.checked = state.autoSelect;
    selection.disabled = busy || (!ready && !selection.checked) || active;
    for (const id of ['#authorize', '#retry']) find(id).disabled = busy;
    find('#stop').disabled = false;
  }
  async function refresh(path = 'state') {
    clearTimeout(timer);
    const version = ++revision;
    try {
      const state = await request(path);
      if (ended || revision !== version) return;
      show(state);
      if (state.configuring || state.busy || state.phase !== 'idle')
        timer = setTimeout(() => void refresh(), 1000);
    } catch {
      if (!ended && revision === version) {
        if (path === 'cursor') cursor.checked = !cursor.checked;
        if (path === 'selection') selection.checked = !selection.checked;
        show({ phase: 'idle', driver: 'error' });
      }
    }
  }
  const onFocus = () => {
    if (!ended && !working) void refresh(checkOnReturn ? 'check' : 'state');
  };
  window.addEventListener('focus', onFocus);
  selection.onchange = cursor.onchange = async (event) => {
    if (working || ended) return;
    working = true;
    selection.disabled = cursor.disabled = true;
    try {
      await refresh(event.currentTarget.id);
    } finally {
      working = false;
    }
  };
  page.onclick = async (event) => {
    const button = event.target.closest('button');
    if (!button || working || ended) return;
    working = true;
    button.disabled = true;
    try {
      await refresh(button.id === 'retry' ? 'check' : button.id);
    } finally {
      working = false;
    }
  };
  show({ phase: 'idle', driver: 'loading' });
  void refresh();
  return {
    unmount() {
      ended = true;
      window.removeEventListener('focus', onFocus);
      clearTimeout(timer);
      page.onclick = null;
      selection.onchange = cursor.onchange = null;
      root.replaceChildren();
    },
  };
}
