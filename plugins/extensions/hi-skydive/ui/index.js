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
    '在主聊或 Goal 中描述要操作的应用或窗口。你可以要求助手打开或恢复已安装的应用。操作期间可回到此页，点击「停止本次操作」。',
    'Describe an app or window in Chat or a Goal. You can ask the agent to open or restore an installed app. Return here and select “Stop computer use” to stop the task.',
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
  vision: ['只读识别与观察', 'Read and watch'],
  inspect: [
    '在主聊或 Goal 中说「读取窗口上半部分的文字」。单次识别复用本轮已选窗口。开启自动选窗后，单独读取唯一匹配的窗口也无需弹窗。默认仅发送识别文字，截图共享需另行开启。',
    'Ask in Chat or a Goal to read text in the top half of a window. A one-time read reuses this task’s selected window. With automatic selection, a single match also skips the picker for a separate read. Only recognized text is shared by default. Images require a separate opt-in.',
  ],
  example: [
    '帮我观察构建窗口 20 分钟，新出现 “Build failed” 时提醒我一次。',
    'Watch the build window for 20 minutes. Notify me once when “Build failed” appears.',
  ],
  policy: [
    '开始和恢复持续观察都需单独确认。离开此页后仍在观察。暂停会释放窗口，截止时间不变。提醒须经过审核。',
    'Starting or resuming a watch always requires approval. Watching continues after leaving this page. Pause releases access and keeps the deadline. Alerts go through review.',
  ],
  empty: ['暂无观察任务', 'No watches yet'],
  watching: ['观察中', 'Watching'],
  stopped: ['已停止', 'Stopped'],
  gap: ['观察中断，请重新发起', 'Interrupted. Start a new watch.'],
  paused: ['已暂停', 'Paused'],
  expired: ['已到期', 'Expired'],
  matched: ['已命中', 'Matched'],
  change: ['画面明显变化', 'Visual change'],
  pause: ['暂停', 'Pause'],
  resume: ['恢复', 'Resume'],
  end: ['停止', 'Stop'],
  stopAll: ['停止操作和观察', 'Stop control and watching'],
  deadline: ['截止', 'Until'],
  written: ['已写入主聊', 'Written to Chat'],
  submitted: ['已提交审核', 'Submitted for review'],
  failed: ['提醒请求失败', 'Alert request failed'],
  suppressed: ['提醒未发送', 'Alert withheld'],
  pending: ['正在提交', 'Submitting'],
  deferred: ['提醒已延后', 'Alert deferred'],
  unknown: ['提醒结果未知', 'Alert outcome unknown'],
  recordFailed: ['Goal 记录失败', 'Could not update Goal'],
  saveFailed: ['观察记录保存失败', 'Could not save watch history'],
  watchFailed: [
    '未能完成操作，请检查授权和窗口。',
    'Could not update watch. Check access and the window.',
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
    '光标在两次后台操作之间保持显示，不会拦截你的点击或按键。转圈表示正在观察或思考，暂停图标表示等待确认。前台和桌面操作仍可能移动系统指针或切换焦点。',
    'The pointer stays visible between background actions without intercepting clicks or keystrokes. A spinner means the agent is observing or planning. A pause icon means it needs approval. Foreground and desktop actions can still move the system pointer or change focus.',
  ],
  drive: ['前台桌面操作', 'Foreground control'],
  driveHint: [
    '允许你直接发起的任务查看显示器上的文字和窗口标题，打开、恢复和切换应用。可能改变前台焦点。桌面点击仍需确认。',
    'For tasks you start, allow display text and window titles to reach the agent. Opening, restoring or switching apps can change focus. Desktop gestures still require approval.',
  ],
  images: ['允许模型查看截图', 'Share screenshots with the model'],
  imagesHint: [
    '视觉操作可将所选窗口或局部截图发送给当前模型。开启前台桌面操作后，助手也可请求整个显示器的截图。模型提供方和执行器可能保留图片，请避开敏感内容。',
    'Visual tasks can send window images or crops to the current model. Foreground control also allows full display images on request. The provider and executor may retain images. Avoid sensitive content.',
  ],
  selection: ['自动选窗并操作', 'Automatically select and control a window'],
  selectionHint: [
    '开启后，你直接发起的任务可按应用名和窗口标题匹配目标，无需逐次确认即可读取、点击、拖动、滚动、编辑和按键，包括批量操作。剪贴板操作和自定义按键仍需单独确认。菜单、带修饰键的手势、前台和桌面操作也会要求确认。桌面操作可能超出所选窗口。候选应用名、匹配的标题、控件文本和识别文字可能发送给模型，请避开敏感内容。',
    'For tasks you start, the agent can match an app or title, then read, click, drag, scroll, edit and use keys in batches without prompts. Clipboard actions and custom keys still require approval. Menus, modified gestures, foreground and desktop input also require approval. Desktop input can affect other windows. Candidate app names, matching titles, control text and recognized text may go to the model. Avoid sensitive content.',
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
    <div class="guide"><label><input id="drive" type="checkbox" aria-describedby="driveHint"> ${t('drive')}</label><p id="driveHint">${t('driveHint')}</p></div>
    <div class="guide"><label><input id="images" type="checkbox" aria-describedby="imagesHint"> ${t('images')}</label><p id="imagesHint">${t('imagesHint')}</p></div>
    <div class="guide"><h3>${t('startHere')}</h3><p>${t('how')}</p><blockquote>${t('prompt')}</blockquote><p>${t('tool')} · <code>skydive_computer</code></p></div>
    <div class="guide"><h3>${t('vision')}</h3><p>${t('inspect')} <code>skydive_inspect</code></p>
    <div id="watch" hidden><blockquote>${t('example')}</blockquote><p>${t('policy')} <code>skydive_watch</code></p>
    <p id="watchError" role="alert"></p><div id="watches"></div></div></div>`;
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
  const drive = find('#drive'),
    images = find('#images');
  let watchSignature;
  function watches(state) {
    const rows = state.watches;
    find('#watch').hidden = !rows;
    if (!rows) return;
    set('#watchError', state.storageError ? t('saveFailed') : '');
    const signature = JSON.stringify(rows.map(({ lastSeen, ...row }) => row));
    if (signature === watchSignature) return;
    watchSignature = signature;
    const list = find('#watches');
    const focus = root.activeElement?.dataset;
    list.replaceChildren();
    if (!rows.length) list.textContent = t('empty');
    for (const row of rows) {
      const item = document.createElement('div');
      item.className = 'watchRow';
      const info = document.createElement('div');
      const description = document.createElement('strong');
      description.textContent = [
        row.goal ? 'Goal' : 'Chat',
        row.window,
        row.rule.text || t('change'),
      ].join(' · ');
      const status = document.createElement('p');
      const active = ['watching', 'paused'].includes(row.phase);
      const details = [t(row.phase)];
      if (active)
        details.push(t('deadline') + ' ' + new Date(row.expiresAt).toLocaleString(context.locale));
      if (row.matchedAt) details.push(new Date(row.matchedAt).toLocaleString(context.locale));
      if (row.notification) {
        const outcome = {
          written: 'written',
          reviewing: 'submitted',
          accepted: 'submitted',
          pending: 'pending',
          deferred: 'deferred',
          suppressed: 'suppressed',
          cancelled: 'suppressed',
          expired: 'suppressed',
          failed: 'failed',
        };
        details.push(t(outcome[row.notification] ?? 'unknown'));
      }
      if (row.record === 'failed') details.push(t('recordFailed'));
      status.textContent = details.join(' · ');
      info.append(description, status);
      item.append(info);
      list.append(item);
      if (!active) continue;
      const buttons = document.createElement('div');
      buttons.className = 'controls';
      item.append(buttons);
      for (const action of [row.phase === 'watching' ? 'pause' : 'resume', 'stop']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = action;
        button.dataset.watchId = row.watchId;
        button.textContent = t(action === 'stop' ? 'end' : action);
        buttons.append(button);
        if (focus?.watchId === row.watchId && (focus.action === 'stop') === (action === 'stop'))
          button.focus();
      }
    }
  }
  const request = (path, options) =>
    context.client.request(
      'POST',
      '/' + path,
      path === 'drive'
        ? { zh, drive: drive.checked }
        : path === 'images'
          ? { zh, shareImages: images.checked }
          : path === 'selection'
            ? { zh, autoSelect: selection.checked }
            : path === 'cursor'
              ? { zh, showCursor: cursor.checked }
              : { zh, ...options },
    );
  function show(state) {
    const { driver, phase } = state;
    const busy = state.configuring || driver === 'loading';
    watches(state);
    const watching = state.observing || state.watches?.some((w) => w.phase === 'watching');
    set('#stop', t(watching ? 'stopAll' : 'stop'));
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
    set(
      '[role=status]',
      t(
        active
          ? phaseLabel
          : state.observing
            ? 'choosing'
            : watching
              ? 'watching'
              : ready
                ? 'available'
                : 'idle',
      ),
    );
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
    find('#stop').hidden = !active && !watching;
    if (typeof state.drive === 'boolean') drive.checked = state.drive;
    if (typeof state.shareImages === 'boolean') images.checked = state.shareImages;
    for (const el of [drive, images]) el.disabled = busy || ((!ready || active) && !el.checked);
    if (typeof state.showCursor === 'boolean') cursor.checked = state.showCursor;
    cursor.disabled = busy || active;
    if (typeof state.autoSelect === 'boolean') selection.checked = state.autoSelect;
    selection.disabled = busy || (!ready && !selection.checked) || active;
    for (const id of ['#authorize', '#retry']) find(id).disabled = busy;
    find('#stop').disabled = false;
  }
  async function refresh(path = 'state', options) {
    clearTimeout(timer);
    const version = ++revision;
    try {
      const state = await request(path, options);
      if (ended || revision !== version) return;
      show(state);
      if (
        state.configuring ||
        state.busy ||
        state.phase !== 'idle' ||
        state.observing ||
        state.watches?.some(
          (w) => w.phase === 'watching' || w.phase === 'paused' || w.notification === 'pending',
        )
      )
        timer = setTimeout(() => void refresh(), 1000);
    } catch {
      if (!ended && revision === version) {
        if (path === 'watch') {
          context.showFeedback?.(page, t('watchFailed'), 'danger', true);
          timer = setTimeout(() => void refresh(), 1000);
          return;
        }
        if (path === 'drive') drive.checked = !drive.checked;
        if (path === 'images') images.checked = !images.checked;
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
  images.onchange =
    drive.onchange =
    selection.onchange =
    cursor.onchange =
      async (event) => {
        if (working || ended) return;
        working = true;
        images.disabled = drive.disabled = selection.disabled = cursor.disabled = true;
        try {
          await refresh(event.currentTarget.id);
        } finally {
          working = false;
        }
      };
  page.onclick = async (event) => {
    const button = event.target.closest('button');
    if (!button || ended) return;
    // Stop may overtake a local picker still waiting for approval.
    if (working && button.id !== 'stop' && button.dataset.action !== 'stop') return;
    working = true;
    button.disabled = true;
    try {
      if (button.dataset.watchId)
        await refresh('watch', { watchId: button.dataset.watchId, action: button.dataset.action });
      else await refresh(button.id === 'retry' ? 'check' : button.id);
    } finally {
      working = false;
      if (button.dataset.watchId) button.disabled = false;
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
      images.onchange = drive.onchange = selection.onchange = cursor.onchange = null;
      root.replaceChildren();
    },
  };
}
