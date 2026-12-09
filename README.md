# DSH 会话恢复 · DSH Session Recovery

`dsh-resilience` 在 DeepSeek Harness 中结合 DSH Loop Guard 的循环检测和 Auto Continue 的会话恢复能力。检测和恢复共用一个调度器。

- **单次生成**。实时检测推理和正文中的逐字复读、固定周期重复和短语重排。连续裸 `Let me` 或少量相同短句反复交替时也可触发。每条 `Let me …` 都有不同内容时，短语规则不会触发。
- **连续模型调用**。检测连续只有推理却没有正文或工具调用，以及连续复述同一段推理。可设置记录提醒、纠偏或终止，也有单独的重复工具调用检测。
- **故障恢复**。处理可恢复的网络错误、超时、限流、输出触顶、空回合及宿主重启造成的中断。支持退避、次数上限、每会话的暂停和恢复，以及可选的自主循环。公网 DNS 连通性探测默认关闭，可按环境启用。
- **截断后续跑**。默认去掉已识别的重复片段，保留原任务和已完成的工具结果，带着纠偏消息尝试续跑一次。再次陷入流内复读、用户已经手动停止或有新消息、工具结果仍未确认时，本次自动续跑会结束或让位给用户。

## 安装

从 GitHub Releases 下载 `dsh-resilience-0.2.0.tgz`，在 DSH 的「插件 → 添加插件」选择本地压缩包。文件已包含构建产物，沿用现有 DSH 宿主提供的依赖。设置页中的插件名为「会话恢复」。[GitHub Releases](https://github.com/leon-test10/dsh-resilience/releases)

桌面安装请使用桌面客户端内的插件管理器。使用 DSH Web 命令行时可执行：

```sh
dsh plugin --profile web add ./dsh-resilience-0.2.0.tgz
```

声明的宿主范围为 `>=0.2.1-rc.2 <0.3.0-0`。本地压缩包不需要在员工电脑编译。DSH 安装器仍可能解析已有 profile 的依赖，能否在完全断网的既有配置中安装取决于该配置的依赖缓存。

## 验证拦截与调整设置

输入框旁的「仅故障恢复」会启用恢复和检测。发生流内截断时，可以在「会话恢复 → 状态与日志」查看「循环打断」计数和最近的续跑记录。宿主的原始会话包含 `dsh-resilience:reasoning-loop` 或 `dsh-resilience:output-loop` 截断原因，详细日志会记录触发的规则。连续模型调用的纠偏会写入会话过程。

会话恢复设置页提供故障恢复、自主循环、暂停和通知设置。循环检测的高级参数可通过对应 DSH 配置写在插件项的 `config.loopDetection` 下。常用设置如下。

| 参数 | 默认行为 |
| --- | --- |
| `escalate` | `steer`，向连续重复的模型调用插入纠偏。可选 `warn`（记录提醒）或 `cancel`（取消当前轮） |
| `maxThinkingSteps` / `maxFires` | 连续调用阈值为 3，每个运行中的会话最多触发 4 次跨调用干预 |
| `breakCorrection` / `resumeAfterBreak` | 两项默认开启。流内截断后附加纠偏说明，最多自动续跑一次 |
| `shortPhraseLoop` | 默认开启额外的短语复读规则 |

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
