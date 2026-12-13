# 自动唤醒

> **已归档，不再维护。** 本插件已并入 [dsh-soda-session-keeper](https://github.com/Ambulr/dsh-soda-session-keeper)，请改用新项目；本仓库仅作存档保留。

[English](README.md) | **中文**

按会话独立开关。会话空闲够久时，插件用 `agent.followup()` 把它唤醒一次，由模型自行判断是否需要发言或继续工作。

DSH 默认只在收到用户输入时才运行。本插件补上「无输入也能开始一轮」的通道，并且可以逐个会话决定开不开。

没有全局总开关：插件装不装由 DSH 插件管理器决定；新会话一律默认关闭，用对话框工具行的按钮单独开启。

## 功能

- **按会话独立开关**：工具行按钮控制当前会话；开启的会话在左侧会话列表行尾显示小圆点。
- **行为模式**：`只说话` 仅输出文字；`可操作` 允许读取文件、执行命令、修改内容。
- **手动触发**：设置页「立即触发一次」不受间隔与每日上限限制，用于验证配置。
- **模型工具 `auto_wake_set`**：让模型开关**当前会话**的自动唤醒，只接受 `enabled`，会话 id 从执行上下文自取；用于外部入口（如 QQ 机器人自定义菜单）发一句指令就能开/关，且不暴露任意会话 id。

## 实现方式

| 部分 | 做法 |
|---|---|
| 唤醒 | `ctx.agents.list()` 取实时 agent，判 `status === 'idle'` 且该会话开关开启后调用 `agent.followup(message)` |
| 空闲判定 | 定时检查；非 idle 时持续刷新「最后活动时间」，转 idle 后该时间停止更新，差值即空闲时长 |
| 工具行按钮 | 注册在 `conversation.input.left`，从 slot props 读取当前 `sessionId` |
| 会话栏标识 | 注册在 `sidebar.session.row.trailing`，按 `sessionId` 查开关状态 |
| 设置面板 | 注册在 `settings.section` 与 `plugins.bundle.config` |
| 数据 | Host 半在 DSH webServer 上挂 `/dsh-auto-wake/state` 与 `/dsh-auto-wake/config`；Client 端共享一份轮询 |

## 安装

```bash
dsh plugin install <本目录>
```

或以 `plugin_manager install_bundle` 安装到当前 profile。

## 配置

见 [docs/DETAIL.md](docs/DETAIL.md)。配置文件位于 `~/.dsh/dsh-auto-wake.json`（存在 `DSH_HOME` 时使用该目录）。

## 测试

```bash
node test.mjs
```

用假 `ctx` 与假 agent 驱动真实 `Proactive` 类，通过偏移 `Date.now` 模拟时间推进，覆盖会话开关、新会话默认关闭、多会话选择、间隔、空闲门槛、子代理跳过、每日上限、手动触发与路由挂载，共 28 项。

## 已知限制

- 仅处理主会话，跳过子代理。
- 不会创建新会话；没有已开启的会话时不触发。
- 每次唤醒均为一次完整模型请求（携带该会话历史），间隔不宜过小。
- 「今日已触发次数」与空闲起点保存在内存中，DSH 重启后重新计算。
- 唤醒消息在会话中以用户角色消息呈现，来源标记为 `proactive`。

## 许可

MIT
