# 运行时支持

hi harness 随包提供以下驱动，使用前分别核对它们的运行条件。

## 桌面端选择

Codex 可以复用本机已就绪的环境。Pi 驱动连接服务主机上兼容的 Pi CLI，同时需要可访问的模型。OpenClaw 需要连接 Gateway。使用 OpenCode 时，点击**设为 Runtime** 即可连接服务主机上默认的 OpenCode CLI。在单用户本地桌面环境中，还会复用该系统用户已有的 OpenCode 登录和配置。

## 可用操作

被构建选中意味着驱动可配置。某个会话支持哪些操作，要查询当前运行时返回的能力。集成依赖某个操作之前，请先核对。

## 随包提供的驱动

| 驱动        | 使用方需要提供                                                 | 参考模块                              |
| ----------- | -------------------------------------------------------------- | ------------------------------------- |
| Codex       | 能正常运行的 Codex 环境和目标账户的认证。                      | `packages/harness-driver-codex`       |
| Pi          | 服务主机上的兼容 Pi CLI，以及可访问的模型。                    | `packages/harness-driver-pi`          |
| OpenClaw    | 可访问的 Gateway，以及集成需要的智能体或配置档绑定。           | `packages/harness-driver-openclaw`    |
| OpenCode    | 服务主机上的兼容 OpenCode CLI，或已配置的服务地址。            | `packages/harness-driver-opencode`    |
| Antigravity | 已安装的 Antigravity CLI（`agy`）及已有登录或 Gemini API Key。 | `packages/harness-driver-antigravity` |
| Claude Code | 服务主机上已有或由 Runtime 安装的 `claude` 及其登录凭据。      | `packages/harness-driver-claude-code` |
| Gemini CLI  | 已安装的 Gemini CLI（`gemini`）及已有登录或 Gemini API Key。   | `packages/harness-driver-gemini`      |

构建选择见 `distributions/public/harness.build.json`。针对实际使用的会话和运行时版本，检查当前驱动的能力响应。

## Antigravity 和 Gemini CLI 凭证

管理员可以在**设置 → Runtime** 中分别为两个 CLI 保存 Gemini API Key。运行服务会先用新密钥查询 Gemini 模型目录，验证失败时保留原密钥。要确认模型能否回复，请使用对应的 Runtime 发送一条消息。

Antigravity 在临时目录中验证密钥，聊天时沿用主机上的权限规则和会话记录。验证和使用密钥都不会更改主机保存的 CLI 登录方式。Gemini CLI 在使用已保存的密钥时采用独立的设置和会话目录。如需自定义模型目录的请求地址，请为 Antigravity 设置 `GOOGLE_GEMINI_BASE_URL`，为 Gemini CLI 设置 `GEMINI_API_BASE_URL`。

保存、更换或清除密钥后，该 CLI 的新连接都会使用更新后的凭证，包括指定了可执行文件路径的配置。清除密钥会恢复原来的 CLI 环境，另一个 CLI 不受影响。没有保存密钥也可以沿用已有的 CLI 登录。设置页无法确认时会显示“CLI 登录状态未验证”。
