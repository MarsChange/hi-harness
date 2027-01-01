import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testDirectory } from '../support/test-directory.mjs';
import { fileURLToPath } from 'node:url';
import { stdio } from '../../plugins/extensions/hi-skydive/dist/stdio.js';
const exec = promisify(execFile);
const mac = { skip: process.platform !== 'darwin', timeout: 60000 };
const native = fileURLToPath(
  new URL('../../plugins/extensions/hi-skydive/native/', import.meta.url),
);
async function deviceHelper(t, main) {
  const dir = await testDirectory('hh-skydive-device-');
  const helper = join(dir, 'device');
  if (main) await writeFile(join(dir, 'main.swift'), main);
  await exec(
    'xcrun',
    [
      'swiftc',
      ...[
        'main.swift',
        'Device.swift',
        'AgentCursor.swift',
        'CursorTarget.swift',
        'Vision.swift',
        'WindowSelection.swift',
        'Protected.swift',
      ].map((name) => join(main && name === 'main.swift' ? dir : native, name)),
      '-o',
      helper,
    ],
    { signal: t.signal },
  );
  return helper;
}
test('macOS disambiguates only embedded apps sharing the host name', mac, async (t) => {
  const helper = await deviceHelper(
    t,
    `
    import AppKit
    let app = NSApplication.shared
    let paths = ["/A.app/Contents/MacOS/B.app", "/A.app", "/A.app.backup/C.app", "/A.app"]
    func resolve(_ ids: [Int], _ name: String = "Shared") {
      print(applicationMatches(ids, name, bundle: { "org.test." + String($0) },
        url: { URL(fileURLWithPath: paths[$0]) }))
    }
    resolve([0, 1])
    resolve([0, 1], "ORG.TEST.0")
    resolve([0, 1, 2])
    resolve([1, 3])
    resolve([0])
  `,
  );
  const { stdout } = await exec(helper, [], { signal: t.signal });
  assert.deepEqual(stdout.trim().split('\n').map(JSON.parse), [[1], [0], [1, 2], [1, 3], [0]]);
});
test(
  'the Mac approval helper refuses an empty window set without opening a prompt',
  mac,
  async (t) => {
    const local = stdio(
      await deviceHelper(t),
      [],
      () => {},
      () => {},
    );
    t.after(() => local.close());
    assert.deepEqual(await local.request('start', { code: '123456', windows: [] }, 30000), {
      cancelled: true,
    });
  },
);

test(
  'macOS resolves localized app names and bundle IDs without launching a process',
  mac,
  async (t) => {
    const local = stdio(
      await deviceHelper(t),
      [],
      () => {},
      () => {},
    );
    t.after(() => local.close());
    const lookup = (app, lookupInstalled = true) =>
      local.request('resolveApp', {
        app,
        inventory: true,
        activate: false,
        lookupInstalled,
      });
    for (const [bundle, english, zh, traditional] of [
      ['com.apple.Maps', 'Maps', '地图', '地圖'],
      ['com.apple.iCal', 'Calendar', '日历', '行事曆'],
      ['com.apple.mail', 'Mail', '邮件', '郵件'],
    ]) {
      const before = await lookup(bundle, false);
      for (const name of [bundle, english, zh, traditional]) {
        const result = await lookup(name);
        assert.equal(result.bundle, bundle, name);
        assert.deepEqual(result.pids, before.pids, name);
        assert.equal(result.launched, undefined);
      }
      assert.deepEqual((await lookup(bundle, false)).pids, before.pids);
    }
    for (const query of [
      '日历不存在',
      '/System/Applications/Maps.app',
      '地圖:',
      'CFBundleDisplayName',
    ]) {
      const result = await lookup(query);
      assert.equal(result.bundle, undefined);
      assert.deepEqual(result.pids, []);
    }
  },
);

test(
  'automatic access suppresses the picker for control and inspection but cannot start a watch',
  mac,
  async (t) => {
    const helper = await deviceHelper(t);
    // Use a disposable window so the probe needs no access to the user's apps.
    const probe = `
    import AppKit
    NSApplication.shared.setActivationPolicy(.accessory)
    let target = NSWindow(contentRect: NSRect(x: 95, y: 95, width: 390, height: 120),
                          styleMask: .borderless, backing: .buffered, defer: false)
    target.ignoresMouseEvents = true
    target.animationBehavior = .none
    target.isOpaque = false
    target.backgroundColor = .clear
    target.orderFrontRegardless()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    let child = Process()
    child.executableURL = URL(fileURLWithPath: CommandLine.arguments[1])
    let input = Pipe(), output = Pipe()
    child.standardInput = input
    child.standardOutput = output
    try child.run()
    defer { child.terminate() }
    let row: [String: Any] = ["pid": getpid(), "window": target.windowNumber, "name": "Fixture"]
    let mode = CommandLine.arguments[2]
    var params: [String: Any] = ["automatic": true, "title": "Fixture", "windows": [row]]
    if mode == "agent" || mode == "task" { params["agent"] = true }
    else { params["readOnly"] = mode; params["durationSeconds"] = 60 }
    params["taskCursor"] = mode != "agent"
    func call(_ method: String, _ args: [String: Any] = [:]) throws -> [String: Any] {
      var request: [String: Any] = ["method": method, "params": args]
      if method != "cursor" { request["id"] = 1 }
      try input.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: request) + Data([10]))
      if method == "cursor" { return [:] }
      let reply = output.fileHandleForReading.availableData
      let message = try JSONSerialization.jsonObject(with: reply) as! [String: Any]
      return message["result"] as! [String: Any]
    }
    func visible() -> [[String: Any]] {
      let rows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
      return rows.filter { $0[kCGWindowOwnerPID as String] as? Int32 == child.processIdentifier }
    }
    func origin(_ row: [String: Any]) -> CGPoint {
      CGRect(dictionaryRepresentation: row[kCGWindowBounds as String] as! CFDictionary)!.origin
    }
    let result = try call("start", params)
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
    guard child.isRunning else { exit(1) }
    if mode == "task" {
      let first = visible()
      precondition(first.count == 1)
      let id = first[0][kCGWindowNumber as String] as! Int
      let mark: [String: Any] = ["kind":"click","u":0.3,"v":0.5]
      _ = try call("cursor", mark)
      let before = try call("validate")
      precondition(before["writable"] as? Bool == false)
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.12))
      precondition(origin(visible()[0]) == origin(first[0]))
      let approved = try call("beginAction")
      precondition(approved["approved"] as? Bool == true)
      _ = try call("cursor", mark)
      _ = try call("release")
      let after = try call("validate")
      precondition(after["writable"] as? Bool == false)
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 1.6))
      let current = visible()
      precondition(current.count == 1 && current[0][kCGWindowNumber as String] as? Int == id)
      precondition(origin(current[0]) != origin(first[0]))
      _ = try call("finishCursor")
      // WindowServer can still list the transparent window for one frame after orderOut.
      let deadline = Date(timeIntervalSinceNow: 1)
      while !visible().isEmpty && Date() < deadline {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
      }
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result) + Data([10]))
    print(visible().count)
  `;
    for (const mode of ['agent', 'inspect', 'watch', 'task']) {
      const { stdout } = await exec('/usr/bin/swift', ['-e', probe, helper, mode], {
        signal: t.signal,
      });
      const [reply, visible] = stdout.trim().split('\n');
      const result = JSON.parse(reply);
      if (mode === 'watch') assert.equal(result.cancelled, true);
      else {
        assert.equal(result.allowRun, mode === 'agent' || mode === 'task');
        assert.equal(result.cursor, mode === 'agent' || mode === 'task');
        assert.equal(result.taskCursor, mode === 'task');
        assert.ok(result.window > 0);
      }
      assert.equal(visible, '0');
    }
  },
);

async function exercisePage() {
  const { mount } = await import('./ui/index.js');
  const check = (condition, label) => {
    if (!condition) throw Error(label);
  };
  for (const locale of ['en', 'zh-CN']) {
    const element = document.createElement('main');
    document.body.append(element);
    const zh = locale === 'zh-CN';
    let phase = 'idle',
      driver = 'permissions',
      accessibility = false,
      guidance,
      requests = 0,
      toast = 0,
      drive = false,
      shareImages = false,
      showCursor = true,
      autoSelect = false;
    let watches = [];
    const client = {
      async request(method, path, body) {
        check(method === 'POST' && body.zh === zh, 'locale and method');
        check(
          [
            '/authorize',
            '/state',
            '/check',
            '/stop',
            '/selection',
            '/cursor',
            '/watch',
            '/drive',
            '/images',
          ].includes(path),
          'on-demand routes',
        );
        if (path === '/watch') {
          check(body.watchId === 'fixture', 'watch id');
          watches[0].phase = { pause: 'paused', resume: 'watching', stop: 'stopped' }[body.action];
        }
        if (path === '/drive') drive = body.drive;
        if (path === '/images') shareImages = body.shareImages;
        if (path === '/cursor') showCursor = body.showCursor;
        if (path === '/selection') autoSelect = body.autoSelect;
        if (path === '/authorize') {
          requests++;
          guidance = 'settings';
        }
        if (path === '/check' && guidance) {
          if (accessibility) driver = 'available';
          accessibility = true;
          guidance = undefined;
        }
        if (path === '/stop') phase = 'idle';
        return {
          driver,
          phase,
          watches,
          drive,
          shareImages,
          autoSelect,
          showCursor,
          allowRun: phase === 'ready',
          guidance,
          accessibility,
          requiresAllApps: true,
          screen: driver === 'available',
        };
      },
    };
    const preparing = document.createElement('main');
    document.body.append(preparing);
    const preparingView = mount(preparing, {
      locale,
      client: { request: async () => ({ phase: 'idle', driver: 'building', configuring: true }) },
      showFeedback() {
        toast++;
      },
    });
    const mounted = mount(element, {
      client,
      locale,
      showFeedback(_, message, tone, persistent) {
        if (
          persistent &&
          tone === 'danger' &&
          message.includes('Hi-Skydive') &&
          message.includes(
            accessibility
              ? zh
                ? '屏幕录制'
                : 'Screen Recording'
              : zh
                ? '辅助功能'
                : 'Accessibility',
          )
        )
          toast++;
      },
    });
    const root = element.shadowRoot;
    const find = (selector) => root.querySelector(selector);
    // A hidden WebView throttles timers. Wait for the async UI work in the next task.
    const settle = () =>
      new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          port1.close();
          port2.close();
          resolve();
        };
        port2.postMessage(null);
      });
    await settle();
    const setup = preparing.shadowRoot;
    check(
      setup.querySelector('.notice').textContent.includes(zh ? '正在准备' : 'Preparing') &&
        setup.querySelector('.hint').textContent.includes('Rust') &&
        setup.querySelector('#authorize').hidden &&
        setup.querySelector('#retry').hidden,
      'first build',
    );
    preparingView.unmount();
    preparing.remove();
    check(toast === 1 && !find('#retry').hidden, 'driver hint');
    check(
      !find('#install') &&
        find('.setup h3').textContent === (zh ? '内置 CUA 驱动' : 'Built-in CUA driver'),
      'built-in driver',
    );

    check(
      !find('#authorize').hidden &&
        find('#authorize').textContent === (zh ? '设置辅助功能' : 'Set up Accessibility'),
      'first permission',
    );
    check(
      find('.hint').textContent.includes(
        zh ? '控制整台 Mac 和所有 App' : 'entire Mac and all apps',
      ),
      'scope',
    );
    check(find('.hint').textContent.includes('Hi-Skydive.app'), 'manual add');
    check(
      find('code').textContent === 'skydive_computer' &&
        root.textContent.includes(zh ? '自动选窗并操作' : 'Automatically select and control') &&
        root.textContent.includes(zh ? '复用本轮' : 'reuses this task') &&
        root.textContent.includes(zh ? '允许本次任务操作' : 'Allow for this task') &&
        root.textContent.includes(zh ? '逐次确认' : 'Ask each time') &&
        root.textContent.includes(
          zh
            ? '剪贴板操作和自定义按键仍需单独确认'
            : 'Clipboard actions and custom keys still require approval',
        ) &&
        root.textContent.includes(
          zh ? '桌面操作可能超出所选窗口' : 'Desktop input can affect other windows',
        ) &&
        !find('img') &&
        !find('#testEnabled') &&
        !root.textContent.includes('35'),
      'on-demand computer use',
    );
    find('#authorize').click();
    await settle();
    check(
      toast === 1 && find('.notice').textContent.includes(zh ? '等待' : 'Waiting'),
      'no repeated warning',
    );
    window.dispatchEvent(new Event('focus'));
    await settle();
    check(
      requests === 1 &&
        toast === 2 &&
        find('#authorize').textContent === (zh ? '设置屏幕录制' : 'Set up Screen Recording'),
      'screen permission',
    );
    check(
      find('.hint').textContent.includes(
        zh ? '屏幕与系统音频录制' : 'Screen & System Audio Recording',
      ),
      'screen pane',
    );
    find('#authorize').click();
    await settle();
    window.dispatchEvent(new Event('focus'));
    await settle();
    check(
      requests === 2 &&
        find('#authorize').hidden &&
        find('[role=status]').textContent === (zh ? '已就绪' : 'Ready'),
      'permission recovery',
    );
    check(
      find('#cursor').checked &&
        find('#cursorHint').textContent.includes(zh ? '不会拦截' : 'without intercepting'),
      'cursor explanation',
    );
    find('#cursor').click();
    await settle();
    check(
      !showCursor && !find('#cursor').checked && !autoSelect,
      'hide cursor without changing selection',
    );
    phase = 'confirming';
    find('#retry').click();
    await settle();
    check(!find('#stop').hidden && find('#cursor').disabled, 'stop while confirming');
    find('#stop').click();
    await settle();
    check(find('#stop').hidden && phase === 'idle', 'stopped');
    phase = 'ready';
    window.dispatchEvent(new Event('focus'));
    await settle();
    check(
      !find('#stop').hidden &&
        find('#stop').textContent === (zh ? '停止本次操作' : 'Stop computer use') &&
        find('[role=status]').textContent === (zh ? '本次任务可操作' : 'Task access'),
      'task access',
    );
    find('#stop').click();
    await settle();
    check(find('#stop').hidden && phase === 'idle', 'revoked task access');
    check(!find('#drive').checked && !find('#images').checked, 'private by default');
    check(
      find('#imagesHint').textContent.includes(zh ? '保留图片' : 'retain images'),
      'retention warning',
    );
    find('#drive').click();
    await settle();
    check(drive && !shareImages, 'drive only');
    find('#images').click();
    await settle();
    check(shareImages && drive, 'opt into image sharing');
    find('#images').click();
    await settle();
    check(!shareImages && drive, 'revoke image sharing');
    check(!find('#selection').checked, 'manual selection initially');
    find('#selection').click();
    await settle();
    check(autoSelect && find('#selection').checked, 'automatic window selection');
    find('#selection').click();
    await settle();
    check(!autoSelect, 'return to manual selection');
    check(find('#watches').textContent.includes(zh ? '暂无观察' : 'No watches'), 'empty');
    watches = [
      {
        watchId: 'fixture',
        window: '<img src=x>',
        rule: { text: 'Build failed' },
        phase: 'watching',
        expiresAt: Date.now() + 1800000,
      },
    ];
    window.dispatchEvent(new Event('focus'));
    await settle();
    check(!find('img') && find('#watches').textContent.includes('Build failed'), 'literal labels');
    for (const [action, expected] of [
      ['pause', 'paused'],
      ['resume', 'watching'],
      ['stop', 'stopped'],
    ]) {
      find('[data-action="' + action + '"]').click();
      await settle();
      check(watches[0].phase === expected, action);
    }
    check(
      find('#watches').textContent.includes(zh ? '已停止' : 'Stopped') && find('#stop').hidden,
      'watch stopped',
    );
    mounted.unmount();
    check(!root.childElementCount, 'cleanup');
    element.remove();
  }
}

test('Hi-Skydive in WebKit shows permissions and computer use in both locales', mac, async (t) => {
  const dir = await testDirectory('hh-skydive-webkit-');
  const bin = join(dir, 'check');
  await cp('plugins/extensions/hi-skydive/ui', join(dir, 'ui'), { recursive: true });
  await writeFile(
    join(dir, 'index.html'),
    '<html><body><script type="module" src="hh://app/check.js"></script></body></html>',
  );
  await writeFile(
    join(dir, 'check.js'),
    `
 const report=text=>window.webkit.messageHandlers.result.postMessage(text);
 (${exercisePage.toString()})().then(()=>report('Plugin ready'),error=>report(String(error)));
 `,
  );
  await exec(
    'xcrun',
    [
      'swiftc',
      'apps/desktop/native/DesktopLocation.swift',
      'tests/desktop/native-plugin-ui.swift',
      '-o',
      bin,
    ],
    { signal: t.signal },
  );
  const { stdout } = await exec(bin, [dir, 'http://127.0.0.1', 'fixture-token'], {
    signal: t.signal,
  });
  assert.match(stdout, /Plugin ready/);
});

test(
  'the Mac agent pointer persists between actions, follows its window and releases on finish',
  mac,
  async (t) => {
    const bin = await deviceHelper(
      t,
      `
    import AppKit
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let target = NSWindow(contentRect:NSRect(x:140,y:130,width:380,height:180), styleMask:.borderless,backing:.buffered,defer:false)
    target.ignoresMouseEvents=true
    target.animationBehavior = .none
    target.orderFrontRegardless()
    func wait(_ seconds:Double) { RunLoop.main.run(until:Date(timeIntervalSinceNow:seconds)) }
    func until(_ expected: () -> Bool, line: UInt = #line) {
      let deadline = Date(timeIntervalSinceNow: 2)
      while !expected() && Date() < deadline { wait(0.05) }
      precondition(expected(), "Timed out at line " + String(line))
    }
    wait(0.12)
    let cursor = AgentCursor()
    let mark:[String:Any]=["kind":"drag","u":0.25,"v":0.5,"toU":0.75,"toV":0.5,"durationMs":360]
    cursor.show(mark,pid:0,window:target.windowNumber)
    precondition(app.windows.allSatisfy{!$0.isVisible || $0 === target})
    let focused = app.keyWindow
    cursor.bind(pid:getpid(),window:target.windowNumber,activity:.loading)
    guard let panel=app.windows.first(where:{$0 !== target && $0.isVisible}) else {exit(2)}
    let corner = panel.frame.origin
    let id = panel.windowNumber
    cursor.setActivity(.idle)
    cursor.show(mark,pid:getpid(),window:target.windowNumber)
    cursor.setActivity(.loading)
    let x=panel.frame.minX
    wait(0.52)
    precondition(panel.isVisible && panel.ignoresMouseEvents && !panel.canBecomeKey && !panel.canBecomeMain)
    precondition(app.keyWindow === focused)
    if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { precondition(abs(panel.frame.minX-x-190)<2) }
    let end = panel.frame.origin
    wait(1.34)
    precondition(panel.isVisible && panel.alphaValue == 1 && panel.windowNumber == id && panel.frame.origin == end)
    cursor.setActivity(.paused)
    precondition(panel.isVisible && panel.frame.origin == end)
    cursor.setActivity(.idle)
    cursor.show(["kind":"typing"],pid:getpid(),window:target.windowNumber)
    precondition(panel.isVisible && panel.frame.origin == corner)
    cursor.resume(pid:getpid(),window:target.windowNumber,reset:false)
    until { panel.frame.origin == end }
    target.setFrameOrigin(NSPoint(x:170,y:160))
    until { panel.frame.minX == end.x + 30 && panel.frame.minY == end.y + 30 }
    target.setContentSize(NSSize(width:420,height:180))
    until { panel.frame.minX == corner.x + 70 }
    target.setContentSize(NSSize(width:158,height:128))
    until { !panel.isVisible }
    target.setContentSize(NSSize(width:420,height:180))
    until { panel.isVisible && panel.frame.minX == corner.x + 70 }
    target.orderOut(nil)
    until { !panel.isVisible }
    target.orderFrontRegardless()
    until { panel.isVisible }
    // Compare against the same panel away from the edges, independent of its artwork and padding.
    let area = NSScreen.screens[0].visibleFrame
    let badgeOffset = NSPoint(x: panel.frame.minX - target.frame.maxX, y: panel.frame.minY - target.frame.maxY)
    func click(_ u: Double, _ v: Double) {
      cursor.show(["kind":"click","u":u,"v":v],pid:getpid(),window:target.windowNumber)
      cursor.setActivity(.paused)
    }
    click(0.5, 0.5)
    let tip = NSPoint(x: target.frame.midX - panel.frame.minX, y: target.frame.midY - panel.frame.minY)
    for u in [0.05, 0.95] {
      for v in [0.05, 0.95] {
        target.setFrameOrigin(NSPoint(x: u < 0.5 ? area.minX : area.maxX - target.frame.width,
                                      y: v < 0.5 ? area.maxY - target.frame.height : area.minY))
        cursor.resume(pid:getpid(),window:target.windowNumber,reset:true)
        until {
          abs(panel.frame.minX - target.frame.maxX - badgeOffset.x) < 1 &&
          abs(panel.frame.minY - target.frame.maxY - badgeOffset.y) < 1
        }
        click(u, v)
        precondition(abs(panel.frame.minX + tip.x - (target.frame.minX + u * target.frame.width)) < 1)
        precondition(abs(panel.frame.minY + tip.y - (target.frame.maxY - v * target.frame.height)) < 1)
      }
    }
    var finished = false
    cursor.finish { finished = true }
    until { finished && !panel.isVisible }
    target.setFrameOrigin(NSPoint(x:140,y:130))
    wait(0.5)
    precondition(!panel.isVisible)
    precondition(app.keyWindow === focused)
  `,
    );
    await exec(bin, [], { signal: t.signal });
  },
);

test(
  'Mac Vision reads a generated bilingual canvas, isolates the upper crop and rejects invalid input',
  mac,
  async (t) => {
    const dir = await testDirectory('hh-skydive-vision-');
    const main = join(dir, 'main.swift');
    const bin = join(dir, 'vision');
    await writeFile(
      main,
      `
    import AppKit
    let image = NSBitmapImageRep(bitmapDataPlanes:nil, pixelsWide:1200, pixelsHigh:600,
      bitsPerSample:8, samplesPerPixel:4, hasAlpha:true, isPlanar:false,
      colorSpaceName:.deviceRGB, bytesPerRow:0, bitsPerPixel:0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:image)
    NSColor.white.setFill()
    NSRect(x:0,y:0,width:1200,height:600).fill()
    let style:[NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize:44),.foregroundColor:NSColor.black]
    "Build failed".draw(at:NSPoint(x:80,y:420), withAttributes:style)
    "构建状态".draw(at:NSPoint(x:80,y:90), withAttributes:style)
    NSGraphicsContext.restoreGraphicsState()
    let data = image.representation(using:.png,properties:[:])!
    var input:[String:Any] = ["image":"data:image/png;base64,"+data.base64EncodedString()]
    let full = WindowVision.analyze(input,grid:false)
    input["region"] = ["x":0.0,"y":0.0,"width":1.0,"height":0.5]
    input["includeCrop"] = true
    let top = WindowVision.analyze(input,grid:false)
    let bytes = Data(base64Encoded: String((top["crop"] as! String).dropFirst("data:image/jpeg;base64,".count)))!
    let crop = NSBitmapImageRep(data:bytes)!
    precondition(crop.pixelsWide==1200 && crop.pixelsHigh==300)
    let grid = WindowVision.analyze(input,grid:true)
    input["region"] = ["x":0.8,"y":0.0,"width":1.0,"height":0.5]
    let invalid = WindowVision.analyze(input,grid:true)
    let path = WindowVision.analyze(["image":"file:///invalid"],grid:false)
    func preview(_ x: Int, _ y: Int) -> String {
      let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil, pixelsWide:300,pixelsHigh:180,
        bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,
        colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
      memset(bitmap.bitmapData!, 255, bitmap.bytesPerRow * bitmap.pixelsHigh)
      memset(bitmap.bitmapData! + bitmap.bytesPerRow * y + x * 4, 0, 3)
      return "data:image/png;base64," + bitmap.representation(using:.png,properties:[:])!.base64EncodedString()
    }
    let baseline = preview(220, 72)
    func compare(_ changed: String, top: Int = 0, bottom: Int = 180) -> Bool {
      WindowVision.sameRegion(["before":baseline,"after":changed,"left":0,"right":90,"top":top,"bottom":bottom])
    }
    precondition(compare(preview(210, 72)))
    precondition(!compare(preview(45, 72)))
    precondition(!compare(preview(210, 10)))
    precondition(!compare("invalid"))
    precondition(compare(preview(45, 130), top: 55, bottom: 92))
    precondition(!compare(preview(45, 72), top: 55, bottom: 92))
    precondition(!compare(preview(210, 10), top: 55, bottom: 92))
    precondition(!compare(baseline, top: 92, bottom: 92))
    precondition(!compare(baseline, top: -1, bottom: 181))
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:[full,top,grid,invalid,path]))
  `,
    );
    await exec('xcrun', ['swiftc', main, join(native, 'Vision.swift'), '-o', bin], {
      signal: t.signal,
    });
    const { stdout } = await exec(bin, [], { signal: t.signal });
    const [full, top, grid, invalid, path] = JSON.parse(stdout);
    assert.ok(full.lines.some((l) => l.text === 'Build failed' && l.y < 0.5));
    assert.ok(full.lines.some((l) => l.text === '构建状态' && l.y > 0.5));
    assert.equal(top.cropHeight, 300);
    assert.equal(full.crop, undefined);
    assert.equal(grid.crop, undefined);
    assert.ok(top.crop.startsWith('data:image/jpeg;base64,/9j/'));
    assert.deepEqual(
      top.lines.map((l) => l.text),
      ['Build failed'],
    );
    assert.equal(Buffer.from(grid.grid, 'base64').length, 64 * 36);
    assert.deepEqual(invalid, { error: 'image' });
    assert.deepEqual(path, { error: 'image' });
  },
);
