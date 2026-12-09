# DSH 会话恢复 · DSH Session Recovery

`dsh-resilience` 在 DeepSeek Harness 中实时拦截推理复读，并用同一个恢复队列处理正文循环、重复工具调用和意外中断。

- 推理中反复输出 `Let me write.` 等短句时，插件按重复模式判断，并在当前生成过程中截断。续跑会保留原任务和已完成的工具结果，清理已识别的复读推理，并提示模型换一种方式推进。它会尝试续跑一次，再次陷入推理循环时停止。
- 手动停止会话、已有用户消息在等待，或推理截断时上一项工具的结果还未确认，都会阻止自动续跑这次推理。
- 可恢复的网络错误、超时、输出触顶和空回合仍走会话恢复策略。可设置宽限时间、退避和次数，也可在输入框旁暂停当前会话。公网 DNS 连通性探测默认关闭，便于办公网部署。

## 安装

从 [GitHub Releases](https://github.com/leon-test10/dsh-resilience/releases) 下载 `dsh-resilience-0.1.1.tgz`，在 DSH 的「插件 → 添加插件」选择本地压缩包。文件已包含构建产物，沿用现有 DSH 宿主提供的依赖。建议在同一个配置中只启用一套循环守卫或自动续跑机制。设置页中的插件名为「会话恢复」。

桌面安装请使用桌面客户端内的插件管理器。使用 DSH Web 命令行时可执行：

```sh
dsh plugin --profile web add ./dsh-resilience-0.1.1.tgz
```

声明的宿主范围为 `>=0.2.1-rc.2 <0.3.0-0`。本地压缩包不需要在员工电脑编译。DSH 安装器仍可能解析已有 profile 的依赖，能否在完全断网的既有配置中安装取决于该配置的依赖缓存。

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
