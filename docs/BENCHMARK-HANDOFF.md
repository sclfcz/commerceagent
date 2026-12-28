# Benchmark handoff

本文说明如何在第三方环境中复现 CommerceAgent benchmark。当前交付目标是可运行、可复评的评测工具；**本项目已有真实模型运行只用于验证测量链路，不包含模型排名或选型结论**。阶段 6 不会由本项目维护者启动正式多模型真实运行。

## 当前接手基线（2026-11-05）

行为修复后新执行闭环的已验收机制版本为 `d4b6ef83542a10baa11233062b8d0d4866bd7ebe`，项目方确认组合故障 P2 关闭，范围仅为离线机制。实施方此前的 **16 文件、229 项通过、97.43 秒及完整 Container 本地假模型集成**，与独立复核的**冻结代码审查、定向文件／签名／故障注入检查**分别记录；独立复核没有完整套件或 Container 重跑结论，不合并计数。当前文档提交不改变机制身份，也不重跑既有套件/集成。详见[当前验收记录](BENCHMARK-LAYERED-VALIDATION.md#行为修复后新执行闭环当前离线机制验收2026-11-05)。

模拟关闭仍为 `simulated_resolved`、`agentBehaviorRepairVerified=false`。只在受信本地控制器假设下验收；所有存储或签名材料均不可用时不能保证落盘，调用方保持失败，不能用残留成功文件关闭。真实 Provider 行为验证、Judge、六层语义、Skill 路由、线上效果及实际 holdout 仍未验证，R5 延期。后文命令是操作说明，不是新的调用授权；阶段历史中的“待独立复核”不覆盖本节结论。

## 历史接手基线（2026-11-04，保留原记录）

机制版本为 `64133fe53d723697a0afec973764b49108be524a`，已完成外部独立离线验收：13 个文件、171 项通过、0 失败/跳过，29.33 秒。实现者此前相同数量的自测为 24.90 秒，不能相加或替代独立记录。R1–R4 已关闭，R5 重复复评成本优化延期。当前文档维护不重跑无关套件，也不把历史 E2E 当作当前版本新运行；证据索引见[验收记录](BENCHMARK-LAYERED-VALIDATION.md#当前基线与独立验收2026-11-04)。

当前只开放无需真实调用的准备工作。后文运行命令是交接操作说明，不构成真实 Agent、Judge 或实际 holdout 授权。校准准备仍阻塞：没有当前契约下的合格来源、仅 10 个未使用 dev case、需要新的真实人工盲标、跨工作树历史范围须一致、Judge 配置和费用待确认。历史材料不得直接当作新资格包。

候选配置支持一个或多个候选，不要求三个。一个候选可比较 Profile；模型两两比较才要求至少两个符合资格的候选。Profile 使用四段 Prompt，当前禁用 Skills、只选择 fixture MCP；查询场景开放查询工具，`write-operation` 用例才额外开放隔离模拟写工具。不存在默认开放真实退款的 Profile，也不能把工具曝光当作 Skill 选择证据。

## 运行条件

- Node.js 与 npm 版本符合根目录项目要求；完成根项目、`web/`、`container/agent-runner/` 和 `benchmarks/` 的 `npm ci`。
- Docker daemon 正常，预先从当前 checkout 构建 Agent Runner 镜像；评测会把实际镜像固定为不可变 image ID 并写入 run manifest。
- Linux 主机上 fixture 服务自动读取 Docker `bridge` 网络的 gateway，并只绑定该网桥地址；不监听 `0.0.0.0`。benchmark 模式会给 Runner 容器添加 `host.docker.internal:host-gateway` 映射，让它访问该地址。macOS/Windows 使用 Docker Desktop 的回环路径。Linux 上如设置 `BENCH_FIXTURE_BIND_HOST`，值必须是实际 bridge gateway。
- `COMMERCEAGENT_BENCHMARK_MODE=1` 只能由 benchmark 启动的隔离评测服务设置，不能配置在生产服务环境中；生产环境设置会关闭产品自带工具，并给 Runner 容器添加 host-gateway 映射。
- 每个候选须提供 Anthropic Messages 兼容 endpoint、精确 model ID、密钥环境变量名、计费区域和网关声明。Provider/SDK 上报的模型名只证明请求中声明的模型，不能证明网关实际路由。

```bash
npm ci
npm --prefix web ci
npm --prefix container/agent-runner ci
npm --prefix benchmarks ci
docker build -f container/Dockerfile -t commerceagent-bench-selftest:local container
make bench-selftest
```

仅支持 OpenAI Chat Completions 或 Responses 协议的模型，不能直接接入当前 Claude Agent SDK Runner。经网关转换后可以作链路或探索性测试，但必须设为 `gateway: true`，身份会标记为 `gateway_pending`，在外部路由证据核验前不能计入质量排名。

## 候选与密钥

可以复用宿主机已配置 Provider：

```bash
npm run bench:run -- --preflight --split dev --existing
```

也可以将 `benchmarks/candidates.example.yaml` 复制为被忽略的 `benchmarks/candidates.local.yaml`，设置 `BENCH_CANDIDATES_FILE`，并在当前 shell 或本机安全密钥管理器中设置 YAML 所列的环境变量。配置字段包括匿名 alias、model ID、Anthropic Messages base URL、API key 环境变量名、billing region 和 `gateway` 状态。不要将密钥写入 YAML、命令参数、shell 历史、提交、issue 或聊天。

Judge 与评测候选凭据分开。OpenCode Go 的一次性本地导入文件为 `benchmarks/opencode-go.local.json`，格式 `{"apiKey":"…"}`，权限须为 `0600`；导入器会在读入后立即删除文件。API Key 不要直接粘贴到对话或终端命令中。

Judge 默认使用 OpenCode Go 的 OpenAI 兼容接口和 `mimo-v2.6-flash`。可在运行校准命令前通过 `BENCH_JUDGE_BASE_URL` 和 `BENCH_JUDGE_MODEL` 覆盖接口根地址与模型 ID，并通过 `BENCH_JUDGE_API_KEY` 单独提供该接口的 Key。自定义接口必须使用 HTTPS、兼容 OpenAI Chat Completions，并允许访问 `/chat/completions`；网络出口守卫只放行配置的精确 origin/path 前缀。每次运行会把请求的模型 ID 和接口写入私有 provenance。自定义 Judge 不得与参赛模型同家族，校准仍须盲标。

## 选型规则与价格

正式模型调用前，使用方必须填写 `benchmarks/selection-policy.yaml`，确定选择对象、主指标、硬约束、平局规则以及多重比较方式。可以使用 Holm 校正，或指定唯一主要比较并将其他比较标为探索性；完成确认人和日期后，**必须先提交该文件**。本工作树规则已在历史提交 `f7853ab` 中确认，当前为 `status: confirmed`、多重比较方式为 Holm；本轮不改变此规则。新部署使用方若需变更，必须先按现有流程确认并提交。真实运行程序仍拒绝未确认或未提交的规则。

价格放在 `benchmarks/pricing.yaml`，以 alias 关联并绑定 `sha256(model + "|" + endpoint origin)` 指纹及 billing region。价格来源必须对应实际服务平台、协议 endpoint 和区域；套餐额度不等于每 token 账单。无法确认的字段或指纹/区域不匹配时，成本报告为 `unknown`，不能填零。`pricing.yaml` 本身不匿名，不应作为公开脱敏报告发布。

## 推荐运行顺序

```bash
# 1. 假模型完整自检：使用当前源码构建的 Runner 镜像；不会调用真实候选，也不消耗 holdout
make bench-selftest

# 可单独运行 oracle 和变异自检
npm --prefix benchmarks run selftest:cases

# 2. 查看环境；预检不会发模型请求
npm run bench:run -- --preflight --split dev --existing

# 3. 估算筛选预算。reference run 必须有完整、可计价的 usage 与时延
npm run bench:estimate -- --reference-run <run-id> --mode screening --case-count 50 --candidate-count 1

# 4. 筛选每个 Profile 一次重复，比较报告标注“筛选结论”
npm run bench:run -- --split dev --candidate <anchor> --profile-variant baseline --repetitions 1
npm run bench:run -- --split dev --candidate <anchor> --profile-variant evidence-audit --repetitions 1
npm run bench:compare-profiles -- <variant-run> <baseline-run> --screening --primary-candidate <anchor>

# 5. 选定 Profile 后，baseline 与胜出变体各三次重复确认
npm run bench:run -- --split dev --candidate <anchor> --profile-variant baseline --repetitions 3
npm run bench:run -- --split dev --candidate <anchor> --profile-variant evidence-audit --repetitions 3
npm run bench:compare-profiles -- <variant-run> <baseline-run> --primary-candidate <anchor>

# 6. 两个身份已核验候选才可产生模型对比；完整 dev 矩阵为 2 × 50 × 3
npm run bench:run -- --split dev --repetitions 3

# 7. 只在最终确认时启动一次 holdout；一次 run 内配对 baseline 和胜出变体
npm run bench:run -- --split holdout --final-run --profile-variants baseline,evidence-audit --primary-candidate <anchor>
npm run bench:compare-profiles -- --holdout <run-id> --winner evidence-audit --primary-candidate <anchor>
```

Holdout 只允许一次完整运行；失败也消耗唯一额度。阶段 5 的 Judge 校准、阶段 6 的筛选及配置对比只使用 dev。自检和预算估算使用假服务或已保存历史证据，不访问候选模型。

## Judge 人工校准

Judge 目前没有真实资格结论。正式准入的当前来源仍为零，`ready=false`，不得开始正式评分；来源有效的诊断分数可作参考，来源失效则不能附加到当前报告。正式将 Judge 纳入排名前，需要使用未重复的 dev 样本做盲标，人工标签由人独立完成，标注者不得先查看 Judge 分数。至少报告逐维度原始一致率、适用于 1–5 有序分值的加权 κ、二分 κ、误通过率和误拒绝率。样本评分过度集中或缺少足够低分样本时，应报告“样本信息不足”，不能把 κ=0 解释为 Judge 能力差，也不能降低准入门槛。

## 如何读报告

失败诊断使用 `npm run bench:review -- RUN_DIRECTORY`。新归因报告默认 `unresolved`，评测自检通过不能自动证明模型有错；机器列出症状和证据问题，人工完成同一私有目录内的复核模板后再用 `--adjudications completed.json` 导入。标签绑定证据版本、具体字段和 hash，不能跨尝试引用。公开汇总只含总数和固定分类；私有报告可能含事实差异片段、工具参数及人工备注，不能直接公开。原始结果与任务评分不变，holdout 不参与此流程。详见 [失败复核说明](BENCHMARK.md#阶段-4业务用例集与-fixtures)。

- `measurementValid` 与业务通过分开：服务/MCP、fixture、usage、上下文或证据链失败的尝试不进入质量分母；先排查测量失败，再读模型表现。
- 任务完成率是合格尝试中 `businessPass=true` 的比例。首次通过率只看第一次重复；平均通过率看全部合格尝试；pass^3 要求同一 case 三次都合格且都通过，任何一次不合格则不可判定。
- 候选身份未核验、测量不合格率超过 10% 或工具策略违规的候选不能排名。`gateway_pending` 是身份状态，不是模型失败。
- 两两模型比较按 case 配对；模型矩阵使用 10,000 次配对 case bootstrap 区间及 Holm 校正。区间跨零时报告“未观察到显著差异”。Profile 筛选只作筛选结论；正式比较和 holdout 均按已提交规则解释。
- 时延是冷启动 elapsed 与逻辑运行时间的 p50/p95。价格未知则总成本与成功任务成本保持 `unknown`；费用是费率估算，不等于平台账单。
- `bench:selftest` 失败时会输出错误码、处理提示以及保留的 synthetic artifacts 路径；可先按错误码定位 Docker 镜像、bridge/MCP、上游脚本或复评/泄漏阶段。
- 公共报告仅含匿名候选 alias 和汇总指标。私有 `result.json`、trace、数据库、候选映射和 pricing 源文件不能公开分享。

## 已验证与未验证范围

历史真实运行验证了 CommerceAgent 隔离 Container、Session、WebSocket、fixture MCP、用量和证据采集链路；它们**没有产生模型排名或选型结论**。此次新增的 `bench:selftest` 用本地假 Anthropic Messages 服务覆盖正常回复、工具调用、代码围栏、超时、拒答和注入，并端到端检查隔离服务、fixture MCP、收集、独立重评、报告及泄漏拦截；它验证的是代码和测量系统，不是模型质量。

尚未由该假模型自检证明的事项包括：任何候选模型的当前可用性、真实供应商/网关的路由身份、真实价格账单与缓存计价、模型质量表现、Judge 是否达到准入标准，以及任何 holdout 模型结果。使用方应在本机填入候选与密钥，完成已提交选型规则的预检，再自行决定是否进行真实调用。

### 轮次证据与能力覆盖边界

多轮 fixture 调用按每轮发送前后的 ledger sequence 区间归属，并和该轮 fixture StreamEvent 的调用数量、工具名、结果状态、run ID 与 turn ID 复核；非 fixture 工具由工具策略断言检查。该关联不会把并发的同名工具逐个推断到某一 ledger 行。缺少逐轮边界的历史多轮记录会被判为证据不完整；只有未带新格式轮次字段的单轮旧记录仍可用整份账本作为明确区间。私有重评报告列出 Profile 选择的 Skill/MCP 拓扑、fixture MCP 连接状态、模型可见工具、必需工具组是否可用以及各轮实际调用情况。当前 50 条 dev 已通过评测侧 oracle 评分 MCP/工具选择；历史无 oracle 的用例明确未评分。当前 Profile 禁用 Skills，Skill 的加载或清单不等于实际选择，缺可观测选择证据时不评分，因此不能声称已测出 Skill 路由能力。曝光、选择、执行成功、业务与测量结果分别解读。上述拓扑和调用明细不进入公开报告。

Judge 只抽取具有可验证轮次证据的 dev 样本；多轮 Judge 输入包含此前固定轮次的用户/助手上下文，且将工具返回逐轮标记，最终回答作为评分对象。本轮新证据优先于历史状态。私有 Judge 报告保留因轮次证据不足而排除的样本计数。

## 分层评测交付补充（2026-11-03）

以下流程替代旧版先直接生成盲标模板的方式。所有命令先使用 dev；不会为 dev 报告读取 holdout ledger。正式选型规则仍须由使用方确认并提交，本轮不修改规则，不启动真实评测。

1. 用当前源码构建 Runner 后运行离线假模型自检；单独运行 `npm --prefix benchmarks run selftest:cases` 只加载 dev，禁止添加 `--all`。
2. 对已授权并保存的 dev run 执行 `npm run bench:judge-validation-preflight -- --run-dir RUN_DIRECTORY`。该命令从原始证据独立复评，输出私有 `samples.jsonl`、`preflight.private.json` 和 manifest；历史 summary 的业务结论不决定资格。
3. 仅 readiness=true 的 packet 可执行 `npm run bench:judge -- RUN_DIRECTORY --prepare-manual-blind --preflight-file PREFLIGHT_FILE`。人工只填写 packet 内 `human-labels.jsonl` 的 humanScores/humanNotes，不能修改共享证据包；标注前不看 Judge 分数。
4. 获得独立人工盲标和外发授权后，才执行 `npm run bench:judge -- RUN_DIRECTORY --manual-blind-labels --samples-file SAMPLES_FILE --labels-file LABELS_FILE --preflight-file PREFLIGHT_FILE`，随后执行 `npm run bench:calibrate -- RUN_DIRECTORY`。本轮交付验证不执行这些外部调用。
5. 不带资格 packet 的普通 Judge 执行仅为 diagnostic_only。即使一致率与 κ 达标，缺少有效 preflight、样本/来源/Rubric/独立复评变化、标签包变化或分布门槛不足仍不得进入排名。
6. 失败先执行 `npm run bench:review -- RUN_DIRECTORY`，人工填写 schema v2 归因模板的责任模块、动作、修复版本、提交、复核人和状态。离线 regrade 保留原结论与原证据；只有 case/assertion 的评测器修正可以凭同样本重评及参考答案/变异自检关闭。Agent/Profile、路由或工具行为修复必须继续保持 open，现有旧回答重评入口不能验证修复后的 Agent 行为。

六层领域 Rubric 及路由输出均留在私有报告；RED 独立执行，CNT 缺少有效 Judge 分数时保持 not_evaluable。敏感模式检查仅覆盖明确模式，不保证识别全部个人信息或语义泄漏。Skill manifest 只证明曝光，缺少真实调用证据时为 `not_scored_no_skill_selection_evidence`，不得宣称已验证 Skill 路由。

旧的 `bench:judge:batch` 入口也必须提供 `--fresh-preflight PREFLIGHT_FILE`，会在导入 Key 或执行诊断评分前验证 fresh packet；不能用旧批处理流程绕过资格门禁。

## 后续事项登记（未启动）

- Agent 修复后新执行闭环：绑定原失败、修复版本及新执行证据；旧输出重评分只验证评测器修正，不能证明 Agent 行为改善。
- Skill 实际选择事件与路由评分：先提供可验证的选择事件，再核对曝光、选择、执行和结果，不能以 manifest 替代。
- 六层语义判断的标注验证：当前为领域规则与离线反例验证；还需授权样本、真实人工标注及分层错误分析，不宣称语义准确率。
- 真实 Judge 样本准备与校准：至少 20 个新鲜合格 case、自然失败与逐维度低分/分布满足政策；真实人工先盲标，评分外发与预算另行授权。所有入口须解析一致历史，保留绑定；不得为补足门槛改名、重复抽样或伪造标签。
- 线上失败回流：完成授权、脱敏、人工补全、参考答案与变异自检，再受控进入 dev；完整生产实例和业务效果尚未验证。实际 holdout 保留到独立授权的最终正式运行。

这些事项不属于本轮离线机制验收，无自动执行或放行。当前不生成新 case，不启动 Agent/Judge，不读取实际 holdout，不调整选型规则。

## 行为修复闭环操作补充（d4b6ef8 已按离线机制验收）

新增 `bench:behavior-repair` 的 `plan / verify / review-template / status`，实际执行仍走 `bench:run --behavior-plan PLAN_FILE`。详见[行为闭环用法](BENCHMARK.md#agent-修复后新执行闭环离线机制已验收)。初版限一个原失败、一个身份固定候选、一个修复 Profile、同领域回归；不支持工具实现或未知根因借此关闭，不支持语义判断代替确定性失败。

推荐顺序是：原 dev 证据独立归因 → 人工确认 agent_profile/routing 且保持 open → 提交修复 Profile → 生成不可变计划 → 按计划一次启动完整矩阵 → 验证 → 人工填写绑定验证报告的模板 → 再次验证和汇总。不要为挑成功重跑同一计划；失败需创建带理由且不缩减范围/重复的后继计划。回执、原失败和旧计划均保留。人工模板与 review map 都在原私有结果目录，不能放入仓库或改动实际 holdout。

`agentBehaviorRepairVerified` 仅在 real_provider、身份/测量/确定性矩阵及人工复核全部有效时表示该计划范围的真实行为验证；模拟来源永远为 false。`mechanismComplete` 是离线闭环机制状态，不能代替真实改善。当前本轮只授权离线测试/本地假模型；任何真实 Provider、Judge、生产回流与 holdout 都须单独授权。R5 重复复评性能优化仍延期。

### 行为闭环独立复核修正（基线 f840347，待独立复核）

- R1：将 plan/launch、run 索引和一次性槽位登记持久化到 `data/benchmark-behavior-controller/`，不能随 attempt 输出清理。失败/中断的开始记录保留、槽位不释放；不得用 provider 重启、删除输出镜像或省略底层 context 重获执行资格。并发同槽位只能有一个开始，重新验证需要明确的 successor plan。
- R2：provider 必须验证签名 launch 和实际执行镜像；A/B 不一致在 service 启动前失败。实际镜像进入执行证明及原始结果，独立验证与计划/控制器登记一起核对。
- R3：首次人工关闭保存不可变快照和带 hash 的持久引用。后续 `verify PLAN_FILE`、`status ORIGINAL_RUN`、`bench:review ORIGINAL_RUN` 无须重传参数，但会重新检查原人工依据、当前原始证据和签名关闭记录。任何失效或替换返回明确 reopened，历史回执仍不可变；原归因与 behavior 修复状态分开呈现。

控制器目录属于受信本机持久状态，应独立保存；签名私钥只留原私有计划目录，不进入 Runner 或备份。本机 fake-model 集成新增了不重传人工参数的三种查询，结果仍必须为模拟关闭，不能标为真实 Agent 改善。R5 性能优化继续延期。

### provider 失败与完成语义（02625ab 后续修正，待独立复核）

- 重入被拒绝是该调用的局部失败，不写原目录结果、trace、证明和 execution-sequence；原调用的实际失败诊断由其持有的准入权限保存。
- result.candidate.json 是中间结果。只有资源清理、最终结果/序列持久化及控制器 finish 全部成功，才接受最终完成；有完整回答不等于采集/结束已成功。
- 完成登记晚期错误以独立 interrupted 记录使当前资格失效，原签名 finish 原样保留，不事后改签。独立复评和行为状态都拒绝将 interruption 当作成功，原失败/历史关闭回执继续保留。
- 本次仅合成回归与 Container 本地假模型集成；模拟关闭始终不表示真实 Agent 改善。R5 全面性能优化、真实 Judge 和实际 holdout 仍不在范围内。

### 故障恢复中再次发生 I/O 错误

失败结果、interruption、执行序列和控制器中断登记各自独立尝试，首个执行/完成异常继续抛出；provider 内存返回保持失败，persistenceFailures 只含安全步骤/错误码。控制器使用准入 start 和自己的原始签名登记中断，不要求运行输出可读写。独立复评会核验控制器中断并绑定其 hash，旧签名 finish 不编辑，残留成功 result 不足以取得资格。控制器/输出/签名材料全部不可用时不能承诺落盘，仍不得报告成功或解除槽位；保留调用方记录，恢复存储后核对完整证据。此改动不引入 R5 缓存或全面性能优化。
