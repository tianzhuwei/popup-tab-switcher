# Smart ranking 模块与开发指南

如果首次接触本模块，建议先打开 [HTML 中文阅读版](guide.html)：用具体排序实例、可切换的请求时序、文件关系图和分步开发案例解释本页内容。HTML 可直接离线阅读，无需安装依赖；本页保留便于代码审查的技术索引，两者随相关规则一同更新。

本模块在后台准备可选预测。浮窗打开时优先读取缓存；没有缓存时立即按访问顺序展示，再优先请求预测。在用户继续按键、移动鼠标或滚动前，匹配结果可为本次浮窗补排一次；交互后同时锁定顺序和概率。已关闭或被替换的浮窗忽略迟到结果。选中标签按 ID 保持，行交换使用短时 transform 动画；系统要求减少动态效果时跳过动画。

当前交付版本、提交与人工验收统一见[实施进度](../../../docs/implementation-progress.md)。本说明记录模块职责和当前行为，不重复维护发布状态。

## 从哪里开始读

如果准备开发排序算法，建议按以下顺序阅读：

1. [policy.ts](policy.ts)：哪些标签可以进入模型、候选如何初筛、模型能看到哪些特征。
2. [model-client.ts](model-client.ts)：如何把候选和特征组织成 System One 请求、如何解释返回概率。
3. [ordering.ts](ordering.ts)：如何将概率转成真实列表位置，以及固定区和 MRU 如何保留。
4. [service.ts](service.ts)：什么时候请求、什么时候复用结果、观察数据和配置如何保存。
5. [开发任务与修改位置](#开发任务与修改位置)、[一次算法修改怎样完成](#一次算法修改怎样完成)：决定改动范围、诊断证据和必要验证。

**候选初筛、模型预测、列表排序是三个不同步骤。** 调整初筛分数只影响最多 20 个模型候选；调整问题描述会影响模型概率；调整最终展示顺序才属于 `ordering.ts`。不要在 UI 里再实现一套算法。

## 文件之间如何协作

### 目录内的文件

| 文件                                               | 职责与主要入口                                                                                | 上下游关系                                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [contracts.ts](contracts.ts)                       | 配置、状态、消息及 `IPopupRankingUpdate` 类型；消息构造函数                                   | 设置 UI、`ui/api`、后台 handlers 共用；无存储和网络操作                                    |
| [config.ts](config.ts)                             | 默认服务商配置、`normalizeSmartRankingConfig`、`getRankingPermissionOrigin`、缓存概率总和校验 | 被 UI、service、连接测试、model-client 使用；纯校验，不申请权限                            |
| [handlers.ts](handlers.ts)                         | 配置读取、API Save、立即开关、Test 的可信发送者校验                                           | `app/message-handlers.ts` 注册；写配置转给 service，Test 转给 connection-check             |
| [connection-check.ts](connection-check.ts)         | `testSmartRankingConfig`，使用草稿和合成数据测试接口                                          | 直接调用 model-client；不保存设置、不读取真实标签，也不进入正式推理记录                    |
| [service.ts](service.ts)                           | `initSmartRanking`、两种 snapshot 入口、预取、缓存、观察与配置持久化                          | 后台协调中心；调用 policy、TabRelations、model-client、ordering 和 activity 记录能力       |
| [policy.ts](policy.ts)                             | `createRankingInput`、`createRankingPlan`、`getProtectedTabIds`、`decayCount`                 | 从注册表建立统一输入，用域名统计与关系特征产生候选、state、criteria 和缓存签名；不发请求   |
| [tab-relations.ts](tab-relations.ts)               | `TabRelations`：来源链、页面访问、双向切换、恢复及淘汰                                        | service 按浏览器事件更新；policy 通过 `getFeatures` 读取；复用 policy 的页面过滤与衰减规则 |
| [model-client.ts](model-client.ts)                 | `requestTabRanking`、`parseRankingResponse`、`RankingRequestError`                            | 接收已准备好的 state／criteria，调用服务商并校验响应；不决定候选和 UI 顺序，也不管理缓存   |
| [ordering.ts](ordering.ts)                         | `applyRanking`、`orderPopupTabs`                                                              | 后台根据概率提升候选，前端根据已冻结概率投影列表；两者共用内部 `rankSlots`                 |
| [evaluation-contracts.ts](evaluation-contracts.ts) | 离线输入、指标和报告类型                                                                      | 供 evaluation 与 CLI 使用；与在线消息契约分开                                              |
| [evaluation.ts](evaluation.ts)                     | `parseEvaluationRecord`、`evaluateRanking`                                                    | 消费显式导出的诊断证据；由 `scripts/evaluate-ranking.ts` 调用，不进入扩展运行入口          |

`*-test.ts` 的覆盖范围见[必要检查](#必要检查)。本目录没有统一 barrel 入口；调用者按职责导入具体文件，避免 UI 意外加载后台状态。

### 主要调用关系

下图的箭头表示主要调用或数据传递，不是完整的 import 图；类型依赖与错误回退省略。

```mermaid
flowchart TD
  background["app/background.ts：启动与浏览器事件"] --> service["ranking/service.ts：调度、配置、缓存"]
  switcher["switcher/handlers.ts + service.ts：浮窗快照"] --> service
  service --> relations["tab-relations.ts：观察与关系"]
  service --> policy["policy.ts：生成候选与请求计划"]
  policy -->|读取特征| relations
  service --> model["model-client.ts：请求与解析"]
  service --> ordering["ordering.ts：后台排序投影"]
  service --> activity["activity/inference-recorder.ts：推理证据"]
  service -->|快照返回| switcher
  switcher --> ui["ui/switcher：接受结果、锁定与动画"]
  ui -->|经 ui/api 共用纯函数| ordering
  settings["ui/settings → ui/api → ranking/handlers.ts"] --> service
  settings --> probe["connection-check.ts：合成 Test"]
  probe --> model
```

目录外还有几处开发时必须一起理解：

| 位置                                                                                                                          | 与 ranking 的边界                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [app/background.ts](../../app/background.ts)、[app/message-handlers.ts](../../app/message-handlers.ts)                        | 启动后台服务、装配消息 handlers；不在这里编写算法                                                                                              |
| [switcher/handlers.ts](../switcher/handlers.ts)、[switcher/service.ts](../switcher/service.ts)                                | 构建浮窗输入、验证本次弹窗与所属文档、返回初始与补排快照。**`GetSmartRankingUpdate` 在这里处理，不在 ranking/handlers.ts**                     |
| [ui/api/ranking.ts](../../ui/api/ranking.ts)                                                                                  | UI 的消息与权限入口；转出纯函数 `orderPopupTabs`，不向 UI 暴露后台 service                                                                     |
| [ui/settings/smart-ranking-settings.tsx](../../ui/settings/smart-ranking-settings.tsx)                                        | 管理 API 草稿、即时开关和原生点击栈内的权限申请                                                                                                |
| [ui/switcher/controller.ts](../../ui/switcher/controller.ts)、[popup-store.ts](../../ui/switcher/popup-store.ts)              | 请求并接受补排、保持选中 ID、更新行与动画；本地交互锁由 [opening-policy.ts](../switcher/opening-policy.ts) 管理                                |
| [activity/inference-recorder.ts](../activity/inference-recorder.ts)、[decision-recorder.ts](../activity/decision-recorder.ts) | 前者记录实际请求与响应，后者关联呼出、冻结候选、真实展示和实际结果；UI 的展示回执来自 [decision-trace.ts](../../ui/switcher/decision-trace.ts) |
| [activity/history/](../activity/history/)、[learning-service.ts](../activity/learning-service.ts)                             | 可选浏览历史导入与本地采集；这些摘要目前没有输入模型。持久化历史、事件和决策归 activity 管理                                                   |

`service.ts` 可以依赖 Chrome 和业务服务；policy、ordering、config 不应引入 DOM、网络、存储或后台单例。生产代码的 modules 不导入 app／ui。当前 ranking 与 activity 存在记录、类型及版本上的协作，不能把整套 ranking service 当成可直接用于桌面端的纯算法包；优先复用纯策略与排序部分。

## 一次预测怎样到达列表

### 后台预取

1. `initSmartRanking` 注册激活、创建、导航、关闭、替换和窗口焦点事件。观察通过 `observationQueue` 串行执行，更新域名统计与 `TabRelations`。
2. `scheduleSmartRanking` 延后调用 `refreshRanking`；后者读取设置、标签注册表与当前活动标签，再经 `createRankingInput`／`createRankingPlan` 生成计划。
3. `requestPrediction` 先查缓存与在途请求，再检查暂停、退避和预算。真正调用模型的是 `runPrediction` → `requestTabRanking`。
4. 合格响应进入缓存，同时异步完成 inference 记录。预取本身不会把新的排序主动推送到已经打开的浮窗。

### 呼出、首屏与一次补排

1. 浮窗请求 `GET_MODEL`。switcher handler 构造与预取相同的 `IRankingInput`，调用 `getSmartRankingSnapshot`；该入口不等待模型网络响应。
2. 缓存命中：`createSnapshot` → `applyRanking` 产生已排序首屏。缓存未命中且有合格计划：先返回原列表与 `rankingPending: true`。
3. controller 发现 pending 后，每次呼出只发一次 `getSmartRankingUpdate(popupId)`。switcher 验证所有权后调用 `requestSmartRankingSnapshot`，优先请求本次计划或复用匹配的在途请求；这是单次请求响应，不是轮询。
4. 返回前，switcher 再核对浮窗快照、活动标签、所属文档和上下文指纹。前端还要检查该次 opening 是否仍存在、未锁定、未应用过结果。
5. 只有通过两端检查才更新 store，保持选中标签 ID，记录真实展示并执行行交换动画。键盘、鼠标或滚动使本次顺序和概率锁定；关闭、替换或过期结果不得重新打开浮窗。

**模型返回成功不等于用户看到了这次预测。** 请求、送达、渲染、锁定与确认分别留证；分析效果时使用确认展示所引用的 inference，而不是任意一条成功请求。

### 配置与连接测试

设置 UI → `ui/api/ranking.ts` → 消息分发 → `ranking/handlers.ts`，随后分为三条路径：

- 开关 → `setSmartRankingEnabled(boolean)`：立即保存并使用已存 API 配置。
- Save → `saveSmartRankingConfig`：保存服务商、接口和 Key，保留真实 enabled 状态。
- Test → `connection-check.ts` → `model-client.ts`：用当前草稿和合成候选请求接口，不保存配置。Test 会联网，但不走正式预测的缓存／预取／学习记录链路，不能证明真实排序已经生效。

## 关键数据怎样传递

| 数据                                                      | 产生位置与用途                            | 开发时要保留的约定                                                                                                                                |
| --------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IRankingInput`                                           | policy 从标签注册表读取；供首屏与预取共用 | `recentTabs` 是当前窗口作用域内的完整 MRU；`visibleTabs` 是原始可见列表，两者不是同一候选集合                                                     |
| `IRankingPlan`                                            | `createRankingPlan` 返回                  | `candidates` 是最多 20 个普通模型候选；`criteria` 与 `state.candidates` 使用同一批 ID；`key` 是作用域＋当前标签，`signature` 判定上下文是否可复用 |
| 服务商概率与缓存概率                                      | model-client 校验，service 缓存           | 键为 `tab_<Chrome tab ID>`，值为 0–1；缺失与真实 0 的含义不能混淆                                                                                 |
| UI `tabProbabilities`                                     | service 的 `createSnapshot` 转换          | 键改为 `String(tab.id)`，只投影返回的列表；`orderPopupTabs` 使用此格式，不接受带 `tab_` 前缀的键                                                  |
| `tabVisitRanks`                                           | switcher 从本次输入计算                   | UI 处理同概率／零概率以及取消固定时，用这份 MRU 恢复位置，不能按请求候选数组顺序猜测                                                              |
| `popupId`／`decisionId`、`inferenceId`、`displayRevision` | opening、请求记录与展示回执分别产生       | 一次呼出可复用此前 inference，也可晚到补排；一次 decision 可有多个展示 revision，不能假设一一对应                                                 |

这里至少有三种候选范围：本次注册表里的全部标签、最多 20 个模型选择项、实际展示行。固定区属于展示和真实决策记录，但不属于模型选择项；列表只展示部分普通候选时，可见概率总和自然不一定等于 100%。

### 状态放在哪里

| 数据／键                                        | 存储位置                                 | 生命周期与用途                                                                                                                       |
| ----------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `smartRankingConfig`、`smartRankingProviders`   | `chrome.storage.local`，仅可信扩展上下文 | 即时开关和当前 API 配置、各服务商独立配置；保留于更新／重启，清学习数据不删除凭据                                                    |
| `smartRankingHistory`                           | `chrome.storage.local`                   | 最多 100 个域名的旧在线使用统计；停用保留，清学习数据时删除。它不是 Chrome History 导入库                                            |
| `smartRankingDailyUsage`                        | `chrome.storage.local`                   | 正式预测的当日请求计数；开关、API Save、清学习数据不重置当日预算                                                                     |
| `smartRankingCache`、`smartRankingTabRelations` | `chrome.storage.session`                 | 有界预测与标签关系，跨 worker 休眠恢复；停用时清理，更新／重新加载／浏览器重启后清空                                                 |
| `smartRankingRequestControl`                    | `chrome.storage.session`                 | 暂停、退避、上次请求时间及配置摘要；API Save 重置控制，即时开关与清学习数据保留                                                      |
| `activityLearningClearPending`                  | `chrome.storage.local`                   | 跨存储清理的恢复标记；未完成清理时阻止旧证据重新进入预测                                                                             |
| readiness counters                              | service 的 worker 内存                   | 当前运行期的缓存／预取／请求计数；worker 重启或清学习数据后归零，未包含在现有决策 JSONL 中                                           |
| 冻结请求、决策、展示、结果、导入历史            | activity 管理的 IndexedDB                | 受统一数据契约、容量和清理策略约束；ranking 不另建长期事件库，详见[架构与数据契约](../../../docs/architecture-and-data-contracts.md) |

新增统计先决定它属于会话关系、在线小型摘要还是长期学习证据，不要直接往 `service.ts` 的 local／session 对象里无限追加。

## 请求、排序与生命周期

Smart ranking 开关通过独立的 `SetSmartRankingEnabled` 立即持久化并生效，后台只使用已保存的 API 配置，开关消息不携带 API 草稿。Save／`SetSmartRankingConfig` 只保存服务商、接口和 Key，忽略草稿中的 enabled，并保留执行时的真实开关状态。两类修改共用串行配置写入队列，防止并发保存互相覆盖；显式 Reset 仍恢复开关与 API 默认值。配置页切换时保留未保存的服务商／接口／Key 草稿，失败回退到已保存开关；启用时的权限申请保持原生点击栈。

后台预取等待 1.5 秒停留，至少间隔 10 秒，忽略仅标题变化的更新；缓存签名使用标签 ID、域名及关系状态，不使用标题。明确呼出且没有缓存时跳过预取等待，并复用匹配的在途请求。浮窗最多等待 2 秒接收补排结果，请求可继续运行以预热缓存；请求超时为 8 秒。预测缓存最多 8 份、有效期 10 分钟。

鉴权／配置错误暂停请求，直到保存 API 配置；限流按 1 至 30 分钟指数退避，其他失败退避 1 分钟。当日达到 300 次请求后停止预取，达到 500 次后停止全部请求。

`smartRankingRequestControl` 在 `chrome.storage.session` 中保存暂停状态、重试截止时间、递增退避与上次请求时间。恢复时核对服务商、接口和 API Key 的 SHA-256 配置摘要；session 不复制明文 API Key。worker 休眠或重新启动后恢复控制，保存 API 配置时重置控制，立即开关或清除学习数据时保留。扩展重新加载／更新或浏览器重启会按 session 生命周期清空这些运行期状态。

所有有预测的普通候选按概率降序填入可重排位置；概率相同，包括同为 0 时，保留最近访问顺序（MRU）。固定标签、当前标签、上一个标签，以及没有预测的标签（如本地或不符合条件的页面）保留原位置。固定区（置顶、当前、上一个标签）不作为模型选择项，不显示概率；呼出期间将普通标签固定时也隐藏原有概率，取消固定后可使用该次开窗已冻结的预测，不重发请求。

域名与标签统计按两周半衰期衰减。计入新访问前，先将已有访问与转移计数衰减到同一时间点，返回某域名不会恢复旧历史的权重。域名使用统计最多保留 100 个域名；停用 Smart ranking 时保留长期历史，停止 ranking 的新观察和预测，并清理临时关系／缓存。Diagnostics 中已开启本地采集或历史导入时，activity 继续独立记录；这些新历史汇总尚未进入模型输入。恢复时从新的观察边界开始。

当前页面不符合预测条件时使用占位上下文，仍可预测符合条件的候选。预测假设用户已呼出切换器，且将从给定普通候选中选一个标签；它不预测用户是否会选择固定区。百分比是模型在该候选池中的相对概率；服务商省略零概率项或舍入时会按现有校验规则归一化。它不是实测准确率，也不会对当前可见行重新凑成 100%。未知响应键（如已移除的 `other`）被忽略。

只有非无痕、普通 HTTP(S) 页面且主机名看起来属于公共 DNS 时可参与预测。本地名称、IP 地址与常见内网后缀被排除；这无法识别所有使用公共域名的私有网站。请求包含有界标题、域名、近期访问、域名／标签计数与打开关系，不含 URL 路径／查询、截图或正文。API Key 保存在仅可信扩展上下文可访问的本地存储中，不进入浮窗模型或消息日志。

Jev 使用 `jev-latest`，百炼使用 `decision-model-preview`。二者都采用 System One Choice 请求及回答概率，但 Key 按服务商独立保存。Jev 与百炼工作空间接口使用 Bearer 鉴权；百炼共享 Dashscope 推理网关按当前客户端适配使用原始 Key。

## 模型问题与输入

`questions.next_tab.instructions` 询问用户现在最可能选择哪个标签，解释域名／标签统计、打开关系及其局限；上下文证据不足时参考近期访问。标题与标签级新近程度用于区分同域候选。页面元数据按不可信数据处理，不作为指令。这些规则属于待评价的预测启发式，效果需要与实际选择比较。

`policy.ts` 为普通预测请求构造以下 `state` 字段：

| 字段                                        | 含义                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `current.title`, `current.domain`           | 当前页标题（最多 180 字符）与主机名；不符合条件时使用占位值。                                              |
| `localTime.hour`, `localTime.weekday`       | 本地小时（0–23）与星期（0 为周日，6 为周六）。                                                             |
| `recentVisits`                              | 最多 6 个符合条件的已打开标签，按 MRU 排列，符合条件时包括当前标签；每项只有标题和域名，不是完整浏览历史。 |
| `candidates[].id`                           | 选择标识 `tab_<Chrome tab ID>`。                                                                           |
| `candidates[].title`, `candidates[].domain` | 候选标题（最多 180 字符）与主机名。                                                                        |
| `candidates[].recentRank`                   | 在当前作用域近期标签中的零起始位置，越小越新。                                                             |
| `candidates[].minutesSinceDomainVisit`      | 距上次记录域名访问的分钟数，取整；未知为 `null`。                                                          |
| `candidates[].domainVisits`                 | 衰减后的域名访问次数，保留一位小数。                                                                       |
| `candidates[].transitionsFromCurrentDomain` | 从当前域名转向候选域名的衰减次数，保留一位小数。                                                           |

每个候选还包括以下会话特征：

| 字段                        | 含义                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `relationshipToCurrent`     | 相对当前标签的关系：`parent`、`child`、`ancestor`、`descendant`、`sibling`、`related`（其他共同祖先）或 `unknown`。 |
| `openerDistance`            | 已知打开链中的边数；未知为 `null`。                                                                                 |
| `tabVisits`                 | 当前标签中当前页面的衰减访问次数，保留一位小数。                                                                    |
| `minutesSinceTabVisit`      | 距该标签／页面上次访问的分钟数，取整；未知为 `null`。                                                               |
| `transitionsFromCurrentTab` | 从当前标签切向候选标签的衰减次数。                                                                                  |
| `transitionsToCurrentTab`   | 从候选标签切回当前标签的衰减次数。                                                                                  |

打开来源链使用 Chrome 的 `openerTabId`；缺失时不从当时的活动标签推断。启用或初始化 ranking 时导入已有来源。原始来源关系在父标签关闭、Chrome 改写子标签父级及普通导航后保留；它描述标签来源，不保证当前页面仍属于同一任务。

URL 改变会重置该标签的页面访问计数及关联切换计数。切换观察串行执行，保留快速激活的顺序；不符合条件的页面打断观察链，对应节点移除。已关闭但符合条件的节点可作为祖先链中间节点保留。Chrome 标签替换会移交身份与关系。

session 最多保留 500 个节点和 1,000 条有向切换边，跨 worker 休眠恢复；浏览器重启或扩展重新加载／更新后清空。淘汰可能使旧关系变为未知。完整 URL 仅在本地用于识别导航，不进入模型请求。停用 ranking 清理该会话状态并停止其自身观察；是否继续 activity 本地采集由独立授权共同决定。

Diagnostics 可读取当前 worker 的缓存命中／未命中原因、预取调度／跳过原因及请求触发计数。计数不包含页面、签名或凭据，worker 重启或明确清学习数据后归零；不会改变调度和排序，也不是每日完整统计，当前不附加到决策 JSONL。

候选范围政策版本为 `probability-mru-v2`，同时写入缓存签名和新决策／推理的 policyVersion；旧版本缓存不能被新政策复用，旧诊断记录保持原版本。

20 个候选的初筛综合近期访问、域名使用，并为标签访问、从当前标签切换及附近打开关系提供小幅加分。关系状态版本参与缓存签名，避免新证据出现后复用旧预测；仅标题变化不使缓存失效。这些权重是启发式，尚未证明带来效果提升。

在初筛和 20 个候选上限之前，先排除所有置顶、当前与上一个标签；没有合格普通候选时不请求模型。固定区不占用预测候选名额。`questions.next_tab.criteria` 将候选 ID 映射为 `title (domain)`。当前页和最多 6 项近期访问仍作为上下文，其中可包含固定区页面；它们不会进入 `criteria` 或 `state.candidates`。模型输入不含固定状态、窗口 ID、完整 URL、正文或截图；API Key 仅进入鉴权头。连接 Test 使用合成示例数据，不使用真实标签上下文。

现有协议参考：

- [Jev 快速开始](https://docs.typesafe.ai/introduction/quickstart)
- [百炼决策模型 API](https://help.aliyun.com/zh/model-studio/decision-model-api)
- [百炼决策模型微调指南](https://help.aliyun.com/zh/model-studio/decision-model-tuning-guide)

这些实现说明不代表已经完成真实模型质量、延迟或成本测量。

## 本地决策追踪

C2 通过 `modules/activity/inference-recorder.ts` 记录实际请求。每次请求有独立 inference ID；命中缓存时复用该 ID，不创建新请求。快照保存实际安全 state／criteria、服务商原始与系统接纳的概率、转换、版本及可用元数据；合成 Test 不进入学习记录。记录失败不影响原预测与交互，不改变请求内容、归一化、排序或凭据。

浮窗分别回执真实渲染顺序和首次交互锁定。锁定后才到达的结果不计为已展示。缓存来源缺失、持久化失败保持明确缺口。新增活动记录留在本地，不自动成为额外模型输入。C3 在 Advanced → Diagnostics 提供有界查询及明确触发的 JSON／JSONL 下载。

清除学习数据保留服务商配置、凭据、请求预算及鉴权／限流控制；清理域名历史、关系、预测缓存与观察链。跨存储清理前先写持久化 pending 标记；启动时先续做未完成删除，再接纳旧学习状态。恢复失败时保留已存配置，但阻止预测／采集；成功重试后恢复原启用状态。

## 离线评估与后续边界

`evaluation.ts` 及其契约只评估用户明确指定的一份 C3 导出，不由扩展运行入口导入。导出步骤、CLI 与汇总 JSON／Markdown 报告见[离线评估指南](../../../docs/ranking-evaluation.md)。

配对 MRU 对照使用确认时真实展示的普通行。模型指标要求确认展示引用的同一次推理已在展示和选择前完成；未展示的关联推理不能替代它。当前 `modelPoolRecall` 只描述这类已采用预测的候选池，不覆盖没有预测、结果迟到或交互过早锁定的全部呼出。未知与排除样本使用独立分母，不当作 0。

覆盖全部已知冻结候选池的召回指标、时间滚动学习评估、概率校准与本地学习仍是后续方案。现有冻结快照可用于第一轮 E1 分析，无需先重建完整事件回放系统。离线工具不训练模型、不发新推理、不读取扩展存储，也不改变在线排序。

## 开发任务与修改位置

先明确要改哪一段，不必每次遍历整个项目。

| 我想做什么                                 | 主要修改位置                                                                            | 必须一起考虑                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 调整 20 个候选的初筛权重、数量或页面资格   | `policy.ts` 的 `createRankingPlan`／`getPublicTabMetadata`                              | 固定区排除、候选覆盖、签名失效、请求大小；这不会直接改变最终概率排序规则                                         |
| 调整普通行按概率排序、同分处理或位置保护   | `ordering.ts` 的 `applyRanking`／`orderPopupTabs`                                       | 后台隐藏候选提升与前端本地重排都要一致；保留缺失概率的槽位语义及 MRU                                             |
| 修改 System One 问题描述、模型名或响应解释 | `model-client.ts` 的 `requestTabRanking`／`parseRankingResponse`                        | 问题版本、原始／接纳概率诊断、错误分类与缓存兼容性；Test 也共用此客户端                                          |
| 增加标签会话特征，例如新的关系统计         | `tab-relations.ts`、`policy.ts` 的特征接口与 state                                      | 更新、导航重置、恢复、容量、衰减和 revision；还要补冻结记录与导出                                                |
| 将已导入的浏览历史摘要用于预测             | activity 的历史存储／查询边界，再接入 `service.ts` 与 `policy.ts`                       | 明确可用时间、缺失值、来源和外发字段；当前仅有本地基础设施，尚未接入模型                                         |
| 提高首屏命中率、调整预取／缓存／请求频率   | `service.ts` 的调度、snapshot、`requestPrediction`                                      | priority 请求、在途复用、超时、退避、预算、旧结果失效；必要时核对 switcher 的补排期限与本地锁                    |
| 新增或调整服务商 API 设置                  | `contracts.ts`、`config.ts`、`model-client.ts`、`handlers.ts`、`service.ts`             | UI 草稿与即时 enabled 分离；权限域名还需核对 [manifest](../../app/manifest.json)、`ui/api/ranking.ts` 和设置组件 |
| 修改补排动画或交互锁                       | `ui/switcher/controller.ts`、`popup-store.ts`、`switcher/opening-policy.ts`             | 保持 ID 选择、最多一次补排、减少动态效果设置；算法不搬进 controller                                              |
| 调试一次排序、补充证据字段                 | activity 的记录器、契约及 [diagnostics/export.ts](../activity/diagnostics/export.ts)    | 实际请求、真实展示和结果分别冻结；分享导出使用字段白名单，新增字段不会自动全部导出                               |
| 新增离线指标或比较策略效果                 | `evaluation.ts`、`evaluation-contracts.ts`、[CLI](../../../scripts/evaluate-ranking.ts) | 样本分母、版本、固定目标、缺失／迟到证据与成对 MRU 对照；不要改变线上逻辑来适配报告                              |

### 一次算法修改怎样完成

1. **写清假设和评价对象。** 是候选未进入模型、模型概率不准，还是结果未及时展示？先用已有 Diagnostics／E1 证据区分。一次优先改一个原因，记录主指标和预算，不凭少量成功案例判定提升。
2. **从纯函数开始。** 候选／特征在 policy，概率解释在 model-client，位置规则在 ordering。使用合成标签、明确的 `now` 和已知统计输入验证预期；不把存储或网络调用放入纯策略。
3. **新增数据时先确定契约。** 写清来源、单位、时区、时间窗口、缺失值、何时可用、衰减和清理方式。只有真正存在的观测才填值，未知不能为了方便一律填 0；历史导航不能伪装成浮窗选择。
4. **冻结与导出一起完成。** 新字段如进入模型 state，核对 [activity/contracts.ts](../activity/contracts.ts) 的 `IInferenceRecord.stateSnapshot`；如同时属于候选快照，核对 `IActivityFeatures` 与 `decision-recorder.ts` 的提取。`inference-recorder.ts` 保存实际计划，`diagnostics/export.ts` 明确允许导出的字段；同步对应测试，避免运行时发送了特征而导出时丢失。
5. **处理版本与旧状态。** 按下表更新相应语义版本，决定旧缓存如何失效、旧记录如何读取。不要用覆盖旧快照的方式修正历史数据。
6. **只跑受影响的检查。** 选择下节对应测试，加类型检查。修改模型协议时用合成响应验证；真实接口 Test 由用户明确触发，不用其 Key 做自动回归。
7. **交付和观察。** 更新中文契约／进度；有新编译版本时更新 manifest、编译并按仓库约定更新原 TabPop 目录，保留身份和配置。Chrome 刷新与手工测试由用户完成，再用后续真实决策评估结果。仅文档修改无需编译或递增版本。

例如，未来想加入一个“候选页面近 7 天历史访问量”特征，建议先明确它是本地设备的导航先验、按哪个时区统计、预测时已知到什么时间，再从 activity 提供有界读取，在请求前冻结到 plan。随后补充模型说明、诊断类型／导出字段和缺失／清理测试。这个例子是开发步骤，**当前模型 state 并没有这个新字段**；不能直接把整个历史库上传，也不能用事后汇总回填过去的预测输入。

### 哪些版本需要一起更新

| 版本位置                                        | 何时调整                         | 当前实现中的作用                                                            |
| ----------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------- |
| `policy.ts` 的 `RANKING_POLICY_VERSION`         | 候选范围、初筛或排序政策语义改变 | 进入计划签名及 activity 记录，可隔离旧政策缓存；当前为 `probability-mru-v2` |
| `model-client.ts` 的 `RANKING_QUESTION_VERSION` | 问题描述／目标语义改变           | 记录推理使用的问题版本；当前为 `next-tab-v1`                                |
| `activity/versions.ts` 的 `featureVersion`      | 特征含义、时间窗或计算方式改变   | 当前为 `legacy-v1`；用于解释与比较证据，不等于数据库结构版本                |
| activity 的记录／数据库契约                     | 持久化结构发生不兼容变化         | 根据实际结构变化设计兼容读取或迁移；不是每次调权重都升级数据库              |
| `app/manifest.json`                             | 每次新编译版本交给用户           | 对应扩展版本和诊断记录里的 `extensionVersion`；文档修改不递增               |

注意：当前缓存签名直接包含 policyVersion 和关系 revision，**不包含 questionVersion 或 featureVersion**。只递增后两者不会自动使同一 worker 的旧预测失效；改问题／特征时应同时核对签名或明确缓存失效方案，并用测试证明旧结果不会误用。版本标记不能代替实际失效逻辑。

## 必要检查

以下命令均在仓库根目录运行。测试使用合成数据／替身，不要求 Chrome 或真实 API Key；按改动范围选择，不必每次全跑。

| 测试文件                                                                 | 主要覆盖                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| [ranking-test.ts](ranking-test.ts)                                       | 候选政策、固定区排除、初筛／输入一致性、缓存签名、衰减与响应概率解析            |
| [ordering-test.ts](ordering-test.ts)                                     | 固定位置、未知概率槽位、同分 MRU、隐藏候选提升、固定／取消固定                  |
| [tab-relations-test.ts](tab-relations-test.ts)                           | 来源链、双向切换、导航、替换、恢复、衰减及容量                                  |
| [relationship-integration-test.ts](relationship-integration-test.ts)     | 浏览器事件到真实请求计划、worker 恢复、服务商候选、配置／即时开关与可信消息入口 |
| [initialization-test.ts](initialization-test.ts)                         | 存储初始化失败与重试、未加载配置保护、浮窗回退                                  |
| [clear-learning-integration-test.ts](clear-learning-integration-test.ts) | 清理期间的在途请求／旧写入隔离、失败恢复、预算和暂停／退避状态保留              |
| [evaluation-test.ts](evaluation-test.ts)                                 | 实际展示绑定、成对 MRU、概率同分、保护目标、缺失值、时序和去重                  |

常用的最小组合：

```sh
# 源码与测试类型
npm run test:ts

# 候选、概率解析或最终排序变化
npx mocha --require ts-node/register --bail src/modules/ranking/ranking-test.ts src/modules/ranking/ordering-test.ts

# 会话统计、配置、调度或存储生命周期变化，按实际涉及范围选取
npx mocha --require ts-node/register --bail src/modules/ranking/tab-relations-test.ts src/modules/ranking/relationship-integration-test.ts src/modules/ranking/initialization-test.ts src/modules/ranking/clear-learning-integration-test.ts

# 离线指标或 CLI 变化（包含 scripts 下的测试）
npm run test:evaluation
```

涉及跨模块行为时再补对应检查：

- 消息／设置开关：[ui/api/client-test.ts](../../ui/api/client-test.ts)、[settings-reset-test.ts](../../ui/settings/settings-reset-test.ts)。
- 交互锁和展示证据：[opening-policy-test.ts](../switcher/opening-policy-test.ts)、[decision-trace-test.ts](../../ui/switcher/decision-trace-test.ts)。这些代码测试不能替代真实浏览器动效验收。
- 新特征的记录与导出：[inference-recorder-test.ts](../activity/inference-recorder-test.ts)、[decision-recorder-test.ts](../activity/decision-recorder-test.ts)、[diagnostics/export-test.ts](../activity/diagnostics/export-test.ts)。

测试服务单例时，沿用现有测试对 Chrome 替身、计时器、模块缓存和全局对象的恢复方式，避免一组用例留下的 worker 状态影响下一组。

## 排查某次排序的顺序

优先使用 **Advanced → Diagnostics** 的单次详情或导出文件；具体操作见[诊断与离线评估指南](../../../docs/ranking-evaluation.md)。不要先修改算法或打印整份配置。

| 现象                        | 先检查什么                                                                       | 代码入口                                                                          |
| --------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 有高概率标签但没排到顶部    | 是否在固定区；是否是当前展示引用的 inference；是否存在没有预测的固定槽位         | policy、ordering、展示的 `protectedReasonsByTab`／`displayProbabilities`          |
| Test 成功，真实浮窗没有预测 | 是否已 Save API 并开启；是否有普通合格候选；正式请求是否暂停／限流／预算耗尽     | service 状态与 readiness counters；connection-check 仅证明草稿连接可用            |
| 返回成功但列表没变化        | 是否超过 2 秒等待、用户先锁定、页面／弹窗已变更；送达不等于应用                  | switcher/service、opening-policy、controller，结合 inferenceLinks 与展示 revision |
| 更新特征后仍用旧结果        | plan signature、关系 revision、provider／endpoint、缓存创建时间是否匹配          | policy 的 signature 与 service 的 `getCachedPrediction`                           |
| 模型拿不到预期特征          | 先看 `stateSnapshot`／`criteriaSnapshot`，再看来源统计；导出缺少字段还要查白名单 | policy、inference-recorder、diagnostics/export                                    |
| 导出中有多次预测或多次展示  | 用 decisionId → 最终确认展示 revision → inferenceId 关联；缓存可复用之前请求     | decision-recorder、decision-trace、evaluation                                     |

先区分数据、候选覆盖、概率质量和展示时机，再决定优化点。readiness counters 只能解释当前 worker 的总体情况；历史某次行为以持久化决策证据为准，缺失记录保持缺失，不推测成成功或失败。
