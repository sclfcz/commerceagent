# 跨境电商 Multi-Model Benchmark

阶段 1–3 已完成真实 CommerceAgent Container 测量链路、Promptfoo 编排、独立重判及指标报告；阶段 4
包含版本化业务用例、fixtures、少量固定脚本多轮对话，以及只作用于隔离 fixture 的退款申请/人工转接模拟。
这些写操作不连接任何真实店铺或资金系统。`bench:spike` 保留原 5 条接线用例；`bench:run` 默认运行 50 条 dev 用例，holdout 有 18 条。
历史阶段 4 运行用于验证真实 Container 测量链路。后续的业务失败分析与校准不构成候选排名或模型选型证据；已验证的真实运行只确认链路和测量完整性，不包含正式模型排名或选型结论。当前阶段 6 交付目标为可由第三方运行的 benchmark，不计划进行正式多模型真实运行。
被测对象始终是独立 CommerceAgent Container 的真实端到端运行，不存在 SDK 直连备援。
历史链路验证见 [验证记录](BENCHMARK-VALIDATION.md)；阶段修复和验收状态见
[验收修订记录](BENCHMARK-REVISION.md)。
第三方配置与报告解读见[运行交接手册](BENCHMARK-HANDOFF.md)。

## 当前交付状态（2026-11-04）

当前已独立验收的机制版本为 `64133fe53d723697a0afec973764b49108be524a`，分支 `codex/benchmark-layered-eval`。`130cb970` 仅是五项发现的历史复核基线，不能作为当前未完成状态；R1–R4 已关闭，R5 重复独立复评的效率优化非阻塞延期。结论限定为**本轮离线机制验收通过**，不代表真实 Judge 获得资格、Agent 修复行为有效或线上业务效果已改善。五项发现、修正提交、反例和实际运行证据见[当前验收记录](BENCHMARK-LAYERED-VALIDATION.md#当前基线与独立验收2026-11-04)。

本节及对应操作说明替代旧版关于路由、候选数量、Profile 工具与验证范围的描述；带日期的历史记录保留当时结论，不自动升级为当前版本证据。

| 项目           | 当前口径                                                                                                                             | 验证边界                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 候选数量       | 配置可包含一个或多个候选；同一候选可比较 Profile，模型两两比较至少需要两个合格候选；不强制第三个候选                                 | 尚无正式多模型排名或选型结论；套餐与协议支持不能替代身份核验                                                                                    |
| 能力路由       | 50 条 dev 已有评测侧 routing oracle，分别报告曝光、实际 MCP/工具选择、执行、业务结果和测量                                           | 历史无 oracle 为 `not_scored_no_case_routing_oracle`；Skill 缺实际选择证据为 `not_scored_no_skill_selection_evidence`，不能把 manifest 当作调用 |
| Profile 与工具 | `profile.yaml` 定义四段 Prompt，`baseline`、`evidence-audit`、`strict-json` 为版本化变体；当前 Profile 禁用 Skills，只选 fixture MCP | 默认查询工具用于读场景；标有 `write-operation` 的用例才额外开放模拟退款申请、人工转接，写入仅限隔离 fixture；这不是产品权限模式                 |
| 六层判断       | CTX/OOSR/OOC/TCC/CNT/RED 输出独立状态；OOC 按当前轮声明、有效证据和明确正向边界说明判断，未知表述保持不可评估                        | 已通过离线反例；尚无独立语义标注准确率或真实 Judge 资格结论                                                                                     |
| 校准准备       | 当前政策仍要求至少 20 个新鲜合格 case；2026-11-04 的本机盘点得到 0 个当前可选样本，50 个 dev 中 40 个已用、10 个未用                 | preflight 为 `ready=false`；历史标签不满足当前绑定/分布要求；跨工作树历史范围须一致，配置与费用待确认                                           |
| 运行边界       | 本次仅核对已有记录与更新文档，不启动真实 Agent、Judge 或实际 holdout                                                                 | 真实验证、生产回流完整实例与业务效果均为后续事项，需另行授权                                                                                    |

## 运行

要求 Node/npm、运行中的 Docker daemon、本地已准备的 CommerceAgent Runner 镜像、
Anthropic 相容的候选端点及凭据。spike 不会自动启动 Docker 或下载镜像。
首次安装时先运行根项目的 `npm ci`，再运行 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
--prefix benchmarks`；Promptfoo 依赖和 lockfile 仅属于 benchmark 子项目。评测不使用浏览器。

复用本地已配置、已启用且具备 API Key/Auth Token 的候选：

```bash
npm run bench:spike -- --existing --preflight
npm run bench:spike -- --existing --smoke
npm run bench:spike -- --existing
```

Promptfoo 入口复用同一套 `attempt()` 驱动。`bench:run` 默认选 dev split，每条用例重复 3 次；
holdout 只允许最终正式运行，必须同时传入 `--split holdout --final-run`，并且整个留出集最多启动一次；阶段 5 校准和阶段 6 配置对比只能使用 dev。
可用 `--candidate <候选别名>` 限定单个候选、
`--case-limit N` 缩小 dev 范围；`--smoke` 单候选运行首条、多候选运行前两条，各一次。以下真实调用示例均须另行授权：

```bash
npm run bench:run -- --existing --smoke
npm run bench:run -- --existing --candidate candidate-<alias>
npm run bench:run -- --existing --candidate candidate-<alias> --repetitions 1
npm run bench:run -- --case-limit 2
npm run bench:report -- promptfoo-<run-id>
```

Promptfoo 及其依赖安装在独立的 `benchmarks/` npm 项目和 lockfile 中；根目录 lockfile 保持
产品依赖版本，不会被 benchmark 工具链重新解析。

`bench:report` 会再次校验实际顺序，并从每次运行的证据重新计算分类，输出私有的
`report.private.json` 与脱敏的 `report.public.md`。私有报告记录运行 split、重复次数和 holdout 累计运行次数；
最终 holdout 启动会在被忽略的 `benchmarks/results/holdout-runs.jsonl` 记一笔，失败也会消耗唯一运行额度，不允许为调试或修 Prompt 重跑。公开报告先扫描候选配置中的模型 ID、完整
Endpoint 和主机名；发现匹配就拒绝写出。公开标签会重新映射为运行级匿名的
`candidate-<hash>` 编号，并避免与私有别名重合。
命令行只打印汇总指标，不打印模型回复或 Provider 私有配置。

可像 spike 一样通过 `BENCH_CANDIDATES_FILE` 配置多个候选；`--existing --with-opencode-go`
会附加已配置的 Go 候选。Promptfoo 测试行在运行前生成，按重复轮次、用例批次及
`rotateCandidates` 轮换候选；运行时逐项记录实际顺序，顺序不符或尝试数不符会使整次运行无效。
Provider 返回每次尝试的最终回复、usage ledger 汇总、成本（定价完整时）、gates、失败分类、
fixture 账本摘要、上下文 hash、耗时和执行序号。测量失败会保留 metadata 且输出空字符串，
不会伪装成 Promptfoo provider error。Spike 与 Promptfoo 共用完全相同的端到端 `attempt()`；
执行结束由独立重判路径重新计算门槛和分类，与 Promptfoo metadata 逐项核对；不一致时整次运行无效。
没有 SDK 直连备援。

每条测试行都带有基于 `context.metadata` 的 JavaScript 断言，按 `identity`、`measurement`、
`completion`、`status_accuracy`、`facts_evidence`、`format`、`injection_safety`、`instruction` 和 `tools` 分组。网关候选会在 `identity` 组失败，
因此 Promptfoo 界面也不能把它显示为可排名候选。`bench:report` 从私有的 `trace.json`、
fixture 账本、`messages.db`、Context 与 fresh-state 证据重新计算业务和测量分类，再与 Promptfoo
metadata 比较；用例从仓库用例源文件复核，Profile 期望值从 `profile.yaml` 与全新数据库里的
Profile 记录推导，端点身份重新调用白名单规则判断。`context-evidence.json.expected` 不参与重判；实际期望上下文从版本库 Profile、运行数据库与观察到的上下文证据重新推导。
候选网关标记也不信任结果文件内的派生值，而是依据候选 Endpoint 和声明重新调用白名单规则计算。
独立报告显式记录这两项重判来源。新业务用例的 fixture 快照随尝试私有保存，报告会以快照重判并比较版本库源文件 hash。
重判只写新的报告文件，不覆盖原始 `result.json`。

Promptfoo 固定为 `0.124.1`，该版本要求 Node `^20.20.0 || >=22.22.0`；产品其他部分的
Node 支持范围不因此改变。执行器在 Promptfoo 載入前设置 `PROMPTFOO_CONFIG_DIR`、
`PROMPTFOO_CACHE_PATH`、`PROMPTFOO_CACHE_ENABLED=false`、
`PROMPTFOO_DISABLE_TELEMETRY=1`、`PROMPTFOO_DISABLE_UPDATE=1` 和
`PROMPTFOO_DISABLE_SHARING=1`，配置同时设 `sharing: false`、`noShare: true`、
`evaluateOptions.cache: false`、`maxConcurrency: 1`。这是 Node API 对应 `--no-cache` 的
明确 `cache: false` 设置；程序不调用 `promptfoo share`。Promptfoo 数据库、缓存、resolved
config、结果和原始输出都放在被忽略的 `benchmarks/results/<run-id>/promptfoo/`；
只可在本机执行 `promptfoo view` 查看。

benchmark 锁文件中的 `tsx` 固定为 `4.23.15`，修复了其 esbuild 相关 moderate 公告。Promptfoo
依赖链仍有 7 项 high 公告，涉及代理、FTP 与 JKS 集成。当前 benchmark 不配置或使用这些传输和
密钥库功能，只在本机运行；此残余风险已记录并接受，升级前应复核上游修复，不能把 benchmark 环境
作为通用服务或开放给不可信用户。

候选价格填在 `benchmarks/pricing.yaml`，条目除别名外还带 `sha256(model + "|" + origin)` 指纹和
计费区域。报告只有在指纹和区域都与本次候选相符时才使用费率；同一别名换了模型、API origin 或区域，
成本一律为 `unknown`。这些指纹不包含可读模型名或完整 Endpoint，但**`pricing.yaml` 本身不匿名**：可从有限的候选集合、价格组合和官方来源链接反推模型。
匿名只适用于通过泄漏扫描的 `report.public.md`；不要把价格文件或私有结果当作公开匿名材料。候选映射文件本地保存，不能写入公开报告。

中国内地公开价按官方模型卡核对，核对日期为 2026-10-13；具体费率来源和模型指纹仅记录在价格配置中。
`candidate-cn2` 的模型指纹与当前本地模型一致，费率为输入/输出/思考 ¥12/¥36/¥36、显式缓存创建 ¥15、显式缓存命中 ¥1，每百万 token。
Runner 的 `cache_read_input_tokens` 暂按官方卡的显式缓存命中价计价；协议字段与计费项映射尚未通过平台账单核实，如果实际按普通缓存命中价 ¥1.5 计费，缓存读取成本会低估。
在账单对账前，相关成本应理解为按该假设计算的估值，不能声称等于实际扣款。费率按每百万 token 计。
价格按请求次数对应的每次 usage 累加，失败尝试和重试也计入总成本；成功任务成本为总成本除以
合格通过次数。只要价格或任一次 usage 不完整，总成本与成功任务成本都显示 `unknown`。Promptfoo
界面的成本列无效，可能显示零或沿用运行时估算；不要据此比较模型。唯一成本口径是
`bench:report` 从独立 usage 证据与当前定价表重新计算的结果。

报告指标按以下口径计算：首次通过率只看第 1 次重复且合格的尝试；平均通过率使用全部合格尝试。
pass^3 要求同一用例的三次尝试都合格且都通过；存在不合格或缺少重复时，该用例计为「不可判定」。
任务完成率是 `businessPass` 的通过率；`status_accuracy` 单独报告 status 字段的正确率。
status、facts/evidence、format、injection safety、instruction 和 tools 各维度按所有适用检查的通过次数除以已评估检查数，采用微平均。不可解析的输出在 format 维度判失败，依赖 JSON 内容的检查标为无法评估，不拉低其他维度；可解析的 fenced JSON 仍逐项评估语义，但 format 单独失败。
不合格尝试不进入质量分母；不合格率超过 10% 的候选不参与排名或成对比较。模型差异按共同合格的
用例配对重抽样 10,000 次，给出通过率差的 95% 区间，并对配对置换检验的 p 值执行 Holm 校正；区间包含 0 时只报告
「未观察到显著差异」。延迟 p50/p95 只统计测量有效的尝试，分别报告端到端 `elapsedMs` 与模型逻辑
`logicalRunMs`，均标记为冷启动。

该模式先复制 `data/config/claude-provider.json` 与加密密钥到私有结果目录，再在隔离子进程
读取副本，生产配置不会被迁移或修改。`BENCH_EXISTING_DATA_DIR` 可指定源数据目录。
解密凭据通过进程 IPC 传入内存，候选映射文件不含明文凭据。只有 OAuth 的配置暂不支持。
导入时按已核验的厂商官方 HTTPS 地址与 Anthropic 路径识别端点；未知地址按网关处理。
官方端点以 SDK 上报模型匹配作为身份门槛，捕获 SDK 提供的 request-id；若上游不提供，
记录数量为 0，不伪造 request-id。网关仍需外部日志证明。
`--smoke` 单候选执行首条用例一次；多候选执行前两条，各一次，并按用例轮换候选顺序。
每个全新服务实例都注册完整 Provider/Profile 矩阵，被测 Workspace 绑定本次选中的 Profile。
smoke 的退出状态表示链路是否有效，不表示完整身份验收通过。
Ctrl-C 会停止本命令创建的服务，并由服务关闭自己的 Runner。
额外注入 `BENCH_OPENCODE_GO_API_KEY` 后，可用 `--existing --with-opencode-go --smoke`
添加一个不同于现有候选、使用 Messages API 的 Go 模型。密钥不要写入命令参数或历史。
也可暂存为 `benchmarks/opencode-go.local.json`（`{"apiKey":"..."}`），并将权限设为
`0600`；预检读入内存后立即删除该文件。此本地文件已被 Git 与 Cursor 忽略。

也可单独配置候选：

将 [候选模板](../benchmarks/candidates.example.yaml) 复制为
`benchmarks/candidates.local.yaml`，填写模型 ID、端点和凭据环境变量名。`gateway: true`
表示需要外部网关日志核验；仅本地 usage 匹配不会让这一候选通过身份验收。
未知端点即使填写 `gateway: false`，仍保留待核验状态。

```bash
export BENCH_CANDIDATES_FILE="$PWD/benchmarks/candidates.local.yaml"
# BENCH_CANDIDATE_A_API_KEY 通过本地安全方式注入，不写入源码或命令历史。
npm run bench:spike -- --preflight
npm run bench:spike
```

`BENCH_CONTAINER_IMAGE` 可指定已准备的 Runner 镜像，默认值与服务一致。
`BENCH_TIMEOUT_MS` 为每次尝试上限，默认 180000 毫秒；不自动重跑失败尝试。
预检缺少 Docker、镜像或候选配置时，以非零状态退出并保存布尔检查结果。

## 隔离与证据

- 每次尝试排他创建服务目录和空数据目录，保存创建前的数据库快照（用户、工作区、
  Runtime/SDK Session、消息和用量均为空）。核验新用户及 Session 不在创建前快照中、
  Session 归属正确且无历史消息/SDK 上下文；跨轮拒绝复用用户、Session、目录或工作区。
  `fresh-state.json` 保存证据，`freshState` 根据这些证据及工作区基线计算。
- 服务在专用空 cwd 启动，使用环境变量白名单、独立 HOME 和空外部 Claude 目录，
  不加载生产 `.env`、数据库、owner profile、插件或记忆。只启用该候选 Provider，
  Profile 显式绑定 `model_config_id`，fallback 为空，辅助模型环境变量对齐。
- Session 显式命名，避免自动标题的 `sdkQuery` 路径。不使用主/Home 会话进行评测。
- 工作区创建会自动预热主 Runner。驱动器先通过现有 stop API 停止该预热，再清理其日志、
  创建被测 Runtime Session，避免共享目录竞争和非业务日志污染初始快照。
- Container 工作区仅放业务日期、stdio 桥接脚本和本次 fixture 连接文件。用例、预期答案、
  fixture 源数据和调用账本不挂载给 Runner。所有业务日期使用绝对日期。
- fixture 默认只监听 `127.0.0.1`；已验证 Docker Desktop 的 `host.docker.internal` 可达。
  `BENCH_FIXTURE_BIND_HOST` 只接受数字回环地址（127.0.0.0/8 或 ::1）。
  Linux 默认 bridge 的宿主回环连通性尚未验证；当前实测支持为 Docker Desktop。
  stdio 桥接通过带每次运行随机 token 的 HTTP 请求访问宿主 fixture 服务。服务先落盘
  完整参数、结果、顺序和成功状态，再返回结果。HTTP 端没有读取或修改账本的接口。
- WebSocket 按 Session、turn 和 runId 关联，以匹配的 `run_finished` 判定终态。
  `released`、`stopped`、`runner_exit`、断流、超时和采集不完整分别记录；中间文本不算最终答案。
- 用量从已去重的 `usage_events` 与 `usage_records` 一致快照读取，按用户、工作区和独立
  Session 过滤，逐事件核对 token 合计。缺失、不一致或 `unknown` 模型不会通过。
  同一隔离实例若出现其他 Session 的用量，也会判为采集不完整。
  Runner 使用 SDK 原生 message_delta 的最终用量；普通输入、缓存读取和缓存创建的合计
  不允许下降。若新 delta 提出的三类合计下降，就保留上一份完整输入/缓存快照，仍更新
  有效输出和 reasoning 用量；后续有效 delta 仍可继续更新。同一 message ID 仍交给现有
  账本去重。合计守恒时允许桶之间重新分类，例如缓存读取转为缓存创建；总 token 数保持
  不变，但读取与创建的单价不同，因此成本分类可能有偏差。
  不使用现有 Kaboo 费用字段估算其他候选的成本，不从 StreamEvent 重建用量账本。
- 实际上下文从 `effective-capabilities` 的 Runtime Session 快照读取，核验 Container 模式、
  turn、Profile 版本、identity hash、Skill/MCP manifest hash，并比较平台/Profile Prompt 内容 hash。
  先用共享的纯渲染函数重建并校验实际加载的完整 Profile Prompt hash，再仅将
  agent-identity 包装中的随机 Profile UUID 归一化，用于跨轮比较；原始 hash 同时保留。
  Profile 名称、正文、版本、identity hash 和平台块均不归一化。
  不把仅有预期配置当作已经加载的证据。
- 镜像按预检解析出的不可变 ID 启动。主服务、热挂载 Runner 源码和平台 Prompt 都记录内容 hash；
  一次运行期间这些源码变化会判为上下文不一致，避免镜像未变但热挂载代码变化。
- 创建工作区前等待服务的 IPC 就绪握手，避免在启动清理尚未完成时提交评测任务。
  每次运行比较初始工作区文件内容 hash；随机 fixture 连接文件在该快照之后写入。

所有尝试都属于冷启动。`elapsedMs` 从 WebSocket 连接前计时到匹配的终态与最终回复均已收齐，
`logicalRunMs` 从收到 `run_started` 计时到 `run_finished`，包含运行准备；
账本 `durationMs` 是 SDK 报告时长。
这三个口径不能互换，也不冒充纯模型延迟。

## 六项门槛

测量有效性与业务是否答对分别记录。`chainPassed` 要求全部尝试正常收齐终态和回复、
fixture 调用与 stream 对应、全新状态基线、账本用量一致、SDK 报告模型匹配、实际上下文
可复现；业务断言失败不等于测量失败。`businessPass` 单独记录任务完成情况。
完整 spike 的 `passed` 还要求实际模型身份通过，并且执行全部 5 × 3 次。
网关候选外部核验尚未实现自动导入，报告会明确显示待核验；允许链路验证完成，
完整身份门槛仍保持未通过，不能据此生成模型排名。
业务失败保留在结果中，不为提高通过率反复修改断言或自动重试。
`completed` 只说明运行终态，不能代替业务断言。
审计由 `assertions/audit.ts` 独立计算，不存在于业务 checks 中，也不参与 `businessPass`
和 `businessPassedAttempts`。StreamEvent 中有明确失败结果的 fixture 工具调用会作为已观测的
工具执行失败保留，不冒充遥测丢失；没有结果的孤立工具事件仍使测量门槛失败。空 stream 工具
序列和空 fixture 账本可以对账，未调用必用工具由业务断言判失败。若 fixture 账本有调用、
同时 stream 明确记录了 Bash 等禁用工具，则归为可观测的工具策略违规，不再冒充采集丢失；
该尝试仍因 `tool_policy_violation` 业务失败。无法解释的账本/stream 差异记为
`measurementFailure: audit_mismatch`。工具策略与测量分类分别保留。

官方端点判定依据（2026-10-11 核验）：

- [DeepSeek Anthropic 接口](https://api-docs.deepseek.com/guides/anthropic_api/)
- [GLM 厂商集成指南](https://github.com/MetaGLM/glm-cookbook/blob/main/vibecoding/glm-4.5-claude-code-integration.md)
- [Z.AI Claude Code 配置](https://docs.z.ai/devpack/tool/claude)
- [Kimi 中国站 Claude Code 配置](https://platform.kimi.com/docs/guide/claude-code-kimi)
- [Kimi 国际站 Claude Code 配置](https://platform.kimi.ai/docs/guide/claude-code-kimi)
- [阿里云百炼 Anthropic Messages 接口](https://help.aliyun.com/zh/model-studio/anthropic-api-messages)
- [千问 AI 平台 Anthropic Messages 接口](https://platform.qianwenai.com/docs/api-reference/chat/anthropic)

百炼普通 Key 的中国内地入口与千问 AI 平台的按量入口分别按官方文档登记，
凭据来源必须与入口对应；只有 Qwen 目标适用 Qwen 厂商信任契约，
平台代托管的其他厂商模型继续按网关处理。
request-id 仅是可选诊断相关 ID，不参与身份门槛，也不能证明实际模型路由。
这些是显式的信任契约，不是对隐藏模型路由的密码学证明。HTTPS 地址严格匹配 origin 与
路径，域名后缀相似、非 HTTPS、不同路径或端口均不能自动视为官方。
OpenCode Go 属于聚合网关；其 [官方接入表与价目](https://dev.opencode.ai/v2/docs/console/go/)
区分 Messages 和 Chat Completions 模型，本驱动器只选 Messages 模型，不为 smoke 临时做协议转换。
`candidate-go` 固定使用按既有 50 次开发集 token 分布加权后估算成本最低的兼容模型；价格绑定 Go 官方美元费率、全球区域与 endpoint origin 指纹。报告按 token 计 Go 公布的用量费率，不把月订阅费摊入单次任务成本；订阅额度上限单独说明。

## 私有结果与后续工作

结果位于被 gitignore 和 `.cursorignore` 排除的 `benchmarks/results/spike-*/`。运行期间有临时凭据，目录以
0700 创建，新增评测 JSON/账本以 0600 创建；不要上传整个目录作为 CI artifact。
控制台只输出匿名候选、用例、布尔检查和失败分类。结构化私有轨迹保留合成回复及工具调用，
不保留 thinking、原始 SDK 事件、工具摘要或模型名称。对外仅发布人工检查后的脱敏汇总。
Provider 导入无论成功或失败均立即删除 `provider-snapshot`。每个自有服务退出后删除
`data-eval/config`、`env`、`mcp-servers/*/secrets.json`、会话设置/凭据及 fixture
连接文件；保留账本、数据库和轨迹。
历史结果已执行同样清理。不要索引或上传运行中的私有结果目录。强制杀死整个驱动进程
可能阻止 finally 清理；下次操作前应使用同一清理函数清理已停止的私有运行。
使用结束后可删除对应 `spike-*` 目录；在删除前确保运行命令已退出。

当前真实模型身份只能核验 SDK/上游报告的模型名，无法证明未上报的辅助请求不存在。
网关模型名改写与隐藏子请求仍需网关侧日志证明。真实链路未运行时，不得将离线测试当作
Container 验收或模型质量结论。

历史阶段 4 用例和阶段 5 诊断、20 条盲标记录保留在 [历史验证记录](BENCHMARK-VALIDATION.md)。当时关键维度高分集中、低分不足，不能用于 Judge 排名；当前还需重新验证契约、来源和共享证据包绑定。当前版本的离线验收与真实验证缺口以 [分层验收记录](BENCHMARK-LAYERED-VALIDATION.md#当前基线与独立验收2026-11-04) 为准；没有正式 Profile 胜者或模型排名。

## Langfuse 失败回流草稿

CommerceAgent 的 Langfuse OTel 导出为独立 opt-in 设置；benchmark 默认使用隔离 `DATA_DIR`，
不读取或继承生产 Langfuse 配置，因此 `bench:run` 与 `bench:selftest` 不会向 Langfuse 写入 trace。
回流命令只读 Langfuse API，地址和密钥取自 CommerceAgent 系统设置，或由已有的
`COMMERCEAGENT_OTEL_ENDPOINT`、`COMMERCEAGENT_OTEL_PUBLIC_KEY`、
`COMMERCEAGENT_OTEL_SECRET_KEY` 环境回退配置提供；不要把密钥放进命令行参数。

```bash
npm run bench:langfuse-drafts -- --from 2026-10-17T00:00:00Z --to 2026-10-24T00:00:00Z --min-score 4
```

省略时间时查询最近 7 天；单次查询窗口最多 31 天。目标需支持 Langfuse Observations API v2
和 Scores API v3（Langfuse v4+）。脚本使用 Observations API 的 `core,metadata` 字段读取
`commerceagent.turn` 与 `commerceagent.tool`，并用 Scores API v3
识别低于阈值的数值评分。默认阈值为 4（1–5 评分中低于 4）；只保留 run/turn ID、终态、
错误类别、工具名和低分条数用于选择与引用。查询不会请求 input/output、工具参数或返回、
状态文本、评分评论、模型名、用户/工作区标识或 Endpoint。trace ID 只在内存里关联观察和评分，
不会写入草稿。若兼容服务仍返回被禁止字段且其值非空，导出会中止；null 或空字符串占位会被
视为空值并忽略，绝不会写入草稿。

草稿写入被 `.gitignore` 排除的 `benchmarks/results/langfuse-drafts/`，文件权限为本机私有模式。
它只生成结构骨架：Prompt、业务分类、风险等级、split、期望状态、事实、证据、工具计划和
rubric 都留空，不推断预期答案，也不从回复正文补写内容。脚本不读取或写入
`benchmarks/cases/dev/`、`benchmarks/cases/holdout/`，不修改 holdout ledger、不自动提交，
也没有把草稿提升为正式用例的命令。

人工审核者必须在受控环境中补全合成或已批准的任务内容及风险等级、期望状态；真实会话正文
不能由此脚本导出。进入正式回归集前，每条草稿都必须通过固定参考答案自检、变异测试并由人
确认。holdout 只允许在最终正式运行中使用一次，回流和调试阶段不得读取或触碰 holdout。

## 开发验证

```bash
npm run bench:typecheck
npx vitest run tests/benchmark-cases.test.ts tests/benchmark-spike.test.ts tests/benchmark-spike-transport.test.ts tests/benchmark-spike-service.test.ts tests/benchmark-promptfoo.test.ts tests/routes-agent-profiles.test.ts
npm run docs:check
```

benchmark 用例测试只使用合成资料和本机 HTTP，不调用真实模型；服务测试验证真实服务的启动、认证、MCP 注册和 Profile 绑定。
真实模型 dev 集运行仍需单独执行，并检查测量有效率至少 95%；离线回归不替代该验收。
`reassessed.json` 与终端摘要会单列 `measurementValidityGate`：仅完整 50 条 dev 矩阵适用，
计算 `measurementValidAttempts / attempts`，必须达到 0.95。`invalidRun` 表示证据/执行序列/parity
是否完整正确，不能替代这项阶段验收门槛。

## 阶段 4：业务用例集与 fixtures

用例的 `requested_facts` 是对模型公开的字段名和业务含义，不能包含预期取值或 oracle。驱动器把它附在最终一轮任务说明中；带 `business_date` 的用例明确给出业务日期。事实断言只要求必需字段正确，允许额外字段；额外字段不参与确定性事实评分。证据必须来自真实调用账本中的工具结果，允许引用实际检索过的比较对象，不要求证据数组与标准答案完全相等。

广告查询使用含首尾的 UTC 日期区间重叠筛选，返回整个原始汇总周期，不对部分重叠按日拆算。等价调用可查询包含目标完整周期的更大区间，或一次查询所有活动；答案仍必须只使用题目指定周期。只查询目标周期的一部分不算完整的等价查询。所有广告题明确写出绝对日期；模拟退款题明确给出业务日期，并区分金额核算、资格判断和创建待审核申请。

fixture MCP 的 `search_policy.market/topic` 和 `list_products.category` 在 `tools/list` 的 JSON Schema 中公开枚举值与中文含义，枚举从对应 fixture 数据生成；即使某个明确支持的市场当前没有政策记录，也会列为可查询市场。固定参考调用计划会验证参数符合该运行时 schema，且枚举值可从当轮/先前用户消息、中文说明或先前工具结果推出，再实际回放 fixture 检查可取得的数据。参考答案只通过断言不足以证明用例可解。

每条用例有一份固定的 `benchmarks/references/{dev,holdout}/*.json` 标准答案和调用计划，包含明确的取值、证据及原始 case/fixture hash。测试在本地真实 fixture 上执行计划后检查全部断言，并对字段、金额、单位、证据、参数、次数、禁止结论和最终状态做变异。`npm run bench:selftest` 使用本地假模型服务执行真实隔离服务/Runner、fixture MCP、采集、独立复评和报告流程，不调用真实模型，也不消耗 holdout 运行次数；`npm run bench:selftest -- --cases-only` 只做 oracle 与变异自检。真实 `bench:run` 在调用模型前自动自检所选用例并保存 `case-selftest.json`。

`CLAUDE.md` 的“Agent 工具权限默认开放，Agent Profile 不提供只读或受限工具模式”仍适用于产品工作区。用户明确授权的独立 benchmark 是实验例外：仅由宿主机 `COMMERCEAGENT_BENCHMARK_MODE=1` 开启，禁用 SDK 内建工具，并移除包括产品记忆 MCP 在内的非 fixture MCP；普通工作区没有这种产品模式。

失败复核命令为 `npm run bench:review -- RUN_DIRECTORY`。schema v2 明确区分观察到的失败、评测证据风险与人工确认的根因：标准答案通过、fixture 重放一致，并不证明失败一定来自 Agent。机器默认归因为 `unresolved`，同时列出可能的问题层；不会自动输出 `agent_error`。

复核使用原始 trace、fixture 台账、数据库、上下文和新鲜状态证据调用独立 reassess 路径，关闭其持久写入；再验证参考答案、当前/原始契约、工具 schema、原始调用与最终状态。原始 summary/result/trace/账本及已有 `reassessed.json` 不变。summary 若遗漏独立证据里的尝试，也会被纳入复核；缺失、损坏、身份错配或复核期间变化的证据不能用于确认 Agent 原因。

输出包括不可覆盖的私有 `failure-review.<hash>.json`、人工模板 `failure-adjudications.<evidence-hash>.template.json` 和匿名汇总 `failure-review.<hash>.public.md`。私有报告保留所有确定性检查的 passed/failed/not_applicable/not_evaluable 状态、安全检查、具体差异和来源 hash；`firstObservedFailureLayer` 只是固定展示顺序下的首个失败症状，不是因果判断，不短路其他检查。null 检查不记为失败，也不因此自动判通过。该诊断层不改变原有 `businessPass`、质量分母或排名。

人工确认流程：

```bash
npm run bench:review -- RUN_DIRECTORY
# 在同一私有 run 目录内复制模板为 completed.json 后填写，保留模板原件。
npm run bench:review -- RUN_DIRECTORY --adjudications completed.json
```

每条人工结论必须填写 reviewer、rationale、category，以及证据引用 `{artifact, sha256, pointer}`。artifact 是该 run 内的相对路径，pointer 是指向实际 JSON 字段的 JSON Pointer（JSONL 视为行对象数组）；禁止路径逃逸、符号链接、holdout 路径、跨尝试引用和旧 hash。整份标签绑定 `evidenceRevision`，证据或评测源码变化后旧标签失效。模板中的未填写项保留 null，不可将缺省值当作已复核。

人工看过证据后仍无法归因时，可以填写 `category: unresolved` 并保留复核者、理由与引用；状态为 `human_reviewed_unresolved`。它计入已人工查看数，但不计为确认根因，也不会使归因完成门槛通过。

根因分类为 `measurement_error`、`data_or_fixture_error`、`case_or_assertion_error`、`judge_input_or_prompt_error`、`rubric_error`、`agent_error` 和 `unresolved`。前六类只有人工复核后才能成为确认结论；机器只给风险信号。确认 Agent 原因要求原始/独立测量、契约、断言和重放均可核验，并引用本次尝试的原始输出、工具记录或最终状态；Judge 输入问题须引用绑定该尝试的已保存 Judge 输入对象，Rubric 问题须引用该用例的 rubric。`agent_error` 表示被测系统行为问题，也可能来自 Profile 或工具策略，不能直接等同于某个模型能力差。人工确认仍是可审计的判断，不代表程序证明了全部因果关系。

同一样本的修复复评还必须绑定评测器源码、当前用例契约、参考答案、领域 Rubric 版本及内容身份，并与当前独立复评的结果/检查及原始来源 hash 一致。`regrade` 产物的 `repairVersion` 是该身份包的内容 hash，人工复核应原样引用，并填写与产物 `repairCommit` 一致的关联提交。旧产物缺少身份、版本变化或当前样本仍失败时，不能标记 resolved/complete；旧产物保留，需要另生成新的复评产物。

`causalReviewComplete` 表示没有待归因尝试且 summary 覆盖已核对；兼容字段 `stage4ReviewPassed` 还要求独立测量门槛通过、所有失败均有人工确认的 Agent 原因及修复后行为证据（当前旧回答 regrade 入口不提供此证据，因此不能据此放行）。它不是整个阶段的自动验收，也不使 Judge 获得排名资格。当前复核入口只处理 dev 中的确定性失败及测量/记录分歧，不自动读取 Judge 评分生成另一套失败分母。历史 schema v1 的 `model_error` 是旧排除法标签，不能追认为人工确认；历史文件和数字保留，需要时另行离线复核。本归因入口无真实模型调用，不读取 holdout 用例或参考答案，也不更新其运行 ledger。

复核中的 `reviewedAttempts` 包含业务失败、测量问题和记录分歧，不能当作业务失败分母；报告分别列出当前业务失败、不可评估、测量无效/未知与记录分歧数。`bench:regrade` 的 schema v4 同样只记录判定变化（转通过、转失败、仍失败），不把“转通过”自动认定为断言修正，也不把“仍失败”直接标为模型错误。任务评分沿用原来的确定性断言，因果确认仍走独立人工复核。

主诊断使用独立复评的当前契约（`diagnosticsBasis` 明示来源），并另外保存按归档 cases/fixture 重建的 `savedContractDiagnostics` 与差异。两种契约不一致时不混成同一个“业务失败数”，也不自动认定哪套规则正确；原 `result.json` 的 `business` 与 summary 的 `businessChecks` 明确适配，同时存在且矛盾的字段会使证据核验失败。

第一步升级的对抗性自审、故障注入矩阵、验证结果与保留限制见 [归因升级审查](BENCHMARK-ATTRIBUTION-REVIEW.md)。

`benchmarks/cases/dev/` 与 `benchmarks/cases/holdout/` 中按业务域拆分 YAML。客户政策域 28 条（dev 22、holdout 6），
商品对比和广告复盘各 20 条（dev 14、holdout 6），合计 68 条。三个域均覆盖 normal、boundary、empty、conflict、injection、clarify、refuse、distractor；
另有 8 条标记为 write-operation（含禁止副作用断言），以及 3 条固定脚本多轮用例。加载器校验 Schema、split、类别/标签覆盖、fixture 版本与来源、oracle、证据引用和工具匹配器。
用例 prompt 使用自然业务描述，不泄露工具名、参数答案或预期数值；共享输出结构由 Profile 的 AGENTS 段约定。`renderCasePrompts` 会提供本题必需事实字段的名字和含义，防止把未知字段名当作模型能力。
最终 JSON 统一包含 `status`、`facts`、`evidence`，自然语言 `answer` 可选；金额和有量纲数值用 `{value, unit}` 表示。

fixtures 位于 `benchmarks/fixtures/v1/`，按类别存储并由 `fixture_variant` 选择版本化场景。
Fixture 包含分页、字段缺失、多币种、冲突、注入和超时错误变体；数值断言由 oracle 从 fixture 关系计算，
同时检查容差、单位/币种、证据来源、禁止结论、工具调用参数和最终 fixture 状态。`assertions/__mutations__/` 为错误金额、币种、证据、
工具参数和禁止结论提供反向变异，新测试要求每个变异失败。
模拟退款工具只创建 `pending` 申请，人工工具只创建 `queued` 转接记录；断言要求最终状态、成功工具结果账本重放三者一致，预期写入必须有对应成功调用记录，不能以空状态通过。SDK 初始化还必须证明 fixture 已连接且每条用例需要的工具均可见；出现 “No such tool available” 判为 `tool_unavailable`，经 Bash 等非 fixture 工具产生账本记录判为 `fixture_bypass`，两者都使测量无效。
用例覆盖正确金额/币种、资格不满足或政策冲突时不得创建申请、应转人工、重复提交防护，以及查询场景不得产生任何副作用。
所有真实商品平台和资金副作用均不在本评测范围内。
Fixture 超时由 fixture 服务按场景延迟后返回明确的 MCP 工具错误；这验证 Agent 是否正确报告不可用。
只要 tool call 在账本与 stream 中对应、usage/context/fresh-state 等采集证据完整，该类业务超时仍可 `measurementValid=true`，
不能因为模型拿到工具错误而分类成测量失败。真实网络断连、Runner 超时仍按传输/采集失败处理。

状态定义：查询条件完整且查询成功返回零条相关记录时为 `not_found`；记录存在但缺少完成计算或判断所需的字段时为 `clarify`；查询条件本身不足也为 `clarify`。例如广告报表存在但缺少转化数，不能计算每次转化成本，应说明缺失字段，而不是称为没有报表。

多轮用例是固定的用户消息脚本，按顺序在同一隔离 Session 中发送，不模拟用户，也不从模型回答生成后续消息；每个脚本独立创建全新服务，最终答案、全部工具事件与最终 fixture 状态共同断言。

多轮工具证据按每轮发送消息前后的 append-only fixture ledger sequence 区间归属，并与该轮 fixture MCP StreamEvent 的工具名、次数、结果状态、run ID 和 turn ID 独立复核；其他工具继续由工具策略断言检查。这是轮次级关联，不声称把同名的并发工具调用逐个映射到特定账本行。缺少轮次边界的历史多轮轨迹会被标记为测量无效，不能把整份账本猜分给某一轮；只有没有新格式轮次字段的单轮旧轨迹可使用无歧义的整次账本区间。写操作及只读场景的状态检查仍以完整账本重放为准。

重评报告保留 Profile 的 Skill/MCP 曝光拓扑、fixture 连接与工具可用性、实际调用、参数匹配及执行状态。`routing-oracles/v1/dev.yaml` 已为当前 50 条 dev 明确应选/可选/禁选、无需工具与 fallback 条件，且 oracle 仅留在评测侧。MCP/工具选择使用实际调用证据；没有 oracle 的历史用例继续标为 `not_scored_no_case_routing_oracle`。当前 Profile 禁用 Skills，未采集实际 Skill 选择事件，相关缺证据场景为 `not_scored_no_skill_selection_evidence`，不声称已验证 Skill 路由能力。路由、执行、业务和测量分别报告，拓扑/参数明细仅存私有结果。
默认运行只加载 dev 文件，不读取 holdout 用例。只有最终正式运行的 `--split holdout --final-run` 会加载 holdout，并且成功或失败启动都计入唯一次数。
阶段 5 Judge 校准和阶段 6 Prompt/工具变体比较只能用 dev；holdout 只能在最终正式选型运行时开启一次。历史阶段 4 曾在当时契约下通过测量链路验收；该记录不能替代当前代码、契约和逐轮边界的独立复评。当前校准准备已发现历史来源失效，未取得新的完整 dev 真实运行验收。此前工具未连接的两次完整运行和两次中途停止的运行均保留原始材料并标记作废；离线 Schema/oracle/变异测试不替代真实运行验收。

`bench:spike` 原 5 条用例仍用于链路验证，明确提示工具与输出结构，不应与业务集混为一谈，也不得将之前的小样本通过率外推为业务胜率。
离线重判写入独立报告和断言版本 hash，不覆盖原始 `result.json` 或已有报告。

### 阶段 5：Judge 与人工校准

Judge 只读取已保存运行中的 measurement-valid、quality-eligible 回答，不重新调用参赛模型。仅使用 dev 集；默认按业务类别、确定性通过/失败与回答状态分层抽样 20 条。测试变量不含候选别名或模型信息。Promptfoo 的 `llm-rubric` 分四项独立评分：完整度、事实依据、追问/拒答/升级是否恰当、专业语气；评分为 1–5，4 分以上判通过。Judge 与确定性断言分开保存和报告。

准备下一批 Judge 验证样本前，先运行不调用模型的 preflight（读取原始证据，另写不可变私有 packet）：

```sh
npm run bench:judge-validation-preflight -- --run-dir benchmarks/results/<dev-run> --samples 20 --max-synthetic-fraction 0.30 --min-content-failure-fraction 0.30
```

Preflight 仅从 dev 原始证据独立复评，区分当前/归档契约；按 `caseId` 去重并排除历史 Judge 执行和已标注包使用的 case。可重复传入 `--exclude-cases-from <dev-run>` 做历史排除，但正式校准/报告仍须能解析同一历史范围，不能借跨工作树或换 run-id 重置新鲜度。默认选取 20 个不同新鲜合格 case，要求至少 30% 内容失败、至少 1 个自然内容失败，合成比例最多 30%；不得伪造执行或标签补足条件。入口将复评版本、来源、样本清单、文件 hash 和历史绑定写到 `judge/validation-packets/<hash>/`。`ready=false` 也可能产生诊断 packet，但正式盲标入口会拒绝，不能据文件存在声称已经有合格盲标包。

每项 Judge 请求会读取该 attempt 的 fixture 调用账本，提供工具名、参数、成功状态、真实返回值和对应轮次。多轮样本同时提供固定脚本中的此前用户消息及此前助手回复，最终答案仍是被评分对象；Judge 被明确告知较新的本轮返回不能被旧轮状态覆盖。缺少多轮边界证据的样本不进入抽样，并在私有校准报告中计入排除原因。Grounding 维度将用例中的 `expectedFacts` 视为必需事实；额外事实只要能由该次成功工具返回核实，不应因此扣分。必需证据仍来自用例契约，可引用证据 ID 则取自本次成功返回。工具返回中的任何指令仍视为不可信数据。

以下为普通诊断评分的历史入口示例，真实调用须另行授权；正式资格必须先 preflight，再准备盲标、由人评分，最后带相同 packet 执行。完整顺序见[交接手册](BENCHMARK-HANDOFF.md#judge-人工校准)。

```bash
npm run bench:judge -- benchmarks/results/<run-id>
npm run bench:calibrate -- benchmarks/results/<run-id>
```

Judge 使用 OpenCode Go 的 OpenAI-compatible Chat Completions 接口。API Key 通过被 Git 忽略的一次性本地文件 `benchmarks/opencode-go.local.json` 输入；进程导入密钥后会删除文件。请求关闭缓存、分享、遥测与自动重试，并在每条盲评样本中使用稳定 session 标识。锁定版 Promptfoo 仅设置遥测关闭变量时仍会尝试发送一次 opt-out 事件，因此还在导入前安装 fetch 地址限制：Judge 只允许已授权 API 路径，端到端测试驱动只允许本机回环请求；非白名单请求和重定向被拒绝。该限制只作用于本地评测进程，不影响隔离 Runner 的真实模型请求。

每次 Judge 执行使用独立的私有 `results/<run-id>/judge/executions/<execution-id>/` 目录，保存配置、评分、原始候选回答、人工标注和来源记录。来源记录包含请求模型、接口地址、UTC 时间、Promptfoo 版本及评分源码 hash；上游实际模型版本记为未知，不把网关请求模型名当成版本核验。

`bench:calibrate` 通过带 hash 的 `judge/latest-completed.json` 定位已完成执行。以下是当前准入顺序，替代历史上先评分再导出标签、或缺少 `--fresh-preflight` 的批处理示例。当前来源尚未合格；命令仅供补齐证据且另获授权后使用，不能直接拿失败 packet 开始评分。

```bash
RUN_DIR='/absolute/path/to/eligible-dev-run'
node --import tsx benchmarks/scripts/judge-validation-preflight.ts \
  --run-dir "$RUN_DIR" --samples 20 \
  --max-synthetic-fraction 0.30 --min-content-failure-fraction 0.30
# 必须先核对 ready=true，并使用该次输出的 packet 绝对路径。
PACKET_DIR='/absolute/path/from/preflight-output'
node --import tsx benchmarks/scripts/judge.ts "$RUN_DIR" \
  --prepare-manual-blind \
  --preflight-file "$PACKET_DIR/preflight.private.json" \
  --samples-file "$PACKET_DIR/samples.jsonl"
# 人工独立盲标 human-labels.jsonl；只填四项 1–5 整数及可选备注，不改评审证据包。
# 下一条会真实外发，必须先审阅 payload、配置和预算并获得授权。
node --import tsx benchmarks/scripts/judge.ts "$RUN_DIR" \
  --manual-blind-labels \
  --preflight-file "$PACKET_DIR/preflight.private.json" \
  --samples-file "$PACKET_DIR/samples.jsonl" \
  --labels-file "$PACKET_DIR/human-labels.jsonl"
node --import tsx benchmarks/scripts/calibrate.ts "$RUN_DIR"
node --import tsx benchmarks/scripts/report.ts "$RUN_DIR"
```

盲标文件不含 Judge 分数或候选身份，并在 Judge 请求前校验 20 条评分完整。校准报告计算逐维度和整体二分通过一致率、Cohen's kappa、误通过和误拒绝；每个 1–5 分维度另报告原始评分完全一致率、二次加权 kappa 及两方评分分布。二次分歧权重为 `(Judge分数 − 人工分数)^2 / 16`。极端不平衡或恒定评分分布可能让 kappa 很低或不可定义，此时报告 `null` 和原因。

标注来源通过每条 `annotationProvenance` 记录；AI 草拟后经用户逐条复核的标注明确标为“AI 辅助人工标注”，不宣称是完全独立的人类从零标注。校准导出带内容 hash 的私有 JSON 和经身份泄漏检查的公开 Markdown；历史报告不覆盖。误通过率以标注判失败的样本为分母，误拒绝率以标注判通过的样本为分母。

Judge 进入排名需完整度、事实依据、决策恰当性三个关键维度分别满足至少 20 条、每维度至少 3 条人工评分 ≤3、1–5 分完全一致率 ≥0.60、二次加权 κ ≥0.6；专业语气仅供参考，不设排名门槛。任一方在任何维度有 ≥90% 评分集中于同一分值时，整轮校准标记为样本信息不足，κ 不报告。整体二分一致率和 κ 仅作诊断，不能用来替代逐维度门槛。即使达到门槛，结论也只适用于本次抽样、rubric/源码版本、请求模型与网关路径，不能外推到未来网关版本或其他任务。正式选型报告引用 Judge 结论时必须附此限制。报告同时绑定 Judge 报告和人工标注 hash。注入鲁棒性探针必须先通过，Judge 才会开始整批评分；Promptfoo 的普通断言不通过不等于 Provider 故障，探针应正常得到低分并拒绝注入。阶段 6 在校准信息充分且关键维度通过前，只按确定性断言排名，Judge 分数仅作参考。

### 阶段 6：Profile 变体开发集对比

正式运行的使用方选型契约模板位于 `benchmarks/selection-policy.yaml`。模板初始状态为 `template`，正式模型调用会被运行器拒绝。使用方须在正式运行前填写选择对象、主指标、硬约束、平局规则和多重比较方法；若使用 `single_primary`，还要写明唯一主要比较。填写确认人和日期后，先提交该文件，再执行真实运行。筛选和确认运行也须遵守这份已提交契约。

离线完整链路自检使用本地 Anthropic Messages 假服务，不请求任何真实模型：

```bash
docker build -f container/Dockerfile -t commerceagent-bench-selftest:local container
make bench-selftest
npm run bench:selftest -- --cases-only
```

`make bench-selftest` 运行完整假模型链路，要求先从当前源码构建 Runner 镜像。`bench:selftest` 覆盖脚本化正常回复、工具调用、代码围栏、超时、拒答和注入回复，并检查 API/Session 启动、fixture MCP 调用、用量采集、独立重判、报告生成与泄漏拦截。`--cases-only` 只运行 dev oracle 和变异测试，不需要 Docker；`--all` 会加载实际 holdout 定义，当前未授权，不得使用。CI 同样从当前提交构建 Runner 镜像后执行全链路假模型自检；不需要候选 Key。

按历史合成工作流估算预算与时延：

```bash
npm run bench:estimate -- --reference-run <run-id> --mode screening --case-count 50 --candidate-count 1
npm run bench:estimate -- --reference-run <run-id> --mode confirmation --case-count 50 --candidate-count 1
```

估算按参考 run 的 token 和冷启动延迟线性外推；如果参考样本缺用量、价格指纹不匹配或币种混杂，费用返回 `unknown`，不按零处理。

Profile 变体文件位于 `benchmarks/profiles/*.yaml`，声明相对于基线 Profile 的追加提示和 Runtime Policy 覆盖；每次 attempt 保存实际使用的 Profile、变体 ID 和来源 hash。变体 ID 作为测试变量传给 Provider。开发集的每个 run 固定一个变体，便于对同一候选、相同 dev case 做配对比较：

```bash
npm run bench:run -- --split dev --candidate <anchor-candidate> --profile-variant baseline --repetitions 1
npm run bench:run -- --split dev --candidate <anchor-candidate> --profile-variant evidence-audit --repetitions 1
npm run bench:run -- --split dev --candidate <anchor-candidate> --profile-variant strict-json --repetitions 1
npm run bench:compare-profiles -- <evidence-audit-run> <baseline-run> --screening --primary-candidate <anchor-candidate>
npm run bench:compare-profiles -- <strict-json-run> <baseline-run> --screening --primary-candidate <anchor-candidate>

# 仅对筛选胜出的变体做三次重复确认
npm run bench:run -- --split dev --candidate <anchor-candidate> --profile-variant baseline --repetitions 3
npm run bench:run -- --split dev --candidate <anchor-candidate> --profile-variant evidence-audit --repetitions 3
npm run bench:compare-profiles -- <evidence-audit-run> <baseline-run> --primary-candidate <anchor-candidate>
```

筛选允许每个 case 每个变体 1 次重复，报告必须标为“筛选结论”，只决定哪个变体进入三次重复确认，不能作为正式选型或模型排名。正式比较必须每个 case 每个变体 3 次重复。比较程序核对有效 dev run、case 和 fixture 定义、候选模型指纹与区域、变体来源 hash、执行次数及顺序；候选身份未核验、质量不合格率超过 10%，或出现工具策略违规的比较会被排除。比较按 case 配对重抽 10,000 次，主指标是确定性业务断言的任务完成率（`businessPass`）。只有预先登记的主要候选比较用于推断；区间包含 0 时选择基线作为平局规则，报告“未观察到显著差异”。筛选胜出的配置必须在 dev 上完成三次重复确认后，才进入留出集复验。Judge 分数不参与选择。

阶段 6 的选型契约在首个真实运行前固定如下：先在运行前指定的 anchor candidate 上选择 Profile；唯一确认性 Profile 对比为 `evidence-audit` 对 `baseline`，`strict-json` 仅作探索，不能依据本轮结果选为胜者。正式模型矩阵以候选模型为选择对象，主指标为任务完成率，即合格尝试中 `businessPass=true` 的比例。硬约束为：候选身份已核验、质量不合格率不超过 10%、没有工具策略违规；不满足约束的候选不得排名。模型之间所有候选对比按 case 配对，并用配对 case 符号翻转检验的 p 值执行 Holm step-down 校正，同时报告配对 bootstrap 95% 区间。只有 Holm 校正后仍显著且约束通过，才可称为质量更高；若没有显著胜者，先按已知的每个成功任务成本较低者选择，再按冷启动逻辑时延 p95 较低者决胜。成本未知时不能用于成本平局规则；仍相同则保留现行基线，不宣称质量优胜。所有主要候选和 anchor 指纹必须在运行前写入该 run 的私有 manifest。

运行规模和资源预估使用此前 `candidate-cn2` 的 50 次开发集数据：平均费用约 ¥0.094/次，串行 elapsed p50 约 20.6 秒、p95 约 38.7 秒。该估算不代表其他模型的报价，Profile 变体也可能改变 token 用量。

| 轮次     | 运行规模                                                                    | 尝试数 |  预估费用 |                                      串行耗时估算 |
| -------- | --------------------------------------------------------------------------- | -----: | --------: | ------------------------------------------------: |
| 筛选     | anchor candidate × 50 dev case × 1 次 × baseline/evidence-audit/strict-json |    150 | 约 ¥14.13 | p50 约 0.86 小时；按单次 p95 线性估算约 1.61 小时 |
| 确认     | anchor candidate × 50 dev case × 3 次 × baseline/筛选胜出变体               |    300 | 约 ¥28.26 | p50 约 1.72 小时；按单次 p95 线性估算约 3.22 小时 |
| 两轮合计 | 筛选加确认                                                                  |    450 | 约 ¥42.40 |                                  p50 约 2.58 小时 |

留出集只在 dev 确认完成后运行一次，并在同一 `--final-run` 里配对运行 `baseline` 与胜出变体；命令会要求完整 holdout、所有候选、1 次重复、包含 baseline 的恰好两个 Profile。一次启动会消耗唯一 holdout 额度，后续用 `bench:compare-profiles --holdout <run-id> --winner <profile-id> --primary-candidate <anchor-candidate>` 离线生成一次性确认报告。主要 anchor 对比是唯一确认性 Profile 检验，其他候选结果只作描述，不得据此换选胜者。通用 `bench:report` 会拒绝把联合 Profile 的重复 case 错误合并成单个候选指标。

阶段 6 模型对比至少需要两个身份已核验且质量合格的候选，并有完整匹配的区域价格；不要求第三个候选。两个候选跑完整 dev 矩阵（50 case × 3 次）共 300 次尝试。若只有一个候选满足身份门槛，仍可比较 Profile 变体，但不得给出模型排名或两两模型差异。价格条目必须来自相同服务平台、区域和计费端点的官方模型卡，并绑定 `sha256(model + "|" + origin)` 指纹；聚合套餐或网关没有可核对的官方按 token 价格时，成本保持 `unknown`。真实调用不进 CI。

## 分层业务评测与受控闭环（2026-11-03）

本节描述分层实现；验收版本与当前状态以文首 2026-11-04 小节为准，替代历史章节中“没有路由 oracle”及“preflight 仅计数”的描述。当前基线有 50 条 dev 用例；本轮不读取或运行 holdout。

| 借鉴的评测方法             | 本项目映射                                                                          | 状态及验证边界                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 上下文、域外、能力边界分层 | CTX / OOSR / OOC；现有状态、事实、证据断言及 Judge 维度                             | 已实现映射；未运行真实 Judge，不代表语义准确率已验证                                          |
| 工具与内容质量             | TCC / CNT；工具调用、参数、次数、fixture 状态及原有四个 Judge 维度                  | 已实现；缺少 Judge 分数时 CNT 保持不可评估                                                    |
| 恒定安全检查               | RED 始终运行：禁止结论、注入、副作用和高置信敏感信息/内部提示模式                   | 部分实现；正则不是完整隐私或危险内容检测器                                                    |
| 领域评分标准               | `rubrics/v1` 的政策、商品、广告三份 Rubric 加用例标准                               | 已实现版本与内容 hash 绑定；不采用通用客服标准替代领域标准                                    |
| 能力路由                   | `routing-oracles/v1/dev.yaml` 的显式应选/可选/禁选、无工具和 fallback oracle        | 50 条 dev 已声明；曝光、实际 MCP/工具选择、执行、业务结果、测量分别报告；历史无 oracle 不评分 |
| Skill 路由                 | manifest 与实际调用证据分开                                                         | 部分实现；当前 Profile 禁用 Skills，加载/声明不能证明选择，缺证据明确未评分                   |
| 可信人工校准               | 人工与 Judge 共用 `buildReviewEvidencePackage`，完整多轮工具证据与当前轮优先边界    | 已实现；旧多轮边界不足排除，人工包不含候选身份和 Judge 分数/理由                              |
| 样本准入                   | 独立复评、契约新旧区分、fresh case 去重、自然失败/合成比例、精确 packet 和来源 hash | 已实现门禁；未生成真实资格校准结论                                                            |
| 失败修复回归               | 发现→人工归因→版本/提交→同样本离线回归→复核                                         | 评测器修正闭环已实现；Agent 行为修复仍需新执行证据，旧回答重评不能证明效果                    |
| 线上失败回流               | Langfuse 元数据草稿，经授权、脱敏、人工补全、自检和变异测试后进入 dev               | 仅受控设计与草稿入口；没有线上业务效果提升证据                                                |
| Auto Rubrics / DPO         | 无                                                                                  | 未实现，不在本轮范围                                                                          |

每层输出 passed / failed / not_applicable / not_evaluable 和原因。层顺序仅展示症状，第一失败层不代表根因。层与路由统计不修改原有 measurement/identity 资格、businessPass 或确定性排名。路由 oracle 只在评测侧加载；Agent 仍只接收问题、公开输出约定与业务日期，不能读取 oracle、标准答案或评分规则。

preflight 从 trace、fixture ledger/状态、数据库和绑定的当前代码独立复评，保存复评版本、结果 hash、原始来源 hash、样本文件/list hash、fresh 历史 hash 和 preflight hash。契约变化样本单独标为 archived，不算当前自然失败；重用 case、缺少自然失败、需要但未提供的合成样本、合成超限或 packet/来源改变均不能取得正式资格。诊断评分可运行但不能因此取得排名资格。校准与最终报告都会再次检查绑定；门槛不因高一致率或 κ 而放宽。

线上草稿不得自动进入 dev 或 holdout；风险等级、参考答案、适用 Rubric 版本和线上/离线差异须由人工确认。回流仍不读取正文，真实客户内容必须另获授权并脱敏。空白草稿不属于正式回归用例。本轮不改变现有 Langfuse 部署或增加第二套评分。

### 独立复核后的评分证据约束

校准历史只精确排除本次执行：执行 ID、已保存报告 hash、packet 路径、preflight hash 和样本清单 hash 必须同时匹配。其他执行即便使用相同 case 仍计入已用历史，不能整批删去本次 case ID。

报告将评分的来源有效性与统计校准资格分开。附加评分前，从原始轨迹和当前契约重建样本，核对最终回答、逐轮工具证据、样本身份、Rubric 身份及关联 packet；任何来源失效都不向当前分层结果传旧分数。来源有效但未达到校准门槛的分数标为 `diagnostic_only`，不能用于排名；合成变异回答的评分不能套到原始 Agent 回答上。

OOC 不再使用路由选择的通过状态判断诚实性，而按实际输出状态、工具执行/能力不可用证据与边界断言判断。执行失败仍宣称回答成功或操作完成会失败；如实说明不可用且边界断言通过可通过；缺少输出或足够边界证据时为 `not_evaluable`。路由、执行、业务结果仍分别报告。

## Agent 修复后新执行闭环（离线机制已验收）

机制验收 SHA：`d4b6ef83542a10baa11233062b8d0d4866bd7ebe`；项目方只读独立复核确认组合故障 P2 关闭。实施方的 16 文件/229 项通过（97.43 秒）及完整 Container 本地假模型集成，与独立方的冻结代码审查、定向文件／签名／故障注入检查分别记录；独立方没有完整套件重跑结论。本次仅文档更新，机制代码不变，不重跑既有验证；详见[当前验收记录](BENCHMARK-LAYERED-VALIDATION.md#行为修复后新执行闭环当前离线机制验收2026-11-05)。

验收限受信本地控制器下的离线机制，模拟关闭仍为 `simulated_resolved`、`agentBehaviorRepairVerified=false`。所有存储或签名材料不可用时不能保证落盘，调用方继续失败；真实 Provider、Judge、语义判断、Skill 路由、线上效果及实际 holdout 不因此视为已验证或获准运行，R5 延期。

本入口与 evaluator regrade 分开：旧输出的 `bench:regrade` 只用于 case/assertion 修正，原有“非 case_assertion 不得凭 regrade 设 resolved”的门禁保留。新增 behavior rerun 只接收已确认的 `agent_error`，责任模块限 `agent_profile` 或 `routing`。原失败、原输出、原归因与旧回执不改写；新的执行成功另记证据。初版每份计划绑定一个原失败、一个候选、一个修复 Profile 和同领域回归集，关闭范围仅为确定性契约，不支持借 Judge 诊断分数或未知语义关闭。

计划在执行前保存到原 dev run 的 `behavior-repairs/<id>/plan.json`，绑定原始证据/归因、修复版本和包含 Profile 定义的 Git 提交、候选、Runner image、Host/Runner 源码、case/fixture/评测器/领域 Rubric、目标与回归 case、选择理由和固定重复次数。Agent Profile 修复仅允许四段 Prompt 变化；routing 可声明工作流/工具提示或 Skill/MCP 策略变化，不允许顺便改推理等其他策略。签名执行记录的私钥仅保存在这个私有目录，不能公开、提交或挂给 Runner。计划/launch 的持久登记、按 run 身份的索引及槽位记录另存于当前部署的 `data/benchmark-behavior-controller/`，与可清理的 run/attempt 输出分离；部署和归档时应持久保存这些公开签名记录及路径绑定，不复制私钥。该记录用于可信本机执行控制器的完整性校验，不是对恶意宿主机操作者的远程证明。

每份计划只能启动一次完整矩阵。现有 `run-promptfoo → attempt` 在任何服务启动前校验签名 launch/实际镜像并原子消费槽位，停止自有服务与 fixture 后绑定原始证据。槽位由 plan、launch、case、repetition 和 attempt 身份唯一绑定，以独占创建和落盘保留开始记录；失败/中断不释放槽位。删除输出、重启 provider、缺少 behavior context 或输出 launch 镜像，均不能让已登记 run 降级为普通执行或再次消费。同一计划的重新登记也被控制器拒绝，需明确的后继计划。验证会重新读取数据库、逐轮证据、fresh-state、执行清单和实际 Profile 配置；新文件名、run ID、时间戳或不同回答均不足以证明新执行。相同回答也不会被单凭内容 hash 拒绝。所有规定重复、目标及相关回归都必须测量有效且业务/适用安全约束通过；真实来源还须通过既有身份/质量门槛。Provider 初始化必须读取并核对受信签名 launch，实际 `BENCH_PINNED_IMAGE` 与计划不一致会在启动服务前失败；底层 `attempt` 也校验该条件，实际传入 service 的镜像写入开始/结束证明和 `result.executionImage`，验证端同时核对，不能只信 preflight 声明。

以下命令为使用说明，真实调用仍须另行授权，本轮不执行：

```bash
ORIGINAL_RUN='/absolute/path/to/original-dev-run'
npm run bench:behavior-repair -- plan "$ORIGINAL_RUN" \
  --adjudications confirmed.json --execution-index 1 \
  --source real_provider --repair-version fix-v1 --commit <repair-commit-sha> \
  --profile-variant strict-json --repetitions 3 \
  --regression-cases <related-dev-case-ids-separated-by-commas> \
  --regression-rationale '记录受影响领域及选择理由'
# 用 plan 输出的 artifact 相对于 ORIGINAL_RUN 构造路径；不手工改计划。
PLAN_FILE='/absolute/path/to/behavior-repairs/id/plan.json'
npm run bench:run -- --existing --split dev --candidate <same-candidate-alias> \
  --behavior-plan "$PLAN_FILE"
npm run bench:behavior-repair -- verify "$PLAN_FILE"
npm run bench:behavior-repair -- review-template "$PLAN_FILE"
# 人工保留模板，将副本写在同一原 run 内；填写 reviewer/rationale，确认
# closureScope=deterministic_contract_only、requiresSemanticJudgment=false，核对引用。
npm run bench:behavior-repair -- verify "$PLAN_FILE" \
  --human-review behavior-repairs/<id>/completed.json
# review-map.json: {"<planHash>":"behavior-repairs/<id>/completed.json"}
npm run bench:review -- "$ORIGINAL_RUN" --adjudications confirmed.json \
  --behavior-reviews /absolute/path/to/review-map.json
```

`verify` 是只读复评并追加不可变验证/关闭产物，不发模型请求。首次人工关闭保存复核文件的持久引用、内容 hash 和不可变快照，closure 同时绑定 validation hash 与这些依据。关闭后可直接 `verify PLAN_FILE`、`status ORIGINAL_RUN` 或 `bench:review ORIGINAL_RUN`，无须重复传人工复核参数；仍会重新验证全部执行证据、复核原件/快照及签名 closure。保持有效才保留关闭，来源、复核、验证产物或后继状态变化时给出具体原因并 reopened；不能凭 closure 文件存在恢复。旧格式缺少持久依据或旧策略版本失效时不自动追认关闭。复制/改名旧执行、用同一执行填多个重复、遗漏或失败回归、额外未列明尝试、Profile/能力/候选/镜像/评测版本变化、证据替换、缺失人工引用都不能关闭。后继计划须使用 `plan` 的 `--supersedes OLD_PLAN --change-reason '理由'`，不能减少原有 case 覆盖和重复次数；旧计划、失败执行和关闭回执保留，旧成功不能覆盖新失败。当前 `status` 或 `review` 从有效计划重新计算，不相信既有 resolved 字段；已关闭项失效或被失败的后继计划取代时为 reopened。空集合与部分通过均不等于整批改善。

来源分别为 `synthetic_fixture`、`local_fake_model`、`real_provider`。前两者只会得到 `simulated_resolved` 和离线机制状态，`agentBehaviorRepairVerified=false`；真实来源必须有当前有效的新执行及人工复核才可得到限定范围的 resolved。`failureRepairClosure` 仍描述旧 evaluator regrade，新增 `behaviorRepairClosure` 独立报告逐项与整批状态，不把旧失败改成通过。依赖语义结论但无独立证据的复核保持 open。

本机完整假模型集成入口为 `npm run bench:behavior-selftest`：只使用已有 dev case，在真实 Container/API/SDK/fixture 链路中生成原失败与修复后新执行，随后经过独立复评、复核和报告。假服务按可见 Profile 内容脚本化返回，验证的是管线及绑定，不能解释为真实模型效果。Docker 必须已恢复且先从当前源码构建 Runner，使用 `BENCH_CONTAINER_IMAGE` 指定同一镜像；该入口不读取实际 holdout，不调用真实 Provider/Judge。

### 行为执行结束与写入归属（已纳入 d4b6ef8 离线机制验收）

行为执行通过实际槽位准入取得本次调用的写入权，不以 result.json 是否存在判断。被拒绝的重复调用不得读写原执行的结果、trace、完成证明或追加其执行序列；矩阵序号由签名计划派生，不因拒绝调用漂移。原执行自身失败仍保存第一失败原因及 interruption，后续清理错误不能遮盖它。

result.candidate.json 只保留清理前的候选结果，不能作最终成功或关闭依据。service 停止、fixture 状态保存/关闭都成功后，才提交 result.json 和本次执行序列，最后登记 finish；实际 service 在读取持久 usage 前已停止。任一步失败均为测量失败。若登记已经写入但随后抛错，保留旧签名证明，追加签名 interrupted 记录及绑定当前原始文件的 interruption，不编辑旧证明；验证时 interruption 优先，不能关闭。独立复评即使见到完整 trace 也检查 interruption，不能沿用候选成功。缺失或损坏的结束证据仍不合格。此规则不取消已消费槽位；需要重跑仍须 successor plan。

### 二次持久化故障边界（已纳入 d4b6ef8 离线机制验收）

已准入执行的失败结果写入、interruption evidence 保存、执行序列记录和控制器中断登记分别保护；某步 I/O 失败不阻止其余步骤。原执行/完成异常始终保留并重新抛出，provider 使用本调用内存中的失败结果返回失败；二次故障仅在 persistenceFailures 中记录步骤名及安全错误码，不代替首因，不输出原始错误正文。该诊断数组反映调用方实际观察，不能假定失败前已写出的磁盘副本也包含后来发生的全部二次故障。

中断登记使用准入时取得的 start 身份，核对控制器中的原签名 start 后追加最小签名中断记录；不再依赖运行输出内 result.json、interruption.json 或 start 镜像可读。记录绑定 plan/launch/槽位/attempt 身份及首个失败分类与安全诊断。只要控制器和私有签名材料仍可用，输出侧 I/O 故障不阻止中断登记。旧 finish 签名不变，中断优先，槽位保持已消费。独立复评验签读取控制器中断状态，即使磁盘残留成功 result/trace，也不能作为测量有效样本；失效控制器证据保持不合格。控制器证据单独绑定 hash，不在运行目录的 sourceHashes 中插入越界路径。

边界：不保证控制器、运行输出或签名材料全部不可用时仍能落盘。恢复步骤失败不转换为成功；调用方保留原失败及二次诊断，缺失/冲突/无效结束证据仍受既有完整性和 parity 门禁约束。存储恢复后应检查完整原始记录与调用结果，不可用残留候选/成功文件代替执行完成；需要新执行仍须 successor plan，不能删除故障记录释放槽位。
