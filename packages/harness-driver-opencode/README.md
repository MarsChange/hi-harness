# OpenCode Driver

OpenCode 1.x uses the HTTP API and native plugin bridge. For a local OpenCode 2.x CLI, the Runtime launches `opencode acp` and uses the session’s HTTP MCP server for hi harness tools. Each account and agent has a separate workspace and native data directory.

## 边界与接入

原生实现遵循 [DriverPort 接入协议](../harness-adapter/driver-api.html)。本包的 hi harness 依赖只有 `@hi-harness/harness-adapter`。

原生配置与插件契约由本包的 `./contract` 定义。构建 Adapter 时选择本实现。应用通过 [Adapter 领域 API](../harness-adapter/api.html) 创建和释放实例。`describeCapabilities` 声明原子支持、约束与配置作用域；接口存在或原生连通不证明所有能力可用。具体差异见 [原生适配说明](../harness-adapter/adapters/README.md)。

## 验收

[插件单元测试](tests/native-plugin.unit.test.mjs)验证工具参数、钩子和原生调用身份。[会话单元测试](tests/session.unit.test.mjs)验证释放及配置指纹。[HTTP 集成](tests/execution.integration.test.mjs)通过本机服务核对丢弃响应后按原生 parent ID 找回结果和只派发一次。 独立原生环境与执行命令见 [Harness 共同验收](../harness-adapter/README.md#共同验收)。

With OpenCode 2.x on the Runtime host, run the [ACP conversation test](../../tests/harness/opencode-v2.native.test.mjs) from the repository root after building:

```sh
HH_NATIVE_OPENCODE_V2=1 node --import ./scripts/dev/distribution.mjs --test tests/harness/opencode-v2.native.test.mjs
```

The tests connect the installed CLI to a loopback model provider, switch an existing conversation from DSH to OpenCode, change models, read a history reference and resume after a Runtime restart. They also check saved default reasoning settings against the native MiMo model, fork a native session, verify token accounting, generate a sidechat title, recover a completed native child task, and exercise provider quota errors.

A declarative 2.x profile uses `kind: "opencode"`, `transport: "acp"`, a working `directory`, a dedicated `home` for native state and credentials, and a `scope` containing the tenant, account, and agent IDs. Set `command` to pin an executable. Without it, the Runtime discovers a compatible installed 2.x CLI. The managed connection creates its own scoped home automatically.
