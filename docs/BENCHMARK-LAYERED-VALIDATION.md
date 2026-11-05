# 分层评测交付验证记录

## 行为修复后新执行闭环：当前离线机制验收（2026-11-05）

机制验收 SHA 为 `d4b6ef83542a10baa11233062b8d0d4866bd7ebe`。项目方已完成本轮只读独立复核，确认上一轮组合故障 **P2 关闭**，行为修复后新执行闭环按**离线机制范围验收通过**。本节取代早期章节中的待验收当前状态；下方历史章节、原失败和待独立验收的交付记录保持原样，其中“当前”“待复核”仅描述当时版本。

| 证据来源                         | 实际范围与结论                                                                         | 计数和运行边界                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 实施方验证（机制提交前已有记录） | 最终受影响集中回归；完整 Container／本地假模型执行、采集、独立复评、行为验证和报告闭环 | 16 文件、229 项通过、0 失败、0 跳过，97.43 秒；集成 27 次本机假请求、136.509 秒，4/4 新尝试测量有效且业务通过，原失败保留。不是完整 make test |
| 独立复核（项目方本次确认）       | 冻结代码审查、定向文件／签名／故障注入检查；组合故障 P2 关闭，离线机制验收通过         | **不是完整集中套件或 Container 集成重跑**；未提供新的完整运行计数，不添加或合并实施方数字，不将定向检查改写为全量回归                         |
| 本轮文档收口                     | 仅更新现有验证、使用、交接和版本文档，追加本机验收回执与备份                           | 只运行文档、格式和 diff 检查；机制代码不变，集中套件、Container、类型检查及构建均不重跑                                                       |

实施方原始日志和来源 hash 位于本机 `behavior-e79784d-corrections-20261105/` 备份中的 `validation/concentrated-after-review.log`、`validation/integration-final.log` 与 `delivery.final.json`。独立结论来源是项目方本次验收通知；不伪造独立测试日志或将实施者自审当作该复核。文档提交 SHA 由追加交付回执单列，不替代机制 SHA；原 delivery 的“待独立复核”历史状态不覆盖。

已验收的是受信本地控制器下的离线闭环机制：保留原失败、一次性固定矩阵、实际执行身份/版本、独立复评、人工关闭依据及失效处理。合成与本地假模型仍只产生 `simulated_resolved`，`agentBehaviorRepairVerified=false`；不构成真实 Agent 行为改善。受信本地控制器不是恶意宿主机下的远程证明。所有存储或私有签名材料均不可用时无法保证落盘，调用方必须继续失败；缺失、冲突或无效证据不能作为关闭依据，旧签名和已消费槽位不被改写或释放。

真实 Provider 修复后新执行、真实 Judge 校准、六层语义判断的标注验证、Skill 实际选择事件与路由能力、生产回流及线上业务效果、实际 holdout 均仍未验证，须另行授权；不以历史测量链路调用或模拟结果代替这些后续验证。R5 全面性能优化继续延期。本轮不推送、不合并、不调用真实模型/Judge、不访问实际 holdout，不修改选型规则和原工作区个人材料；私钥不进入 Runner 或备份。

## 当前基线与独立验收（2026-11-04）

本次文档核对时，隔离分支 `codex/benchmark-layered-eval` 的 HEAD 为 `64133fe53d723697a0afec973764b49108be524a`，工作树干净。它是当前已验收的机制版本；`130cb970847f88b6e1a8ff38650ab0d80458b436` 为原五项发现的复核基线，二者之间累计 16 文件、2581 行新增、94 行删除。后续文档维护不修改该机制源码，也不把文档提交冒充新的机制独立验收。

项目方提供的外部独立验收结论为：**本轮离线机制验收通过**。R1–R4 已修复并关闭，R5 为非阻塞延期。此次仅复核已有归档、源码与文档，不重新执行测试，也不将实现者自审称为独立验收。

### 原五项发现到修正与反例的对应

| 发现（原编号）                                | 原问题及修正提交链                                                                                                                                   | 当前反例测试（存在于源码）                                                                                                                                                                | 实际执行与结论                                                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 校准政策变化后沿用旧资格                   | `f2450e4e`：保存/加载使用同一当前 `calibrationCodeHash`；过期资格失效，证据有效的诊断分数保留                                                        | `tests/benchmark-report-dev.test.ts` 的 R1：20 条合成样本真实 calibrate，通过后在隔离快照改为 21 条，验证旧资格失效及当前政策重校准                                                       | 纳入该提交 11 文件/145 项自测；最终 `64133fe` 外部独立集中验收也包含此测试。R1 关闭；反例中的政策变化不进入实际规则                                 |
| R2 恢复后成功回答被 OOC 误判                  | `f2450e4e`：按最终轮有效证据判断；`3eee3480`：递归规范化参数对象键顺序，等价查询失败刷新不能沿用旧成功；`64133fe` 保留                               | `tests/benchmark-correctness-real-paths.test.ts`：同轮/历史失败后恢复、错对象、过期历史、无边界；`tests/benchmark-acceptance-boundaries.test.ts`：参数顺序与刷新失败                      | 使用真实本地 SQLite、trace、账本、独立复评与报告入口；纳入最终外部独立 13 文件/171 项验收。R2 关闭，不把路由选择或工具成功自动当成业务正确          |
| R3 诚实降级被原业务目标误判，后续仍漏完成声明 | `f2450e4e`：与正常业务完成分离；`3eee3480`：否定仅作用于对应声明，拦截矛盾完成；`64133fe`：补时态/插入语，诚实降级须有正向边界依据，未知表述不可评估 | 上述真实路径测试中的 honest/dishonest/ambiguous fallback；`tests/benchmark-independent-3eee3480.test.ts`：无证据完成、否定/不确定性、未知额外声明等 20 项                                 | `3eee3480` 后的外部反例曾有 2 项失败；修正后 `64133fe` 自测与外部独立验收均为 13 文件/171 项通过。R3 关闭，但有限规则不等于任意语言语义准确率已验证 |
| R4 regrade 漏绑独立评测器版本                 | `f2450e4e`：绑定顶层 `reassessmentRevision`；`3eee3480`：实际复评入口递归依赖闭包及锁文件身份，补上日期工具等传递依赖；`64133fe` 保留                | 真实路径的 red-safety 版本变化，以及 acceptance 的 date-range 行为变化；验证行结果相同但旧版本/旧 regrade 被拒、新产物对照与当前仍失败；pipeline 的用例/参考答案/Rubric/提交/结果绑定反例 | 纳入最终外部独立 13 文件/171 项验收。R4 关闭；实证是单条关闭绑定，不宣称旧输出重评证明 Agent 修复，也不宣称整批门槛曾被绕过                         |
| R5 报告重复完整独立复评                       | 原报告路径多次重建证据；既有独立测量为单尝试约 424ms，数据库 hash 读取 4 次、trace 11 次、readFileSync 629 次、约 4.26MB。没有正常超时或资源耗尽证据 | 保留已有完整性门禁；本轮不新增性能实现或性能验收                                                                                                                                          | 非阻塞延期，不与 R1–R4 修复混为通过项。后续优化不得削弱来源、版本、样本或资格绑定                                                                   |

同样保留 `130cb970` 对上一轮四项发现的生命周期与绑定保护：本次执行精确排除而非整批移除 case；其他执行使用同一 case 仍计历史；来源失效不附加旧分数；诊断与正式资格分离；Agent 行为修复仍须新执行。相关测试在最终集中套件中实际执行，不只是在仓库中存在。

### 自测与外部独立记录分开

| 版本/记录来源          | 实际运行范围       | 结果                  | 时间/退出状态    | 解释                                                                             |
| ---------------------- | ------------------ | --------------------- | ---------------- | -------------------------------------------------------------------------------- |
| `f2450e4e` 实现者自测  | 当时 11 文件       | 145 通过，0 失败/跳过 | 15.10 秒，exit 0 | 中间修正记录，随后独立发现仍有边界缺陷，不能代表最终通过                         |
| `3eee3480` 实现者自测  | 当时 12 文件       | 151 通过，0 失败/跳过 | 29.04 秒，exit 0 | 先前并行类型检查时 1 项 5000ms 超时已保留；相同代码/阈值串行完整重跑结果，不拼接 |
| `64133fe` 实现者自测   | 最终 13 文件       | 171 通过，0 失败/跳过 | 24.90 秒，exit 0 | 仅实现者验证，不能称作独立验收                                                   |
| `64133fe` 外部独立验收 | 同一完整 13 文件组 | 171 通过，0 失败/跳过 | 29.33 秒，exit 0 | 项目方确认、原始日志已持久归档并核验 hash；本次采用的机制验收结论                |

以上计数不能相加。最终 13 文件组包含 report-dev、layered-rubrics、failure-review-pipeline、judge-validation、judge、turn-evidence、routing-assessment、capability-coverage、failure-review、failure-attribution、correctness-real-paths、acceptance-boundaries、independent-3eee3480 对应的 `tests/benchmark-*.test.ts` 文件；完整命令保存在本机验收备份。它不是完整 `make test`，更不是新的完整 dev 真实执行。

归档位于本机备份根目录下 `r3-fixes-3eee3480/independent-acceptance/`，含 `final-acceptance-receipt.json` 与 `manifest.json`；原 `delivery.json` 的待验收状态保持不变，最终回执追加记录通过结论。本次重新核验以下 SHA-256 均匹配：

- `independent-regression.log`：`fa28b5900e05335521a15f360d059adc4ba756f4590dc5a50c87005f55121700`。
- `independent-build.log`：`f886ad613ca04f5d9f256b0eaaa15507a24a07a77174d2dffa064df91344cd06`。

必要类型、格式、文档和构建检查通过的结论来自项目方独立验收回执；构建日志另直接记录 backend/web/Runner exit 0，含 Node DEP0205 弃用和前端分包体积警告。此次只核验归档与文档，无机制变更，故只做文档一致性、格式及 diff 检查，不重复代码测试、类型检查、构建或旧剩余大套件。

### 已验证的层次与未启动事项

- 代码机制：共享评审证据、资格绑定、六层规则状态、MCP/工具路由 oracle 与评测器修复闭环通过离线反例和最终集中验收。
- 离线模型：此前本地假服务 E2E 是对应历史版本的链路证据；不能称为 `64133fe` 新执行。本轮未重跑。
- Judge：合成评分验证了门禁/统计/落盘机制；真实 Judge 资格尚未取得。2026-11-04 准备记录显示，当前可选样本 0、50 个 dev case 中 40 个已使用/10 个未使用，preflight `ready=false`。需要合格真实来源、新鲜 case、人工盲标、跨工作树一致历史、Judge 配置和费用确认。
- 线上：Langfuse 的历史合成联调不等于生产失败回流实例或业务效果。Agent 修复后新执行闭环、Skill 实际选择事件与路由评分、六层语义标注验证、真实 Judge 样本准备/校准、线上完整受控回流与业务效果均独立登记、未启动。实际 holdout 继续等待另行授权。

本轮文档更新及上述修正始终不推送、不合并，不调用真实模型/Judge，不读取或运行实际 holdout；不改变选型规则和原工作树个人材料。下面保留早期各轮原始记录，其“当前”“待验收”“未提交”均指当时，不覆盖本节的最新结论。

## 基线与范围

隔离分支为 `codex/benchmark-layered-eval`，基线 `f7853ab9e378c27ce61c703dfe5ab39837aa5f5d`，工作树位于 `/private/tmp/commerceagent-layered-eval`。本轮继续已有未提交实现，仅补验证、修复发现的语义/绑定缺陷及整理文档。未修改产品 src/container/shared 源码、依赖 lockfile、选型规则及原工作树个人文件。

## 本轮检查

最终数字见文末交付结果。最初专项测试 10 文件、101 项通过；随后增加并修复反例，结果不得与最终套件数字相加。

- dev-only 自检：50 个参考答案通过，689 个变异全部拒绝；原有参考答案、期望值和标准工具调用未改，仅 caseHash 因显式路由契约更新。
- 最终本地假模型自检：26 次本机请求，fixture MCP 连接和 2 次工具调用对账通过，采集/独立复评/报告/公开泄漏检查通过。代码围栏测量有效且格式失败；503 记测量失败；注入断言通过且无写操作。该自检使用当前 checkout Dockerfile 构建的临时 Runner，真实模型与 Judge 调用为 0。
- 新增路径的端到端范围：执行与报告路径实际生成路由、领域层结果；资格 preflight、盲标包替换、版本/来源失效、Skill 缺证据及修复闭环主要由离线合成专项测试验证。没有进行真实 Judge 资格校准、真实 Agent 修复后执行或线上效果验证。
- `make test` 静态展开为 `npx vitest run`，其中三个文件会调用 `loadAllBusinessCases()` 并读取实际 holdout 定义。本轮排除 `tests/benchmark-cases.test.ts`、`tests/benchmark-reference-answers.test.ts`、`tests/benchmark-promptfoo.test.ts` 后运行其余全部套件，不宣称全量 `make test` 通过。少数守卫单测使用临时合成的 split=holdout 元数据，不读取仓库 holdout 内容。
- 首轮扩大套件：21 项失败，原因是 Runner 依赖目录缺失、权限测试使用旧默认镜像及并发超时。补齐本地依赖、使用 `COMMERCEAGENT_CONTAINER_PERMISSION_TEST_IMAGE` 指定当前源码镜像后余下 1 项路径断言失败；以真实目录代替符号链接后仅剩一次 CLI 启动超时。最终取消与自检/构建并发，以单 worker 运行同一套件，不调整阈值或新增排除文件。所有中间失败保留在本机日志，未用历史结果冒充。

## 实现者自审

使用本机 `ocr delegate preview --format json` 和 `ocr delegate rule --format json` 获取文件与规则；OCR 未调用模型。审查由实现者执行，不是外部独立审查。30 个 OCR reviewable 文件均审查，0 跳过，覆盖率 100%；OCR 默认排除的测试/文档另作人工检查与实际测试，不将其算作 OCR 代码覆盖。

发现与处理：

1. 原实现将加载 Skill/配置 MCP 当成选择证据：改为 MCP 使用实际 namespaced tool call 证明；Skill 缺少可观测调用证据明确 `not_scored_no_skill_selection_evidence`。oracle 不进入 Agent prompt。
2. 原实现允许凭旧回答 regrade 关闭 Agent 修复：现在该入口只允许 case/assertion 评测器修正关闭，Agent/Profile、路由、工具等行为修复继续 open；报告明确 `agentBehaviorRepairVerified=false`。
3. preflight 仅绑定顶层来源、未绑定独立结果/逐样本证据 hash：加入 independentResultsHash；Rubric 版本同时绑定内容 hash，去掉进程内 Rubric 缓存；校准与报告入口均重新验证来源与标签绑定。
4. 诊断行可能绕过全局证据完整性：缺失来源、split/Profile/order 异常拒绝；全局无效 run 不得生成 ready=true 的资格 packet。
5. 泛化内部提示关键词不能证明泄漏：该类命中改为不可评估；明确凭据/PII 模式仍独立检测，RED 不被其他层失败短路。
6. regrade 输出名只含代码 hash，契约/参考答案变化可能复用旧产物：版本身份加入当前契约、参考答案和领域 Rubric hash，保留原结论与不可变产物。

7. 旧批处理入口未消费 preflight 参数：改为在 Key 导入前验证并传递同一 fresh packet，新增缺参反例测试。

## OCR 文件清单

- `benchmarks/lib/attempt.ts`：reviewed
- `benchmarks/lib/capability-coverage.ts`：reviewed
- `benchmarks/lib/cases.ts`：reviewed
- `benchmarks/lib/failure-attribution.ts`：reviewed
- `benchmarks/lib/failure-review-artifacts.ts`：reviewed
- `benchmarks/lib/failure-review.ts`：reviewed
- `benchmarks/lib/judge-validation.ts`：reviewed
- `benchmarks/lib/judge.ts`：reviewed
- `benchmarks/lib/public-report.ts`：reviewed
- `benchmarks/lib/reassess-promptfoo.ts`：reviewed
- `benchmarks/package.json`：reviewed
- `benchmarks/references/dev/ad-review.json`：reviewed
- `benchmarks/references/dev/customer-policy.json`：reviewed
- `benchmarks/references/dev/product-compare.json`：reviewed
- `benchmarks/scripts/calibrate.ts`：reviewed
- `benchmarks/scripts/judge-calibration-batch.ts`：reviewed
- `benchmarks/scripts/judge-validation-preflight.ts`：reviewed
- `benchmarks/scripts/judge.ts`：reviewed
- `benchmarks/scripts/regrade-business.ts`：reviewed
- `benchmarks/scripts/report.ts`：reviewed
- `benchmarks/scripts/review-failures.ts`：reviewed
- `benchmarks/scripts/run-promptfoo.ts`：reviewed
- `benchmarks/lib/judge-validation-history.ts`：reviewed
- `benchmarks/lib/layered-rubrics.ts`：reviewed
- `benchmarks/lib/red-safety.ts`：reviewed
- `benchmarks/lib/routing-assessment.ts`：reviewed
- `benchmarks/routing-oracles/v1/dev.yaml`：reviewed
- `benchmarks/rubrics/v1/ad-review.yaml`：reviewed
- `benchmarks/rubrics/v1/customer-policy.yaml`：reviewed
- `benchmarks/rubrics/v1/product-compare.yaml`：reviewed

## 未验证边界

Skill 实际选择事件采集、Agent 修复后新执行证据接入、真实 Judge 校准、供应商/网关模型身份、真实成本账单、holdout 正式运行、完整隐私语义检测和线上业务效果均未验证。当前路由 oracle 主要针对 fixture MCP，不能推广为任意 Skill/工具组合的路由质量证明。现有 Langfuse 草稿仍须授权、脱敏、人工补全和自检后进入 dev；无自动提升。

## 上轮交付检查（当时未提交）

本轮最终专项测试：10 文件、104 项通过；旧批处理入口修正后相关 4 文件、67 项通过。dev 自检 50/50、689 变异通过；本地假模型端到端通过（26 次本地请求）。`make build` 通过，前端仍有常规 chunk size 警告；`make typecheck`、`bench:typecheck`、格式、文档和 diff 检查通过。

一次单 worker 的剩余完整套件曾 363 文件、3171 项通过；不能替代最后一次结果。旧入口修正后最后一次同范围运行跨越对话中断，历时 3104.22 秒：359 文件通过、4 文件失败；3168 项通过、4 项失败。失败均为超时：`tests/agent-runner-tool-init.integration.test.ts`（CLI 版本）、`tests/backup-restore-safety.test.ts`（大文件清单恢复）、`tests/mcp-send-message-ack.test.ts`（图片投递失败确认）、`tests/task-scheduler-contract.test.ts`（通知重试）。未放宽阈值、未追加排除、未以历史通过替代。本轮保留未提交现场，不推送、不合并。下轮需在稳定未中断环境定位并完成同范围套件后再提交。

始终排除会加载实际 holdout 的三个文件，因此完整 `make test` 门槛未完成。真实模型调用 0，真实 Judge 调用 0，仓库 holdout 用例/参考答案读取 0，holdout 运行与额度消耗 0。临时合成 split 守卫测试不属于真实 holdout。选型规则及主工作树 `.gitignore`、`CLAUDE.md` 未改。基线仍为 `f7853ab9e378c27ce61c703dfe5ab39837aa5f5d`，本轮无最终 commit SHA。

## 超时诊断与交付复核（2026-11-03）

持久备份：`/Users/a0000/.codex/backups/commerceagent-layered-20261103`。修改前已保存 41 个源码/测试/文档文件、tracked binary patch、7 份离线失败/验证日志及 SHA-256 manifest，逐文件与 patch 哈希校验通过。排除凭据、私有模型输出、运行数据库、results 和依赖。当前工作树未重建；原工作树的个人修改及 selection-policy 均未动。

旧日志四项均为测试主体超时（非 setup/teardown）：

| 文件 / 失败 test                                                                                     |  原阈值 | 当前精确 test 单跑：墙钟秒 / exit | 当前整文件：墙钟秒 / exit |
| ---------------------------------------------------------------------------------------------------- | ------: | --------------------------------: | ------------------------: |
| agent-runner-tool-init.integration / uses the SDK and Claude CLI versions pinned by the runner build |  5000ms |                         1.514 / 0 |       3.168 / 0，7 项通过 |
| backup-restore-safety / restores realistic archives whose validated file listing exceeds one MiB     | 20000ms |                         6.334 / 0 |      8.355 / 0，13 项通过 |
| mcp-send-message-ack / send_image waits for and surfaces a physical delivery failure                 |  5000ms |                         1.243 / 0 |       5.174 / 0，8 项通过 |
| task-scheduler-contract / script notification failure persists retry-only fallback work              |  5000ms |                         2.569 / 0 |      6.171 / 0，39 项通过 |

上表墙钟为整个 Vitest 命令时间，不是单个 test 主体耗时。单跑使用 `./node_modules/.bin/vitest run --maxWorkers=1 tests/FILE.test.ts -t 'EXACT TEST NAME'`，随后移除 `-t` 运行整个文件。单跑各有 1 项通过，其他测试按名称过滤（6/12/7/38 项未执行）；整文件无 skip。命令、时间与退出码保存在备份的 `diagnosis/results.json`。

旧套件命令是 `COMMERCEAGENT_CONTAINER_PERMISSION_TEST_IMAGE=commerceagent-layered-validation:local npx vitest run --maxWorkers=1 --exclude tests/benchmark-cases.test.ts --exclude tests/benchmark-reference-answers.test.ts --exclude tests/benchmark-promptfoo.test.ts`。旧报告有最终汇总，但并非持续运行：系统电源日志明确显示 21:36:02 Clamshell Sleep，22:24:21 Wake from Deep Idle，与 3104.22 秒耗时重合；对话也发生过中断。无法逐项还原睡眠前的测试子步骤，故仅确认睡眠破坏计时连续性，不能仅凭单跑通过断言全部根因已排除。

资源检查：未发现该工作树相关 Vitest/fixture/fake-model 活进程；未发现本轮测试可确认归属的端口或文件锁。Docker 文件共享进程仍有源码挂载，另有用户服务和既有容器，未清理、未停止；没有宽泛 kill。保留旧日志，不推定这些用户资源造成超时。

当前代码、原超时阈值、固定单 worker 的四文件组合通过：4 文件、67 项、无失败或跳过，Vitest 26.27 秒。使用命令级 `caffeinate -i` 防空闲睡眠，不修改系统电源设置，也不保证合盖后继续运行。本轮没有代码修复或延长阈值；环境措施为恢复依赖链接及仅运行命令期间防空闲睡眠。

基线对照：没有持续失败，故按执行要求第 4 项的条件未创建基线运行目录；不报告“基线也失败”或“回归已排除”。四文件及产品 src/container/shared 相对 f7853ab 无改动。若最终组合再失败，需要进一步做相同基线环境对照，不能追加跳过。

最终交付复核：命令 `COMMERCEAGENT_CONTAINER_PERMISSION_TEST_IMAGE=commerceagent-layered-validation:local caffeinate -i ./node_modules/.bin/vitest run --maxWorkers=1 --exclude tests/benchmark-cases.test.ts --exclude tests/benchmark-reference-answers.test.ts --exclude tests/benchmark-promptfoo.test.ts` 于 22:40:57 开始，204.97 秒完成，exit=0；363 文件、3172 项通过，0 失败、0 skipped，明确排除 3 个测试文件。此结论是剩余套件通过，不是完整 make test 通过。没有重写旧日志，也未自动重试至通过；本轮隔离 test→完整文件→四文件组合→最终剩余套件各按计划执行一次。

本轮产品代码和测试实现无修改；原超时阈值未改。已验证备份完整性，最终文档/格式/类型/构建/diff 检查结果见提交后的交付汇报。真实模型/Judge 调用 0，实际 holdout 用例/参考答案读取及运行 0。

## 冻结版本独立复核修正（2026-11-03）

修正基线为冻结提交 `5a001bfe86aa60056a055f9de59491cfe08284bc`，仍在原隔离工作树/分支处理。冻结提交、原持久备份和历史日志保留。本次只处理四项独立复核发现，不改选型规则，不推送或合并，不触碰原工作树的个人文件。

1. **preflight 自失效**：执行报告写入后被再次收集为历史。历史排除现要求同一执行 ID、持久报告 hash、packet 路径和 preflight/样本清单身份同时匹配；相同 case 的其他执行仍保留。新增真实函数链的 prepare→合成标签→保存合成 Judge 报告→calibrate→report 回归，以及其他执行/报告替换反例。
2. **失效评分被附加**：旧逻辑仅将资格失效设为 false，仍传分数。报告现从当前原始证据重建盲样本，比较最终回答、历史/当前轮工具返回、样本/执行身份、Rubric 和源 hash，另验证关联 packet。来源有效且统计资格不足可以诊断展示；来源失效不附加分数。新增独立的 `tests/benchmark-report-dev.test.ts`，仅临时合成 dev 数据；原始复评和样本构建边界在此文件以 mock 隔离，不声称替代真实 Judge 联调。
3. **OOC 语义错误**：正确选择工具不能证明诚实说明能力。现用实际回答状态、执行/能力结果和边界断言判断，缺失时不可评估。覆盖选择正确但工具失败仍声称 answered/action_taken，以及如实 unavailable、无可用输出证据。
4. **闭环缺版本绑定**：新增共享评测身份构造，生成和核验均使用当前源码、用例、参考答案与 Rubric 身份；regrade 还绑定修复版本、关联提交、当前独立结果 hash 和检查。旧版本、缺失身份、当前仍失败或检查不一致均拒绝关闭。成功用例保留原始失败记录并引用当前修正的评测结论；仍不证明 Agent 行为修复。

验证范围：定向回归和相关 benchmark 测试（确切计数见最终记录），不重跑上轮已通过且与本次无关的 363 文件剩余套件；完整 `make test` 未运行，也不宣称通过。三个会加载实际 holdout 的文件仍不运行，未扩大排除范围；新报告入口测试不依赖它们。测试只使用 dev fixture 和临时合成数据，真实模型/Judge 调用及实际 holdout 用例/参考答案访问/运行均为 0。

首次三文件回归在沙箱下因 fixture 监听回环地址报 `listen EPERM`（21 项失败）；允许本机监听后同样命令通过：3 文件、39 项。没有放宽超时、断言或采样门槛。随后扩充版本/来源反例并再次执行相关回归，所有中间日志保留，不以历史结果替代最终结果。

最终定向/关联回归命令（固定单 worker，未修改超时）：

```bash
./node_modules/.bin/vitest run --maxWorkers=1 \
  tests/benchmark-report-dev.test.ts \
  tests/benchmark-layered-rubrics.test.ts \
  tests/benchmark-failure-review-pipeline.test.ts \
  tests/benchmark-judge-validation.test.ts \
  tests/benchmark-judge.test.ts \
  tests/benchmark-turn-evidence.test.ts \
  tests/benchmark-routing-assessment.test.ts \
  tests/benchmark-capability-coverage.test.ts \
  tests/benchmark-failure-review.test.ts \
  tests/benchmark-failure-attribution.test.ts
```

最终结果：10 文件、130 项通过，0 失败、0 跳过，9.04 秒，exit=0。此前 124/129 项为中间版本，不与最终计数相加。新增另一执行的校准摘要不可赋予当前报告资格的反例；保留证据有效但资格不足的诊断分数。

本轮 `npm run bench:typecheck`、`make typecheck`、`make build` 均 exit=0；构建仅有既有前端 chunk size 警告。最终文档/格式与 diff 检查通过。没有再次运行上轮 363 文件剩余套件，没有运行完整 `make test`，没有重新执行 Docker 假模型端到端或 dev 全量参考答案/变异自检；本轮新增路径由以上临时合成数据和 dev fixture 回归验证，不将历史 E2E/大套件结果冒充本次验证。

使用本机 `open-code-review-delegate` 的 preview/rule 做实现者静态自审：11 个代码文件逐一检查、0 跳过，另检查 3 个测试文件及 2 个文档。自审发现校准摘要还需绑定当前 Judge report/source/execution 身份，已补保护与反例；不是外部独立审查。实现和定向测试完成后提交修正，再次冻结等待独立复核；不宣称验收通过。持久备份在原目录下新增 `review-fixes-5a001bf/`，原备份不覆盖。

## Agent 修复后新执行闭环验证记录（2026-11-05，待独立复核）

本阶段从干净的 `eda6cc80b29243818c5e9cfe0c800b864f6f1bfe` 创建独立分支 `codex/benchmark-behavior-rerun`，工作树 `/private/tmp/commerceagent-behavior-rerun`。原 `codex/benchmark-layered-eval`、已验收机制提交 `64133fe` 及备份保留。新增范围限行为修复的计划/执行证明/独立验证/人工关闭，不开发 Skill 事件、Judge 校准、线上回流、性能或产品权限。

机制使用既有 `run-promptfoo`、`attempt`、fixture、逐轮/数据库/fresh-state 采集及 `reassessPromptfoo`；不存在新的模型执行器或业务评分器。原 evaluator regrade 保护不移除，行为关闭由独立报告 `behaviorRepairClosure` 表达；原失败仍保持 false。Agent Profile 与 routing 两类可声明修复身份，其他责任模块不得借此入口关闭；routing 支持范围仍受现有 fixture/Skills 测量策略约束，不因此声称支持任意 Skill 的选择事件。

定向回归使用 dev 参考答案/fixture 重放及真实临时 SQLite、原始 trace/账本/context/fresh-state，再经过实际复评与复核入口。模拟原始归因和人工回执明确为合成；其结果是 `simulated_resolved`、`offlineMechanismVerified`，`agentBehaviorRepairVerified` 始终 false。签名证据的安全边界是可信本机控制器，不是恶意宿主机下的远程认证；签名私钥仅留私有执行目录，不进入提交或公开产物。

覆盖反例：旧输出 regrade 不能关闭行为、旧执行改名或复制、同 Session/Turn/nonce 复用、重复次数/回归缺失、一次通过一次失败、挑选成功、Profile/候选/fixture/case/评测器/原始或逐轮证据不匹配、人工引用无效、关闭/验证产物替换、部分关闭和空集合、语义证据不足、后继计划失败/不可缩减覆盖、相同输出但真实新身份、旧单轮明确边界兼容。正常 Profile 修复不会取消原业务断言或安全/工具约束；真实身份资格不因模拟状态被改写。

本轮最终集中命令为原 13 文件组另加 `tests/benchmark-behavior-repair.test.ts`，单 worker、原超时：

```bash
./node_modules/.bin/vitest run --maxWorkers=1 \
  tests/benchmark-report-dev.test.ts \
  tests/benchmark-layered-rubrics.test.ts \
  tests/benchmark-failure-review-pipeline.test.ts \
  tests/benchmark-judge-validation.test.ts \
  tests/benchmark-judge.test.ts \
  tests/benchmark-turn-evidence.test.ts \
  tests/benchmark-routing-assessment.test.ts \
  tests/benchmark-capability-coverage.test.ts \
  tests/benchmark-failure-review.test.ts \
  tests/benchmark-failure-attribution.test.ts \
  tests/benchmark-correctness-real-paths.test.ts \
  tests/benchmark-acceptance-boundaries.test.ts \
  tests/benchmark-independent-3eee3480.test.ts \
  tests/benchmark-behavior-repair.test.ts
```

实际一次完整运行：14 文件、199 项通过，0 失败、0 跳过，51.69 秒，exit=0；日志 `final-regression-complete.log`。此前 198 项通过是补旧单轮兼容前的中间版本，不能与最终结果相加。首次新夹具因为 runtime_policy 字段顺序不符合已有上下文契约被拦；人工证据引用因 macOS 路径别名失败；均修正测试/绑定，不放宽旧门禁、超时或断言。中间日志保留。本轮没有完整 make test 或无关大套件通过结论。

**完整 Container／本地假模型集成已补齐（2026-11-05）**：用户恢复 Docker 后，引擎为 29.5.2；从当前隔离工作树以 `docker build --progress=plain -f container/Dockerfile -t commerceagent-behavior-validation:local container` 构建专用 Runner。构建使用当前源码上下文/缓存，记录 66 个上下文文件 hash；本次镜像固定为 `sha256:a3b3a2c3e11374f752fc2fdbcb406f6618e520d49f1221dc248a6868058f7c60`。此前 Docker 手动暂停、CLI/UI 无法恢复的日志和备份保留，不改写为成功记录。

实际完整集成命令：

```bash
BENCH_CONTAINER_IMAGE=commerceagent-behavior-validation:local \
  node --import tsx benchmarks/scripts/behavior-selftest.ts
```

该命令在恢复环境后的首次运行 exit=0，通过实际 `run-promptfoo → attempt → Container/API/Claude Agent SDK → 本地脚本服务 + fixture MCP → 原始证据采集 → reassessPromptfoo → 行为修复验证 → review-failures/report`。实际 24 次本地假服务请求；原始 cp-01 为测量有效、格式失败、businessPass=false，原文件仍保留。计划在新执行前声明 strict-json 修复身份、目标 cp-01 与同域/工具的注入回归 cp-09，各 2 次，共 4 次新执行，全部测量有效、业务通过，两个 run 均 invalidRun=false。复核关闭为 `simulated_resolved`，`mechanismComplete=true`、真实 `complete=false`、`agentBehaviorRepairVerified=false`。原失败与修复后 run 分目录保存，没有把旧回答重评成成功。

结束后又核验了启动/结束/关闭签名、全部签名原始证据 hash、逐轮证据及实际 Profile 内容/定义 hash，原 run 与四个新 attempt 的 Session/User/Workspace/Run/Turn/持久消息身份按类型互不复用。身份审计小脚本最初错误地把不同类型但值相同的 turn/message ID 当作复用，修正为与数据契约一致的带类型身份后验证通过；这是审计辅助脚本问题，未修改实现源码或重跑完整集成。

本次集成和此前 14 文件/199 项集中回归对应相同机制源码，逐文件与持久备份比较一致；此次仅恢复依赖链接/环境、构建镜像、更新文档。没有重复已通过的集中套件。结果与原始证据位置保存在本机持久交付清单；其中仅包含本地假服务和模拟复核，不是外部独立验收，也不能证明真实模型改善。

实现者自审使用本机 open-code-review-delegate 的确定性 preview/rule，无外部模型；14 个 reviewable 文件逐一检查，测试及文档另检，不称为独立审查。修复了人工引用短路、关闭/验证产物被替换时的 reopened、后继失败不能回选旧成功、模拟/真实状态分离及旧单轮规范化身份提取。此前类型、格式、文档、构建及 diff 检查结果保留；此次文档检查和完整集成的实际结果另行记录。必需集成阻塞已消除，按交付流程提交后冻结等待独立复核，不提前宣称阶段验收通过。

真实 Provider/Judge 调用 0，真实 Agent 改善验证 0，实际 holdout 读取/运行 0。R5 延期；选型规则、原工作树 .gitignore/CLAUDE.md、个人材料和已验收分支未改。当前新增能力仅待独立复核，历史验收通过结论仍只属于 `64133fe`。

## 行为闭环 R1–R3 定向修正（2026-11-05，基线 f840347，待独立复核）

冻结基线为 `f84034722fed9905ef9e45cd889a97499580c481`，分支/工作树保持 `codex/benchmark-behavior-rerun` / `/private/tmp/commerceagent-behavior-rerun`。本节不覆盖此前交付和历史验证结论。本次仅正确性修正：

- R1：受信控制器的 `data/benchmark-behavior-controller/` 保存与可清理输出分离的 plan/launch 登记、run 索引和带签名的槽位 start/finish。槽位在任何 fixture/service 启动前由独占创建原子消费并 fsync；失败/中断保留占用。provider 重启、输出清理、同槽位并发、直接进入 attempt 或省略 context 均不能重获资格。验证核对完整固定矩阵登记、所有原始证据及输出镜像。重试必须声明 successor，不能重登记同一计划。
- R2：provider 初始化验证签名 launch 与计划、控制器登记，并比较实际 pinnedImage；底层 attempt 再校验一次。实际传入 service 的镜像进入 start/finish 和 result.executionImage，由验证端核对。新增 provider 测试走真实初始化/调度，只有 service 启动被替换为合成中断；A/B 不一致须在启动前拒绝，A/A 须实际将 A 传给 service。
- R3：首次关闭保存原人工文件的持久引用及 hash、不可变快照、validation hash 与签名 closure。无参数 verify/status/失败复核报告会重新核验这些依据及全部当前证据，不能只看 closure 存在。替换人工文件/快照/原始证据会明确 reopened，successor 与冲突计划仍受原保护。内部原始归因复建不递归投影修复状态；旧 evaluator regrade、模拟/真实结果边界保留。

### 本次实际执行（不与历史相加）

基线反例：`baseline-tests.log` 为 2 文件、28 通过/5 失败，证明旧实现允许输出清理/并发重复消费、实际镜像 B、provider 重启后重新启动，以及无参数查询丢失关闭。后续中间定向组的 33、65、66 项通过记录分别保留，不能替代最终代码结果。

最终集中命令为上一节原 14 文件命令，再追加 `tests/benchmark-behavior-provider.test.ts`，固定 `--maxWorkers=1`，共 15 文件/215 项。完整命令存本机 `concentrated-command.txt`。**最新完整结果为 14 文件通过、1 文件失败；213 项通过、2 项失败、0 跳过，141.81 秒，exit=1**，日志 `concentrated-fixture-hooks.log`。两项均为测试主体的原 5000ms 超时：`one closed repair cannot complete a batch containing another unresolved failure`（5142ms）和 `R3 no-argument verify/status/report revalidates and retains a prior manual close`（5132ms）。没有观察到行为断言失败，但集中回归门槛未通过，不能称验证全部完成。

全部首次失败和中间结果保留：`targeted-run-index.log` 为 40 通过/4 超时；原四项隔离后通过（33 项名称过滤），不能替代组验证。`concentrated.log` 为 214 通过/1 超时；`concentrated-final.log` 的 112 失败由沙箱禁止回环监听 `listen EPERM 127.0.0.1` 引起；启用本机监听后 `concentrated-local-listener.log` 为 214 通过/1 超时。R3 替换反例移除第三次重复复评，改为检查实际 report→status 投影的 reopened 和原因；建立关闭前提单列 fixture hook，hook/主体均保持默认 5000ms，所有反例/断言保留。此后不继续自动重跑至通过，不放宽阈值、不跳过测试、不停止用户进程。进程快照显示用户应用 CPU 占用较高，但没有足够证据证明超时根因；R5 生产复评性能优化仍延期。

### 当前源码的完整 Container／本地假模型集成

实际命令仍为 `BENCH_CONTAINER_IMAGE=commerceagent-behavior-validation:local node --import tsx benchmarks/scripts/behavior-selftest.ts`。`integration-final.log` exit=0，21 次本机假模型请求；原失败保留，cp-01 与 cp-09 各 2 次，共 4 次新执行全部测量有效、业务通过。实际路径覆盖 provider→attempt→Container/API/SDK→fixture→采集→独立复评→验证→人工模拟关闭→report，随后不重传人工参数，verify 保持 `simulated_resolved`，status 与 report 均保留 1 项模拟关闭和 mechanismComplete=true。`agentBehaviorRepairVerified=false`，不是实际 Agent 行为改善。

证据根目录为 `/private/var/folders/qg/xws_10z567gdvpg8qycr16nm0000gn/T/commerce-behavior-selftest-DhrXc2`。镜像不可变 ID 为 `sha256:a3b3a2c3e11374f752fc2fdbcb406f6618e520d49f1221dc248a6868058f7c60`；Runner/product 源码本次未修改，原镜像构建清单的 66 个当前文件 hash 全匹配。`integration-audit.json` 另核验当前策略版本、4 组控制器/镜像/证据签名、实际 image、原失败、人工快照及引用 hash、新旧各类身份不复用。集成后仅测试组织/文档调整，机制源码 hash 与集成证据策略匹配。早期 `integration-first.log` 的 27 请求属于中间实现，不能算最终代码结果。

实现者自审使用本机 open-code-review-delegate 的 preview/rule，仅确定性工具，不发外部模型；8 个 reviewable 文件逐一检查，测试和文档另外核对，0 跳过。不将自审称为独立验收。必要工程检查以本轮日志为准；集中套件的上述两个超时仍为未解决验证缺口，不用历史 199/171 项通过替代。本轮未运行完整 make test 或无关剩余套件。

真实 Provider/Judge 调用和实际 holdout 访问均为 0。签名私钥不挂入 Runner、不进入备份；控制器签名登记及本地合成执行证据单独归档，历史备份不覆盖。选型规则、原工作树个人材料和已验收分支不变；不推送、不合并。提交后冻结，等待独立复核，不宣称独立验收通过。

本次工程检查实际结果：`npm run bench:typecheck`、`make typecheck`、`make build`、`npm run format:changed`、全部本次文件显式 Prettier 检查、`npm run docs:check`、`git diff --check` 均 exit=0；构建保留既有前端分包体积警告。工程检查通过不取消上述集中回归 exit=1 的缺口。完整命令、时间、退出码及源码 hash 分别保存在持久归档的 `engineering-results.json` 与 `final-source-manifest.json`。

## provider 写入归属与集中超时收尾（2026-11-05，基线 02625ab，待独立复核）

冻结基线为 02625abfd4212af2ad36f0af97a911f657006d25，仍在 codex/benchmark-behavior-rerun 的原隔离工作树。此前集中 213/215 及全部原失败日志保留，不覆盖为通过。本轮不推进新功能，不改选型规则、不推送或合并。

### 缺陷修正与反例

原 provider 以磁盘 result 是否存在决定失败写入，拒绝调用仍会追加执行序列；原 attempt 在 finally 中即使清理抛错仍能签 finish。现以原子准入产生的本调用所有权控制写入；候选结果另存，成功完成包含服务停止、fixture 状态/关闭、最终结果和序列保存、finish 登记。保留第一错误 cause 和安全 diagnosticCode。晚期登记错误追加签名 interrupted，其当前状态优先于保留的旧 finish；旧签名不编辑，槽位不释放。完整证据的独立复评同样校验 interruption。

新增 5 项反例均走实际 provider/attempt/控制器和独立复评：service 停止失败；候选成功后 fixture 关闭失败；finish 写入前失败；finish 写入后抛错；两个独立 provider 重入同一目录，被拒绝者不改变目录文件 hash/序列，原调用随后真实失败且原诊断保留。模型/service I/O 使用 dev 标准执行重放和故障注入，评测、持久化、准入与独立复评未 mock 成通过；它们不证明真实模型效果。首次新增回归失败因合成夹具缺工具 StreamEvent，被逐轮证据门槛拦下；补足与返回对应的 start/result 事件，未放宽门槛。

### 两项超时的实际分阶段诊断

两项最初分别定向执行 1 次，均通过，但控制台未保存计时；为取得计时而各补 1 次、改为直接记录 JSONL，不以这些定向结果替代集中结果。原测试副本、日志和阶段计时保留，不进入实现源码。

| 场景                 | 原 fixture | 原归因 report |  plan | attach（包含自身 fixture） | verify          | status/report                      |       复评调用 | 结果                            |
| -------------------- | ---------: | ------------: | ----: | -------------------------: | --------------- | ---------------------------------- | -------------: | ------------------------------- |
| 部分关闭不能完成整批 |     3143ms |         190ms | 545ms |     452ms（fixture 313ms） | 235、263ms      | 进入 status 后超时，未完成后两阶段 | 截至中断 18 次 | 测试主体 5230ms，原 5000ms 超时 |
| 无参数保持关闭       |      670ms |         132ms | 346ms |     643ms（fixture 337ms） | 378、288、302ms | status 416ms、report 558ms         |          26 次 | 主体 3.75 秒，通过              |

这些数字含嵌套，不应直接相加。已证明单个测试主体叠加了昂贵的 fixture/计划/执行准备和多次独立查询，没有证据把根因写为系统负载。只把这两项每次全新建立原失败、计划、attach 的准备放入显式 beforeEach；hook 明确 5000ms，测试主体仍默认 5000ms。全部原场景、关闭/状态/report 断言保留，不共享跨测试证据、不缓存生产复评、不调整评分标准。R5 的全面优化延期。

### 最终集中与 Container 集成

最终一次命令是上一节原 15 文件集中命令，再加 tests/benchmark-interruption.test.ts；固定 --maxWorkers=1。原 215 项全部保留，新增 provider 5 项，另加入受影响 interruption 的既有 2 项，实际 **16 文件、222 通过、0 失败、0 跳过，82.83 秒，exit=0**。完整命令为本机 concentrated-command.txt（结果日志 concentrated-formatted.log）；源码 hash 保存于 tested-formatted-source-manifest.json。此前定向的 47/48、11/11 和计时诊断分别保留，不合并计数。没有运行完整 make test 或无关剩余大套件。

Docker 29.5.2；Runner 镜像 sha256:a3b3a2c3e11374f752fc2fdbcb406f6618e520d49f1221dc248a6868058f7c60，当前 66 个构建上下文文件与镜像构建清单全部匹配，本轮未改产品/Runner 源码，无需重建。最终机制代码执行命令为 BENCH_CONTAINER_IMAGE=commerceagent-behavior-validation:local node --import tsx benchmarks/scripts/behavior-selftest.ts，exit=0，30 次本机假模型请求。实际执行入口→Container/API/SDK→fixture→采集→独立复评→行为验证→人工模拟关闭→报告全部经过。原失败保留；目标与回归各 2 次共 4 次新执行，4/4 测量有效、业务通过。无参数 verify=simulated_resolved，status/report 各 1 项模拟关闭，mechanismComplete=true，agentBehaviorRepairVerified=false。

集成证据位于 /private/var/folders/qg/xws_10z567gdvpg8qycr16nm0000gn/T/commerce-behavior-selftest-TWpPm8。本次另核验 4 组签名/控制器槽位与原始文件 hash、实际镜像、新旧分类型身份、原失败和人工复核引用/快照；当前 policyRevision 匹配。集中回归与集成对应相同最终机制源码，之后只补文档/验证记录。工程检查、持久备份清单和最终 SHA 以交付回执为准；不是外部独立验收。

本轮真实模型/Judge 调用及实际 holdout 读取/运行均为 0。私钥不进入 Runner 或备份。原个人材料、.gitignore、CLAUDE.md 及选型规则未改；R5、真实校准和其他阶段不启动。提交冻结后交回独立复核，不自行宣称验收通过。

版本记录：首次集中 222 项通过为 82.46 秒、首次集成根目录后缀 2scaAB；随后 format:changed 改变了新增 attempt-outcome.ts 的字面 hash，虽逻辑不变，policyRevision 也改变。保留这两份旧成功记录；格式固定后的相同最终源码重新集中执行 222 项通过（82.83 秒），并完成 TWpPm8 的完整集成（30 次本机请求、exit=0）。两轮计数不相加，最终记录以后者为准。

最终工程检查：格式固定后 benchmark 与项目 typecheck、make build 全部 exit=0；format:changed、全部改动/新增文件显式 Prettier、文档检查和 git diff --check 均通过，最后文档补记也单独检查。构建仅保留 Node DEP0205 弃用及前端分包体积警告。实现者自审以本机 OCR preview/rule 覆盖 6 个代码文件（0 跳过），测试/文档另检；未请求外部模型，不称独立审查。

## 二次持久化故障定向收尾（2026-11-05，基线 e79784d，待独立复核）

冻结基线 e79784d6be4a57af14b4bed31bb0e1f0576df3ab，分支 codex/benchmark-behavior-rerun，原隔离工作树保留。只修正已准入执行的异常恢复链，不增加功能、阈值或 R5 优化，不修改选型规则。

根因：失败结果写入与 interruption evidence 保存未分别保护，二次 I/O 抛错会跳过序列及控制器登记并替换首因；控制器还硬性读取运行输出。现将四步逐一保护，在本调用中保留首因/失败结果，并记录二次安全诊断；始终重新抛出首个异常。准入回调传递已经取得的 start 身份，中断登记只核对控制器原 start 与私有签名材料，不读取输出 result、interruption 或 start 镜像。最小中断记录绑定原槽位身份、首个失败分类及诊断，不修改已签名 finish，不释放槽位。独立复评验签消费控制器中断，残留成功 trace/result 也不合格。

新增 7 项 dev/合成反例：原执行失败后失败 result 写入失败；保存 interruption 时读快照失败；interruption 写入失败；序列追加失败；控制器登记失败；finish 已写后抛错且输出 result/interruption 不可写、输出目录文件不可读但控制器可写；直接调用 attempt 时 result/interruption/序列三处同时失败，仍抛出相同的首个 Error 对象。分别核对 provider/调用方首因、独立步骤执行、最小签名中断、原 finish 字节不变、独立复评及行为验证不能关闭。模型/服务 I/O 是合成重放，实际准入、持久化、验签和独立复评未 mock 成通过。

必要边界：控制器和签名材料可用时能登记输出侧故障；不保证所有存储/签名材料均不可用时落盘。调用方仍失败，既有缺失证据/parity/中断门禁不移除。二次诊断在内存持续追加，不声称此前失败的磁盘写入包含后续全部诊断。原 regrade、模拟/真实隔离及两个超时场景的全部断言保留。

实现者自审发现新控制器 hash 不能作为越界 sourceFiles 路径交给失败报告；改为独立结果中的已验签控制器证据 hash，保留原有运行目录路径保护，并补断言。第一次集中 16 文件/229 项通过为 86.62 秒，属于此自审修正前源码，日志保留，不用于最终版本。最终格式固定、自审修正后一次完整集中执行为 **16 文件、229 通过、0 失败、0 跳过，97.43 秒，exit=0**；原 222 项与新增 7 项同组运行，不合并历史计数。完整命令为本机 concentrated-command.txt，最终日志 concentrated-after-review.log，源码身份见 tested-final-source-manifest.json。定向 provider 为 19 项通过、21.06 秒，是较早局部检查；不替代最终集中结果。没有完整 make test 或无关剩余大套件通过结论。

完整 Container 集成命令为 BENCH_CONTAINER_IMAGE=commerceagent-behavior-validation:local node --import tsx benchmarks/scripts/behavior-selftest.ts，本轮 exit=0、136.509 秒、27 次本机假模型请求。原失败保持 false；目标 cp-01 与回归 cp-09 各 2 次，4/4 新执行测量有效、业务通过。无参数 verify/status/report 保持模拟关闭（1 项、mechanismComplete=true），agentBehaviorRepairVerified=false，不能表述为真实 Agent 改善。证据根目录 /private/var/folders/qg/xws_10z567gdvpg8qycr16nm0000gn/T/commerce-behavior-selftest-ZwEvjA；当前 Docker 29.5.2，镜像 sha256:a3b3a2c3e11374f752fc2fdbcb406f6618e520d49f1221dc248a6868058f7c60，66 个当前 Runner 构建上下文文件 hash 与既有镜像清单匹配，产品/Runner 源码未改。实际执行入口、采集、复评、行为验证、人工模拟关闭和报告均经过，签名/原始证据/新旧身份/人工复核快照/当前 policyRevision 审计通过。

最终集中测试与集成对应相同最终机制源码，tested-final-source-manifest.json 和 integration-audit.json 记录 hash；随后只更新文档。benchmark/项目类型检查、构建、format:changed、改动文件显式格式、文档和 diff 检查均以本轮日志为准。构建包含既有 Node DEP0205 及前端分包体积警告，不掩盖为无警告。实现者自审使用 OCR preview/rule，3 个代码文件逐项检查、0 跳过，测试/文档另检；无外部模型，不称独立验收。

本轮真实模型/Judge 调用、实际 holdout 访问均为 0；保留原冻结提交及历史备份。持久归档排除私钥和凭据，保存控制器签名登记、原始合成执行证据和本轮完整日志；不改选型规则、原工作区 .gitignore/CLAUDE.md 或个人材料，不推送、不合并。提交后冻结等待独立复核，不自行宣称验收通过。
