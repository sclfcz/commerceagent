# 分层评测交付验证记录（2026-11-03）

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
