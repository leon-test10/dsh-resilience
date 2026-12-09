# DSH 会话恢复 · DSH Session Recovery

`dsh-resilience` 在 DeepSeek Harness 中结合 DSH Loop Guard 的循环检测和 Auto Continue 的会话恢复能力。检测和恢复共用一个调度器。

- **单次生成**。实时检测推理和正文中的逐字复读、固定周期重复和短语重排。默认沿用上游通用判据，额外的短句规则可以单独开启。
- **连续模型调用**。检测连续只有推理却没有正文或工具调用，以及连续复述同一段推理。可设置记录提醒、纠偏或终止，也有单独的重复工具调用检测。
- **故障恢复**。处理可恢复的网络错误、超时、限流、输出触顶、空回合及宿主重启造成的中断。支持退避、次数上限、每会话的暂停和恢复，以及可选的自主循环。公网 DNS 连通性探测默认关闭，可按环境启用。
- **同一回合内恢复**。流内复读命中后正常收尾当前调用。先尝试完成一个可验证的下一步，再次复读或仍无产出时，尝试交付已有成果。已确认的纯复读推理从下一次模型请求的上下文中省略，原始会话事件、正文和工具结果保留。仍然无新产出时显示暂停状态，等待用户接管。用户手动停止、有新指令排队或工具结果尚未确认时，暂停自动恢复。

## 安装

从 GitHub Releases 下载 `dsh-resilience-0.2.1.tgz`，在 DSH 的「插件 → 添加插件」选择本地压缩包。文件已包含构建产物，沿用现有 DSH 宿主提供的依赖。设置页中的插件名为「会话恢复」。[GitHub Releases](https://github.com/leon-test10/dsh-resilience/releases)

桌面安装请使用桌面客户端内的插件管理器。使用 DSH Web 命令行时可执行：

```sh
dsh plugin --profile web add ./dsh-resilience-0.2.1.tgz
```

声明的宿主范围为 `>=0.2.1-rc.2 <0.3.0-0`。本地压缩包不需要在员工电脑编译。DSH 安装器仍可能解析已有 profile 的依赖，能否在完全断网的既有配置中安装取决于该配置的依赖缓存。

## 验证拦截与调整设置

输入框旁的「仅故障恢复」会启用恢复和检测。发生流内截断时，可以在「会话恢复 → 状态与日志」查看「循环打断」计数和最近的恢复记录。会话内的插件提示显示当前是在推进下一步、交付可用成果还是等待接管。详细宿主日志会记录触发的检测规则。

会话恢复设置页提供故障恢复、自主循环、暂停和通知设置。循环检测的高级参数可通过对应 DSH 配置写在插件项的 `config.loopDetection` 下。常用设置如下。

| 参数 | 默认行为 |
| --- | --- |
| `escalate` | `steer`，向连续重复的模型调用插入纠偏。可选 `warn`（记录提醒）或 `cancel`（取消当前轮） |
| `maxThinkingSteps` / `maxFires` | 连续调用阈值为 3，每个运行中的会话最多触发 4 次跨调用干预 |
| `breakCorrection` / `resumeAfterBreak` | 两项默认开启。允许在同一回合内分别尝试推进任务和交付已有成果。关闭 `breakCorrection` 时仅尝试一次普通继续 |
| `shortPhraseLoop` | 默认关闭。可显式开启额外的短句复读检测 |

`loopDetection` 同时支持上游的相似度、周期、重复长度与短语集中度参数。字段的默认值见 [检测配置源码](src/shared/loop-detection.ts)。

查某次生成是否本应触发时，可用 Node.js 24 或更新版本，在本地重放原始会话 `session.v4.jsonl` 或 `session.v4.jsonl.zstd`。导出的聊天 Markdown 无法还原流内事件。

```sh
npm run analyze -- /path/to/session.v4.jsonl.zstd
```

## 开发

```sh
npm ci --ignore-scripts
npm run build
npm test
npm ci --ignore-scripts --prefix tests/fixtures/dsh-0.2.2-rc.1
npm ci --ignore-scripts --prefix tests/fixtures/dsh-0.2.3-alpha.4
npm run test:runtime
npm pack --ignore-scripts
```

新加的宿主测试使用官方 DSH 组件和本地模拟模型，不请求模型服务。上游许可证和所用提交见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。项目采用 MIT 许可证。
