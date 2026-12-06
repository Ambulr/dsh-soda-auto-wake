# auto-wake

[English](README.md) | **中文**

按会话独立开关的空闲唤醒插件。某个会话开着、并且空闲够久时，插件用 `agent.followup()` 把它唤醒一次，由模型自行判断要不要发言或继续做事。

DSH 默认只在收到用户输入时才运行。本插件补上另一半：会话可以自己开始一轮——但只有你明确开启的那些会话才会。

## 功能

- **按会话独立开关**：每个会话各管各的。新会话默认关闭，在对话框工具行的按钮上单独开启。
- **状态一眼可见**：关闭时是空心圆点 + 灰色文字；开启时整颗胶囊变成品牌色淡底、实心圆点、品牌色加粗字。开启的会话还会在左侧会话列表行尾显示一个小圆点。
- **两种行为模式**：`只说话` 仅输出文字；`可操作` 允许读取文件、执行命令、修改内容。
- **手动触发**：设置页的「立即触发一次」不受间隔与每日上限限制，用于验证配置。

## 安装

```bash
dsh plugin install <路径或包名>
```

或以 `plugin_manager` 的 `install_bundle` 安装到当前 profile。

## 使用

1. 打开一个会话。
2. 点对话框工具行里的「自动唤醒」按钮（在权限模式控件旁边）。
3. 不再操作，空闲满设定时长后它会被唤醒一次，模型随即回应。

插件页（**设置 → 自动唤醒**，或插件详情页的配置卡片）放全局调参：触发间隔、空闲门槛、每日上限、检查间隔、行为模式，以及逐个会话的开关列表。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `sessions` | `{}` | 会话级开关，`sessionId -> true`。不在其中即为关闭 |
| `mode` | `act` | `talk` = 只说话；`act` = 可读取、执行、修改 |
| `intervalMin` | 30 | 两次唤醒之间的最小间隔（分钟） |
| `idleMin` | 10 | 会话需空闲满该时长才会触发（分钟） |
| `maxPerDay` | 8 | 每日唤醒上限（所有会话合计），本地零点重置 |
| `tickSec` | 20 | 条件检查间隔（秒），只影响判定精度 |

配置写入 `~/.dsh/dsh-auto-wake.json`（设置了 `DSH_HOME` 时使用该目录）。`cordis.patch.yml` 中的值作为基线。

## 怎么实现的

| 部分 | 做法 |
|---|---|
| 唤醒 | `ctx.agents.list()` → 过滤 `status === 'idle'` 且该会话已开启 → `agent.followup(message)` |
| 空闲判定 | 轮询：非 idle 时持续刷新「最后活动时间」，转 idle 后停住，差值即空闲时长 |
| 工具行按钮 | 注册在 `conversation.input.left`，从 slot props 读当前 `sessionId` |
| 会话栏标识 | 注册在 `sidebar.session.row.trailing`，按 `sessionId` 查开关 |
| 设置面板 | 注册在 `settings.section` 与 `plugins.bundle.config` |
| 数据 | DSH webServer 上的同源路由 `/dsh-auto-wake/state` 与 `/dsh-auto-wake/config`；客户端共享一份轮询 |

唤醒消息会写入会话历史，用户同样可见：

```
【自动唤醒 · 21:40】会话已空闲 14 分钟，这是今天第 3 次自动唤醒，不是用户发来的提问。
当前允许：读取文件、执行命令、修改内容，也可以仅输出文字。
有想说的就说，有想做的就做；没有需要处理的事，简短说明一句即可，不必凑内容。
```

## 限制

- 只处理主会话，跳过子代理。
- 不会创建新会话；没有已开启的会话时不触发。
- 每次唤醒都是一次完整模型请求（携带该会话历史），间隔别调太小。
- 「今日次数」与空闲起点保存在内存里，DSH 重启后重新计算。
- 唤醒消息以用户角色消息呈现，来源标记 `proactive`，暂无独立卡片样式。

## 开发

```bash
node test.mjs
```

用假 ctx 与假 agent 驱动真实的 `Proactive` 类，通过偏移 `Date.now` 模拟时间推进。28 条断言，覆盖会话开关、空闲门槛、间隔、每日上限、子代理跳过、手动触发与路由挂载。

## 许可

MIT

## 作者其他项目

- [dsh-soda-download-radar](https://github.com/Ambulr/dsh-soda-download-radar) — DSH 下载进度雷达
- [dsh-soda-todo-nag](https://github.com/Ambulr/dsh-soda-todo-nag) — todo 纪律守卫
- [dsh-soda-restore](https://github.com/Ambulr/dsh-soda-restore) — 记忆自检、会话归档、版本对账
- [dsh-soda-authoring](https://github.com/Ambulr/dsh-soda-authoring) — 插件与 skill 制作手册
