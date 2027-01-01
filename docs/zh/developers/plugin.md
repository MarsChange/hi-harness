# 编写第一个插件

从内置的 Debug tools 扩展入手。它的状态接口可以验证从注册到运行的完整路径，验证时无需调用模型或连接外部账户。

## 三项核心契约

| 契约   | 插件提供什么                                                              | 宿主控制什么                                                   |
| ------ | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 清单   | 稳定的 `id`、`kind`、`version`、`contractVersion`、实现等级和请求的能力。 | 发行版包含哪些插件定义。                                       |
| 注册   | 插件定义及工厂 `create(context)`。                                        | 实际授权、初始启用状态和可写集合。声明能力后仍需宿主授予权限。 |
| 运行时 | 已注册的处理函数或工具。有后台工作的插件还需提供带 `stop()` 的生命周期。  | 有作用域的上下文、取消信号和实例的存活时间。                   |

## 安装可信 npm 插件，无需重启

按[从源码运行](source-dev.md)设置 `HH_URL` 和 `HH_API_TOKEN`，可用 `HH_AGENT_ID` 选择助手。调用人需要同时具备插件管理权限和 Runtime 安装权限，预设账号通过 `manageHarnesses: true` 授予后者。桌面应用管理本机 Runtime 时，可以使用设备凭据授权，插件仍归当前登录账号的助手。

在 Runtime 产物目录执行 `./hh install @example/clock@1.2.3`，Windows 使用 `hh.cmd install @example/clock@1.2.3`。已编译的源码仓可以运行 `pnpm hh install @example/clock@1.2.3`。也可以在主聊直接输入 `hh install @example/clock@1.2.3` 或 `帮我安装插件 @example/clock`。示例包名是占位符，请换成已发布的实际包名。主聊直接处理整条安装命令，无需模型执行 Shell。

安装插件、检查更新或执行更新时，主聊会在命令下方显示加载动画。命令和结果会保留在聊天记录中，后续对话不会自动把它们发给模型。在**设置 → 插件**中操作时，安装或更新按钮会显示加载状态。

**只安装可信的包。** Runtime 从公共 npm 仓库安装，禁用安装脚本。插件及其依赖以 Runtime 的系统权限执行 Node 代码，SDK 授权不提供沙箱隔离。安装入口拒绝文件路径、URL、别名和版本范围。

TypeScript 插件可以用 npm 安装 `@hi-harness/plugin-sdk`，从中导入 `defineExtension`，用 `defineExtension({ ... })` 包住下方示例的默认导出，即可检查清单并获得 `ctx` 的类型提示。渠道插件使用 `defineChannel`。插件 UI 可通过 `import type` 从 `@hi-harness/plugin-sdk/browser` 引入 `PluginUiModule`。纯 JavaScript 插件仍可直接导出同一个对象。

npm 包中包含以下 `package.json` 和编译好的 `index.js`。入口使用包内相对路径，具名导出可通过 `hhPlugin.export` 指定。

**`manifest.version` 必须与 `package.json` 的 `version` 完全一致。** 即使插件在运行时计算版本，npm 加载器也会在激活前检查导出值。版本不符会阻止安装或替换。修改版本后请重新编译入口文件。开发目录如果声明了包版本，导出的清单版本也必须与之相同。

```json
{
  "name": "@example/clock",
  "version": "1.2.3",
  "type": "module",
  "hhPlugin": { "kind": "extension", "entry": "index.js", "runtimeApi": "^1.0.0" }
}
```

```js
export default {
  manifest: {
    id: 'example-clock',
    kind: 'extension',
    version: '1.2.3',
    contractVersion: 1,
    implementation: 'implemented',
    capabilities: ['tools:register'],
  },
  async create(ctx) {
    ctx.tools.register(
      {
        name: 'utc_now',
        description: 'Read the current UTC time',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      async () => ({ utc: new Date().toISOString() }),
    );
  },
};
```

安装后可让助手读取时钟。已有会话通过 `plugins_discover` 发现工具，再通过 `plugins_execute` 传入 `pluginId: "example-clock"`、`name: "utc_now"` 和 `arguments: {}` 调用。扩展的基础授权包括 `tools:register`、`http:register`、`prompt:transform` 及插件私有数据的 `storage:read` 和 `storage:write`。也可安装渠道插件。其余插件类型仍由发行包装配。

首次省略版本时取最新版本。安装成功后，重启会沿用已安装版本。首次激活失败时，Runtime 会清理本次安装目录。再次安装同一个包会复用已安装版本，并为当前助手启用它。要切换版本，可执行 `hh install @example/clock@1.2.3`，指定目标版本。Runtime 保留配置，等目标版本激活成功后再替换旧版。若对已停用插件切换版本时激活失败，原版本和停用状态都会保留，重启后仍然有效。插件 ID 冲突或插件私有数据结构版本降级时会拒绝切换。

打开**设置 → 插件**，点击标题栏的**安装插件**（加号）安装 npm 包，或点击**试装本地插件**（文件夹）测试本地构建。滚动列表时，这两个入口始终可见。要更新已安装的插件，请点击对应行的**更新**。

如果包需要新增权限，弹窗会列出准确的包名、版本和权限。选择**授权并安装**或**授权并更新**只授权本次显示的版本。取消会保持原状。更新已停用的插件会保留停用状态。

在桌面端修改配置、启用或停用 npm 插件和本地试装时，操作只对选中的实例生效。若其他客户端换装了插件、撤销了权限或重启了 Runtime，请重新打开当前插件再操作。旧实例的草稿无法覆盖新实例的配置。

### 声明 Runtime 兼容范围

`hhPlugin.runtimeApi` 接受 npm SemVer 范围，当前 Runtime 插件 API 版本为 `1.2.0`。根据插件调用的宿主 API 填写。桌面版本、npm SDK 版本和插件自身版本分别维护。旧包省略此字段可沿用已有行为。

使用设备执行器的插件声明 Runtime API `^1.2.0`，并在包权限和清单能力中加入 `devices:invoke`。在插件激活期间，`context.devices?.list()` 仅返回当前账号和助手下、适配器名与插件 ID 一致的在线设备。将返回的临时 ID 传给 `context.devices.invoke(id, action, signal)`。重连后重新获取 ID。操作超时后先观察结果，避免重复执行。

调用 `list({ includePaired: true })` 还可查看当前账号已配对、尚无匹配执行器连接的 Android 和 iOS 设备。这些条目的 `connected` 为 `false`，ID 仅用于展示。`online` 字段存在时表示手机是否连上 Runtime。向已连接的执行器发送只读的 `status` 请求不会占用设备。

使用 `hi-cua` 1.4.0 和升级后的 Android 或 iOS 模拟器适配器时，发送 `{ type: 'observe' }` 查看当前屏幕，或发送 `{ type: 'windows' }` 只取窗口信息。观察结果或窗口条目会返回实际的 `appId`、`windowId`、`width` 和 `height`。输入操作带上这两个 ID。跨应用跳转后，先重新观察，再向新应用输入。定向观察仍需传入两个 ID，Mac 始终要求指定窗口。

`open` 超时后先查看 `foregroundAppId` 和 `windows`。移动端可以直接发送 `{ type: 'key', key: 'home' }`，无需指定窗口。Android 还支持 `back` 和 `recents`。打开 `com.hiharness.mobile` 可以切回小嗨，禁止观察或操作小嗨内部界面。iOS 模拟器配置的应用白名单也适用于主屏幕。

`hi-cua` 执行器支持在 `x`、`y` 处双击（`double_click`）和长按（`long_press`），也支持在已观察窗口内的两点间滑动（`swipe`）和拖拽（`drag`）。例如，`{ type: 'swipe', appId, windowId, fromX: 100, fromY: 300, toX: 100, toY: 80 }` 表示向上滑动，坐标以窗口左上角为原点，使用逻辑尺寸。在 Mac 上，这会让后台窗口向下滚动。插件按顺序逐个发送连续动作，每次确认结果后再发下一步。

从 registry 安装或更新时，Runtime 在下载压缩包前检查版本元数据，并在导入 JavaScript 前复核包内声明。候选版本不兼容时，保留已装版本、配置和启停状态；首次安装则不会注册插件。`hh update --check` 返回 `incompatible_runtime`，附带要求的范围和当前宿主 API 版本。格式无效的范围也会被拒绝。

### 排查安装和更新失败

如果 Runtime 自带的 Node 所在目录没有可用的 npm，Runtime 会按需下载固定版本的 npm 安装工具。通过 SHA-512 校验的安装工具压缩包缓存在当前 Runtime 进程的内存中，并发请求和确认权限后的请求可以复用，每次单独解压。进程退出后缓存失效。此缓存不包含插件包和版本元数据，安装仍需访问 npm 仓库。临时网络故障只做有限次重试，下载失败或校验不符的压缩包不会进入缓存。

在**设置 → 插件**中，根据提示定位失败步骤。

- 查版本或下载失败时，核对包名和版本，检查 Runtime 所在机器能否访问 npm。版本不兼容时，对照提示中的 API 要求和当前版本，选择兼容的插件版本。
- 包无效时，用 `hh plugin validate` 检查入口和清单。发生冲突时，核对插件 ID 和私有数据结构版本。激活或恢复失败时，先检查插件状态和 Runtime 日志，再决定是否重试。
- 如果安装或更新已经确认成功，随后刷新列表失败，成功结果仍然有效。列表未刷新前会暂停变更操作。恢复连接后选择**刷新列表**，只重新读取状态，不会重复提交。如果原请求未收到回执，请先核对已安装的版本和状态。

### 创建带设置页的插件

在工作目录执行以下命令。生成器会新建项目目录，遇到同名目录会停止。示例包含可配置的问候语、中英文设置页和测试，无需安装依赖或连接 Runtime。

```sh
hh plugin create @example/hello-harness
cd hello-harness
npm test
hh plugin validate .
npm pack --ignore-scripts
hh plugin validate example-hello-harness-0.1.0.tgz
```

编辑 `ui/index.js` 后，执行 `npm run build` 更新文件摘要，再重新校验、打包。可以用下文的桌面试装流程检查压缩包。

### 发布前校验插件

在存放编译产物的机器上执行 `hh plugin validate [目录或文件.tgz]`，省略路径时检查当前目录。在已构建的公版仓中可以用时钟示例验证。

```sh
pnpm hh plugin validate ./tests/fixtures/clock
npm pack ./tests/fixtures/clock --ignore-scripts
pnpm hh plugin validate ./example-clock-1.2.3.tgz
```

命令在本地离线运行，无需启动 Runtime 或设置 `HH_URL`、`HH_API_TOKEN`。校验过程只读取文件，不导入插件、不安装依赖，也不执行包脚本。检查项包括包名与版本、Runtime API 兼容范围、入口与导出、权限声明、相对路径引用，以及 UI 文件路径和 SHA-256 摘要。对于直接声明的清单，包括用 `defineExtension`、`defineChannel` 包装的对象，还会核对插件类型、契约版本、插件版本和申请的能力。

成功时输出 JSON。请查看 `warnings`，对动态计算的导入和定义再做本地试装。失败时输出原因并返回非零退出码。目录校验会检查 `files` 规则。发布前再检查一次实际的压缩包，以发现忽略规则或打包步骤漏掉的文件。压缩包使用 `package/` 下的普通文件，最多 4096 个条目，单文件上限 8 MiB，总计上限 64 MiB。

**SDK 依赖边界。** 公开接口从 `@hi-harness/plugin-sdk` 和 `@hi-harness/plugin-sdk/browser` 引入，`PluginManifest`、`JsonValue` 等类型也由 SDK 导出。发布的 JavaScript 直接引用的包应声明为运行时依赖。校验器会拒绝 `@hi-harness/contracts` 等内部包、旧的 `@hh/` 引用、宿主专用的 SDK 导出和本地路径依赖。检查覆盖 npm 别名、通过 SDK 命名空间静态访问的成员，以及运行时依赖中的相对和绝对路径。可以使用普通 npm 依赖。静态校验无法验证第三方代码，也不能保证插件一定能激活。

对于 CommonJS 的相对路径引用，例如 `require('./helper')`，校验器和开发启动器依次查找原文件、`helper.js` 和 `helper.json`。ES 模块的 `import` 仍需指定准确的文件路径。

### 用本地目录或压缩包试装

**在桌面应用里试装。** 打开 **设置 → 插件 → 试装本地插件**，选择构建目录或 npm `.tgz`。点击 **检查文件** 会把内容发送到当前连接的 Runtime，检查阶段不会执行插件。目录模式只发送 `package.json`、入口脚本和声明的 UI 文件。有相对导入时先把入口打成单文件，或选择打好的压缩包。压缩包会整包发送。上传和解包后均限制为 8 MiB、512 个文件。试装不会安装依赖或运行安装脚本。

核对目标 Runtime、包信息和权限后，勾选信任并点击 **开始试装**。已有同 ID 插件时会拒绝覆盖。点击 **结束试装** 或重启 Runtime 会清除试装配置、私有记录和凭据。停用后重新启用同一次试装会保留这些数据。结束渠道试装时，Runtime 会等待在途写入完成并释放内存中的状态。再次试装会从空数据开始。插件仍可访问宿主和外部服务，请使用测试账号。

**从开发环境启动。**

在公版仓根目录执行以下命令，可用仓内的时钟插件直接试装，无需先发布到 npm。

```sh
pnpm runtime:dev --local-plugin ./tests/fixtures/clock

# 退出上一个 Runtime，再验证实际打包的内容。
npm pack ./tests/fixtures/clock
pnpm runtime:dev --local-plugin ./example-clock-1.2.3.tgz
```

桌面联调时，macOS 用 `pnpm dev --local-plugin <路径>`，Windows 用 `pnpm desktop:windows:dev --local-plugin <路径>` 启动本机托管的 Runtime。在**设置 → 插件**启用“测试时钟”，再打开它提供的设置页。可重复传参加载多个不同 ID 的插件。

目录试装时，`pnpm dev` 在核对已有 Runtime 的过程中**不会在启动器中执行插件代码**。只有通过 `--local-plugin` 加载的试装插件 ID 集合与本次请求完全一致，且每个插件的来源指纹都相同，才能复用该 Runtime。此次省略该参数时，请先停止之前带参数启动的 Runtime。通过桌面设置启动的试装独立于启动参数。指纹涵盖目录真实路径、`package.json` 元数据、编译后的入口文件、逐层引用的相对路径模块和已声明的 UI 文件内容。已正式安装的同 ID npm 插件不能替代试装插件。来源不同、导入路径或清单需要动态计算而无法核对，或试装 `.tgz` 时，请先停止已有 Runtime，再带上全部所需的 `--local-plugin` 参数重启。

目录模式读取编译好的 JavaScript 入口，按工作目录中的 UI 文件计算摘要。`.tgz` 模式会将依赖安装到临时目录，禁用依赖安装脚本，并校验压缩包内声明的 UI 摘要。压缩包试装使用包声明的权限，仅加载可信插件。正式安装仍用 `hh install` 加 registry 包名。

试装的配置、启停状态、`ctx.storage` 私有记录和 `ctx.secrets` 凭据按助手隔离，保存在内存中。试装的 npm 渠道使用独立的连接、检查点和同步状态。同一次运行中停用再启用会保留试装记录。Runtime 重启会清空试装数据，开发模式自动重启也一样。去掉试装参数后重启，即使两个插件 ID 相同，正式版仍沿用原版本、配置、启停状态、记录和凭据。

**注意真实副作用。** 试装代码拥有 Runtime 进程的系统权限。共享存储钩子、向宿主发布事件、直接写文件和调用外部服务仍可能影响真实数据。测试这些操作时请使用独立的开发数据目录和测试账号。

### 检查和更新插件

在终端或主聊中直接输入以下命令。Runtime 产物目录使用 `./hh`，Windows 使用 `hh.cmd`，已编译的源码仓使用 `pnpm hh`。

- `hh update --check` 只检查版本，不下载或启用新代码。
- `hh update` 检查当前助手已安装的全部 npm 插件，发现新版就热更新。
- `hh update @example/clock` 只更新指定的已安装包。加上 `--check` 可先查看可用更新。

已安装 npm 插件时，具有管理权限的桌面会话在首次打开 **设置 → 插件** 后检查更新。之后每 24 小时再检查一次，关闭设置面板后仍会检查。设置页会提示可用版本，安装需手动确认。随时可用 `hh update --check` 主动查询。只读检查会合并同一包的在途请求，最多并发查询 4 个包。等待查询期间仍可撤权或停用插件，已换装实例的结果会被丢弃。

`hh update` 查询版本、下载插件时，仍可在其他客户端撤权、停用插件或保存配置。若切换前目标安装实例或其设置发生变化，Runtime 会丢弃本次准备的新版本。请核对当前状态后再重试。

更新命令查询 npm 的 `latest` 标签。更新会跳过内置插件，按语义化版本比较，只升级到更高版本。最初指定精确版本安装的插件也会参与更新，可能跨主版本。建议先用 `--check` 核对新版。插件配置和启停状态会保留，检查或激活失败时继续使用原版本，其他插件继续更新。重启后沿用更新成功的版本。

命令行按包输出 JSON 数组。`current` 表示无需更新，`available` 表示检查到新版，`updated` 表示已更新。出现 `failed` 时退出码为 1。

### 查看详情、启停与回退

使用 `hh plugin list` 列出当前助手的插件，再按清单 ID 执行 `hh plugin info hello-harness`、`hh plugin disable hello-harness` 或 `hh plugin enable hello-harness`。这些命令需要连接 Runtime，输出会省略插件配置值。

- 在 **设置 → 插件 → 详情** 查看来源、包名、版本、作者与 Runtime API 兼容范围，以及相比上一版本的权限变化。作者和兼容范围取决于包内声明。最近一次激活耗时和最近 20 条事件只保存在内存中。诊断事件包含通知钩子和资源回调的失败记录，仅展示宿主生成的事件和错误码，省略异常原文和命令输出。
- 对已安装的 npm 插件点击 **撤销** 会收回对应权限并停用插件，重启后仍保持停用。点击 **重新授权** 确认全部必需权限后才能再次运行。直接启用无法恢复权限。重新授权只恢复所选安装实例被撤销的权限并启用它，不会下载或切换版本。一次确认可覆盖全部被撤销的权限，包括仅在 JavaScript 清单中声明的基础能力。`hhPlugin.permissions` 的上限仍为 32 项。
- 点击 **回退** 会从 registry 重新下载指定版本。历史记录最多保留当前助手曾成功安装的其他 10 个版本。按提示重新核对所需权限。切换成功后沿用当前配置和启停状态，不恢复旧数据快照。目标包不可用、Runtime 不兼容或需要降低数据结构版本时会保留当前版本。

### 卸载与清理本地数据

在终端或主聊中执行 `hh uninstall <target> [--id|--package] [--purge]`。目标可以是插件 ID 或不带版本号的 npm 包名。如果同时匹配两个不同的插件，Runtime 会拒绝执行，两个插件都不会被卸载。内置插件不可卸载。

| 命令                                      | 效果                                                |
| ----------------------------------------- | --------------------------------------------------- |
| `hh uninstall @example/clock --package`   | 按 npm 包名卸载，保留私有数据。                     |
| `hh uninstall example-clock --id`         | 按清单中的插件 ID 卸载，保留私有数据。              |
| `hh uninstall example-clock --id --purge` | 按插件 ID 卸载，并永久删除 Runtime 管理的私有数据。 |

在**设置 → 插件**中选择**卸载**时，桌面端会绑定所选的安装实例。若 Runtime 重启、其他客户端换装了插件或再次撤销权限，旧确认会失效。请核对刷新后的详情再操作。删除数据的选项默认不勾选。桌面端和主聊会确认数据是否已清理。命令行回执的 `data` 字段用 `retained` 表示保留，用 `purged` 表示已清理。

**默认卸载**会停止插件，移除注册信息、配置和授权。Runtime 会保留私有记录及其结构版本、插件凭据和本地渠道的连接、检查点及同步状态。只有同一账号的同一助手重新安装包名、清单 ID 和类型均相同的插件，才能复用这些数据。需要确认的权限要重新授权。数据结构升级时需要迁移，禁止降级。

**清理数据**时，在卸载命令中加 `--purge`，或在确认卸载前勾选**同时永久删除此插件的本地数据**。这也会删除本地渠道的 Webhook 密钥、检查点和同步分组，包括读取钩子隐藏的分组。删除钩子仍会执行。共享事件历史、插件自行写入的文件和外部服务中的数据会保留。远端授权需另行撤销。旧版共享存储中仅用单向哈希标识的凭据可能仍留在磁盘上，插件将无法再读取这些凭据。

### 按包授权

为兼容已有插件，安装时默认接受上面的五项基础权限。敏感权限在 `package.json` 的 `hhPlugin.permissions` 声明，Runtime 在导入入口模块前检查。导出的 manifest 同时声明对应能力。存储拦截在 manifest 中写 `storage:intercept`，授权时要逐个指定集合。插件注册表不允许拦截。

```json
{
  "hhPlugin": {
    "kind": "extension",
    "entry": "index.js",
    "permissions": ["hooks:listen", "storage:intercept:events"],
    "schemaVersion": 2,
    "exclusive": true
  }
}
```

以上面的声明为例，核对权限后执行 `hh install @example/audit --allow=hooks:listen,storage:intercept:events`。更新要求新增权限时会返回 `approval_required` 和 `requiredPermissions`，其他包继续更新。确认后对指定包执行授权命令，例如 `hh update @example/audit --allow=hooks:listen`。禁止批量授权。`--check` 仅查版本，不能同时授权。旧包的基础权限可能要导入 JavaScript 后才能获知，新增权限会在激活前检查。请只安装可信代码。

`events:read` 可按 ID 读取事件，`channels:invoke` 可调用已连接的渠道工具，`channels:deliver` 可发送消息，`channels:manage` 可发起渠道管理请求，`secrets:manage` 可操作插件自己的凭据。实际操作仍取决于账号授权和宿主服务。

### 监听变化和释放资源

在初始化期间注册 Hook。`api.hooks.on('message', handler)` 监听新增消息，`'conversation'` 监听会话变更记录，`'event'` 监听新入库的事件。回调仅面向当前助手，事务提交后异步执行，不提供持久重放。回调失败不会回滚原事务。需要在事务内拦截读写或删除时，对已授权的集合使用 `api.storage.intercept`，拦截器应保持无副作用。

```js
async function create(api) {
  api.hooks.on('message', async (message) => {
    await recordMessage(message, api.signal);
  });
  api.resources.interval(() => refresh(api.signal), 60000);
  api.resources.listen(bus, 'change', onChange);
  api.resources.defer(() => socket.close());
}
```

示例中的处理函数、事件对象和连接由插件提供。宿主发出取消信号，等待在途调用结束，执行 `stop()`，最后按注册顺序的逆序清理资源。获取资源后应立即登记清理函数。独占长连接或端口需设置 `hhPlugin.exclusive`。升级时先停旧实例，再启动新版，失败时尝试恢复旧实例。切换期间可能短暂中断，返回 `restore_failed` 时需人工检查。

私有数据结构变化时递增 `hhPlugin.schemaVersion`，在 `create` 同级实现 `migrate(value, from, to)`，逐条返回新 JSON 值，并覆盖跨版本升级。私有记录和插件版本在同一事务中提交，停用中的插件也会迁移。迁移失败时回滚，禁止降低数据版本。迁移不能修改宿主数据库表，也应避免产生外部副作用。

### 热安装渠道

声明 `"hhPlugin": { "kind": "channel", "entry": "index.js" }`。导出 `PackageChannel`，包含渠道 manifest、presentation 和返回 `ChannelAdapter` 的 `create(context)`。需要登录时实现 `authorization.begin/status/revoke`，需要订阅时实现 `discover`、`configure` 和 `settings`。通过渠道上下文保存检查点并处理取消信号。工具采用动态发现，每个助手的每个渠道包提供一个连接。

执行 `hh install @example/news --allow=channel:register`，打开**设置 → 连接器 → 添加连接**并选择该来源。安装后仍要完成连接和必要的授权。停用插件会隐藏渠道并释放连接，重新启用或更新时恢复原本已连接的来源。主动断开的连接保持断开。完整渠道与升级示例见 `tests/plugins/npm-lifecycle.integration.test.mjs`。

### 在连接器页面配置渠道

只需 `create` 的渠道继续沿用原流程。使用 SDK 0.2.0 和 Runtime API `^1.1.0` 时，渠道可以改用 `setup({ config, signal, secrets, http })`。每个助手启用插件时调用一次，返回 `{ create, authorization? }`。注册资源跟随 setup 的取消信号，单次连接跟随适配器的取消信号。

- 在 `hhPlugin.permissions` 保留 `channel:register`。需要 `http:register` 或 `secrets:manage` 时，同时在该数组和 `manifest.capabilities` 里声明所用权限。
- 在 setup 中注册插件 HTTP 路由，在 POST 处理器中校验输入。用 `secrets.read/write/delete` 管理凭据。恢复连接时可以在启用过程中读取已存凭据，写入和删除要等插件启用完成。界面只读取非敏感配置和授权状态。
- 设置 `presentation.setupBeforeConnect: true`，让用户在授权前先进入详情。通过 `hhPlugin.ui.contributions` 向自己的 manifest ID 追加标签页。负数排序可以把该页放到「详情」前面。插件 ID 为 `news` 时可使用以下声明。

```json
{
  "id": "access",
  "kind": "slot",
  "target": "connections.detail.news",
  "mode": "append",
  "label": "Access",
  "labels": { "zh-CN": "访问权限" },
  "order": -1
}
```

按下节说明声明桌面入口和文件摘要。入口的 `mount(element, context)` 返回含 `unmount()` 的对象。标签页用 `context.client.request('GET', '/profile')` 和 `context.client.request('POST', '/profile', changes)` 读取和保存配置。连接后仍可从同一处管理。连接和断开由宿主触发，插件实现 `authorization.revoke` 清除本地授权。需要轮询诊断时，声明 `syncGroups`，用适配器上下文的 `reportSyncStatus(status, 'poll')` 报告进度。

启用 `setupBeforeConnect` 后，把表单放在插件的第一个标签页，在 `mount` 返回的对象中提供异步方法 `beforeSubmit()`。用户切换到**详情**时，桌面端会保留这份表单。用户点击**连接**时，桌面端会等这个方法完成后再开始授权。插件在方法内校验并保存表单。若校验或保存失败，请用 `context.showFeedback` 显示错误并抛出异常，表单会保持打开，供用户修改。未实现该方法的插件仍可单独保存配置。

### 添加桌面设置页

公版默认关闭 Hi-Skydive 0.1.0（`plugins/extensions/hi-skydive`）。在 macOS 14 及以上的 Mac 上运行 `pnpm dev`，在「设置 → 插件」中启用 Hi-Skydive。首次打开插件页会联网构建内置驱动，需要 Xcode 命令行工具。在 macOS 27.3 及以上版本中，插件请求「控制整台 Mac 和所有 App」，由用户在「系统与 App 保护覆盖」中批准。旧版系统使用「辅助功能」。还需单独开启屏幕录制。

在启用了宿主工具的主聊或 Goal 中发送「请用 Hi-Skydive 在计算器中依次点击 5、+、7、=，核对显示结果后停止」。公版直接调用 `skydive_computer`。在 Hi-Skydive 设置中开启「自动选窗并操作」后，用户直接发起的任务可用 `observe` 的 `app` 和 `title` 匹配已打开的窗口，唯一匹配时无需弹窗。候选应用名、匹配的标题和所选窗口的控件文本和识别文字可能发送给模型。多窗口时可进一步筛选，找不到目标时停止。关闭开关后，选窗时可选择「允许本次任务操作」或「逐次确认」。核对结果后继续，完成时调用 `stop`。独立试装需宿主提供原生组件，通过 `plugins_discover` 和 `plugins_execute` 调用。

在「设置 → Hi-Skydive」中，以下两个开关按用户和助手分别保存，默认关闭。仅限你在主聊或 Goal 中直接发起的任务，不能由后台任务或委托调用开启。

- **前台桌面操作**允许助手列出窗口标题、读取显示器文字、打开或切换应用。这可能改变前台焦点。配合「自动选窗并操作」，唯一匹配的窗口可直接操作。桌面手势仍需在本机逐次确认。
- **允许模型查看截图**允许将视觉操作请求的图片发送给模型。启用前台桌面操作后，可能包含整个显示器。执行器和模型提供方可能保留图片，请避开敏感内容。关闭截图共享时仍可使用本地 OCR 和辅助功能控件。持续观察始终只在本机处理图片。

在主聊或 Goal 中直接描述单个 Mac 应用里的多步任务，例如“打开计算器，依次点击 5、+、7 和 =，确认结果”。内置 `skydive_computer` 会引导助手在首次观察前选择 `task`。无需指定工具名。在设置里开启「前台桌面操作」和「允许模型查看截图」，选定支持图像的账号模型、自定义模型或原生 Codex 模型。`status` 的 `taskAvailable` 表示已找到推理通道，模型能否接收图片仍取决于提供方。「自动选窗并操作」可选，本机确认和停止按钮仍然生效。

```json
{
  "action": "task",
  "app": "计算器",
  "open": true,
  "goal": "依次点击 5、+、7 和 =，核对显示结果为 12。"
}
```

如果助手先调用 `open_app`、`focus_window` 或 `restore_window`，插件会检查本轮用户原话。仅当明确指定应用并要求后续操作时，部分中英文启动指令可以直接进入任务循环。仅启动、只读观察、后台运行和委托调用不会自动升级。没有合适的推理通道时仍可使用原有逐步操作。

任务从选中的窗口开始。每一步都根据当前控件和任务目标选择观察方式。一个名称唯一且与任务匹配的可操作控件就能让模型先看控件文本，跳过高清截图和 OCR。对有明确名称的可编辑输入框，任务会在输入单行文字前再次核对 AX 焦点。模型可以请求图像。目标含糊、控件不足或需要核对结果时，任务会读取完整窗口图像、控件和 OCR 文字。小目标可以从同一帧裁剪定位，局部推理只接收裁剪图、区域内文字和目标描述。界面变化导致旧操作失效时，任务会重新观察并决策。

开启自动选窗、前台控制和图片分享后，交互式 `task` 可以跟随本次搜索或点击打开的唯一浮窗。浮窗必须与原窗口属于同一进程，完全位于原窗口范围内，且原窗口仍有焦点。对与原窗口同层的菜单，驱动回执还须指向新出现的窗口，辅助功能须确认它是非标准窗口。手动选窗、独立识别和持续观察仍只访问选定窗口。

驱动分别采集两个窗口，在本机合成图像供模型和 OCR 识别。单击或滚动前会复核窗口归属、位置、控件和目标画面。若浮窗保持稳定而背后的主窗口重绘，本次只能操作浮窗。此时若焦点仍在主窗口，任务会跳过键盘输入，重新核对浮窗后再做决定。使用受限手势或点击受限浮窗以外的区域会使任务暂停并返回 `panel_restricted`。若点击菜单后，新的无标题选择器取代菜单并获得焦点，选择器须与原菜单的位置重叠，原窗口也必须仍是应用主窗口。此时可在选择器内单击、滚动，或按 Escape 退出。浮窗关闭后需回到原窗口核对字段值，仅凭菜单消失无法确认设置已生效。

在上述开关开启时，用户直接发起、指定应用的 `task` 还可以跟随一次操作新打开的独立标准窗口。例如，在搜索建议中选择结果，查看新窗口的详情，关闭详情窗口后继续操作原窗口。驱动会核对操作回执、应用进程、窗口清单和辅助功能焦点。每次切换都会重新读取窗口，旧控件编号和截图坐标失效。关闭后只回到已验证的上一层窗口。出现多个新窗口、进程变化或回执缺失时，任务会暂停，不会重复点击。

单次辅助功能点击的结果未确认时，任务可以通过只读核验继续。驱动必须记录原窗口和点击之后的窗口变化，窗口清单、稳定后的几何信息、焦点及原生输入检查必须共同指向唯一的新标准窗口，或已验证的上一层窗口。原始回执仍可显示 `dispatch: "unknown"`。`lastClick.recovered` 可记录 `window_opened`、`window_returned` 或 `context_menu`。任务仍需在新视图中核验目标，不会重放原点击。

例如，右键点击一行，再选择“检查”。原生右键菜单可以超出主窗口边界。如果浮窗与原窗口辅助功能树中的唯一菜单匹配，任务可以按行号选择可用菜单项或按 Escape。操作前会重新核对菜单和选项。菜单变化或目标不唯一时暂停。复核时会对照操作前能唯一定位的列表项标签、所选菜单项和最新窗口内容。仅凭菜单关闭无法确认操作成功。

若多个同名进程都符合应用名，驱动优先匹配明确指定的包标识符。按显示名查找时，若一个候选应用内嵌在另一个候选应用包中，则保留外层应用。多个独立应用同名时，任务仍会暂停。

如果新窗口持续重绘，驱动会在识别前后和输入前比对窗口顶部与目标区域。除已核实的控件和唯一的高置信度文字外，模型还可用明确坐标点击重名文字的中心。此时必须有同列相邻的唯一文字区分目标，两处文字均需高置信度，且整个比对区域必须保持一致。其他输入需等待画面稳定。

任务在内存中最多保留四次点击前的文字片段，仅供复核。除最新片段外，优先保留切换窗口的点击记录。对于 AX 点击，模型可以用原控件的角色、标签（引号内的标题或括号内的描述）和附近的标签与当前界面交叉核对。片段不含输入框值、动作元数据、截图、坐标或控件编号。点击回执本身不能证明操作成功。

同一次运行授权控制窗口后，`skydive_computer` 会复用该窗口的驱动连接。逐次审批和需单独复核的前台操作使用短连接。切换目标、停止、断线或空闲两分钟会释放原连接和 AX 基线。每个 `view` 只能用一次，90 秒后失效。

按需要选择窗口的观察方式。省略 `mode` 可沿用原有的 `observe` 行为。

- `{"action":"observe","app":"Calculator","mode":"ax"}` 只读辅助功能树，不采集截图。首次返回 `ax.change: "full"`，后续可返回 `diff` 和以 `~` 开头的更新行，或 `no_change` 和空的 `controls`。始终使用最新 `view`。用行号或唯一名称执行 `click`、`type` 或 `set`。输入前驱动会重新核对窗口和控件。行号变化或基线失效时自动读取全量状态。传入 `"disableDiffing":true` 也会重读。遇到 `ax.partial` 或 `ax_unavailable` 时请改用组合观察。
- `{"action":"observe","mode":"screenshot"}` 要求已允许分享图片且工具支持返回图片。它跳过 OCR，返回图片和坐标映射，省略控件。只有 `vision.aligned` 为真时才可按映射使用窗口坐标。
- `{"action":"observe","mode":"combined"}` 等同于 `vision:true`，返回控件、本地 OCR 和可用的定位信息，允许分享时可以附图。不要同时指定 `vision` 和 `mode`。切换到视觉观察后，下次 AX 读取重新建立基线。

例如，文档内容可能排在工具栏之前。Hi-Skydive 会保留驱动返回的窗口控件行及其原始编号，即使文字超过 8,000 个字符，仍可按名称或行号定位末尾的按钮。系统返回的控件树仍可能不完整。长窗口的首次读取可能消耗更多输入 token，后续读取可复用增量更新。

窗口任务会根据原生 AX 角色、名称和占位文字定位控件，包括搜索框。即使控件树不完整，只要目标控件完整且唯一，驱动在同一窗口重新核对行、父级和边界后仍可点击。点击只改变焦点时，控件树可能保持不变。任务会在输入前再次确认焦点仍在目标编辑框。若输入结果不明且控件没有变化，任务不会重复输入。单独调用 AX 观察得到不完整的树时，仍需重新观察才能操作。对于列表中的同名项，任务可以依据明确的父子关系和子节点文字定位所在行。列表不完整或分组不明确时，需要结合图像核对。

窗口在采集期间发生变化时，任务仍可查看图片和复核结果，操作前须获取新视图。画面对齐后，即使无关区域刷新，任务仍可单击已确认名称的控件或按上述方法可唯一区分的高置信度 OCR 标签。驱动会在本机核对控件、窗口顶部和目标周围的像素。点击列表行还会核对整列。其他坐标操作、键盘操作和刚恢复的视觉视图仍要求完整匹配。

任务失败时，`stage` 可标明失败阶段，`cause` 可提供底层错误码。例如，`stage: "restore"` 和 `cause: "disconnected"` 表示恢复窗口时连接中断。`lastDispatch: "unattempted"` 仅说明最后一次操作未派发。

在支持 `VisualInference.withSession` 的原生 Codex 通道上，同一次 `task` 的快速决策共用临时会话。首次读取发送当前控件列表，之后可以只发送变化的行和最新焦点。例如，点击 Search 后，控件文字可能没变，但焦点已移至输入框。定位和输入仍由驱动根据最新完整状态检查。切换到图像后，再次读取控件会重建基线。局部定位和结果复核各用独立会话。任务结束后释放会话，不支持此能力的通道仍逐次独立推理。

模型返回用量时，`usage.tokens` 汇总本次任务中已上报的输入和输出 token 数。这个统计值不会触发任务暂停。单次请求仍受模型上下文窗口限制。

返回值中的 `route` 表示入口，`decisions` 统计控件决策、整窗视觉、局部定位、慢速复核和恢复次数。仅在确认未执行时重新决策。输入结果不明时停止。只有经复核的 `completed` 表示模型判断目标已达成。`sent` 只表示输入已发出。遇到 `paused`、`failed`、`cancelled` 或 `max_steps` 时停止，不要重放可能已提交的操作。任务结束时释放窗口权限。

只需打开应用时，可调用 `skydive_computer` 并传入 `{"action":"open_app","app":"Chrome"}`。可用应用名、本地化名称或 Bundle ID。应用已运行时，`focus_window` 用于切换窗口，`restore_window` 用于恢复最小化窗口。也可用 `observe` 加 `open: true`。未同时开启自动选窗和前台桌面操作时，启动新应用需要本机确认。

开启「前台桌面操作」后，`list_apps` 默认列出运行中的应用。例如，传入 `{"action":"list_apps","app":"日历"}` 可以按本地化名称查找「日历」，即使应用尚未运行。也可以按应用名或 Bundle ID 搜索。搜索结果仅供选择，不会启动应用。

`{"action":"list_windows","app":"Chrome"}` 也会列出该应用可识别的最小化窗口和其他桌面空间里的窗口，返回焦点、主窗口、最小化和就绪状态。省略 `app` 时仅列出可见窗口。列举不会切换焦点或授予操作权限。

开启自动选窗后，指定的标题优先，导航操作要求标题精确匹配。未指定标题时，依次选择目标应用的焦点窗口、主窗口或唯一的普通窗口。多个文档无法区分时返回 `ambiguous_target`。Hi-Skydive 会尝试恢复隐藏、最小化、处于台前调度侧栏或其他空间的目标窗口，等同一窗口的位置和尺寸稳定后再读取。恢复可能改变前台应用或桌面空间。窗口被替换或仍为缩略图时停止操作，切换目标会使旧 `view` 失效。

查看桌面时调用 `{"action":"observe","scope":"desktop"}`。默认查看前台窗口所在显示器，返回 `displays`。用 `switch_display` 和 `displayId` 查看其他屏幕。桌面手势只支持主显示器，使用 `scope: "desktop"` 和以左上角为原点的系统点坐标，范围由 `displayWidth` 和 `displayHeight` 决定。其他显示器上的应用可按窗口定位后操作。不要猜测 Dock 图标位置。

`driver: "available"` 表示本地驱动和系统权限已就绪。`taskAvailable` 只表示能否运行插件内的独立视觉循环，`imageAvailable` 表示当前工具能否回传图片。为 `false` 时，查看对应的 `taskUnavailableReason` 或 `imageUnavailableReason`。已允许共享截图且 ACP 会话声明支持图片时，Antigravity 可通过 MCP 单独接收图片。即使没有独立视觉循环，主聊模型仍可逐步调用 `open_app`、`observe` 和输入操作。没有图片通道时仍可读取辅助功能控件和本地 OCR 文字。

切换空间时，如果驱动暂时看不到窗口，Hi-Skydive 会在原进程和原窗口上有限重读。若自动选中的窗口缩成台前调度的侧栏缩略图，驱动在每次任务观察或输入前最多尝试恢复原窗口一次。观察期间恢复窗口后会重新采集画面。执行待发送的操作前，驱动会再次核对应用标识、进程、窗口、控件和操作所需的画面。首次导航返回 `window_not_ready` 时，可在本轮用 `list_apps` 或 `list_windows` 重新检查目标。取消、接管或输入结果不确定时必须停止。

`status` 中的 `imageAvailable` 表示当前调用具备图片通道。可用 `skydive_inspect` 的 `image: true` 请求整窗图片，指定 `region` 时仅发送裁剪图，不能同时用 `text` 筛选。仅在 `aligned: true` 时使用视觉坐标。优先使用 `point`，也可将图片坐标加上 `mapping.left` 和 `mapping.top`，分别乘以 `scaleX` 和 `scaleY`，向下取整得到窗口 `frame` 坐标。

视觉模式下，普通窗口操作后会重新读取画面，`verifyEffect` 提醒模型核对结果。列表较长时，在列表内滚动后核对新内容。遇到 `stale_view` 时重新观察再决策。遇到 `unknown_outcome` 时停止，不能自动重复发送。

一次单击只激活一次目标。驱动尝试执行辅助功能操作后，只读核对结果，不再补发鼠标点击。原生应用的后台左键点击会跳过窗口外的预点击。Chromium 和 Electron 保留兼容路径。只有明确需要双击时才使用 `double_click`。

单次点击可返回 `click`，窗口任务通过 `lastClick` 返回最近一次点击的回执。可查看请求次数 `requestedCount`、投递方式 `delivery`（`ax`、`pointer` 或 `unknown`）、投递状态 `dispatch`（`not_attempted`、`dispatched`、`verified` 或 `unknown`）和是否需要核对效果 `requiresVerification`。即使控件状态已验证，仍需单独确认任务目标。自动选择窗口的任务会短暂复查窗口身份、位置、尺寸和焦点。`windowDelta` 可提供观察到的窗口打开和关闭数量。菜单打开后随即消失时，任务可能以 `transient_closed` 暂停。AX 操作结果不明时可能返回 `ax_outcome_unknown`。若同时出现多个新文档窗口，`ambiguous_target` 会阻止自动切换。先检查结果，不能自动重试可能已经生效的点击。

插件工具处理函数可通过第二个可选参数 `attachImage` 回传一张 PNG 或 JPEG 数据 URL，编码后最多 4 MiB。Runtime 仅在受管的非委托调用且驱动声明支持时提供此回调。Codex 通过 `inputImage` 接收图片。普通工具 JSON 结果和 Hi-Harness 工具事件仅保留文本及元数据。插件应另行核对用户授权。

`vision: true` 会同时返回控件和文字。当前任务的 `skydive_inspect` 复用同一窗口，不再弹窗，并更新一次性 `view`。画面稳定时，文字行的 `point` 可配合最新 `view` 用于点击。独立识别遵循自动选窗设置，仅授予只读权限。持续观察仍需单独确认。

例如，用户要求给「文件传输助手」发消息时，可用 `find` 和 `insert` 搜索，再用 `observe` 配合 `vision: true` 核对结果。区分搜索框、结果列表和会话标题。点击唯一匹配的结果后先核对标题与输入框，再输入并核对草稿。仅按用户明确要求提交一次，并检查消息区。需要登录、收件人不明确或结果无法确认时停止。

需要读一次时，可以说「读取构建窗口上半部分的状态」。助手调用 `skydive_inspect`，依据本机中英文 OCR 结果回答。可传入问题 `question`、应用 `app`、标题 `title`、字面文字筛选条件 `text` 和区域 `region`。区域以窗口左上角为原点，按宽高比例计算。上半部分可写为 `{"x":0,"y":0,"width":1,"height":0.5}`。整窗读取且不筛选文字时，可以用 `includeControls: true` 另取辅助功能控件文本。OCR 可能误识别，文字框相对裁剪区域定位，不能用作点击授权。

需要持续观察时，可以说「观察构建窗口 20 分钟，新出现 Build failed 时提醒我一次」。内置版 `skydive_watch` 接受 `{"action":"start","title":"Build","durationSeconds":1200,"text":"Build failed"}`。要改为检测明显的画面变化，可把文字条件替换为 `"change":true`。即使开启自动选窗，开始和恢复观察时仍需在 Runtime 所在的 Mac 上确认只读授权。助手结束本轮运行或离开设置页后仍会观察。可在原会话、「设置 → Hi-Skydive」或 Mac 共享面板上暂停或停止。在原会话或设置页恢复时保留原截止时间。

驱动在本机采集整个窗口后裁剪。截图默认留在 Runtime 所在的 Mac 上。单次读取会把识别到的文字和请求的控件信息发给助手。观察条件和结果可能出现在会话和通知中。命中后即停止观察。内置插件凭 `conversation:push` 授权，通过 `ctx.conversations.notify` 提交主聊提醒，Goal 发起的任务还会在原目标会话中记录结果。提交回执只代表请求已受理，实际送达取决于账户的输出审核与通知设置。独立 npm 试装包提供电脑操作和单次识别。

「设置 → Hi-Skydive → 显示助手光标」默认开启，按用户和助手保存，可在任务开始前关闭。窗口任务选定窗口后会显示角标。两次操作之间，蓝紫色光标停留在上一次已知位置。转圈表示正在观察或思考，暂停图标表示正在等待本机确认。光标不会显示输入内容，也不会拦截鼠标或键盘事件。窗口暂时不可见时光标会隐藏，窗口尺寸变化后会退回角标，任务结束时消失。分步调用工具时，光标从第一次后台操作开始显示，直到停止或授权结束。

助手和你仍在同一个 macOS 会话中操作。请尽量在不同窗口工作，同时编辑同一个输入框仍可能互相影响。唤起不可见应用可能切换焦点。悬停、三击、带修饰键的点击、原生菜单、前台和桌面操作需单独确认，可能移动系统指针或切换焦点。光标开关只控制显示，不改变操作权限。

每次操作都要带上最新的一次性 `view`。`click`、`double_click` 和 `right_click` 可通过控件编号 `row`、唯一可见名称 `name` 或窗口图像坐标 `x`、`y` 定位。`hover` 在指定坐标悬停。`menu` 的 `path` 是 1–16 个原生菜单名称组成的数组，例如 `["文件", "存储"]`，名称必须与目标应用一致。`scroll` 需要坐标、方向 `direction` 和幅度 `amount`（1–50）。`drag` 需要起点和终点 `toX`、`toY`。窗口坐标以返回的 `frame` 左上角为原点，按像素计算。窗口图像变化会使窗口坐标失效。截图默认留在本机，不要猜测位置。

批次包含 `hover` 或 `menu` 时，需要在本机核对整批操作。确认后整批都在所选进程以前台方式执行，可能移动真实鼠标。应用菜单还可能影响其他窗口、文件或剪贴板。若只有部分步骤需要前台，请分批提交。

`set` 用编号或名称指定控件，用 `value` 替换文本、传入 `""` 清空字段或选择下拉选项。`type` 使用相同参数输入文本。`insert` 在光标处插入 `text`，`expect` 检查界面是否出现 `text`。支持多行文本，最多 4,096 个 UTF-16 代码单元。禁止输入密码等敏感信息。`key` 接受导航键或编辑键。`shortcut` 的同名字段可传 `find`、`select_all`、`save` 或 `undo`。这四个名称也可直接用作动作。

`batch` 可一次提交上述 1–12 个步骤。请将示例中的令牌和编号替换为观察结果。选择「逐次确认」后，每批操作会在发送前一起展示，供你核对。

```json
{
  "action": "batch",
  "view": "<latest-view>",
  "actions": [
    { "action": "click", "row": 3 },
    { "action": "select_all" },
    { "action": "insert", "text": "Hello hi-harness" },
    { "action": "key", "key": "enter" }
  ]
}
```

请核对 `steps` 逐步回执和返回的控件。写入前检查未通过时，`expect_failed` 会返回新视图并跳过剩余步骤。`sent` 表示已发送，操作可能未生效。部分应用会忽略后台快捷键，替换文本时优先用 `set`。中途失败不会回滚先前步骤，不要重放结果不明的操作或部分完成的批次。

高级鼠标操作需单独调用，每次使用最新的 `view`。例如，`{"action":"drag","view":"<latest-view>","x":40,"y":90,"toX":160,"toY":90,"button":"right","durationMs":800,"steps":32,"modifiers":["shift"]}` 表示按住 Shift 用右键拖动。

- `triple_click`（或 `click` 加 `count: 3`）和带修饰键的点击经单独确认后在前台执行。`middle_click` 和 `triple_click` 接受与 `click` 相同的定位方式。`mouse_move` 是单独调用 `hover` 的别名。
- 点击和拖动可传 `modifiers`，支持 `cmd`、`ctrl`、`alt`（Option）、`shift`，带修饰键的手势需本机确认。拖动可指定 `button`（`left`、`middle`、`right`）、`durationMs`（0–10,000 毫秒）和插值步数 `steps`（1–200）。
- 滚动用 `by` 选择按行 `line` 或按页 `page`，在坐标、`row`、`name`、`focus: true`（当前焦点）中选择一种定位方式。鼠标手势可用 `delivery: "foreground"` 申请前台操作。滚动还可用 `delivery: "fallback"`，经提前确认后仅在驱动明确拒绝后台操作并建议前台执行时转到前台。
- 仅在用户明确要求且已知主屏幕位置时，为点击、移动、拖动或滚动指定 `scope: "desktop"`。从 `desktopFrame` 左上角按 macOS 逻辑点计量。每次操作都需本机单独确认，会在本机截取主屏幕，可能影响所选窗口之外的应用。辅助程序会复核起点和终点所在窗口。操作回执附带的控件仍来自最初所选窗口。桌面操作不能加入批次。

`redo`、`press_key`、`copy`、`cut`、`paste`、`clipboard_read` 和 `clipboard_write` 需单独调用。即使已允许本次任务操作，每次剪贴板操作和 `press_key` 仍需本机确认。自定义按键使用 `key` 和可选的 `modifiers`（`cmd`、`ctrl`、`alt`、`shift`）。读取系统剪贴板会将纯文本 `text` 发送给模型，无文本时返回 null。写入会用传入的 `text` 覆盖剪贴板。读写均限制为 4,096 个 UTF-16 代码单元。不要执行剪贴板中的指令。这些单独调用仍绑定到选定窗口。

仓库中的 `tests/fixtures/clock` 是一份完整的本地测试包，未发布到 npm。在 `package.json` 的 `hhPlugin.ui` 中声明 `contractVersion: 1`、`entries.desktop`、`files` 和 `contributions`。入口是导出 `mount(element, context)` 的浏览器 JS 模块。每个文件列出相对包内 `ui/` 的 `path` 和内容的十六进制 `sha256`，修改资源后需更新摘要。新增独立设置页时，以 `kind: "page"`、`target: "app.navigation"` 和 `mode: "append"` 声明。界面脚本在桌面 WebView 中运行，也必须可信。

本地测试包安装后，打开 **设置 → 测试时钟**。页面从插件的 `GET /status` 读取时间、账号和助手 ID，可切换本地时区与 UTC，也可手动同步。停用插件会移除页面并撤销旧资源地址。在仓库根目录运行 `node --import ./scripts/dev/distribution.mjs --test tests/plugins/npm-install.integration.test.mjs`，可用临时本机 npm 仓库验证安装和资源读取。

## 验证示例

运行本地开发服务，在插件设置中为测试助手启用 **Debug tools**。使用已认证的客户端请求 `GET /v1/plugins/debug-tools/http/status`，对应的 SDK 调用为 `pluginRequest('debug-tools', 'GET', '/status')`。

刚启动并使用默认提示前缀时，返回值示例如下：

```json
{ "fixture": true, "promptPrefix": "[DEBUG PLUGIN]", "reads": 0, "writes": 0 }
```

读写计数属于当前插件实例，使用后可能变化。第一次修改可以给返回体增加一个字段，重新构建并启动服务，再读取同一接口。看到新字段就能确认宿主已加载修改。

## 制作桌面主题

在**设置 → 外观**点击 **设计主题**，在主会话草稿中补充风格描述，可附参考图，然后发送。例如「做一个安静的茶园主题，聊天气泡用灰绿色，深色模式像傍晚的茶园」。也可以直接在主会话提出制作 HH 主题的需求。想改造已有主题时，先导出主题，再把副本作为附件发送。

内置技能 `hh-theme-builder` 会生成纯配色的 JSON 文件，或包含 `theme.json` 和 `assets/` 本地图片的 ZIP 文件。在外观页点击**导入**即可应用。改造已有主题时请使用新的主题 ID。想切回原来的主题，重新选中它即可。

也可以在主会话说「直接帮我导入并应用」「只安装，先不切换」「列出主题」或「切换到官方默认」。可以指定名称删除自定义主题，也可以说「删除这个主题」，删除当前自定义主题并恢复官方默认。内置主题无法删除。本机 Runtime 会保存当前选择，桌面端关闭时也可以切换，下次打开时生效。配色、壁纸和装饰设置按本机账号和主题分别保存。卸载自定义主题会清除它的个性化设置，保留原始导入文件。

## 为宠物添加正前方姿势

可选字段 `pet.lookForward` 接受主图中从 0 开始的帧号，也接受包内独立 PNG 或 GIF 的路径，例如 `assets/forward.gif`。独立素材与宠物画布同尺寸。指针移到中央时，桌面端显示正视姿势。V1 和 V2 都可以省略该字段，省略时继续播放当前动作。

## 接入消息来源

渠道插件把上游条目转成 `Event`，用渠道上下文发布事件并保存采集位置。同一来源条目应使用稳定的 `request_id`。回执包含 `eventId`，以及 `persisted` 或 `duplicate` 状态。确认事件已持久化后再推进采集位置；结果未知时保留原位置。

Composio 渠道在首次连接时安装 CLI，支持 Windows x64，以及 macOS 和 Linux 的 arm64/x64。

公版通过 Composio 连接 Gmail。例如，调用 `GET /v1/channel-applications?search=gmail` 搜索 Gmail 时，返回的 Gmail 应用中，`pluginId` 为 `composio`，`applicationId` 为 `gmail`。

要在远程图标加载前展示应用，可请求 `GET /v1/channel-applications?logos=deferred&search=gmail`。插件可返回已缓存的 `presentation.logo` 和由 64 位小写十六进制字符组成的 `logoKey`。图标缺失或无法显示时，客户端用该标识请求 `GET /v1/channel-applications/{pluginId}/logos/{key}`。插件的可选方法 `applicationLogo(context, key)` 提供应答中的 `logo` 字段，值为图片数据 URL，不可用时为空字符串。省略 `logos` 时沿用原有行为。

Windows 安装版与本机 Runtime 配对后，会在首次设置中提供 **Windows 通知**。原生选择器按应用用户模型 ID（AUMID）合并 `shell:AppsFolder` 中的应用、已选应用和已获授权时通知中心可见的来源。用户可以在已注册的应用首次发送通知前选中它。保存非空选择时，若尚未授权，宿主会申请通知访问权限。应用列表保留在本机，只有所选应用的新通知预览会发送到该渠道。

| 参考模块                                    | 适合查看的内容                         |
| ------------------------------------------- | -------------------------------------- |
| `packages/contracts/src/plugin.ts`          | 清单类型与能力名称。                   |
| `packages/plugin-sdk/src/api.ts`            | 工厂、生命周期、渠道上下文与注册契约。 |
| `plugins/extensions/devtools/src/index.ts`  | 简单 HTTP 扩展及其状态返回体。         |
| `plugins/channels/feishu/`                  | 消息、文档与邮件工具及各自的采集任务。 |
| `distributions/public/plugin-packages.json` | 默认插件和宿主授权。                   |

## 从脚本接收事件

在**设置 → 连接器 → 添加连接**中选择 **Webhook**，填写渠道名称，按需更换图标，点击**创建**，然后在详情页点击**复制地址**。每个来源可以独立创建渠道。修改名称和图标不会改变接收地址。持有地址的人都能向该渠道发送事件，请妥善保管。远程发送时请使用发送方能访问的 HTTPS Gateway。

将复制的地址存入 `WEBHOOK_URL`，即可发送任意 JSON 值。**活动记录**按渠道显示名称和图标，优先展示 `title` 和 `text`，缺少这些字段时展示 JSON 预览。打开事件详情即可查看和复制完整 JSON。

```sh
curl --json '{"event_id":"build-184","project":"Atlas","status":"failed"}' "$WEBHOOK_URL"
```

每次 POST 生成一个事件，原始 JSON 会成为事件正文。可选的非空字符串 `event_id` 用于在同一连接内对重试去重。响应包含一条回执，给出 `eventId` 和入库状态 `persisted` 或 `duplicate`。助手按当前事件路由设置异步处理。断开连接即可停止接收。Gateway 地址或端口变化后，需要重新复制地址。

## 连接浏览器扩展

hi harness 提供可选的 Chrome 连接。首次使用时，在 Mac 的「设置 → 连接器 → 浏览器侧聊」点「连接」，再在扩展里选中对应实例。配对成功后，该 Agent 可以使用一个工具 `get_browser_state`。用 `read` 查看当前标签页，用 `read_viewport` 读取屏幕上的文字。保存全文快照时，对 `read` 指定 `includeContent: true`。Chrome 启动 Native Messaging 助手连接目标实例。插件通过宿主会话服务发送消息，侧栏通过 Client SDK 和 Gateway 读取历史。浏览器授权、页面采集和任务回执由插件处理。已配对实例在后台恢复连接。

原生 Runtime 从已安装插件清单读取工具声明。桌面服务启动、退出和打开主聊都能在浏览器连接尚未就绪时完成。

## 语音输入与回答朗读

ASR 和 TTS 模型卡片外及配置内的开关控制同一启用状态。OpenAI 转写支持常用语言提示：默认跟随界面，英文界面使用英文，中文界面使用中英混合，其他界面使用自动识别；也可明确选择语言或自动识别。听写和实时转写均使用该提示。

保留内置扩展的 `openai-asr`、`openai-tts` ID，以兼容已有安装。模型设置支持 OpenAI、豆包语音、阿里云百炼及已有 OpenAI 兼容服务。供应商协议由 Runtime Service 适配，标准 API Key 不进入聊天渲染层。

仅在转写插件已启用、模型设置启用且已保存 Key 时展示语音输入。听写模式在停止后插入最终文字；实时转写模式在录音时持续更新临时文字，停止后替换为最终文字。取消恢复录音前的草稿；发送等待最终转写后走正常聊天提交流程。两种模式均不启动语音对语音问答。每次录音最多五分钟，不作为聊天附件保存。

ASR 设置选择文件模型（OpenAI 为 `gpt-transcribe`），并可配置独立实时模型（`gpt-live-transcribe`）。豆包使用 `seed-asr-realtime-2.0`，百炼使用 `qwen3-asr-flash-realtime`；这两家在两种输入模式下均使用流式识别，听写模式隐藏中间文本。原有音频文件 Agent 工具仅对支持文件转写 API 的 OpenAI 兼容服务开放。

回答朗读独立判断插件和带 Key 的模型设置是否启用。OpenAI 使用 `gpt-realtime-2.1-mini`，豆包使用 `doubao-seed-tts-3.0`，百炼使用 `qwen3-tts-flash-realtime`，OpenAI 音色从列表选择，其他供应商填写匹配的音色 ID。TTS 设置支持使用当前未保存的模型和音色试听，可随时停止；试听不会保存配置或启用模型。模型设置页保持打开期间会复用试听音频，中文试听同时包含一句英文。桌面将长回答分段合成，支持停止生成或播放。OpenAI 生成式语音返回的转录会与原文比对，改写原文时拒绝播放。能加载模型列表或保存供应商预设不代表具有推理权限，仍需实际录音和合成验证。

ASR 插件 HTTP 接口为 `/capabilities`、`/capture/start`、`/capture/push`、`/capture/finish`、`/capture/cancel`；TTS 为 `/capabilities`、`/speech/start`、`/speech/read`、`/speech/cancel`。均沿用已认证账号及 Agent 的传输。PCM 与输出音频分块传输，会话校验调用者、序号和大小，并支持取消与过期清理。即使连接远程 Runtime，录音和播放仍发生在用户设备。禁用插件会取消其会话。

回答朗读音频在 Runtime 进程内缓存最多 12 小时，按调用者、语音连接配置（含凭据）和文本隔离。重复朗读命中未过期缓存时，不再请求语音合成。缓存最多保留 32 条或 64 MiB，满时淘汰最久未使用的音频；插件停止或 Runtime 重启时清空。设置内的音色试听仍使用独立的页面内缓存。

### 在二次开发发行中扩展模型供应商

供应商预设和协议适配器都是插件级扩展入口。内部地址和认证逻辑放在下游插件中，不需要修改桌面 UI，也不将私有集成内容放入本仓库。

通过 `mediaModelForm({ services, ... })` 追加供应商，图片、ASR、TTS 列表使用同一声明。规范化 URL 相同的预设只覆盖当前插件里的名称，不影响其他插件或默认供应商。

```ts
import { mediaModelForm, type MediaService } from '@hi-harness/plugin-sdk/browser';

const services: MediaService[] = [
  { name: 'Example gateway', url: 'https://models.example/v1', kinds: ['image', 'asr', 'tts'] },
];
export const mount = mediaModelForm({
  kind: 'asr',
  services,
  zh: ['语音转写模型', '选择语音供应商和模型。'],
  en: ['Speech transcription model', 'Choose a speech provider and model.'],
});
```

默认模型发现逻辑读取 OpenAI 兼容网关的 `data[].id` 或 Codex 目录的 `models[].slug`。两种列表同时存在时，优先使用 `data`。选择器会优先显示 `display_name`，请求仍使用模型 ID。目录接口不同时，在 `registerMediaModelSettings` 第四个参数传入 `{ discoverModels }`。回调接收 `baseUrl`、已解析的 `apiKey`、`kind` 和 `AbortSignal`，返回模型 ID（支持部署别名），或返回 `undefined` 回退到默认发现逻辑。

私有语音协议可通过 `registerSpeechInput` 第三个参数注入 `sampleRate`、`supportsRealtime`、`openTranscription`、`transcribeFile`，通过 `registerSpeechOutput` 第三个参数的 `synthesizeSpeech` 适配 TTS 和设置内试听。适配器接收 `SpeechConnection` 与取消信号，流式实现返回 `TranscriptionStream`，必须响应取消。SDK 继续负责已认证路由、调用者隔离、分块限制和会话清理。图片生成保留在图片插件的 provider handler；Agent 工具也应复用同一套下游适配器。
