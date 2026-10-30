# Smart ranking

Popup Tab Switcher 的智能排序模块。基于标签访问顺序、域名使用统计和会话关系，通过 System One 模型预测普通候选标签的选择概率，并在保留固定区规则的前提下调整展示顺序。

本模块负责候选构建、模型请求、概率排序、预测缓存和配置管理。浮窗交互由 `ui/switcher` 管理，长期决策记录与诊断存储由 `modules/activity` 管理。

[HTML 开发指南](guide.html) · [架构与数据契约](../../../docs/architecture-and-data-contracts.md) · [离线评估](../../../docs/ranking-evaluation.md) · [实施进度](../../../docs/implementation-progress.md)

## 目录

- [目录结构](#目录结构)
- [模块协作](#模块协作)
- [主要接口](#主要接口)
- [运行规则](#运行规则)
- [配置](#配置)
- [数据与存储](#数据与存储)
- [开发约定](#开发约定)
- [测试](#测试)
- [诊断与评估](#诊断与评估)

## 目录结构

```text
ranking/
├── contracts.ts             # 配置、状态和消息契约
├── config.ts                # 默认配置、归一化和接口校验
├── handlers.ts              # 设置消息处理与发送者校验
├── connection-check.ts      # 使用合成数据测试服务商连接
├── service.ts               # 观察、调度、配置持久化和预测缓存
├── policy.ts                # 候选资格、初筛、特征和计划签名
├── tab-relations.ts         # 会话内来源链、访问和切换统计
├── model-client.ts          # System One 请求、响应解析和错误分类
├── ordering.ts              # 后台与前端共用的排序函数
├── evaluation-contracts.ts  # 离线评估输入与报告类型
├── evaluation.ts            # 基于诊断导出的离线评估
├── *-test.ts                # 单元与集成测试
├── guide.html               # 图解、时序示例和分步开发指南
└── README.md                # 模块说明与开发索引
```

## 模块协作

以下为主要调用关系；类型依赖和错误回退未展开。

```mermaid
flowchart TD
  entry["app/background.ts"] --> service["ranking/service.ts"]
  switcher["switcher：初始与补排快照"] --> service
  service --> policy["policy.ts：候选与特征"]
  service --> relations["tab-relations.ts：会话统计"]
  policy -->|读取特征| relations
  service --> model["model-client.ts：推理"]
  service --> ordering["ordering.ts：排序"]
  service --> recorder["activity：推理记录"]
  service -->|返回快照| switcher
  switcher --> ui["ui/switcher：展示与交互锁"]
  ui -->|经 ui/api 调用纯函数| ordering
  handlers["ranking/handlers.ts：设置消息"] --> service
  handlers --> probe["connection-check.ts：连接测试"]
  probe --> model
```

| 外部模块                                                                                                                      | 协作职责                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [app/background.ts](../../app/background.ts)、[message-handlers.ts](../../app/message-handlers.ts)                            | 初始化后台服务，注册模块消息处理器                                                                               |
| [switcher/handlers.ts](../switcher/handlers.ts)、[service.ts](../switcher/service.ts)                                         | 构建浮窗输入，处理 `GET_MODEL` 和 `GetSmartRankingUpdate`，验证弹窗及所属文档                                    |
| [ui/api/ranking.ts](../../ui/api/ranking.ts)                                                                                  | 提供 UI 消息客户端与权限入口，转出纯排序函数                                                                     |
| [ui/settings/smart-ranking-settings.tsx](../../ui/settings/smart-ranking-settings.tsx)                                        | 管理配置草稿、即时开关和权限申请                                                                                 |
| [ui/switcher/controller.ts](../../ui/switcher/controller.ts)、[popup-store.ts](../../ui/switcher/popup-store.ts)              | 接受补排结果、保持选中标签 ID、更新展示与动画；交互锁使用 [opening-policy.ts](../switcher/opening-policy.ts)     |
| [activity/inference-recorder.ts](../activity/inference-recorder.ts)、[decision-recorder.ts](../activity/decision-recorder.ts) | 保存实际推理、冻结候选、展示与选择证据；接收 [decision-trace.ts](../../ui/switcher/decision-trace.ts) 的展示回执 |
| [scripts/evaluate-ranking.ts](../../../scripts/evaluate-ranking.ts)                                                           | 调用离线评估；不进入扩展运行入口                                                                                 |

## 主要接口

| 位置               | 接口                                                                          | 用途                                                 |
| ------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------- |
| `policy.ts`        | `createRankingInput`                                                          | 从标签注册表构建预取和浮窗共用的输入                 |
| `policy.ts`        | `createRankingPlan`                                                           | 生成候选、`state`、`criteria`、缓存 key 与签名       |
| `tab-relations.ts` | `TabRelations`                                                                | 更新、恢复和查询会话关系与使用统计                   |
| `model-client.ts`  | `requestTabRanking`、`parseRankingResponse`                                   | 调用服务商并校验候选概率                             |
| `ordering.ts`      | `applyRanking`、`orderPopupTabs`                                              | 分别执行后台候选提升和前端本地排序，共用位置填充规则 |
| `service.ts`       | `initSmartRanking`、`scheduleSmartRanking`                                    | 注册观察事件并调度预取                               |
| `service.ts`       | `getSmartRankingSnapshot`                                                     | 读取缓存或返回原始列表，不等待模型网络响应           |
| `service.ts`       | `requestSmartRankingSnapshot`                                                 | 为当前浮窗优先请求预测或复用匹配的在途请求           |
| `service.ts`       | `getSmartRankingSettings`、`saveSmartRankingConfig`、`setSmartRankingEnabled` | 读取配置、保存 API 设置、即时更新开关                |
| `evaluation.ts`    | `parseEvaluationRecord`、`evaluateRanking`                                    | 校验显式导出的诊断数据并生成评估结果                 |

UI 通过 `ui/api/ranking.ts` 访问消息接口，不直接导入后台 service。配置消息仅接受本扩展的可信顶层设置页；补排消息在 switcher 中验证当前弹窗与文档所有权。

## 运行规则

### 候选与排序

- 置顶、当前和上一个标签属于固定区，在初筛前排除，不占用模型候选名额，也不显示预测概率。
- 普通候选限定为非无痕的合格 HTTP(S) 页面，最多 20 个；初筛结合 MRU、衰减使用计数和来源关系。
- 有预测的普通候选按概率降序排列；概率相同，包括同为 0 时，保留 MRU 顺序。没有预测的标签保留原位置。
- 后台可将可见范围外的模型候选提升至可重排位置。模型候选池与实际可见列表不要求完全一致。
- 概率表示给定普通候选池内的相对选择概率，不是实测准确率；显示时不对可见行再次归一化。

### 请求与展示

1. **预取**：浏览器事件更新域名与标签统计，停留后调度预测；有效缓存和匹配的在途请求可复用。
2. **首屏**：缓存命中时返回已排序快照；未命中且存在合格计划时，返回原列表和 `rankingPending`。
3. **补排**：前端每次呼出至多请求一次更新。在用户继续按键、操作鼠标或滚动前，匹配结果可补排一次；交互后同时锁定顺序和概率。
4. **失效**：已关闭、被替换或上下文不匹配的浮窗忽略迟到结果。请求超出本次补排等待时间后仍可继续预热缓存。

| 参数                        | 当前值                                      |
| --------------------------- | ------------------------------------------- |
| 预取停留时间 / 最小请求间隔 | 1.5 秒 / 10 秒                              |
| 浮窗补排等待 / 请求超时     | 2 秒 / 8 秒                                 |
| 预测缓存                    | 最多 8 份，10 分钟有效期                    |
| 正式请求预算                | 当日 300 次后停止预取，500 次后停止全部请求 |
| 鉴权或配置错误              | 暂停请求，保存 API 配置后重置控制           |
| 限流 / 其他请求失败         | 1–30 分钟指数退避 / 1 分钟退避              |

明确呼出的缓存未命中请求可跳过预取等待和最小间隔，仍受暂停、退避与预算约束。预取不会主动刷新已经打开的列表。

## 配置

Smart ranking 默认关闭。服务商配置由设置页维护，Key 按服务商分别保存。

| 服务商 | 模型                     |
| ------ | ------------------------ |
| Jev    | `jev-latest`             |
| 百炼   | `decision-model-preview` |

两者使用 System One Choice 请求。接口地址由 [config.ts](config.ts) 校验，鉴权适配位于 [model-client.ts](model-client.ts)。

| 操作                      | 行为                                                                       |
| ------------------------- | -------------------------------------------------------------------------- |
| 开关                      | 立即持久化并生效，使用已保存的 API 配置，不提交 API 草稿                   |
| Save changes / Save & use | 只保存当前编辑服务商的接口和 Key；后者同时切换当前服务商，保持真实开关状态 |
| Test connection           | 使用当前服务商草稿与合成候选请求接口，不保存或切换服务商，不读取真实标签   |
| Reset                     | 显式恢复开关和 API 默认配置                                                |

服务商卡片用于选择编辑对象；Active（停用时为 Selected）表示当前配置使用的服务商，Configured 只表示已保存 Key，并非连接成功。未保存的另一服务商草稿保留在当前页面，不随本次保存写入。配置写入串行执行，避免 Save 与开关互相覆盖。权限申请由 UI 在原生点击调用栈内发起。连接测试不经过正式预测的缓存、调度和请求预算路径，其成功仅表示草稿配置可以获得有效模型响应。

## 数据与存储

### 输入与输出

| 数据                  | 内容与约定                                                                          |
| --------------------- | ----------------------------------------------------------------------------------- |
| `IRankingInput`       | 作用域内的 MRU、原始可见列表、置顶 ID、当前与上一个标签 ID                          |
| `IRankingPlan`        | 普通候选、选择项 `criteria`、上下文 `state`、缓存 key 和 signature                  |
| `state`               | 当前页摘要、本地时间、最多 6 项近期访问，以及候选的域名统计、标签访问和来源关系特征 |
| 模型／缓存概率        | 使用 `tab_<Chrome tab ID>` 键，值为 0–1                                             |
| UI `tabProbabilities` | 使用 `String(tab.id)` 键，仅投影返回列表；同分排序使用本次 `tabVisitRanks`          |

当前页和近期访问可包含固定区页面作为上下文，但固定区不进入 `criteria` 或 `state.candidates`。标题最多 180 字符；请求不包含完整 URL、正文、截图或窗口 ID。API Key 仅用于鉴权，不进入模型 state 或诊断记录。

响应解析忽略未知候选键，为省略的候选补 0，并在校验通过后归一化；未参加请求的标签仍视为无预测。原始概率、接纳概率和转换方式分别记录。公共域名过滤排除本地名称、IP 和常见内网后缀，但不能识别所有使用公共 DNS 的私有网站。

完整字段说明见 [HTML 开发指南](guide.html#data) 和 [数据契约](../../../docs/architecture-and-data-contracts.md)。

### 存储生命周期

| 数据                                            | 存储位置                 | 生命周期                                                                                              |
| ----------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `smartRankingConfig`、`smartRankingProviders`   | `chrome.storage.local`   | 更新／重启保留；清学习数据不删除配置或凭据                                                            |
| `smartRankingHistory`                           | `chrome.storage.local`   | 最多 100 个域名，计数按 14 天半衰期衰减；停用保留，清学习数据时删除                                   |
| `smartRankingDailyUsage`                        | `chrome.storage.local`   | 当日请求预算；开关、API Save 和清学习数据不重置                                                       |
| `smartRankingCache`、`smartRankingTabRelations` | `chrome.storage.session` | 跨 worker 休眠恢复；停用时清理，更新／重新加载／浏览器重启后清空；关系最多 500 个节点、1,000 条有向边 |
| `smartRankingRequestControl`                    | `chrome.storage.session` | 保存暂停、退避和请求时间；以配置摘要校验身份，不复制明文 Key；API Save 重置，即时开关与清学习数据保留 |
| `activityLearningClearPending`                  | `chrome.storage.local`   | 标记跨存储清理；未完成时阻止旧学习证据恢复至预测                                                      |
| readiness counters                              | worker 内存              | 当前运行期的缓存、预取与请求计数；worker 重启或清学习数据后归零                                       |
| 决策、推理、展示、结果与导入历史                | activity 的 IndexedDB    | 统一容量、保留和清理策略；不在 ranking 中重复建设长期事件存储                                         |

停用 ranking 仅停止其自身观察和预测；已开启的独立本地采集或历史导入可继续运行。清学习数据保留凭据、普通设置、请求预算及错误控制，并关闭历史导入以防自动回填。历史摘要目前仅用于本地积累，尚未进入模型输入或训练。

## 开发约定

### 修改入口

| 改动范围                 | 主要文件                                                            | 关联检查                                       |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| 候选资格、上限或初筛权重 | `policy.ts`                                                         | 固定区排除、候选覆盖、缓存签名                 |
| 模型问题、协议或响应解析 | `model-client.ts`                                                   | 问题版本、概率诊断、错误分类                   |
| 最终排序与同分规则       | `ordering.ts`                                                       | 后台和前端一致性、无预测槽位、MRU              |
| 会话特征                 | `tab-relations.ts`、`policy.ts`                                     | 观察顺序、导航重置、恢复、容量与 revision      |
| 调度、缓存或配置         | `service.ts`，必要时调整 `contracts.ts`、`config.ts`、`handlers.ts` | 在途复用、暂停／退避、预算、串行写入、失败回退 |
| 新增历史特征             | activity 的数据接口、`service.ts`、`policy.ts`                      | 有界读取、可用时间、字段冻结、清理与权限边界   |
| 离线指标                 | `evaluation.ts`、`evaluation-contracts.ts`、CLI                     | 实际展示绑定、分母、缺失、去重与版本           |

### 模块边界

- `policy.ts`、`ordering.ts`、`config.ts` 保持纯计算，不引入 Chrome、DOM、存储或网络调用。
- `service.ts` 负责运行协调；UI 负责即时选择、锁定、取消和动画。生产 modules 不导入 app／ui。
- 新特征应明确来源、单位、时间窗口、缺失值、可用时点和清理规则。模型输入、冻结记录及 [导出白名单](../activity/diagnostics/export.ts) 需要同步维护。
- 记录与导出使用当时冻结的输入，不以事后汇总回填历史预测。记录失败不阻塞原有交互。

### 版本与兼容性

| 版本                       | 定义位置                                        | 更新条件                         |
| -------------------------- | ----------------------------------------------- | -------------------------------- |
| `RANKING_POLICY_VERSION`   | `policy.ts`                                     | 候选范围、初筛或排序政策改变     |
| `RANKING_QUESTION_VERSION` | `model-client.ts`                               | 问题描述或预测目标语义改变       |
| `featureVersion`           | [activity/versions.ts](../activity/versions.ts) | 特征含义、时间窗口或计算方式改变 |
| 记录／数据库版本           | activity 契约与存储                             | 持久化结构需要兼容处理或迁移     |
| 扩展版本                   | [app/manifest.json](../../app/manifest.json)    | 新编译版本交付；仅文档修改不递增 |

当前签名包含 policyVersion 和关系 revision，不包含 questionVersion 或 featureVersion。问题或特征调整需要同时明确缓存失效方案；语义版本更新本身不会使同一 worker 的旧预测失效。旧诊断记录保留原版本。

开发流程与特征接入示例见 [HTML 开发指南](guide.html#develop)。

## 测试

在仓库根目录执行，按改动范围选择。测试使用合成数据与替身，不依赖真实 API Key 或 Chrome 操作。

```sh
# 源码与测试类型检查
npm run test:ts

# 候选、响应解析和排序
npx mocha --require ts-node/register --bail src/modules/ranking/ranking-test.ts src/modules/ranking/ordering-test.ts

# 离线评估与 CLI
npm run test:evaluation
```

| 测试文件                                                                 | 覆盖范围                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| [ranking-test.ts](ranking-test.ts)、[ordering-test.ts](ordering-test.ts) | 候选政策、概率解析、签名、固定位置、MRU 与隐藏候选提升 |
| [tab-relations-test.ts](tab-relations-test.ts)                           | 来源链、双向切换、导航、替换、恢复、衰减与容量         |
| [relationship-integration-test.ts](relationship-integration-test.ts)     | 浏览器事件到请求计划、配置开关与消息访问控制           |
| [initialization-test.ts](initialization-test.ts)                         | 存储初始化失败、重试、配置保护和浮窗回退               |
| [clear-learning-integration-test.ts](clear-learning-integration-test.ts) | 清理隔离、失败恢复、预算与请求控制                     |
| [evaluation-test.ts](evaluation-test.ts)                                 | 展示绑定、成对 MRU、缺失、时序、去重和统计分母         |

跨模块变更需补充相应检查：设置消息使用 [client-test.ts](../../ui/api/client-test.ts)；补排锁和展示回执使用 [opening-policy-test.ts](../switcher/opening-policy-test.ts)、[decision-trace-test.ts](../../ui/switcher/decision-trace-test.ts)；记录与导出使用 activity 的 [inference-recorder-test.ts](../activity/inference-recorder-test.ts)、[decision-recorder-test.ts](../activity/decision-recorder-test.ts)、[export-test.ts](../activity/diagnostics/export-test.ts)。

## 诊断与评估

Diagnostics 以 `decisionId` 关联冻结候选、推理、实际展示和选择结果。一次 decision 可包含多个展示 revision；缓存命中可复用已有 inferenceId，不创建新的推理记录。

效果分析使用确认展示引用、且在展示与选择前已完成的推理。未采用的迟到结果不能替代实际展示证据；缺失与排除样本使用各自分母，不按零值处理。

当前离线工具提供成对 MRU 对照、预测可用率等观察性指标。`modelPoolRecall` 仅描述已采用预测群体的模型池覆盖，且需区分固定区目标，不能代表所有呼出或直接作为普通区预测准确率。readiness counters 和浏览历史摘要不包含在现有决策 JSONL 中。

导出操作、CLI 参数及指标限制见 [诊断与离线评估指南](../../../docs/ranking-evaluation.md)；单次问题排查见 [HTML 开发指南](guide.html#debug)。当前实现未启用本地训练、概率校准或在线实验。
