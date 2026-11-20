# 模块组织、功能接口与智能排序数据契约

用途：**现行工程契约与历史迁移依据。** 更新时间：2026-10-23。当前版本、代码提交、安装交付、验证和用户验收状态统一以 [实施进度](implementation-progress.md) 为准，本文不重复维护发布状态。

本文是工程设计与后续执行参考，覆盖目标目录、功能接口、运行环境、状态归属、文件迁移、数据字段、存储生命周期、调试追踪和分阶段验收。`idea.md` 保留产品想法与算法研究；本文记录当前工程方案。

数据底座、决策记录闭环、诊断导出与 E1 离线评估工具已经落地；本地独立采集和可选浏览历史导入的契约见第 4.13、6.7、7 节。E1 先离线测量已有证据，不调整模型输入、排序政策或浮窗；个人模型、记忆及线上实验仍是后续提案。第 4 节的阶段记录保留历史事实，不是重新执行旧迁移的任务清单。

本版替代此前“运行环境在外、功能在内”的目标目录，以及“一个功能目录同时包含 UI”的中间方案。旧方案不再是迁移依据。本文保留当前实现事实与既有数据契约，并用第 3、4、10 节统一新的工程边界。

## 1. 已认可的目标与决策边界

### 1.1 用户希望怎样修改项目

- 调整 Smart ranking 时，主要关注候选、特征、模型、请求和排序结果；前端通过稳定接口使用能力，不理解内部算法。
- 调整布局、动画、设置页面时，主要关注 UI；功能模块继续提供相同的数据与操作。
- 各界面统一接入主题。业务模块本身没有颜色、DOM 或组件概念；“自动应用主题”指使用它们的界面组件统一响应主题变化。
- 当前专注 Chrome 扩展。桌面端扩展暂不作为设计约束，不引入桌面入口、跨平台框架或应用／动作预测的提前抽象。
- 现有呼出、退出、键盘、鼠标和手势体验是迁移基线；模块化不能把即时交互改成等待后台。
- 接口稳定时，算法与 UI 可以分别迭代；新增解释文本、操作或交互语义时，仍可能需要双方明确扩展接口，不承诺永远互不修改。

### 1.2 本版决定

| 事项               | 当前方向                                                             | 工程边界                                                                 |
| ------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 顶层目录           | `app / ui / modules / platform / assets`                             | 不再另设大而含混的 `shared`、`lib` 或 `utils` 顶层                       |
| 功能与 UI          | `modules` 负责功能；`ui` 负责页面、组件、交互和样式                  | Smart ranking 设置表单归 `ui/settings`，不放进 `modules/ranking`         |
| 源码位置与运行位置 | 分别决定                                                             | 模块中的纯规则可在前端本地执行；模块化不等于所有函数都转成后台 RPC       |
| 即时交互           | 前端本地处理                                                         | 悬停、选中、关闭动画、手势首事件处理、本次展示锁定均不能等待通信／落盘   |
| 功能入口           | UI 通过 `ui/api` 调用稳定能力                                        | 本地函数可直接调用；跨环境操作封装现有 Chrome 消息，不新增通用 RPC 框架  |
| 排序               | 收敛为唯一政策实现，输出最终顺序与概率                               | 保护位置、同分 MRU、无预测候选等语义全部保留；UI 不复制另一套算法        |
| 呼出协调           | `modules/switcher` 组合能力与维护请求上下文                          | 前端对“是否应用到当前展示”有最终即时判断权，后台不能强推覆盖已锁定视图   |
| 状态归属           | 区分权威业务数据、界面状态、不可变结果快照                           | 后台快照不能冒充真实展示，内存单例不能替代持久化                         |
| 主题               | `ui/theme` 定义和应用；组件使用统一语义变量                          | 首次迁移不改现有颜色、CSS 变量值、130ms 切换动效、增强开关或悬停选中语义 |
| 数据与诊断         | `modules/activity` 定义记录、生命周期与查询；`platform` 提供底层能力 | 截图、配置、排序缓存继续归各自模块，日志输出与决策事实分开               |
| 迁移策略           | 先归位和封装，再逐项收敛职责，最后接新数据                           | 每批保留可编译中间态；不同时重写 UI、改算法、迁移数据库                  |
| 初次数据上线       | 只记录与诊断，保留现有排序                                           | 个性化模型、记忆检索和融合以后单独迭代                                   |

收益首先是降低后续修改成本。接口、适配和类型可能使初期代码略增；性能、体积或行数下降必须靠实际验证，不能从目录变化直接推断。

## 2. 当前模块与依赖

### 2.1 六个实际入口

| 当前源码入口                | 构建产物            | 环境与职责                                 |
| --------------------------- | ------------------- | ------------------------------------------ |
| `src/app/background.ts`     | `background.js`     | MV3 worker，命令／消息、标签操作、后台协调 |
| `src/app/content.ts`        | `content.js`        | 注入网页，在 Shadow DOM 中显示浮窗         |
| `src/app/pinch.ts`          | `pinch-gesture.js`  | 独立注册／注入的轻量手势监听               |
| `src/app/settings/index.ts` | `settings/index.js` | 工具栏快捷设置及演示 |
| `src/app/options/index.ts` | `options/index.js` | 浏览器标签页中的完整配置，不启动浮窗演示 |
| `src/app/preview/index.ts`  | `preview/index.js`  | 扩展来源的截图 iframe，不是主浮窗入口      |
| `src/app/diagnostics/index.ts` | `diagnostics/index.js` | 独立扩展标签页，诊断查询、导出和明确清学习数据 |

### 2.2 当前依赖图

下图反映已落地的运行职责：入口负责装配，状态归所属模块；activity 负责采集、记录、查询与导出。虚线为原有消息通道，Diagnostics 通过受控客户端读取后台投影。

```mermaid
flowchart TD
  APP[app/background：启动与监听] --> ROUTES[app/message-handlers：功能路由装配]
  APP --> SWITCH[modules/switcher：呼出与快照]
  APP --> TABS[modules/tabs：生命周期与注册表]
  APP --> ACTIVITY[modules/activity：存储、采集与诊断]
  ACTIVITY --> DB[(IndexedDB：学习记录)]
  ROUTES --> HANDLERS[各功能 handlers]
  HANDLERS --> SWITCH
  HANDLERS --> TABS
  HANDLERS --> ACTIVITY
  SWITCH --> RANK[modules/ranking：预测服务]
  SWITCH --> PREVIEW[modules/previews：截图服务]
  SWITCH --> SETTINGS[modules/settings：配置服务]
  TABS --> SETTINGS
  RANK --> ORDER[modules/ranking/ordering：共用纯排序政策]
  VIEW[ui/switcher/popup：展示] --> CONTROL[ui/switcher/controller：本地即时交互]
  CONTROL --> OPENING[modules/switcher/opening-policy：纯会话政策]
  CONTROL --> API[ui/api：功能客户端]
  API --> ORDER
  API -. Chrome 消息 .-> ROUTES
  DIAGNOSTICS[ui/diagnostics：独立诊断页] --> API
  THEME[ui/theme] --> VIEW
  THEME --> PAGES[设置页、预览 iframe 与诊断页]
```

### 2.3 当前职责与保持的行为

| 位置                                                          | 当前职责                                 | 保持的约束                                     |
| ------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------- |
| `app/background.ts / message-handlers.ts`                     | 启动顺序、监听注册与路由组合             | 不新增事件总线、通信或监听                     |
| `app/settings-handlers.ts`                                    | 普通配置变化对多个模块的装配             | 原重置范围、权限校验及错误处理                 |
| `app/diagnostics-handlers.ts / modules/activity/diagnostics` | 受控查询、导出与跨存储学习清空协调 | 仅接受诊断页顶层 sender；不扩大任意读写能力 |
| `modules/settings/service.ts / modules/tabs/service.ts`       | 分别拥有配置和标签初始化／缓存／持久化   | 并发初始化去重、固定恢复、串行写入             |
| `modules/tabs/lifecycle.ts`                                   | 标签操作与 MRU 更新                      | 激活竞态及关闭后自动切换抑制                   |
| `modules/switcher/service.ts / popup-host.ts`                 | 文档身份、请求、快照、注入重试和补排交付 | 迟到结果、SPA 身份、共享初始化与期限           |
| `modules/ranking/service.ts / policy.ts`                      | 调度／统计／缓存与候选／特征             | 原请求、模型问题文本与缓存策略                 |
| `modules/ranking/ordering.ts`                                 | 唯一候选排序引擎及后台／本地投影         | 同分 MRU、保护位置、无预测槽位、取消固定恢复   |
| `ui/switcher/popup.tsx / controller.ts / host.tsx`            | 分别负责展示、即时交互、Shadow DOM 宿主  | 本地锁定／关闭、选中 ID、动效与清理            |
| `ui/switcher/pinch.ts / pinch-bridge.ts`                      | 事件接入与同文档窗口桥接                 | 首事件取消、外扩关闭、尾部消费；纯识别器留模块 |
| `ui/theme / ui/settings/page-host.ts / ui/preview/preview.ts` | 多根主题、设置页高度、iframe 渲染与清理  | 原样式、布局、主题传输与权限失效规则           |
| `app/diagnostics / ui/diagnostics / ui/api/diagnostics.ts` | 诊断页挂载、展示与类型化客户端 | 不读写 IndexedDB，不建立设置演示连接，不轮询 |

后台和排序仍按原顺序订阅 Chrome 事件；此次职责迁移不改变观察串行化、请求合并或初始化语义。ranking 的调度、存储与特征可在后续实际调整时按需提取，不为目录完整增加层数。

### 2.1 浏览统计查询

- `modules/activity/statistics/contracts.ts` 定义只读查询；`storage.ts` 在同一个有界只读事务内读取原记录；`aggregation.ts` 负责窗口裁剪、域名归属和本地日期分桶。`ActivityRepository.getBrowsingStatistics` 提供后台入口，不新增数据库或索引。
- `statistics/handlers.ts` 仅接受完整配置页的可信顶层 sender，检查范围、时区与查询前后 dataEpoch／历史授权状态；`app/message-handlers.ts` 装配，`ui/api/statistics.ts` 传输，`ui/settings/browsing-overview.tsx` 展示。原 Diagnostics 的导出、清空和学习控制权限不扩展给概览。
- 查询窗口是后端 `asOf` 之前连续 1／7／30 个 24 小时；区间为 `[from, to)`。每日图按请求的 IANA 时区切分，包含夏令时和首尾部分日期；不复用 UTC 日摘要冒充本地日统计。
- 导航访问只来自启用且授权的 `historyVisits`；`activated` 单列为标签切换。活跃时长只来自 `focus-v2` 的已确认区间，归属 `previousPageKey`，与窗口／日期求交；同时合并 ledger 中当前已确认区间。旧口径时长在首次初始化时单独清除，不清理其他活动，未知空档不补算；没有证据显示 null，UI 显示 `—`。
- 历史功能和权限有效时，元数据可回退到保留的历史摘要域名，无法归属的记录单列于覆盖信息。每个来源扫描最多 20,000 条，元数据各最多 1,000 条，站点返回最多 200 个；总数覆盖所有已扫描记录，不限于返回的站点行。截断、淘汰、采集状态与未知时长明确标记，不承诺完整浏览历史。
- 统计按需计算，不在开窗／手势热路径查询，不轮询、不自动启用采集或历史权限、不外发，也不改变预测输入。统计结果不写入另一份永久缓存；继承原库保留、停用和清空规则，前端切换范围／离开页面会丢弃迟到响应。

### 2.2 持久化前台区间

`modules/activity/focus` 负责独立的前台时长证据：contracts 定义 target／session／time 和单条 ledger；policy 处理继续、结束、休眠／时钟异常与新会话；storage 与 repository 在同一事务保存 ledger、focus_interval 事件和原预算／producer 计数；observer 连接原采集队列、实际前台快照与一分钟 alarm。普通采集事件保留原字段；统计只使用 focus-v2，不改变模型输入。使用 `idle` 识别一分钟系统无输入和锁屏；活动恢复时重新确认前台，状态未知时只保留已确认前缀。

ledger 位于原 meta，包含 dataEpoch、collectionRevision、runtimeSessionId、workerRunId、trackingSinceAt、version、observedAt／monotonic，以及当前 tabId／windowId／tabKey／pageKey／domain／intervalId／startedAt／confirmedThrough。没有 URL、正文、Key 或新数据表。每次确认只覆盖该记录；结束时写一条具有稳定 ID 的 focus_interval。学习清空删除整个状态，暂停只保留已确认部分。

捕获原事件时递增观察版本，Chrome 前台查询或身份计算若被新事件超越则不更新区间。配置初始化等待 Smart ranking 与本地采集两个来源恢复，避免 worker 每次启动都先错误关闭本地单独采集。alarm 唤醒仅做本地检查点；初始预测预取有单独守卫，真实浏览事件与明确请求保持原模型行为。

每分钟 alarm 仅在采集和合格前台存在时运行；不保持 worker 常驻。短于 120 秒、同一浏览器会话且符合时间条件的间隔允许有界估算延续。较长未知间隔、新浏览器会话和异常时钟仅结算 confirmedThrough 前缀并从新确认点开始；不能绝对排除短睡眠或保证未确认尾部零损失。查询中的 live tail 还要求当前 session／revision 和新鲜确认；没有新鲜确认仍保留已持久化前缀。

依据：[Chrome service worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)、[alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)。alarms 不会唤醒休眠设备，且可能延迟，所以按确认期限处理，不将 alarm 到达本身等同于持续浏览。

### 2.3 网页呼出手势

保留原 pinch-gesture.js 入口、注册脚本 ID 和文档重试机制，由 pinch-registration.ts 同时管理捏合与按住点击；session 中记录上次已应用的三项手势配置，worker 恢复不因内存初始化而重扫全部标签。gesture-settings.ts 只提取 isPinchGestureEnabled、isHoldGestureEnabled、holdGestureDelay，不向网页传完整设置或凭据。GetPageGestureSettings／SetPageGestureSettings 负责同步独立开关和延迟。

hold-gesture.ts 管理定时器、8 px 移动门限、延迟确认及原始释放保护；ui/switcher/hold.ts 负责 DOM 排除、焦点／滚动／选择等取消边界和监听器释放。默认关闭、650 ms，范围 400–1,200 ms；没有原始压力或全局触控板识别。后台 openGesturePopup 和前端 requestPopup 都校验本次 pinch／hold 来源对应的开关，保留请求身份、documentId 与前台所有权检查。原键盘与缩放判断不变。

决策 trigger 增加 hold，与 shortcut／pinch 并列；只扩展取值，不升级数据表或改模型输入。已触发的释放不计作新的排序交互，也不确认选中项。打开请求取消只撤销匹配身份，不关闭已经显示的浮窗。

### 2.4 独立侧边操作浮栏

浮窗宿主由 `host.tsx` 直接挂载在 `document.documentElement`，不放入网页 body；避免 body 的 transform／contain／裁剪、隐藏或替换影响快捷键与手势共用的宿主，也不再依赖 body 已存在。断连监听仅观察 document 与文档根的直接子节点，释放与重连继续沿用原生命周期；不扫描页面子树或增加轮询。该隔离不等于可以覆盖网页根本身的样式或浏览器顶层对话框；探活与挂载确认仍不能证明最终像素未被浏览器顶层内容遮挡，具体边界见下段。

从 20261029.5 起，打开状态的 ProbePopup 还通过 `popup-readiness.ts` 检查实际 card 是否连接、可见状态及非零布局，避免「控制器还活着」被误当成「浮窗已显示」。SELECT_TAB 响应改为 boolean，快捷键与手势均在打开完成后确认已挂载；不把进场动画的暂时零透明度作为失败。检查仅在消息握手发生，不进入鼠标／wheel 热路径或增加轮询。未打开的正常宿主仍可报告就绪。

探活结果区分 true／false／undefined。从 20261029.8 起，首次探活或等待既有初始化后的探活超时／不确定，均终止本次请求，不替换可能仍正常的宿主，也不发送打开操作；下次用户触发时重新探活。只有明确报告宿主缺失／不健康才允许重新注入；已经发出操作后的超时或不确定回复仍不自动重放，保留既有最多两次投递以及文档版本、焦点与取消约束。此调整收紧 .5 加入的不确定探活恢复策略，不增加未经确认的预览所有权、原生焦点关闭或指针跟踪修复。

从 20261029.9 起，普通请求失败不再另行激活上一个标签，只有已明确识别为受限页面时保留原回退。`Receiving end does not exist` 仍表示没有接收者；仅消息端口／通道关闭不再直接证明宿主缺失，而是对同一文档／frame 做一次最长 1 秒的隔离环境只读检查。从 20261030.6 起，该检查同时核对页面单例归属。确认缺失／过期才可注入；当前归属仍存在、检查失败、目标不符或超时均保持不确定，不重建或重放。这样保留「手势／Debug 监听器已存在，浮窗尚未首次注入」的正常冷启动，也避免把慢宿主当成丢失。没有常驻轮询、页面内容采集或新增权限。

`modules/switcher/runtime.ts` 将随机 runtime epoch 存在 session：worker 休眠／恢复复用，扩展重载／更新后更换，不以版本号代替实例身份。`host.tsx` 在本扩展 isolated world 维护唯一 `__tabpopPopupHost`，包含 epoch、元素与 initializing／ready／disposed 状态。同 epoch 且健康的控制器直接复用，替换前释放原观察器、Solid 根和 Debug 订阅；不同扩展不共享此 JS 单例。旧版无单例标记且端口已经关闭的残留 DOM，仅在打开操作发出前允许一次恢复；操作已经发出后，旧版标记缺失不作为重放依据。只读检查取得 documentId 后，后续注入和投递固定到该文档，导航不得偷换目标。

`opening-feedback.ts` 独立处理用户可见反馈，不等待它完成才能打开浮窗，也不由它执行标签动作。700 ms 未完成时显示工具栏省略号；终态失败使用 `!`／标题、独立 Shadow DOM 页面提示及快捷设置的诊断入口。页面提示 5 秒，同标签同类失败 10 秒内不重复弹出；只在用户点击 Details 后打开 Diagnostics。失败摘要仅在 session 保存最近 20 条 tabId／时间／有界原因码，读取时有效期 10 分钟，不含网址、标题或凭据，与可选 Runtime debug 分开。成功、取消或导航清除对应摘要；本地 generation 改变通过 null 回复表明取消，不能重试或当作失败。页面脚本根本未运行时，手势无法被检测，也无法承诺显示页面提示；工具栏提示只适用于后台实际收到的触发。

受限页面判断使用解析后的协议与精确主机名，覆盖 Chrome／Brave／Edge 内部页面、扩展／view-source 页面及新旧 Chrome Web Store 域名，避免域名前缀、凭据、路径或大小写造成误判。空白／畸形地址保守拒绝；普通网页、file 及原 data／blob 判断保持，是否能实际注入仍由浏览器权限与 API 决定。

快捷设置预览由既有 `POPUP_SCRIPT` 连接持有：`modules/switcher/settings-preview.ts` 为受信任的工具栏页面建立独立 previewId，连接时只读取一次原标签，刷新通过同一端口提交，不再接收后台的无归属 DEMO_SETTINGS 请求。关闭立即撤销该会话，只向原标签发送带 previewId 的关闭；Quick settings 保留已确认目标，在 pagehide 或连接中断时也可直接发送相同的幂等关闭，以处理后台停止。新一次明确刷新可以重新连接，不增加心跳。`GET_MODEL` 的可选 previewId 在处理前和异步返回前校验会话、标签及锁定的 documentId；无效预览返回 undefined，普通模型请求保持原行为。

从 20261030.7 起，仅打开快捷设置不请求浮窗预览；原预览连接在用户实际修改设置时按需建立，关闭时沿用定向清理。工具栏图标仍打开快捷设置，原快捷键和手势呼出路径不变。

从 20261030.8 起，受限页面无法展示设置预览时直接结束，不激活其他标签；快捷键在模型等待期间收到的修饰键释放进入原打开队列，仅原打开身份仍有效且已经显示时执行正常确认，继续服从 Stay open 和手势模式。轻量手势脚本在 Escape 按下时撤销待打开请求身份，不重置正在消费的捏合序列，避免剩余事件穿透为网页缩放。修饰键在内容监听器尚未安装前已经释放的情形不属于本次已接收事件修复范围。

从 20261030.9 起，UI 的既有重置协调器在重置开始时更新页面内 revision；捏合、按住点击和截图权限控件随之清理待处理显示，拒绝旧回调与旧保存结果，组件卸载时也失效自身操作。该 revision 不写入配置或跨页面广播；已经发出的普通设置写入仍由原队列排序，模型配置重置仍沿用原协调。设置加载将快捷键／提示状态读取失败保留为 unknown，不显示未经证实的未配置警告；只有必要的设置读取失败才显示整页 Settings unavailable，不增加重试、轮询或超时框架。

内容控制器同步记录待处理预览身份，并将其纳入异步模型的有效性判断；关闭只作用于匹配身份。真实快捷键接管后立即解除预览模式，旧设置关闭不能影响新浮窗；在已打开浮窗上原本无操作的手势也不清除预览身份。预览刷新被拒绝时，已显示预览保留身份直到定向关闭，未显示请求则安全作废。此归属修复不依赖退休 token 集合、消息到达顺序或浏览器品牌判断。

运行排障统一由 `platform/logging/runtime-debug-contracts.ts`、`runtime-debug.ts` 和 `runtime-debug-store.ts` 负责，替代原 `opening-diagnostics.ts`／20 条 `popupOpeningDiagnostics` 路径。`runtimeDebugEnabled` 是独立的 local 开关，默认 false，用户选择会保留；`runtimeDebugLog` 只在 session 保存，由后台串行批量写入，最多 1,000 条且记录数组序列化后不超过 1 MiB，超限删除最早记录。关闭 Debug 停止采集，已存记录仍可导出；显式 Clear 只清调试日志。扩展重载／更新、浏览器重启会清空 session 日志；末尾尚未提交的批次可能因页面或进程中断丢失。该日志与学习 IndexedDB、决策 JSONL、模型输入、截图缓存和 API 配置分离，不改变既有学习开关。

后台与网页脚本记录 allowlist 语义事件：快捷键／手势请求、探活／注入／投递、模型同步、实际挂载响应、预览模式、焦点／可见性、关闭分支及是否有定位指针。`traceId` 串联单次请求，`popupId` 关联同一次打开；临时 tabId／windowId／documentId 辅助区分页面与文档。只在现有握手点读取挂载状态，不新增鼠标／wheel 流式日志、轮询或输入热路径布局测量。原始异常在被消息传输包装之前转为错误类型、allowlist 类别和本扩展脚本的文件名／行列栈帧，不保存错误原文、URL、标题、页面内容、坐标、Key、认证头或模型请求体。

网页脚本不能直接访问受限的 local／session 存储：经后台读取 Debug 状态，并在用户切换开关时接收同步通知；独立注入的 content／gesture 共用一组排障监听器。仅 Debug 开启时监听扩展自身的未捕获错误和 Promise 拒绝，不接管页面异常或改变事件默认行为。控制、状态统计、导出和清空入口只允许本扩展 Diagnostics 顶层页面，网页侧只能提交经清洗的记录和读取启用状态。`ui/diagnostics/runtime-debug-controls.tsx` 经 `ui/api/runtime-debug.ts` 提供独立面板，即使学习采集关闭或学习存储不可用也可操作，沿用既有浅暗样式。导出为显式本地 JSON 下载，无剪贴板依赖或新增权限。

生产构建可使用 `--env debugMaps` 生成 hidden source maps；对应版本的 map 与构建标识保存在被 Git 忽略的 `debug-maps/<version>/`，不安装到扩展目录，不让浏览器自动请求 map。它们用于将已导出的扩展脚本行列还原到匹配源码。操作步骤见 [README](../README.md#已知边界与反馈)。缺少页面侧记录本身不是页面脚本故障的充分证据，仍需结合后台阶段与时序分析。

打开请求中的异常由消息处理边界记录 `handler_failed`，后台保留 `delivery_failed` 表示投递结果；结合同一 traceId 的 `model_requested`／`model_ready` 判断异常发生阶段。控制器只保留原失败状态更新，不再把整个打开流程的异常重复记为 `model_failed`，以免将渲染／动画错误误判成模型错误。保留原始错误的脱敏类型与本扩展栈，不新增错误原文或业务数据。

从 20261029.7 起，PopupTab 的原生动画取消回调使用箭头函数调用 `window.cancelAnimationFrame(frame)`，避免把 Window 方法作为辅助对象的方法调用而丢失接收者。快速选择、关闭和销毁共享该路径；具体错误已由用户 Runtime debug 与匹配 map 定位，并通过实际组件接线回归验证，不再另加退出兜底。`.overlay` 在 Shadow DOM 内禁止文字选择，不影响网页本身的选字。

`ui/switcher/action-toolbar-layout.ts` 处理纯几何：指针侧优先、空间回退、缩放与窄窗口避让，以及透明间隙区域。`action-toolbar.ts` 按本次打开缓存位置，观察列表／浮栏尺寸，管理间隙和布局通知；不跟随后续鼠标、选择或 Undo 展开重新选边。窗口尺寸或缩放变化只做必要夹取。该状态仅在内容脚本内存中存在，不写用户设置或存储。

主列表、浮栏和间隙保持 `.overlay` 的同级子节点；保留主列表的 offsetParent 与连续关闭逻辑。三个区域统一处理悬停与外部点击，进入操作区域清除标签高亮，跨越间隙不关闭。新建、分组、撤销继续原 API／权限与决策事件；浮栏宽 36 px，按钮 24 px、图标 16 px；Undo 沿原 200 ms 时长向下展开，前两个按钮位置保持。

原浅暗主题、增强开关、320 ms 进场／100 ms 退场、130 ms 标签选择动效保留；浮栏同步主列表进退。截图预览按列表与浮栏的左右／上下外沿避让，布局通知不重新请求截图。旧 footer DOM、尺寸预算、滚动条对齐观察和主题变量移除；不增加权限、数据字段或常驻轮询。

鼠标与键盘选中来源由 `selection-interaction.ts` 区分：鼠标离开时进入 none，保留内部导航索引但不渲染或确认旧悬停项；键盘操作恢复 tabs，侧栏和连续关闭继续使用各自模式。`selection-motion.ts` 合并同一帧的高亮更新，鼠标跨分区／反向移动从当前渲染位置重定向，130 ms 单调缓动；键盘原缓动、重排回退和减弱动效保持。`tab-selection-effects.ts` 只为键盘选中聚焦，选中文字的测量与滚动延迟到可取消的一帧；短暂扫过的行不测量，不改变文字滚动参数或关键帧。以上均为内容脚本内存状态，不新增设置、存储或模型字段。

标签右键菜单由 `ui/switcher/tab-context-menu.ts` 持有固定 tabId 和单次异步身份，`tab-context-menu-view.tsx` 渲染并处理可见后的焦点与键盘导航；控制器锁定排序、暂停悬停确认，并在关闭／失焦／新一轮呼出时撤销旧菜单。菜单内真实右键由共享 context-menu-dismissal 监听放行到本地菜单；浮窗外保留原生菜单与失焦退出路径。复制、加入／移出组和窗口移动经 `ui/api/tabs.ts` 调用 `modules/tabs/context-actions.ts`，后台验证顶层发送者、目标标签及目标组／窗口；组按目标标签窗口读取，可移动窗口只列同浏览模式的其他普通窗口，确认时重新验证，失败不自动创建窗口。分组和移动选项在悬停／聚焦时展开侧边二级菜单，复用本次读取的元数据，不重复请求或申请权限；显式分组点击才同步申请既有 tabGroups 权限。二级菜单按触发行定位、边缘换侧并以透明间隙连接，键盘左右进入／返回，迟到响应和失败重试继续受菜单身份约束。无新增存储、设置、权限声明或模型字段。

异常关闭与等待边界：`popup-exit.ts` 为原 100 ms 退出动画增加 250 ms 完成兜底，完成／取消／创建失败都会进入受当前打开轮次约束的隐藏路径；宿主先隐藏再清理动画，旧轮次不能隐藏新浮窗。`website-grouping-action.ts` 管理单次侧栏动作和只读查询身份，关闭／释放立即解除自身 busy，迟到成功／失败／finally 不影响新轮次；控制器以 website／context 来源分别持有 busy，防止相互提前解除。标签元数据读取等待 5 秒，显式权限／分组／菜单动作等待 60 秒，超时只恢复界面且不自动重试或撤销已发出的 Chrome 操作。异常告警仅输出操作类别到页面控制台，不持久保存，也不把标题、URL 或 Key 纳入日志；不改变 Diagnostics 数据契约。

## 3. 目标目录、接口与运行边界

### 3.1 目标目录

```text
src/
├── app/                          # Chrome 扩展入口、页面生命周期、装配
│   ├── background.ts
│   ├── content.ts
│   ├── pinch.ts
│   ├── settings/                 # 当前面板 HTML、挂载与入口生命周期
│   ├── preview/                  # 截图 iframe HTML 与挂载
│   ├── diagnostics/              # 独立诊断标签页 HTML 与挂载
│   └── manifest.json
├── ui/                           # 所有显示与交互
│   ├── switcher/                 # 列表、选中、布局、动画、输入控制器
│   ├── settings/                 # 设置页面、各功能表单和编辑状态
│   ├── preview/                  # 截图卡片与 iframe 渲染
│   ├── diagnostics/              # 决策列表、详情、导出与清空交互
│   ├── components/               # 通用按钮、开关、输入框、图标
│   ├── theme/                    # 主题变量、明暗解析、应用与公共样式
│   └── api/                      # 稳定功能客户端；本地调用或消息代理
├── modules/                      # 无 JSX、DOM、组件样式的功能代码
│   ├── switcher/                 # 呼出会话、请求协调、纯展示政策
│   ├── tabs/                     # 标签、MRU、固定恢复、分组与撤销
│   ├── ranking/                  # 候选、特征、预测、排序、调度与缓存
│   ├── previews/                 # 截图采集、缓存、清理和读取授权
│   ├── settings/                 # 普通配置的读取、校验、保存、迁移
│   └── activity/                 # 存储、身份、采集与 diagnostics 查询／导出
├── platform/                     # 具体技术支撑，按实际复用需要建立
│   ├── chrome/                   # Chrome API、权限、注入等基础能力
│   ├── messaging/                # 通用传输、超时与消息处理辅助
│   ├── storage/                  # 数据库连接、事务等底层能力
│   ├── logging/                  # 日志输出机制
│   └── uuid.ts                   # 小型通用技术工具，无需再嵌一层 utils
├── assets/
│   ├── icons/
│   ├── fonts/
│   └── images/                   # 有实际图片时建立
└── solid-jsx.d.ts
```

此树表示目标职责，不要求立即创建空目录或每个模块统一铺满 `contracts/service/repository/controller`。小模块先保持扁平，文件变大且职责确实独立时再拆。没有新的桌面端、monorepo、WXT 迁移、依赖注入框架或通用事件总线。

未来完整设置页新增独立入口及 `ui/settings` 内相应布局，继续使用已有接口和控件；不因增加页面而复制配置服务。`app/settings` 与 `ui/settings` 的区别是“在哪启动、怎样挂载”和“页面展示、怎样交互”。

### 3.2 模块归属与公开能力

| 模块       | 拥有的规则与数据                                                   | 典型公开能力                                       | 不负责的内容                                           |
| ---------- | ------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------ |
| `switcher` | 一次呼出的标识、上下文、快照交付、更新资格政策                     | open、请求更新、结束会话；纯本地锁定／接受政策     | 实际 DOM、动画、模型算法、所有模块的持久化             |
| `tabs`     | 标签注册、MRU、固定及恢复、分组与撤销记录                          | 获取上下文、激活、关闭、新建、固定、分组／撤销     | 模型预测、列表颜色与按钮组件                           |
| `ranking`  | 候选、特征、请求、服务商配置、排序政策、预测缓存、请求预算         | 立即读取结果、请求新结果、保存／测试排序配置       | UI 表单、焦点、是否真的渲染了某结果                    |
| `previews` | 采集条件、截图缓存、失效、容量、会话授权                           | 查询可用性、申请读取会话、读取截图、配置采集       | 大图定位、边框样式、悬停布局                           |
| `settings` | 普通设置 schema、默认值、校验、迁移与持久化                        | 读取、更新、重置允许范围的配置                     | 表单草稿、折叠状态、具体模型请求                       |
| `activity` | 行为／页面身份／决策／推理／展示／结果、独立本地采集及来源分离的历史证据 | 记录事实、历史导入／摘要、查时间线、受控导出、清学习数据 | 预测策略、Chrome 标签操作、运行日志的任意 payload 收集 |

主题选择等普通配置由 settings 保存；主题解析与 CSS 应用归 UI。排序服务商和凭据已有独立存储，继续由 ranking 管理，设置页面只组合这些能力。首轮不为了统一接口而合并存储键或改变重置范围。

`ranking` 内可按需提取 `contracts.ts / config.ts / policy.ts / feature-builder.ts / service.ts / scheduler.ts / model-client.ts / ranking-store.ts`。提供商协议、问题文本与模型响应解析仍归 ranking，不泛化成整个项目的 AI 框架。

### 3.3 依赖规则与运行位置

```mermaid
flowchart LR
  THEME[ui/theme] --> VIEW[UI 页面和组件]
  VIEW --> CLIENT[ui/api 与本地交互控制器]
  CLIENT --> LOCAL[模块公开的纯本地政策]
  CLIENT -. Chrome 消息 .-> ROUTES[app 后台装配和路由]
  ROUTES --> SERVICES[modules 功能服务]
  SERVICES --> PLATFORM[platform 技术实现]
  APP[各运行环境入口] --> VIEW
  APP --> ROUTES
```

| 代码范围   | 可以依赖                                                 | 禁止／约束                                                                         |
| ---------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `app`      | 本入口运行环境内的 UI、模块、技术支撑                    | 保持装配职责；后台入口不得导入 DOM／SolidJS UI                                     |
| `ui`       | `ui/api`、通用控件、主题、模块公开的纯契约               | 组件不直接操作数据库、组装模型请求或导入后台服务；纯本地模块能力由 API／控制器接入 |
| `modules`  | 本模块内部、明确的其他模块公开接口、需要的 platform 能力 | 不依赖 `ui` 或 `app`；供前端使用的纯文件不引入 Chrome、网络、存储或副作用          |
| `platform` | 标准 API、Chrome API、基础工具                           | 不反向定义业务 schema、排序政策或生命周期；具体业务仓储留在所属模块                |

`modules/switcher` 可以组合 tabs、ranking、previews、settings；ranking 接收冻结上下文，不为获取全部应用状态而反向读取 switcher／ServiceFactory。activity 消费事实，不调用 ranking 来决定训练标签；ranking 通过注入的历史读取／记录接口使用数据，避免双向运行时导入。普通配置变化触发模块更新的装配也不得在 settings 与所有功能之间制造循环。

`contracts.ts` 为无副作用的类型／必要纯校验；使用 `import type` 避免仅为类型引入后台实现。对外明确暴露纯政策和后台服务入口，不建立一个同时 re-export UI、模型客户端和监听器的总 barrel。现有 Chrome 类型可在 Chrome 专属操作中继续使用；UI API 只暴露实际需要的字段，不强制全项目一次性替换全部类型。

目录位置不决定运行位置：纯规则可以在 content script 本地执行，持久数据、模型调用和特权 Chrome 操作仍由后台负责。新增一层函数接口不应自动新增一次消息、存储读取或网络请求。

### 3.4 功能 API 与异步结果契约

以下示例解释目标边界，**不是要求纯搬迁阶段改消息字符串或一次性切换协议**。阶段 B 用适配层逐步满足契约，兼容现有 `GET_MODEL / GetSmartRankingUpdate` 及当前发送方校验。

B1 已冻结实际兼容面：`ui/api/switcher.getPopupModel(popupId)` 返回 `modules/switcher/contracts.ts` 的 `IPopupModel`；`ui/api/ranking.getSmartRankingUpdate(popupId)` 返回原 `IPopupRankingUpdate`；截图使用 `IPreviewImage`，配置使用 `ISettings / ISettingsClient / ISmartRankingSettings`。消息名、字段与返回形状维持原样。B2 将两种排序投影收敛到同一纯实现，继续保持该兼容面。下述 `IRankingResult` 是迁移设计阶段保留的示意，不是现行 wire；C2 的实际可选追踪字段见第 4.10 节。不伪造 contextRevision／source 等现行协议没有的字段，也不因文档示例新增消息。

```ts
// 前端示意：调用稳定能力，按返回顺序显示，不再复制排序政策。
const result = await api.ranking.getResult({ openingId, windowId });
setItems(result.items);

// 实际浮窗通常使用组合入口，同时得到安全的标签元数据、预览状态和 UI 配置。
const snapshot = await api.switcher.open();
```

`windowId`、`openingId` 等入参是请求意图，后台仍从 sender、用户配置和当前上下文校验作用域与所有者，不能因前端给出 ID 就扩大访问范围。`api.switcher.open` 表示内容脚本已就绪后创建／读取本次显示会话，不能与快捷键／手势触发的注入投递过程互相递归调用。

排序接口的目标字段如下；首次封装可通过兼容映射提供，详细字段实施前与现有快照适配一起冻结。

```ts
interface IRankingResult {
  openingId: string;
  contextRevision: string;
  resultRevision: number;
  status: "ready" | "pending" | "fallback";
  source: "prediction" | "cache" | "mru";
  items: Array<{
    tabId: number;
    probability: number | null;
    section: "protected" | "candidates";
    protectedReasons: Array<"pinned" | "current" | "previous">;
  }>;
}
```

- `openingId` 标识一次呼出；`contextRevision` 是不暴露原始敏感字段的上下文版本；`resultRevision` 仅在同一呼出、同一上下文内比较。它们不同于实际渲染的 `displayRevision`。
- `items` 已按最终政策排列：固定／当前／上一个位置、普通候选按概率降序、同分按访问顺序、未获得预测的候选行为均保持现状。分区用语义标识，颜色和形状归 UI。
- 固定标签始终在最前，按固定先后排列；访问或预测不改变相对顺序，取消后重新固定追加到末尾。当前／上一个已固定时不重复展示。GET_MODEL 的固定 ID 顺序与列表使用同一输入快照，不在异步读取之后混入实时固定状态。
- `probability` 为原始展示用数值，未知用 null；不能补 0 或按可见列表再凑 100%。固定区（置顶、当前、上一个标签）不参与模型选择，也不显示概率，位置保持既有政策。
- `pending` 表示当前有可立即显示的基线，预测尚未交付；`fallback` 表示本轮使用基线。错误原因用稳定、受控的状态码传递，不返回原始服务商响应或凭据。
- `getResult` 读取现有缓存／基线，不等待远程模型才允许首次展示；后续通过单独请求或有限更新通知提供新结果。保持当前一次智能补排、时间窗口、取消和请求合并语义，不增加常驻轮询或为等待模型而保活。
- 业务操作以明确的成功、失败、已取消等结果结束；传输失败与功能失败可以区分。前端组件不识别 Jev／阿里云内部错误格式。
- 组件只关心安全的显示数据和可用操作。`api.switcher.open` 聚合通常所需的数据，避免每行／每字段分别发消息、重复查询或重复监听。
- 配置与 Key 相关 API 继续只允许可信设置页面使用；内容脚本仅获得原有允许范围的显示与操作能力。类型检查不能替代运行时 sender／文档／权限校验。
- 首次权限申请保留原生点击事件内的执行时机。当前排序测试／API 保存／立即开关、截图开关、捏合开关均有此处理；前端客户端可同步调用相应权限适配，再继续后台业务，不得先等待异步消息／存储后才请求权限。封装接口不能让授权再次失效。
- 清理监听、取消异步操作、销毁客户端均有明确所有者。订阅若被采用，必须可释放，不默认建立永久长连接。

### 3.5 即时交互与最终应用权：优先级最高的迁移约束

**用户已特别认可：功能分离不能把原本即时完成的交互变成等待后台。** 下面的动作在前端当前事件处理中完成，不等待 RPC、模型、数据库或日志：

| 动作                 | 前端即时责任                                    | 后台或模块的后续责任                                   |
| -------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| 鼠标悬停／键盘移动   | 更新选中、焦点、滚动及当前高亮                  | 必要时异步记录有界交互摘要                             |
| 用户继续操作         | 立即锁定本次顺序与概率                          | 后台可以停止交付／记录锁定，但其确认不决定前端何时锁定 |
| 关闭浮窗／失焦／取消 | 立即使本次打开 token 失效，开始退出；拒绝旧响应 | 释放对应会话、记录结束、按原规则处理请求取消或缓存预热 |
| 关闭／固定标签       | 保留当前即时反馈与按 ID 保持选中的行为          | 执行真实 Chrome／持久化操作，返回结果并对账            |
| 捏合／外扩           | 按原条件处理首个可取消事件、页面缩放和尾部事件  | 执行现有授权、注入／修复、呼出协调                     |
| 渲染／动画           | 本地测量与动画，不经后台逐帧驱动                | 不参与布局计算或逐帧状态同步                           |

前端可在 `ui/switcher/controller.ts` 持有本次展示状态；若锁定／接收政策适合提取，放入 `modules/switcher/opening-policy.ts` 等纯模块，由前端 API／控制器**同步调用**。代码归模块不意味着改为后台执行。

接收补排必须先在本地检查：控制器仍存活、openingId 与上下文仍匹配、尚未锁定、未超过允许窗口、未应用过一次智能补排、目标列表仍可合法采用。只有通过检查才一次性更新顺序与概率，并按标签 ID 保持选中，再交给 UI 做既有交换动画。交互锁定和异步消息到达之间不能插入等待后台确认的空隙。

关闭或新的呼出先本地失效旧 token，再进行异步清理。迟到的初始模型、预测和截图响应不能重新打开已取消浮窗，也不能覆盖后一次呼出。用上下文／请求版本和文档身份校验，不只比较 URL；SPA 地址变化不等于文档替换。

对于乐观关闭／固定，需区分“用户意图”“暂时显示”“Chrome 确认”。失败时按稳定 ID 和最新操作版本回滚或重新获取快照，不能让旧失败撤回较新的成功操作。先保留已有响应时序；若现有协议缺少必要确认，作为阶段 B 的独立接口改造项明确验收，不在纯归位阶段偷偷增加提示或改变布局。

手势迁移保留：原开关与权限时机、页面放大时先缩回、外扩仅在浮窗打开时取消、快捷键呼出同样支持、取消后的剩余手势事件被正确消费、修饰键释放不误确认、网页正常缩放不被扩大拦截。高频 wheel／pointer 事件不发送逐条后台消息或逐条写日志。

### 3.6 状态权威、快照与重启

| 状态                                       | 权威来源／运行位置                         | 其他位置的用途                                  |
| ------------------------------------------ | ------------------------------------------ | ----------------------------------------------- |
| 标签是否存在、实际激活与分组               | Chrome；后台 tabs 模块维护核对后的业务状态 | UI 快照／乐观反馈不替代事实                     |
| MRU、固定恢复、配置、截图与预测缓存        | 所属后台模块及其存储                       | UI 获取安全投影，不直接写权威存储               |
| 悬停、焦点、选中、动画、实际显示列表及锁定 | 本次前端文档／控制器                       | 后台记录或请求镜像不能覆盖前端即时应用判断      |
| 候选规则、概率计算、排序政策               | ranking 的唯一实现                         | UI 只消费结果；必要的本地重排调用同一纯政策入口 |
| 调用输入与返回结果                         | 不可变、带版本的上下文／结果快照           | 不能直接共享可变数组跨模块随意改写              |
| 真实展示与操作记录                         | activity 接收并校验各事实来源              | 后台发出结果不等于 UI 已应用或用户已经看见      |

后台模块不是永久存活的进程对象。保留异步初始化去重、运行期恢复、必要持久状态和幂等操作；重启后无法核对的结果标 unknown／interrupted。前端同一文档仍在时，不能仅因 worker 重启就解锁列表或重新应用排序。恢复不了就安全保留当前展示或取消更新，不能重开已关闭的会话。

当前标签初始化从窗口快照中取焦点窗口的活动标签，不从多个窗口的 active 标志中任意选择。替换标签先移交实例 ID，再异步更新元数据；关闭事件和晚到的查询结果不能复活旧条目。activity 初始化失败后允许后续调用重试；采集仅在新的有效活动到来时按冷却间隔重连，仍受暂停／清空轮次约束，不重放失败期间的事件。ranking 的鉴权暂停与退避不能只放内存，具体持久化边界见第 7.1 节。

预测结果版本与显示版本分开：本次模型成功但 UI 已锁定时，记录“成功但未采用”；截图授权集合允许覆盖多个合法快照，但不能被当作实际展示集合。完整数据契约见第 5–9 节。

### 3.7 主题与视觉职责

- `ui/theme` 负责主题变量、明暗／系统跟随解析、根节点应用与变更订阅；`modules/settings` 负责保存选择，不需要处理 CSS。
- 组件使用语义变量，例如 `--surface-background`、`--surface-protected`、`--surface-candidates`、`--item-selected-background`、`--text-primary`、`--action-hover-background`。这些名称是组织示意，首次迁移沿用当前变量名和值，不趁机重新配色。
- 普通设置页面、Shadow DOM 浮窗、预览 iframe 与独立诊断页各自初始化主题并正确清理订阅；不能认为一个文档切换 class 会自动穿过 iframe。现有 iframe 通过受控消息获得主题的方式可以继续使用。
- 主题初始化要覆盖首次显示及后续更改，避免暂时套错明暗主题；跨上下文同时存在时使用同一设置语义。
- 布局、留白、截图比例、选中对比度仍由组件设计负责；主题变量不能自动保证视觉质量。
- 原有 130ms 切换时长、增强开关、悬停选中、减少动态效果的处理、小加号、底部无文字提示、关闭后的布局补偿均保持。
- 通用按钮／输入框归 `ui/components`，组件局部 SCSS 跟组件；主题与公共样式归 `ui/theme`；图标文件、字体等静态资源归 `assets`。源码移动不改变发布资源 URL。

### 3.8 数据与调试的功能归属

| 内容                                                    | 所属位置                                      |
| ------------------------------------------------------- | --------------------------------------------- |
| 行为字段、页面身份、决策关联、样本标签、保留政策        | `modules/activity`                            |
| 学习数据库 schema／版本／索引、业务仓储、清理与查询导出 | `modules/activity` 内，只有业务层知道记录关系 |
| 特征、预测缓存、调度、模型及问题版本                    | `modules/ranking`                             |
| 截图上限、失效和会话访问授权                            | `modules/previews`                            |
| 普通配置及其迁移                                        | `modules/settings`                            |
| IDB 连接／事务等无业务含义的辅助                        | `platform/storage`，确有复用需要时提取        |
| 通用日志输出与受控错误机制                              | `platform/logging`                            |
| 决策时间线与结构化诊断记录                              | `modules/activity`，不是控制台日志替代品      |

业务模块各自拥有仓储接口和生命周期，不将所有数据合并成可任意访问的大 store。模型 HTTP 请求仍是 ranking 的内部细节；不为了统一命名把业务请求体搬进 platform。

第 5–9 节保留字段、身份、预算、事务、完整性、删除和回放设计。新数据初次上线不改变排序、模型输入、已保存 Key 或原有截图生命周期。学习存储失败不能阻塞呼出、选中、退出或真实标签操作。

### 3.9 相对当前实现的风险与应对

| 风险／成本             | 可能表现                                                 | 应对                                                          |
| ---------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| 即时交互被后台化       | 高亮、关闭、锁定或捏合响应变慢                           | 按第 3.5 节保留同步本地路径                                   |
| 接口隐藏等待           | 首次显示等待远程预测                                     | 立即快照／基线与有限迟到更新分开                              |
| 状态复制与过期响应     | 当前标签与旧顺序混合、取消后弹窗复活                     | 状态唯一来源、opening／context／result 版本、本地最终应用检查 |
| 归位后仍职责混乱       | switcher 重新膨胀成 ServiceFactory，storage 定义业务政策 | 公开接口、单向依赖、按模块拥有数据与规则                      |
| 误删“重复”排序         | 固定区域、取消固定恢复、同分 MRU 改变                    | 先列出现有完整规则与用例，再收敛唯一纯政策                    |
| 接口和代码量增长       | 一次简单操作穿过多层无意义包装                           | 只封装真实边界；不逐函数强制 service／repository／DTO 三件套  |
| 错误地合并 API 权限    | 内容脚本获得设置／Key 能力                               | 保留可信页面、sender、文档与预览 token 校验                   |
| 监听／打包副作用       | 重复观察、请求翻倍、轻量手势带入整套 UI                  | 显式初始化和清理、无副作用纯入口、检查各 bundle 依赖          |
| 忽略 worker 生命周期   | 唤醒后状态丢失或重做动作                                 | 保留恢复与幂等，不用内存单例替代持久化                        |
| 主题只处理一个根       | 设置和浮窗／iframe 明暗不一致                            | 多渲染根接入同一主题语义                                      |
| 数据迁移与结构重构混做 | 出错时难以确定是路径还是记录政策导致                     | 分批可编译、可审查、可回退                                    |

这不是新增运行时框架，不保证自动变快或缩小。性能验证关注已有快照请求是否增加、是否出现重复初始化／监听、模型调用频次、首次展示与迟到更新路径、bundle 是否误引入不需要的代码；没有运行测量就不宣称延迟改善。

### 3.10 按修改需求定位代码

| 修改需求                         | 首要关注                                          |
| -------------------------------- | ------------------------------------------------- |
| 改候选、特征、Jev／阿里云策略    | `modules/ranking`                                 |
| 改固定、MRU、分组与撤销          | `modules/tabs`；最终排序政策仍由 ranking 统一处理 |
| 改截图容量、持久化与失效         | `modules/previews`                                |
| 改布局、高亮、交换动画、关闭布局 | `ui/switcher`                                     |
| 改颜色、玻璃效果的主题变量       | `ui/theme`                                        |
| 重做设置页／增加独立设置页       | `ui/settings` 及新页面入口，复用现有配置 API      |
| 查某次候选、预测、实际展示和选择 | `modules/activity`                                |
| 改 Chrome 消息／注入底层实现     | `platform` 与 `app` 装配，保持功能 API            |

## 4. 文件迁移清单与兼容约束

清单逐项覆盖 A 批执行前 `src` 的 **82 个文件**，已按表完成 **81 个文件迁移＋ 1 个声明文件保留原位**。路径相对 `src/`；左列保留迁移前路径供审查，右列为 A 批完成时的落点，B1 的后续拆分见第 4.7 节。A 是“归位／最小引用适配”，B 是“接口与职责收敛”，对应第 10 节。A 阶段落点不等于最终职责已经拆分完毕。

混合文件不能靠改路径自动变成纯模块。A 阶段允许少量明确的过渡状态，例如 `app/services-legacy.ts`、`platform/messaging/messages-legacy.ts`、暂未抽薄的 app 入口，以及 UI 中尚未被客户端替换的 Chrome 调用。B1 已拆出功能契约、通用传输和应用装配；B2 已接管 services-legacy 的全部调用并删除该文件，入口及 UI 职责已按第 4.8 节拆分。第 4.1–4.4 节保留 A 的历史落点，不代表这些过渡文件仍存在。必须列明后续批次的责任人和删除／迁出条件；不能把过渡文件作为新的公共 API，也不能在其中继续扩充功能。最终以第 3 节边界验收。

### 4.1 后台入口与功能

| 迁移前路径                                                  | A 阶段落点                                         | 后续处理／约束                                                         |
| ----------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------- |
| `background.ts`                                             | `app/background.ts`                                | A：归位；B：仅留监听注册、装配和路由，业务交回所属模块                 |
| `service-factory.ts`                                        | `app/services-legacy.ts`                           | A：临时保留初始化语义；B：配置与标签服务接管后删除该过渡文件           |
| `background/get-active-tab.ts`                              | `modules/tabs/get-active-tab.ts`                   | A：移动并更新引用；保持行为                                            |
| `background/popup-host.ts`                                  | `modules/switcher/popup-host.ts`                   | A：移动并更新引用；保持行为                                            |
| `background/pinch-gesture.ts`                               | `modules/switcher/pinch-registration.ts`           | A：移动；B：保留手势配置／恢复政策，基础注入调用可下沉 platform/chrome |
| `background/tab-previews.ts`                                | `modules/previews/service.ts`                      | 截图持久化、清理与读取授权归本模块                                     |
| `background/website-grouping.ts`                            | `modules/tabs/grouping.ts`                         | A：移动并更新引用；保持行为                                            |
| `background/website-grouping-handlers.ts`                   | `modules/tabs/grouping-handlers.ts`                | A：移动；B：作为 tabs 操作适配，通用路由在 app 装配                    |
| `background/smart-ranking/index.ts`                         | `modules/ranking/service.ts`                       | A：归位；B：按需拆调度、存储和事件接入，保持串行观察与请求去重         |
| `background/smart-ranking/policy.ts`                        | `modules/ranking/policy.ts`                        | A：规则不变；B：核对前端分区／固定恢复后收敛唯一政策                   |
| `background/smart-ranking/model-client.ts`                  | `modules/ranking/model-client.ts`                  | A：移动并更新引用；保留现有协议、数据与生命周期                        |
| `background/smart-ranking/connection-check.ts`              | `modules/ranking/connection-check.ts`              | A：移动并更新引用；保留现有协议、数据与生命周期                        |
| `background/smart-ranking/tab-relations.ts`                 | `modules/ranking/tab-relations.ts`                 | A：移动并更新引用；保留现有协议、数据与生命周期                        |
| `background/smart-ranking/README.md`                        | `modules/ranking/README.md`                        | 随模块移动，更新目录与接口说明                                         |
| `background/smart-ranking/ranking-test.ts`                  | `modules/ranking/ranking-test.ts`                  | 随模块移动，修正 require.resolve／require.cache 等路径，不改变断言语义 |
| `background/smart-ranking/relationship-integration-test.ts` | `modules/ranking/relationship-integration-test.ts` | 随模块移动，修正 require.resolve／require.cache 等路径，不改变断言语义 |
| `background/smart-ranking/tab-relations-test.ts`            | `modules/ranking/tab-relations-test.ts`            | 随模块移动，修正 require.resolve／require.cache 等路径，不改变断言语义 |
| `utils/tab-registry.ts`                                     | `modules/tabs/tab-registry.ts`                     | A：移动；B：把注入／投递职责交回 switcher，避免模块循环                |
| `utils/tab-registry-factory.ts`                             | `modules/tabs/tab-registry-factory.ts`             | A：移动并更新引用；保持恢复、顺序和实例语义                            |
| `utils/pin-recovery.ts`                                     | `modules/tabs/pin-recovery.ts`                     | A：移动并更新引用；保持恢复、顺序和实例语义                            |
| `utils/tab-registry-test.js`                                | `modules/tabs/tab-registry-test.js`                | 随被测模块移动，修正动态引用与初始化缓存路径                           |
| `utils/tab-registry-factory-test.ts`                        | `modules/tabs/tab-registry-factory-test.ts`        | 随被测模块移动，修正动态引用与初始化缓存路径                           |
| `utils/tab-initialization-test.ts`                          | `modules/tabs/tab-initialization-test.ts`          | 随被测模块移动，修正动态引用与初始化缓存路径                           |
| `utils/service-factory-test.ts`                             | `app/services-legacy-test.ts`                      | 过渡测试；B：断言归对应设置／标签服务后移除过渡文件                    |

### 4.2 契约与技术支撑

| 迁移前路径                             | A 阶段落点                                       | 后续处理／约束                                                                    |
| -------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| `utils/check-tab.ts`                   | `modules/tabs/check-tab.ts`                      | A：移动；B：纯 ITab 契约提到 modules/tabs/contracts.ts                            |
| `utils/settings.ts`                    | `modules/settings/settings.ts`                   | A：移动；B：分离 contracts.ts 与 service.ts，保留 key 和默认值                    |
| `utils/smart-ranking.ts`               | `modules/ranking/config.ts`                      | 配置、默认值与校验保持在 ranking；UI 只引用纯公开契约／校验                       |
| `utils/website-grouping.ts`            | `modules/tabs/grouping-contracts.ts`             | A：移动并更新引用；保持行为                                                       |
| `utils/messages.ts`                    | `platform/messaging/messages-legacy.ts`          | A：临时兼容；B1 已拆至各功能契约、ui/api、通用传输和 app 装配并删除旧文件，见 4.7 |
| `utils/constants.ts`                   | `platform/chrome/constants.ts`                   | 保留 Command／Port 等现有字符串                                                   |
| `utils/pinch-gesture.ts`               | `modules/switcher/pinch-gesture.ts`              | A：临时保留混合职责；B：分纯识别政策、UI 窗口桥接和权限常量                       |
| `utils/logger.ts`                      | `platform/logging/logger.ts`                     | 保留开发／生产日志行为；结构化学习日志在后续数据批次接入                          |
| `utils/uuid.ts`                        | `platform/uuid.ts`                               | A：移动并更新引用；保持行为                                                       |
| `utils/are-shortcuts-set.ts`           | `platform/chrome/shortcuts.ts`                   | A：移动并更新引用；保持行为                                                       |
| `utils/is-browser-focused.ts`          | `platform/chrome/is-browser-focused.ts`          | A：移动并更新引用；保持行为                                                       |
| `utils/is-code-execution-forbidden.ts` | `platform/chrome/is-code-execution-forbidden.ts` | 保留受限页判断；不因目录调整扩大注入范围                                          |

### 4.3 界面与页面入口

| 迁移前路径                                                           | A 阶段落点                                            | 后续处理／约束                                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `content-script/index.ts`                                            | `app/content.ts`                                      | 保持 polyfill 与启动顺序                                                          |
| `content-script/pinch-gesture.ts`                                    | `app/pinch.ts`                                        | A：独立入口归位；B：事件识别与文档状态归 ui/switcher/pinch-gesture.ts，入口仅挂载 |
| `content-script/popup.tsx`                                           | `ui/switcher/popup.tsx`                               | A：移动；B：按需提取本地控制器与生命周期，不迁移即时操作到后台                    |
| `content-script/popup-tab.tsx`                                       | `ui/switcher/popup-tab.tsx`                           | A：移动并更新引用；保留局部样式、布局和交互                                       |
| `content-script/popup-selection.tsx`                                 | `ui/switcher/popup-selection.tsx`                     | A：移动并更新引用；保留局部样式、布局和交互                                       |
| `content-script/popup.scss`                                          | `ui/switcher/popup.scss`                              | A：移动并更新引用；保留局部样式、布局和交互                                       |
| `content-script/selection-and-focus.ts`                              | `ui/switcher/selection-and-focus.ts`                  | A：移动并更新引用；保留局部样式、布局和交互                                       |
| `content-script/tab-close-layout.ts`                                 | `ui/switcher/tab-close-layout.ts`                     | A：移动并更新引用；保留局部样式、布局和交互                                       |
| `content-script/popup-store.ts`                                      | `ui/switcher/popup-store.ts`                          | A：移动；B：业务排序调用唯一纯政策／功能结果，UI 留选中与实际展示状态             |
| `content-script/icons.tsx`                                           | `ui/components/icons.tsx`                             | A：移动并更新引用；保持行为                                                       |
| `content-script/tab-preview.tsx`                                     | `ui/preview/tab-preview.tsx`                          | 父浮窗中的预览入口与定位组件，不等于 iframe 启动入口                              |
| `content-script/website-grouping.tsx`                                | `ui/switcher/website-grouping.tsx`                    | 分组按钮、反馈与动画归 UI，实际分组归 tabs                                        |
| `settings/index.ts`                                                  | `app/settings/index.ts`                               | 入口归位；发布仍为 settings/index.html 与 settings/index.js                       |
| `settings/index.html`                                                | `app/settings/index.html`                             | 入口归位；发布仍为 settings/index.html 与 settings/index.js                       |
| `settings/solid-js/settings.tsx`                                     | `ui/settings/settings.tsx`                            | A：移动；B：业务调用经 ui/api，页面高度等宿主生命周期交回 app/settings            |
| `settings/solid-js/settings-form.tsx`                                | `ui/settings/settings-form.tsx`                       | A：移动；B：业务调用经 ui/api，页面高度等宿主生命周期交回 app/settings            |
| `settings/solid-js/settings-store.ts`                                | `ui/settings/settings-store.ts`                       | A：移动；B：业务调用经 ui/api，页面高度等宿主生命周期交回 app/settings            |
| `settings/solid-js/settings.module.scss`                             | `ui/settings/settings.module.scss`                    | 保持 CSS modules 处理、选择器和值                                                 |
| `settings/solid-js/smart-ranking-settings.tsx`                       | `ui/settings/smart-ranking-settings.tsx`              | A：移动；B：业务调用经 ui/api，页面高度等宿主生命周期交回 app/settings            |
| `settings/solid-js/smart-ranking-settings.module.scss`               | `ui/settings/smart-ranking-settings.module.scss`      | 保持 CSS modules 处理、选择器和值                                                 |
| `settings/solid-js/components/m-banner/m-banner.tsx`                 | `ui/components/m-banner/m-banner.tsx`                 | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-banner/m-banner.module.scss`         | `ui/components/m-banner/m-banner.module.scss`         | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-button/m-button.tsx`                 | `ui/components/m-button/m-button.tsx`                 | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-button/m-button.module.scss`         | `ui/components/m-button/m-button.module.scss`         | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-switch.tsx`                          | `ui/components/m-switch.tsx`                          | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-text-field/m-number-input.tsx`       | `ui/components/m-text-field/m-number-input.tsx`       | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `settings/solid-js/components/m-text-field/m-text-field.module.scss` | `ui/components/m-text-field/m-text-field.module.scss` | 只移动并保留控件外观、行为与 CSS modules 语义                                     |
| `preview/index.ts`                                                   | `app/preview/index.ts`                                | A：入口归位；B：渲染提取到 ui/preview/preview.ts，原消息校验继续保留              |
| `preview/index.html`                                                 | `app/preview/index.html`                              | 保留发布 URL 和现有 HTML 结构                                                     |
| `preview/preview.scss`                                               | `ui/preview/preview.scss`                             | 保留原始 SCSS 字符串注入方式，不误转 CSS modules                                  |
| `utils/use-theme-mode.ts`                                            | `ui/theme/use-theme-mode.ts`                          | 仅在 DOM／SolidJS 环境使用；后台不能导入                                          |

### 4.4 主题与静态资源

| 迁移前路径                                              | A 阶段落点                                    | 后续处理／约束                                                   |
| ------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| `styles/_variables.scss`                                | `ui/theme/_variables.scss`                    | 只改 import／Sass 查找路径，不改颜色、变量值或动效               |
| `styles/color-theme-builder.scss`                       | `ui/theme/color-theme-builder.scss`           | 只改 import／Sass 查找路径，不改颜色、变量值或动效               |
| `settings/global-styles/font.css`                       | `ui/theme/global-styles/font.css`             | Copy 仍输出 settings/global-styles/ 下原文件名                   |
| `settings/global-styles/material.css`                   | `ui/theme/global-styles/material.css`         | Copy 仍输出 settings/global-styles/ 下原文件名                   |
| `settings/global-styles/material-icons.woff2`           | `assets/fonts/material-icons.woff2`           | Copy 仍输出 settings/global-styles/ 下原文件名，CSS URL 保持可用 |
| `settings/global-styles/roboto-v19-latin-regular.woff2` | `assets/fonts/roboto-v19-latin-regular.woff2` | Copy 仍输出 settings/global-styles/ 下原文件名，CSS URL 保持可用 |
| `settings/global-styles/roboto-v19-latin-500.woff2`     | `assets/fonts/roboto-v19-latin-500.woff2`     | Copy 仍输出 settings/global-styles/ 下原文件名，CSS URL 保持可用 |
| `settings/global-styles/roboto-v19-latin-700.woff2`     | `assets/fonts/roboto-v19-latin-700.woff2`     | Copy 仍输出 settings/global-styles/ 下原文件名，CSS URL 保持可用 |
| `icons/icon16.png`                                      | `assets/icons/icon16.png`                     | Copy 仍输出 images/ 下原文件名                                   |
| `icons/icon24.png`                                      | `assets/icons/icon24.png`                     | Copy 仍输出 images/ 下原文件名                                   |
| `icons/icon32.png`                                      | `assets/icons/icon32.png`                     | Copy 仍输出 images/ 下原文件名                                   |
| `icons/icon48.png`                                      | `assets/icons/icon48.png`                     | Copy 仍输出 images/ 下原文件名                                   |
| `icons/icon128.png`                                     | `assets/icons/icon128.png`                    | Copy 仍输出 images/ 下原文件名                                   |
| `manifest.json`                                         | `app/manifest.json`                           | 更新构建输入，发布仍为根 manifest.json，权限／命令／身份不变     |
| `solid-jsx.d.ts`                                        | `solid-jsx.d.ts`                              | 保持；只在类型发现确实受路径影响时调整配置                       |

### 4.5 构建、资源与现有兼容行为

本节保留目录迁移时的兼容约束。现行发布产物包括：`background.js`、`content.js`、`pinch-gesture.js`、`settings/index.html`、`settings/index.js`、`settings/global-styles/*`、`options/index.html`、`options/index.js`、`preview/index.html`、`preview/index.js`、`diagnostics/index.html`、`diagnostics/index.js`、`images/icon*.png`，以及根目录 `manifest.json`。Diagnostics 是 C3 后续新增入口，不计入 A 批历史文件数。

1. 更新 Webpack entry、manifest 源路径、CopyWebpackPlugin 输入和 Sass 查找路径，但保留注入脚本名、HTML script／font URL、iframe URL、web-accessible resources 和可信 sender 判断。不能只改入口就认为迁移完成。
2. 当前 settings 范围的 SCSS 使用 CSS modules／style 注入，popup 和 preview 使用原始 SCSS 字符串。控件移动到 `ui/components` 后也必须继续匹配原处理方式；不能因目录变化把样式整批转成另一种 loader。优先按明确文件模式与实际使用方式配置，保留现有选择器和值。
3. 字体与图标源文件可以归入 assets；发布时通过 Copy 映射保持原 URL。`font.css / material.css` 与字体拆开源目录后，最终输出位置仍能解析现有相对引用。
4. `content.js` 与 `pinch-gesture.js` 通过 isolated world 的 `__popupTabSwitcherPinch*` 属性协作。保留属性名、请求 token、实例所有者与清理规则；不能因为导入同一纯文件就误以为两个 bundle 共享一个模块单例。
5. 监听注册与异步恢复职责明确；保持必要的同步注册，初始化不重复，清理只清自己创建的实例。现有串行观察、刷新合并、储存写入队列和请求取消顺序逐一保留。
6. 测试随被测功能移动，保留 `*-test.ts/js` 发现规则，更新 `require.resolve / require.cache` 与 ServiceFactory 缓存清理路径。测试执行范围按当批授权和进度记录；不默认运行完整测试集或浏览器。
7. `webpack.config.js`、README、AGENTS 中的源码结构说明和必要的脚本引用在真正迁移时同步；`package.json`、tsconfig 只在实际路径发现需要时修改，不升级依赖或测试框架。
8. 正式迁移不改变安装身份、配置 key／值、API Key、权限、功能开关、模型协议、排序规则、主题和动画。新 schema、日志和数据清理另列批次，不借搬迁上线。
9. G1 已移除开发构建的 Chrome 打开／重载 hook。A 批继续只输出当前 worktree 的 build-dev，保持独立调试 ID；不复制稳定安装目录、不操作浏览器，也不提交生成目录。

### 4.6 归位之后按职责新增／提取的文件

| 目标文件或目录                                                                            | 来源／职责                                                       | 阶段                      |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------- |
| `app/message-handlers.ts`                                                                 | 现有后台路由的装配，保留发送方和环境校验                         | B                         |
| `ui/api/switcher.ts / ranking.ts / tabs.ts / previews.ts / settings.ts`                   | 窄功能客户端；沿用已有消息，只在需要处跨环境                     | B，按实际调用面创建       |
| `modules/*/contracts.ts`                                                                  | 各模块拥有自己的无副作用契约，避免全局大 types 文件              | B                         |
| `platform/messaging/transport.ts`                                                         | 从 messages 混合文件提取通用发送、响应与超时处理                 | B                         |
| `modules/switcher/service.ts`                                                             | 后台呼出上下文、文档身份、快照组合与交付                         | B                         |
| `modules/switcher/opening-policy.ts`                                                      | 纯更新接受／锁定政策，可由前端本地同步调用                       | B，确有必要才提取         |
| `ui/switcher/controller.ts / pinch.ts`                                                    | 前端文档生命周期、即时交互、手势事件接入                         | B，保留现有执行位置       |
| `ui/switcher/pinch-bridge.ts`                                                             | 窗口桥接与实例所有者管理，从混合手势工具中提取                   | B                         |
| `platform/chrome/gesture-permissions.ts / content-scripts.ts`                             | 权限常量和基础脚本注入，产品触发政策留模块                       | B，按复用需要提取         |
| `modules/tabs/service.ts / registry-store.ts`                                             | 从 ServiceFactory 接管标签服务与原持久化，原 key 不变            | B                         |
| `modules/settings/contracts.ts / service.ts`                                              | 普通配置 schema 与可信持久化服务分离                             | B                         |
| `modules/ranking/scheduler.ts / ranking-store.ts / feature-builder.ts`                    | 从现有 service／policy 拆调度、存储、特征                        | B，按实际变化需要拆分     |
| `modules/ranking/ordering.ts`                                                             | 若需要独立纯入口，容纳唯一最终排序政策；也可继续使用纯 policy.ts | B，不能新旧两套政策并存   |
| `ui/preview/preview.ts`                                                                   | 从 iframe 入口提取实际 DOM 渲染与交互                            | B                         |
| `ui/theme/apply-theme.ts`                                                                 | 多渲染根的统一应用与释放机制；保留现有主题传输方式               | B                         |
| `modules/activity/contracts.ts / identity.ts / runtime.ts / service.ts`                  | 记录契约、页面／实例身份与后台初始化                             | C1 已实现，见第 4.9 节    |
| `modules/activity/database.ts / repository.ts / retention.ts`                             | 学习数据库、schema／索引、关系、版本、清理与事务仓储             | C1 已实现，不另建空层次   |
| `modules/activity/collector.ts / decision-recorder.ts`                                    | 实际行为、冻结决策、渲染与结果采集                               | C2 已接入，见第 4.10 节     |
| `modules/activity/diagnostics/`                                                           | 纯契约、可信处理器与受控导出；查询仍归已有 repository             | C3 已接入，见第 4.11 节   |
| `platform/storage/`                                                                       | 仅提取无业务含义且实际复用的连接／事务基础工具                   | 按需，不强制包装所有 CRUD |
| `app/diagnostics/`、`ui/diagnostics/`、`ui/api/diagnostics.ts`                               | 独立诊断页生命周期、展示和类型化客户端，Advanced 增加入口        | C3 已接入，见第 4.11 节   |

后续实际文件命名可以在不改变职责的前提下微调，但需同步清单。文件很多不等于架构更好；不为凑目录拆出没有独立职责的小包装。

### 4.7 B1 已落地的契约与调用边界

| 位置                                                           | 已完成内容                                                              | 保留边界                                                             |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| modules/{switcher,tabs,ranking,previews,settings}/contracts.ts | 纯数据、27 种原 wire 消息工厂／映射及返回类型；仅类型依赖不引入后台实现 | 不增加 RPC 或修改字段；不在契约里读存储、调用 Chrome 或模型          |
| modules/settings/config.ts；modules/ranking/config.ts          | 前端可用的纯默认值、校验／尺寸函数与配置归一化                          | 普通设置的原私有归一化／迁移仍随存储函数保留到后续收敛               |
| ui/api/{switcher,tabs,ranking,previews,settings}.ts            | 业务调用、原回调或 Promise 传输方式、权限入口和可释放订阅               | 关闭／固定／选择仍立即本地反馈，不等待消息确认；没有新轮询或常驻连接 |
| platform/messaging/transport.ts、dispatcher.ts                 | 通用发送、期限、lastError、错误信封及异步响应；不依赖业务模块           | 应用提供已知消息与安静日志名单，凭据和截图请求不进入普通消息日志     |
| app/message-handlers.ts                                        | 聚合功能契约与原处理代码，通过显式 context 复用入口中的 map／函数       | 不复制快照状态，不改变监听顺序、sender／frame／document 校验或初始化 |
| platform/chrome/permissions.ts                                 | 同步调用 Chrome，并在原回调内消费 lastError 后交付结果                  | 不先 await 消息／存储；拒绝和失败仍由原 UI 路径处理                  |

原 `platform/messaging/messages-legacy.ts` 已在所有调用迁出后删除；`modules/tabs/grouping-contracts.ts` 已合并到 tabs/contracts。UI 自有的异步配置服务接口也归 settings/contracts；后台原同步取快照的 `ISettingsService` 暂留存储实现，不能把二者混成相同同步语义。

纯契约与纯配置可供 UI 直接导入，业务请求走 ui/api；UI 仍可为资源 URL、有效上下文判断和 iframe 呈现使用原有 Chrome 环境信息。快捷键引导偏好、排序设置变更监听等原有浏览器适配封装在 API 中，保留原键和清理，不新增数据库。

B1 当时保留的服务、排序和控制器／主题职责已在 B2 收敛，见下节。统一 ranking result 的新追踪字段、活动库／采集／日志仍留数据阶段。上表记录 B1 当时的接口落点；app/message-handlers 在 B2 进一步缩为路由装配。

### 4.8 B2 已落地的职责与兼容映射

| 文件／目录                                         | 已落地内容                                               | 兼容边界                                                  |
| -------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------- |
| `modules/settings/service.ts`                      | 原配置存储、归一化及 legacy 配置缓存／并发初始化         | 原键、默认值、重置范围与异步时序                          |
| `modules/tabs/service.ts / lifecycle.ts`           | 注册表、固定恢复、持久化；标签事件与操作                 | MRU、串行写入、激活竞态、关闭抑制                         |
| `modules/switcher/service.ts / handlers.ts`        | 呼出、快照、文档身份、一次补排及预览会话组合             | 原 sender／frame／document、超时和迟到检查                |
| `modules/switcher/popup-host.ts`                   | 共享初始化状态、探活、content.js 注入                    | 原 400ms resolver 期限与失败重试；tabs 不再注入           |
| `modules/{tabs,ranking,previews}/handlers.ts`      | 各自原消息处理与来源校验                                 | 不扩大 API 权限；设置跨功能变更留 app 装配                |
| `modules/ranking/ordering.ts`                      | 共用概率／MRU 排序与预测槽位填充；后台提升与本地分区适配 | 两种适配的输入范围不同，保留原行为，UI 没有另一份排序实现 |
| `modules/switcher/opening-policy.ts`               | 本地 generation、opening、请求队列与锁定／应用判断       | 取消先同步失效；不新增 RPC、时限或协议字段                |
| `ui/switcher/{popup.tsx,controller.ts,host.tsx}`   | 展示／本地交互／宿主分离                                 | Solid owner、事件顺序、现有动画和选中逻辑                 |
| `ui/switcher/{pinch.ts,pinch-bridge.ts}`           | 独立轻量事件接入、窗口桥接                               | 双 bundle 使用原桥接键；纯识别器未改                      |
| `platform/chrome/gesture-permissions.ts`           | 原 HTTP(S) 授权范围常量                                  | 原原生点击栈及权限范围                                    |
| `ui/theme/apply-theme.ts`                          | 共享明暗解析、class 映射和 DOM 应用                      | 原 class／CSS 值，多根分别应用与清理                      |
| `ui/settings/page-host.ts / ui/preview/preview.ts` | 设置尺寸观察与 iframe 渲染控制                           | 原高度规则、截图解码／失效、主题消息                      |

`app/services-legacy.ts` 已删除，`modules/settings/settings.ts` 已归 service。初始化测试归 switcher/popup-host-test，服务测试归 settings／tabs。生产模块不再反向导入 app／ui；platform 不再导入业务模块。

B2 源码／构建版本为 `20261022.1`，代码提交 `e72d5c0`。33 项有针对性的代码测试及类型／调试构建通过；样式、HTML、字体和图标逐字节不变。用户已反馈 B2 测试未发现问题；这不等于测量了性能或模型效果改善。

按实际需要才拆 scheduler、ranking-store、feature-builder、通用 storage／content-scripts，不新增无意义包装。B2 当时将追踪 revision 与结果元数据留待 C2 接入，保持原 wire，不添加占位字段；后续实际记录方式见第 4.10 节。

### 4.9 C1 数据底座的实现位置

| 文件 | 职责 | 当前接入边界 |
| --- | --- | --- |
| `modules/activity/contracts.ts` | 八类存储实体、token、版本、预算与诊断结果类型 | 纯契约；没有 UI 消息或新模型输入 |
| `modules/activity/database.ts` | idb 连接、schema／索引、受控存储错误 | 后台扩展来源；升级阻塞或失效时关闭写入，不重置旧数据 |
| `modules/activity/repository.ts` | 原子批次、幂等、水位、有限投影更新、epoch／密钥轮换与恢复查询 | 快照不可覆盖；事务完成后才确认；只访问新库 |
| `modules/activity/retention.ts` | 年龄／条数／逻辑字节清理、决策族与共享推理引用、容量统计 | 有限批次；无定时保活、无新增权限 |
| `modules/activity/identity.ts` | 复用公开网页过滤、保守 URL HMAC 身份与站点排除接口 | 完整 URL 仅临时参与签名；返回有界标题、域名和 pageKey |
| `modules/activity/runtime.ts` | 独立 session、worker 与标签实例映射 | 不订阅 Chrome 事件；由 C2 在观察前核对 live tabs |
| `modules/activity/service.ts` | 初始化合并、错误隔离和后台诊断状态 | 现有监听注册后异步启动，不阻塞浮窗 |

C1 交付时默认 `collectionEnabled=false`，未采集行为或决策。C2 当时随 Smart ranking 开关协调采集、所有者核对和待续接记录管理，诊断 UI／导出随后由 C3 接入；当前可独立授权本地采集及历史导入，见第 4.13、7.3 节。后台仓储 API 不通过任意读写消息暴露给网页。

本批不新增 `platform/storage`：当前只有一个业务库，没有复用需要。运行依赖锁定 `idb@8.0.4`，`fake-indexeddb@6.2.6` 只供本地代码检查，不进入扩展 bundle。事务完成和升级连接管理遵循 [idb 官方 API](https://github.com/jakearchibald/idb#api)。

### 4.10 C2 决策闭环的实际接入

| 文件 | 职责与边界 |
| --- | --- |
| `modules/activity/collection.ts` | 有界串行后台写队列；开关轮次即时失效、数据库 revision 屏障、恢复／中断装配；失败不阻塞原功能 |
| `modules/activity/collector.ts` | 独立订阅原始 Chrome 标签／窗口事件，合格页面身份与焦点区间估计，不借用可能跳过事件的 MRU 处理器 |
| `modules/activity/trace-contracts.ts`、`handlers.ts` | BeginDecision／RecordDecision／ProbeDecision 类型化边界；sender、顶层 frame、文档、producer、epoch／revision 与候选所有权校验 |
| `modules/activity/decision-recorder.ts` | 冻结候选／特征，实际展示和锁定，意图／激活事实，推理关联与 session journal 恢复；不执行或重放浏览器动作 |
| `modules/activity/inference-recorder.ts`、`versions.ts` | 实际模型请求记录，缓存复用 inferenceId，原始有效概率／最终概率和变换、受控错误与版本；Test 示例请求不采集 |
| `ui/api/activity.ts`、`ui/switcher/decision-trace.ts` | 本文档 producer、同 ID 有限补传、实际列表版本与低频计数；选择动作立即发送，遥测补传不会重放动作 |
| `app/background.ts`、功能 handlers | 保留现有初始化与浏览器动作，显式装配采集及恢复；GET_MODEL、SWITCH_TAB、补排只加可选元数据 |

实际传输保留原 GET_MODEL／补排形状，增加可选 `rankingTrace`；epoch／collectionRevision 通过独立 BeginDecision 握手返回，握手不阻塞 GET_MODEL。不可变 decisionId 对应初始上下文，inferenceId 对应一次真实模型请求，displayRevision 对应实际渲染；不额外填造第 3.4 节示意接口的 contextRevision／resultRevision。

请求开始即关联 decision 与 inference，因失败或两秒期限未交付的请求也能定位。`inferenceLinks.status` 增加 `requested`；交付、采用和未采用分别记录，实际已采用事实不被迟到重复回执降级。旧缓存缺 inferenceId 时保留原显示，并标记来源缺口。输入／输出记录不增加模型请求字段，也不改变排序、缓存期限或请求次数。

UI 仅在 DOM 行与本地列表一致时记录展示；初始选择完成后才发回执。固定／关闭行及成功补排递增 displayRevision，纯选中变化只记操作。footer 无高亮时 selectedTabKey 为 null。设置演示不采集；分组是非终结动作，不能关闭浮窗或覆盖随后选择。关闭后的选择收尾不重复生成取消；API resolve、真实 onActivated 与 already_current 分开。只收到意图不能让后来的 SWITCH_TAB 被错误去重，只有实际动作请求才建立激活关联。

后台事件只采集公开合格页面，跨无痕／排除页、停用和失焦打断观察链；不把未知 Chrome 切换猜成 popup_confirm。焦点时长是前一已知区间的估计：切换／导航／窗口焦点事件链接 previousTabKey／previousPageKey，关闭／失焦链接自身区间；不是阅读时长，时间异常保留 unknown。URL 变化本身不证明新文档，navigationKind 保持 unknown；文档校验使用 documentId，缺失时以 producer 身份降级，不依赖 SPA URL 相等。

C2 沿用旧域名统计和 session 关系作为当前模型特征，并冻结实际数值；未将旧统计伪造成新事件。`legacy_feature_lineage_unavailable` 明确这些特征还不能仅从新库 observationSeq 重建。候选上限 200、展示版本上限 128，快照受 128 KB 限制；截断、丢回执和缺预测来源都有缺失标记，不改变真实 UI 候选。

已有冻结特征与真实选择可以支持第一轮离线基线分析，不需要先重建全部历史事件。后续若新增历史特征或要求按时间重算，才建立版本化特征目录与 builder：逐项定义实体层级、公式、单位、可用时间／截止水位、衰减、缺失值、重置规则及 featureVersion。该能力尚未实现，不能把当前快照诊断描述成完整训练回放流水线。

`activityDecisionJournal` 只保存有界 owner／私有实例映射、轮次与选择状态，不含原始 URL／Key。worker 恢复时查询具体文档与 opening，确认仍打开才续接；无法确认或新 runtime 标 interrupted／unknown，未完成请求不重放。停用管理事务只收尾已接纳记录，仍拒绝新增浏览记录。producer 回执台账及 configRevision 保存在现有 meta 并计入预算，没有新 store 或权限；原始数据与 Key、截图的清理职责保持分离。

### 4.11 C3 诊断与导出的实际接入

| 位置 | 职责与边界 |
| --- | --- |
| `modules/activity/repository.ts`、`database.ts` | 分页摘要、按需详情、只读容量状态；数据库 v2 增加稳定排序与关联查询索引，原 v1 数据和密钥保留，recordVersion／control.schemaVersion 仍为 1 |
| `modules/activity/diagnostics/contracts.ts`、`handlers.ts` | Query／Detail／Status／ExportPage／Clear 纯协议；只接受独立诊断页的本扩展、精确 URL、顶层 frame sender，内容脚本／设置弹窗无该能力 |
| `modules/activity/diagnostics/export.ts` | 记录与嵌套模型输入的白名单投影，版本化 JSON／单记录 JSONL；分享版按本次 exportId 加盐 SHA-256 一致映射标题、域名、运行 ID、概率字典键及缺失标记中的 ID |
| `app/diagnostics-handlers.ts`、`activity/collection.ts`、`ranking/service.ts` | 应用层协调 epoch 与内存失效、持久 pending 标记、学习库及旧统计清理，完成后恢复用户原启用状态；失败不冒充成功，不触碰 Key／配置／请求预算 |
| `app/diagnostics/`、`ui/diagnostics/`、`ui/api/diagnostics.ts` | 独立标签页、明暗主题、摘要／详情、证据时间线、明确导出／取消与二次确认清空；不建立设置预览 port，不读写 IndexedDB，不轮询 |

查询每页最多返回 50 条、最多扫描 200 条决策；稳定游标使用 `[attemptedAt, decisionId]`。筛选未命中仍可返回下一游标，不能把空扫描页当成查询结束。按 decisionId、inferenceId、时间范围或错误 code 查询；关联推理从 decision 和真实 presentation 取得，过滤时只读展示关联索引键，不加载所有展示正文。

单次详情用同一只读事务，优先保留 decision／outcome；最多 128 个展示、200 条日志、累计不超过 2 MiB。缺预测、缺展示、缺终态、数据到期与响应截断均显式标记。目标是否属于模型选项依据实际冻结 criteria，缺记录时为 unknown；渲染回执始终只证明 rendered_list。

导出页每次最多 3 条决策，批量下载最多 5,000 条或 50 MB；单个调试包和每条 JSONL 均有版本、记录数、缺失／截断、身份映射和回放限制。分享版 criteria 文本替换为中性选项名，窗口数字 ID 移除；保留数值特征、概率、保护角色和版本。原始截图、headers、Key、identity 密钥和非白名单字段不导出。显式完整本地版保留允许的标题／域名／ID。整个导出固定起始时间上界，但每条决策分别读取，并非数据库级同一时刻快照；dataEpoch 改变时取消整份下载。

清空先使旧 producer／回执与请求失效，并在 local 写 `activityLearningClearPending=true`，再原子清学习库／轮换 epoch 与 HMAC，等待旧域名历史和 session 关系／预测缓存删除成功后移除标记。后台被终止时下次初始化续做；恢复失败保留凭据与启用配置，暂时停止采集／预测，显式重试成功后恢复。多存储不具备跨库事务，错误界面提示可能已部分清理，刷新状态后重试；不承诺失败回滚已删除数据。

### 4.12 E1 离线评估的实际边界

- 纯计算归 `modules/ranking/evaluation.ts` 与 `evaluation-contracts.ts`；显式文件入口归 `scripts/evaluate-ranking.ts`，使用说明见 [ranking-evaluation.md](ranking-evaluation.md)。没有接入扩展入口、业务存储或前端，没有增加运行依赖、权限、指标数据库或定时任务。
- 输入为一份 C3 JSON／JSONL 导出，分享版或明确选择的完整本地版均可。50 MB／5,000 行上限先于去重；文件路径明确传入，不扫描下载目录／Chrome／Key。不同分享导出使用不同 salt，混合 cohort 或混合模式拒绝；相同身份的相同记录去重，冲突记录不随便取最新或第一次。
- 排名指标仅用激活证据匹配明确选择的记录。`outcome.displayRevision` 必须匹配其实际 presentation 及 `displayedIndex`，不能使用最新 revision、baselineIndex 或任意已关联预测替代。保护角色使用确认时真实角色，可重叠计数；缺角色数据不默认普通标签。
- 实际普通候选与 MRU 配对时使用同一组保留行，分别报告 Top1／Top3／MRR 和样本量；不凭快照重造完整候选池或声称重放了所有提入逻辑。模型使用该确认展示的精确 inference，且成功完成时间须早于展示及选择；同池普通候选 MRU 对照以该次冻结 state 的 recentRank 计算。
- Recall@pool 用该精确 inference 的 criteria→tabKey，不使用 export manifest 的“任意关联预测曾包含目标”汇总。已知候选外目标计入模型端到端失败，但不进入条件模型名次；没有预测／缺记录／无效向量是 unknown。0 概率和 0 次操作有效，不替代为缺失；同分概率按冻结 MRU。
- 上述 Recall@pool 是确认展示实际采用预测的样本口径，不能代表所有呼出的候选政策召回。后续若分析无缓存、迟到或提前锁定的决策，应另加基于冻结候选成员关系的指标；先核对截断与 unknown，不改写现有指标分母，也不将该补充指标标为已实现。
- 预测可用率分别统计初次、确认前任意一次、确认时展示。缺失或截断展示不能证明“没有采用预测”；已证明采用仍有效。结果按 UTC 日期、版本与确认时引用的 provider 分组，输入 tokens／elapsedMs 按 inferenceId 去重并标出冲突，不能当作全日账单／真实 provider 延迟。
- 报告只包含汇总和明确分母／排除原因，不输出页面元数据或记录 ID。分位数采用 nearest-rank。现有展示影响用户选择，离线统计不是无偏偏好或因果收益；无真实数据时不声称模型已变准。

### 4.13 本地独立采集与浏览历史导入

| 位置 | 职责与边界 |
| --- | --- |
| `modules/activity/collection-policy.ts` | 合并 Smart ranking、本地采集／历史授权与清空恢复屏障；只控制证据采集，不启动模型请求 |
| `modules/activity/learning-service.ts`、`learning-contracts.ts`、`learning-handlers.ts` | 串行保存学习选项、读取状态、继续导入及清空协调；沿用 Diagnostics 顶层 sender 校验 |
| `modules/activity/history/importer.ts` | 可恢复、有界、带授权／代际校验的历史读取；同步访问删除事件；不制造标签激活或决策标签 |
| `modules/activity/history/contracts.ts`、`storage.ts` | 来源分离的访问记录、UTC 日桶摘要、导入 checkpoint、幂等替换及删除；共用学习库预算 |
| `platform/chrome/history.ts` | Chrome history API 的薄适配；不自行申请权限、不改写浏览器历史 |
| `ui/diagnostics/learning-controls.tsx`、`ui/api/learning.ts` | Local learning 选项、首次 history 权限申请、导入进度／摘要／手动继续；不读写数据库、不自动轮询 |

两个本地学习选项默认关闭：`Collect locally without Smart ranking` 允许在远程排序关闭时保留新的本地证据；`Use browsing history` 在用户点击开启时申请可选 `history` 权限，并同时启用本地采集。已有 Smart ranking 的请求与展示政策保持，开启本地选项本身不发模型请求。关闭远程排序时，决策中没有实际模型计划或预测的字段继续为缺失，不能补造完整模型输入。

初次导入固定起点为当前 UTC 日零点往前 29 天，终点为任务开始时刻，覆盖含当天的最近 30 个 UTC 日历日。一次任务最多处理 500 个历史页面，每页最多接受 2,000 条窗口内、`isLocal=true` 的有效唯一访问；每次 resume 最多处理 20 页，checkpoint 随页提交，之后的唤醒或 `Continue history import` 继续。超过上限、无本地来源标记、数据无效或跳过页面会留下覆盖缺口，不能宣传完整导入。历史 API 的 URL 仅在后台临时做资格／身份核对，不作为新学习记录字段保存。

浏览历史仅表示导航访问，不证明哪个窗口／标签激活、用户停留多久或浮窗选了谁。新证据与 `events / decisions` 分开保存，当前仅供本地状态检查与未来基线；没有加入候选特征、模型请求、现行排序或训练权重，也未改变 E1 的输入／指标口径。

## 5. 数据模型的基础约定

### 5.1 身份、版本与时间

| 字段                 | 类型／来源                             | 规则                                                                                               |
| -------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `recordVersion`      | 正整数                                 | 每种记录自身的 schema 版本；不同于 IndexedDB 的 database version                                   |
| `dataEpoch`          | 后台生成 UUID                          | 清学习数据时轮换，防止旧请求／旧 UI 回执重新写入已清理的数据                                       |
| `runtimeSessionId`   | `storage.session` 保存 UUID            | worker 休眠恢复不变；扩展重载或浏览器重启后更新，不冒充跨重载的浏览器会话 ID                       |
| `workerRunId`        | worker 每次启动新 UUID                 | 定位同一 session 内的恢复和中断                                                                    |
| `decisionId`         | 网页生成 UUID，后台校验                | 可沿用一次打开的 `rankingOpening.id`；尝试打开就有 ID，但没有展示回执不计曝光                      |
| `inferenceId`        | 后台在一次推理启动时生成 UUID          | 缓存保留原 inferenceId；一次推理可被多个 decision 复用                                             |
| `providerRequestId`  | 服务商返回，可空                       | 仅作外部排障关联，不替代本地 inferenceId                                                           |
| `displayRevision`    | 同一 decision 内递增整数，从 0 起      | 初次展示与后续实际内容版本，不等于后台候选集合变化                                                 |
| `tabKey`             | 后台维护的运行期实例 UUID              | 绑定 runtimeSessionId 内的 Chrome tab ID；页面导航不换 tabKey，实例替换按明确事件衔接              |
| `pageKey`            | 本地 HMAC，含 identityVersion          | 稳定页面身份，不使用 Chrome tab ID；同 URL 多实例共享 pageKey，tabKey 仍不同                       |
| `ownerDocumentId`    | 可信 `sender.documentId`，有支持时使用 | 浮窗消息所有者；SPA 地址变化不代表文档替换。不可用时使用已有文档 revision 保护并标记降级           |
| `occurredAt`         | epoch 毫秒；来源端记录                 | 动作发生／被观察的时间；API 不提供原始时间时标记为估计值                                           |
| `receivedAt`         | 后台 epoch 毫秒                        | 消息抵达时间，不冒充动作时间                                                                       |
| `producerSeq`        | 每个 producer 单调递增整数             | producerId 在每个 UI 文档实例／worker run 唯一，同一 ID 下序号不重置；不同 producer 间不能直接比较 |
| `elapsedMs`          | 同一 UI 文档的单调时钟差               | 打开到确认等耗时；不能把不同文档的 performance.now 直接相减                                        |
| `asOfObservationSeq` | 后台已接纳观察的水位                   | 说明特征当时使用了哪些已知事实；迟到事件不回改已冻结的输入                                         |

运行 API 的 `openingId` 与同次记录的 `decisionId` 对应同一逻辑标识，兼容期可沿用原 `popupId`／`rankingOpening.id`，不能为每次重复快捷键另建一个决策。`contextRevision` 是本次请求上下文的版本，`resultRevision` 是同一上下文中返回结果的版本；两者都不同于前端真正采用后的 `displayRevision`，也不替代 `dataEpoch` 或所有者文档身份。后端收到锁定通知的时刻不替代前端立即锁定的时刻。

所有记录携带 `recordVersion`、`dataEpoch`、`createdAt`；新采集／展示消息另带 `collectionRevision`，需要因果排序的记录另带 producer 身份、序号和双时间。可选值统一用 `null` 表示未知；数值 0 表示观测到 0，缺失概率不能补成 0。

另外保存 `extensionVersion`、`featureVersion`、`policyVersion`、`questionVersion`、`identityVersion`，与记录产生时的版本绑定。当前候选范围政策为 `probability-mru-v2`：在 20 个上限之前排除整个固定区，只有普通候选进入 `criteria`／`state.candidates`；当前页和近期访问仍可作为上下文。该政策版本同时参与缓存签名，旧预测失效；历史记录不重写。当前 `jev-latest` 是别名；返回了实际模型名才保存 `resolvedModel`，拿不到就为 null，不能保证之后仍能请求同一权重。

### 5.2 页面身份与数据范围

当前复用公开网页 eligibility：排除无痕、本地／浏览器页面、IP 和已识别内部域名；遇到排除页面中断行为链，不能把两端拼成直接转移。公开 DNS 不能证明内容公开。代码保留站点排除策略接口，但尚无用户可配置的站点排除产品功能；扩展采集或模型输入前，需另行明确排除对采集、外发、旧记录与派生记忆的作用范围。

默认保留合格页面最长 180 字符标题和 hostname 供本地分析；不新增正文、截图、输入、精细点击、完整 URL 或鼠标轨迹记录。完整 URL 只在后台临时参与身份计算。新学习数据的边界不要求重写现有固定恢复／截图的内部 URL 存储。

页面身份 v1 采用保守 URL 规范化：协议／host 按 URL 标准规范化，保留路径、query、hash 的区分信息；不自动去全部参数、hash、尾斜杠或合并 www。只有明确站点规则才移除已确认的跟踪噪声，变更需升级 identityVersion。HMAC 密钥留在可信本地存储，不导出；标识仍可链接行为，不能称为匿名数据。

关闭标签清运行期实例及截图，不立即删除该页面的长期学习历史。标签重开后以新 tabKey 关联同 pageKey；历史身份无法确定时保留未知，不猜测同 URL 的多个实例谁对应谁。

### 5.3 已确认的数据分层与采集口径

| 层次         | 内容                                                     | 首版用途                                                 |
| ------------ | -------------------------------------------------------- | -------------------------------------------------------- |
| 普通浏览行为 | 合格页面的激活、导航、创建、关闭、窗口焦点和聚焦区间估计 | 构造序列、转移、时间习惯；不自动假设每次激活都是主动选择 |
| 浮窗决策     | 冻结上下文与候选、推理、真实渲染、锁定、明确确认或取消   | 首阶段最可靠的监督样本与排障依据                         |
| 浏览历史先验 | 独立来源的本地导航访问、UTC 日桶与有界衰减摘要           | 补充页面访问证据；不替代标签切换、停留或明确选择标签     |
| 长期派生记忆 | 未来转移聚合、模型参数、归一化与校准状态                 | 后续实验；目前没有训练个人权重                         |

普通激活事件通常不能完整还原当时的候选组，不能直接伪装成一份完整的浮窗训练样本。字段未知用 null、来源不确定标 unknown；模型输出不能当作用户标签。

候选与输入特征在决策时冻结，结果发生后才更新学习状态。页面字典只是最近元数据，不能用其后来标题、后来访问次数替换历史快照。取消、自动激活、开关停用、窗口中断分别标记，不记成明确负例。

## 6. 结构化记录字段

以下为逻辑实体，不要求每种类型单独一个文件。C1 初版为八个 object store；当前在同一个 IndexedDB 数据库中使用 **10 个 object store（可近似理解为表）**：`events`、`pages`、`decisions`、`predictions`、`presentations`、`outcomes`、`logs`、`historyVisits`、`historySummaries`、`meta`。浏览历史两表由 database version 3 新增，原有记录与密钥保留。未来转移聚合与模型表随相应阶段新增，不创建空模型框架。decisions 与 outcomes 直接通过 decisionId 关联，不另设 finalOutcomeId。

### 6.1 行为事件 `IBehaviorEvent` → `events`

| 字段                                                     | 类型             | 含义                                                                                                    |
| -------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------- |
| `eventId`                                                | UUID，主键       | 重发保持不变，成功事务内去重                                                                            |
| `kind`                                                   | enum             | `tab_created / activated / navigated / closed / replaced / window_focus / window_blur`                  |
| `runtimeSessionId, workerRunId, producerId, producerSeq` | string / integer | 来源与顺序                                                                                              |
| `occurredAt, receivedAt, timeQuality`                    | ms / ms / enum   | timeQuality 为 `source / estimated`                                                                     |
| `tabKey, pageKey, windowId`                              | nullable         | 受过滤后的关联；不采集排除页面元数据                                                                    |
| `previousTabKey, previousPageKey`                        | nullable         | 已知且连续合格观察链的来源                                                                              |
| `activationCause`                                        | enum             | `popup_confirm / extension_action / browser_unknown / close_followup / restore / unknown`，有证据才细分 |
| `relatedDecisionId, actionId`                            | nullable         | 与明确动作关联，不仅凭很接近的时间猜测                                                                  |
| `focusedDurationMs, durationQuality`                     | nullable / enum  | 前台聚焦区间估计；不是用户实际阅读时长，未结束区间不填完整时长                                          |
| `navigationKind`                                         | nullable enum    | `document / same_document / unknown`；与页面身份变化分开                                                |
| `eligibilityVersion`                                     | string           | 使用的过滤策略版本                                                                                      |

首版不新增 idle 权限。失焦会截断聚焦区间；休眠／时钟异常导致不可信时长标记 unknown。后续接 idle 后另加版本和状态，不能悄悄改变旧字段含义。

`pages` 存 `pageKey, identityVersion, title, domain, firstSeenAt, lastSeenAt` 等有界字典；决策中保留当时标题快照，不能用字典里之后更新的标题替代历史输入。

### 6.2 决策头与上下文 `IDecisionRecord` → `decisions`

| 字段                                             | 类型                     | 含义                                                                                                  |
| ------------------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `decisionId`                                     | UUID，主键               | 一次尝试打开到结束；连续快捷键在同次打开中复用                                                        |
| `runtimeSessionId, ownerTabKey, ownerDocumentId` | string / nullable        | 所有者；缺少可靠文档身份需记录降级                                                                    |
| `trigger`                                        | enum                     | `shortcut / pinch`；设置演示不进入真实决策数据                                                        |
| `attemptedAt, firstRenderedAt, endedAt`          | ms / nullable / nullable | 尝试、实际首次渲染、结束三者分开                                                                      |
| `state`                                          | enum                     | `attempted / open / finishing / ended / interrupted`，仅为查询投影                                    |
| `scope`                                          | object                   | `allWindows:boolean`、`windowId`（number 或 null）；不外发到模型，除非未来明确改变输入                |
| `currentTabKey, previousTabKey, pinnedTabKeys`   | key / nullable / array   | 当时位置保护的依据                                                                                    |
| `contextSnapshot`                                | object                   | 当时当前页、近期合格序列、时间桶、原始 MRU 次序与候选特征                                             |
| `candidates`                                     | `ICandidateSnapshot[]`   | 有界候选快照，定义见下表                                                                              |
| `candidateCount, snapshotTruncated`              | integer / boolean        | 实际数量与截断标志；不能默默宣称记录了全部标签                                                        |
| `asOfObservationSeq, versions`                   | integer / object         | 预测输入水位及版本                                                                                    |
| `inferenceLinks`                                 | bounded array            | 每个 inferenceId 的交付／采用状态、缓存年龄、应用 revision 或拒绝原因；最多 8 项，溢出标记 incomplete |
| `inferenceIds`                                   | string[]                 | 从 inferenceLinks 派生的唯一 ID 数组，供 multiEntry 索引查询；同事务更新                              |
| `finalDisplayRevision`                           | nullable                 | 查询投影，原始展示／结果记录为依据                                                                    |
| `completeness, missingReasons`                   | enum / string[]          | `complete / partial / interrupted`，明确缺了展示、确认或激活回执等                                    |

`ICandidateSnapshot` 字段：

| 字段                                       | 类型               | 含义                                                                  |
| ------------------------------------------ | ------------------ | --------------------------------------------------------------------- |
| `tabKey, pageKey`                          | key / nullable     | 实例与页面身份                                                        |
| `title, domain`                            | string / nullable  | 当时允许保留的有界元数据；受排除策略过滤                              |
| `mruRank`                                  | 非负整数           | 0 起始，越小越新；所有位置字段统一 0 起始                             |
| `protectedReasons`                         | enum[]             | 可同时含 `pinned / current / previous`，不能强行单选一种角色          |
| `eligibleForPrediction, eligibilityReason` | boolean / enum     | 是否参与闭集预测；private 信息不在 reason 内泄漏                      |
| `includedInModel, criterionId`             | boolean / nullable | 是否进入这次实际模型候选及对应 choice key                             |
| `features`                                 | versioned object   | 当前各项访问、转移、关系特征，保留数值及 null；与 featureVersion 绑定 |

当前 `features` 是实际输入的冻结数值，不代表所有字段已有独立、可重算的历史来源契约。新增字段需先说明要检验的假设、时间边界、缺失值和保留／外发范围；候选特征的计算与未来学习归 ranking，原始事实及生命周期继续归 activity，不另建 ranking 专属事件库。

候选、模型输入、渲染列表不是同一集合。决策快照初始建议最多 200 个实例；超过时保存计数与截断标记。当前送模型最多 20 个不变。目标位于模型候选外时仍能通过最终结果计算召回失败；完整展示／全池分析缺数据时应标记不可计算，而不是补造列表。

### 6.3 推理记录 `IInferenceRecord` → `predictions`

| 字段                                      | 类型                       | 含义                                                                    |
| ----------------------------------------- | -------------------------- | ----------------------------------------------------------------------- |
| `inferenceId`                             | UUID，主键                 | 一次实际推理，不因缓存被读取而再造一条                                  |
| `source, trigger`                         | enum / enum                | `remote / local / heuristic`；`prefetch / popup_miss / shadow`          |
| `provider, requestedModel, resolvedModel` | nullable string            | 服务商、调用别名及可获得的具体返回名                                    |
| `providerRequestId, configRevision`       | nullable / integer         | 外部排障与配置版本，不保存 Key                                          |
| `contextKey, signature, versions`         | string / string / object   | 使用当前缓存策略的可解释指纹；字符串中不得新增完整 URL                  |
| `startedAt, finishedAt, elapsedMs`        | ms / nullable / nullable   | 后台同一时钟内的请求耗时                                                |
| `stateSnapshot, criteriaSnapshot`         | bounded JSON               | 实际传入 state 和 criteria，含 criterionId→tabKey 映射；构造时已过滤    |
| `status, errorCode, httpStatus`           | enum / nullable / nullable | `pending / succeeded / failed / aborted / interrupted`；受控错误信息    |
| `rawProbabilities, acceptedProbabilities` | map / nullable             | 原始合格数值分布与当前验证／舍入归一化后的分布；失败时为 null           |
| `probabilityTransform, confidence`        | enum / nullable number     | `none / rounding_normalized / invalid` 等；不把 confidence 当真实命中率 |
| `inputTokens, providerLatencyMs`          | nullable number            | 服务商提供才记录，未提供不是 0                                          |

不保存 Authorization、Key、请求 headers、完整 endpoint、原始错误响应或页面正文。需要网络排障时只保留允许的 hostname、HTTP 状态、服务商 request ID 与错误类别。原始分布是数字映射，不等于存整个服务商响应体。

C1 将 `stateSnapshot` 类型对齐当前 `createRankingPlan()` 的实际 state 形状；`criteriaSnapshot` 包含 `choices`（原始 criterion 文本）与 `tabKeys`（criterionId → tabKey）。不会拿标准化候选快照冒充真实请求，也不改变当前发送内容；这些记录在 C2 才开始写入。

预测缓存只引用成功 inferenceId；若该记录已过期清理，缓存命中可以继续提供当前结果，但诊断必须标记引用缺失并保存最小结果快照，不能凭空还原原请求。

### 6.4 实际展示 `IPresentationRecord` → `presentations`

| 字段                                            | 类型                        | 含义                                                                            |
| ----------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| `[decisionId, displayRevision]`                 | 联合主键                    | 同一展示内容版本只落一条，重发幂等                                              |
| `reason`                                        | enum                        | `initial / ranking_applied / tab_removed / pin_changed`，区分补排和其他列表变化 |
| `renderedAt, receivedAt, elapsedMs`             | ms / ms / number            | 前端完成该版本 DOM／状态提交后的回执；不等于用户眼睛看过                        |
| `orderedTabKeys, selectedTabKey, selectedIndex` | array / nullable / nullable | 前端最终顺序及当时选中，不能用后台返回列表代替                                  |
| `protectedReasonsByTab`                         | map                         | 该版本的位置保护分区                                                            |
| `inferenceId, rankingSource, cacheAgeMs`        | nullable / enum / nullable  | 真正采用的预测来源，不是最近一次请求来源                                        |
| `displayProbabilities`                          | map                         | 实际展示使用的数值，不从格式化的百分比字符串反推                                |
| `lockedAt, lockReason`                          | nullable / nullable enum    | 第一次锁定及原因：`keyboard / pointer / scroll`                                 |
| `renderedCount, listTruncated, visibilityScope` | integer / boolean / enum    | 首版仅承诺 `rendered_list`，不宣称每行被看见；截断明确标记                      |

选中移动不必每一步保存完整展示快照；用有界交互计数与最终结果保留必要信息。顺序／概率／保护角色改变才新增 revision。后续 DOM 变化 revision 不受“一次智能补排”上限限制，智能补排本身仍最多一次。

推理结果未应用时写结构化事件 `ranking_not_applied`，关联 decisionId、inferenceId、displayRevision 与原因 `locked / closed / superseded / context_changed / deadline`，并同步 decision.inferenceLinks。这样短期日志到期后仍能查询未采用的预测。收到消息与应用消息不是同一事实。展示记录的顺序／概率快照冻结，锁定字段是从首次锁定事件更新的查询投影，不倒改原来的渲染时间或列表。

### 6.5 意图、终态与激活 `IDecisionOutcome` → `outcomes`

| 字段                                             | 类型                       | 含义                                                                                                                                |
| ------------------------------------------------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `decisionId`                                     | 主键，每次最多一条终态投影 | 不因随后 close 通知把明确选择覆盖为取消                                                                                             |
| `actionId`                                       | UUID，可空                 | 用于记录幂等和正常重发抑制；跨崩溃的外部激活不承诺 exactly-once                                                                     |
| `kind`                                           | enum                       | `selection / cancelled / interrupted / action / open_failed`                                                                        |
| `reason`                                         | enum                       | `confirm / escape / outside / pointer_leave / timeout / blur / hidden / pagehide / outward_pinch / create_tab / grouping / unknown` |
| `requestedTabKey, requestedPageKey`              | nullable                   | 明确意图目标；不因后台最终激活别的标签而改写                                                                                        |
| `confirmationMethod`                             | nullable enum              | `enter / space / click / modifier_release`，沿用实际已有方式                                                                        |
| `displayRevision, displayedIndex, baselineIndex` | nullable                   | 确认时真正使用的列表及位置                                                                                                          |
| `requestedAt, elapsedMs`                         | nullable / nullable        | UI 确认发生时点与同文档耗时                                                                                                         |
| `activationStatus`                               | enum                       | `not_applicable / pending / observed / already_current / failed / unknown`                                                          |
| `activatedTabKey, activatedAt, failureCode`      | nullable                   | 观察到的实际目标与结果；Chrome API resolve 不单独证明页面已被用户看见                                                               |
| `keyboardSteps, pointerSelections, scrollEvents` | integer                    | 低频操作计数，不保存鼠标坐标轨迹                                                                                                    |
| `trainingEligibility, exclusionReasons`          | enum / array               | `eligible / excluded / pending`，取消、未知及自动激活不当明确负例                                                                   |

意图在关闭 UI 前上报；后台不让持久化阻塞切换。日志时间线保留 `selection_requested / activation_api_succeeded / activation_observed / activation_failed`，终态投影允许 `pending → observed/failed/unknown` 单调补全，但不得把原始意图改成另一选择。超时没有可靠观察时只能为 unknown。IndexedDB 事务不能与 chrome.tabs.update 构成原子操作：正常重复动作由 actionId 抑制，崩溃后若不确定是否执行，只核对实际激活，不盲目重放切换；遥测补传与动作重试分开。

### 6.6 诊断日志与派生状态

`IDiagnosticLog` 字段：`logId, level, component, event, occurredAt, receivedAt, runtimeSessionId, workerRunId, decisionId|null, inferenceId|null, displayRevision|null, actionId|null, code, safeDetails`。

`safeDetails` 是每个 event 的字段白名单，例如 HTTP 状态、缓存年龄、候选数、失配分类、耗时；禁止直接放 Error 对象、Chrome Tab 对象、任意消息 payload、输入 state、Key 或 headers。状态与顺序从结构化实体查询，日志只解释转折及失败。

后续 `IAggregateRecord` 保存 `aggregateKey, kind, featureVersion, identityVersion, evidenceCount, value, decayedAt, lastObservedAt, updatedAt, sourceWatermark`；`IModelState` 保存 `modelId, algorithmVersion, featureVersion, trainedThrough, trainedSamples, weights, normalization, calibration, updatedAt`。模型输入列顺序与版本绑定，不兼容就重建；首版不训练，也不从概率伪造标签。

### 6.7 浏览历史证据与页面摘要

| 实体／字段 | 已实现含义与边界 |
| --- | --- |
| `IHistoryVisit` → `historyVisits` | `visitKey=chrome_history:<sourceVisitId>` 幂等主键；保存 `pageKey, visitTime, availableAt, transition, isLocal=true` 及 epoch／采集轮次；`source=chrome_history`，不保存完整 URL |
| `IHistoryPageSummary` → `historySummaries` | 按 pageKey 保存有界标题／域名、identityVersion、`history-prior-v1`、UTC 日桶、coverageFrom／coverageTo、availableAt／updatedAt；重读完整窗口时替换该窗口日桶，避免累计重复导入 |
| `IHistoryImportState` → `meta.historyImport` | 固定导入窗口、已处理页面 ID、游标、处理／跳过／访问计数、partial／error 与受控错误码；不将游标当作全库扫描证明 |
| `IHistorySummary` 查询投影 | 在给定 asOf 计算 visits7d／visits30d、14 天半衰期 decayedVisits 和 lastVisitTime；Diagnostics 最多展示 20 个最近更新摘要 |

visits7d 为 asOf 所在 UTC 日及前 6 日，visits30d 为当天及前 29 日，均非滚动 168／720 小时。衰减以 UTC 日桶年龄按 `count × 0.5^(日龄/14)` 累加；它是访问强度，不是选择概率。摘要最多保留 180 个 UTC 日历日的桶，仍受条数、闲置时间和共享预算约束。

`visitTime` 是浏览器报告的导航发生时间，`availableAt` 是扩展得到该批证据的时间。摘要仅在 availableAt 不晚于 asOf 时可用；后补的历史不能倒灌到更早的预测特征。coverage 只说明本次接受的窗口，不能证明窗口外没有访问，也不能把缺失的历史解释为零偏好。导入来源、时间语义和版本必须在未来特征使用时保留。

当前摘要查询是在现存日桶上的有界投影，并非不可变的历史快照。后续重读或淘汰可能改变可查询内容；将它接入模型时，需要把当时使用的特征及水位冻结到决策记录中，不能依靠稍后查询重建旧输入。

Smart ranking 的 enabled 仍保存在既有 smartRankingConfig 中，不迁移 key。开关使用独立 SetSmartRankingEnabled，只更新即时启用状态，不改写 smartRankingProviders；SetSmartRankingConfig／Save 只提交 API 字段，并保留执行时的 enabled。两类写入串行处理；显式 Reset 仍能恢复默认关闭及空凭据。配置页本地 API 草稿不随开关提交或被开关响应覆盖。

## 7. 当前存储与建议生命周期

### 7.1 现行存储与生命周期

| 介质与 key                                               | 当前用途与生命周期                                     | 保持的边界                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| local：`settings`                                        | 主题、交互、截图／手势等设置，跨重载和重启             | 保持 key、值与默认值                                                                  |
| local：`tabs / pinnedTabIds / pinRecovery`               | MRU 与固定恢复信息                                     | 保持，不能与学习清理混在一起                                                          |
| session：`tabRegistrySessionId / tabRegistryInitialized` | 注册表运行期识别与旧版兼容                             | 保持，不复用作学习数据库 epoch                                                        |
| local：`smartRankingConfig / smartRankingProviders`      | 当前开关、服务商及各自凭据                             | 保持；学习导出与删除均不触碰 Key                                                      |
| local：`smartRankingHistory`                             | 最多 100 域名、14 天半衰期；停用排序保留               | C2 已实施停用保留；明确清学习数据时删除，不伪造旧统计对应的原始事件 |
| local：`smartRankingDailyUsage`                          | 当日本地日期与请求计数                                 | 保持，关闭排序不清零，避免绕过预算                                                    |
| session：`smartRankingCache`                             | 最多 8 份、10 分钟预测                                 | 保持；新记录补 inferenceId，不延长预测有效期                                          |
| session：`smartRankingTabRelations`                      | 最多 500 节点／1,000 边，跨 worker 休眠                | 保持；重载／重启按 session 语义清空                                                   |
| session：`smartRankingRequestControl`                    | 鉴权暂停、退避截止时间、递增等待与上次请求时间；跨 worker 恢复 | 与服务商／接口／凭据摘要核对；保存配置时重置，清学习数据时保留，不复制明文 Key |
| local：`tabPreviewCache / tabPreviewUsage`               | 截图跨扩展更新／重载；浏览器启动、关闭标签或功能时清理 | 保持；最多 30 张、10,000,000 字节，并受当前约 9,000,000 字节 local 总预算保护         |
| session：`tabPreviewSessions`                            | iframe 访问授权，30 分钟期限且验证所有者文档           | 保持；不是学习追踪 ID                                                                 |
| session：`websiteGroupingUndo:<windowId>`                | 当前窗口撤销 journal                                   | 保持，不纳入学习清理                                                                  |
| session：`pinchGestureInitialized`                       | 注入版本与重试标签集合                                 | 保持                                                                                  |
| local：`activityLearningClearPending`                   | 显式学习清空的跨存储恢复标记                           | 不含页面／凭据；删除全部成功后移除，后台初始化续做未完成删除                            |
| local：`activityLearningOptions`                        | `localCollection / historyImport` 两项明确选择，默认均关闭 | 不与服务商 Key／普通设置合并；清学习数据时关闭 historyImport，防止自动重新导入 |
| session：`activityRuntime / activityDecisionJournal`     | 运行期身份映射、决策所有者与恢复 journal               | 有界保留并核对轮次、文档和 live tabs；无法核实时中断，不重放动作 |

`storage.session` 是内存会话存储：worker 休眠恢复保留，扩展重载／禁用／更新及浏览器重启会清空；`storage.local` 跨这些操作保留，卸载时删除。截图通过自己的 `onStartup` 逻辑清 local，不能将这套清理复制到长期学习数据。[Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage)

### 7.2 新学习数据：已确认生命周期

| 数据                               | worker 恢复                     | 扩展重载／更新、浏览器重启 | 关闭标签         | 全部采集来源均停用                      | 明确清学习数据           |
| ---------------------------------- | ------------------------------- | -------------------------- | ---------------- | -------------------------------------- | ------------------------ |
| 已提交事件、决策、预测、展示、结果 | 保留                            | 保留                       | 历史保留到期     | 保留，停止新增采集与预测               | 清除，轮换 dataEpoch     |
| pending 决策／推理                 | 核对所有者后续接或中断          | 标记 interrupted           | 对相关决策标中断 | 中止，并将已接纳的未完成记录收尾为中断 | 清除，拒绝旧回执         |
| page 字典、聚合与未来模型权重      | 保留                            | 按版本迁移后保留           | 不立即清长期学习 | 保留                                   | 清除                     |
| tabKey／document 运行期映射        | 按 session 恢复并核对 live tabs | 重建                       | 删除实例映射     | 丢弃观察链，恢复时从新边界开始         | 清除                     |
| 关联学习诊断                       | 保留                            | 保留                       | 保留到期         | 既有记录保留到期，不新增浏览行为记录   | 清除                     |
| HMAC identity 密钥                 | 保留                            | 保留                       | 保留             | 保留，重启学习能关联原页面             | 轮换；不影响模型 API Key |
| 浏览历史访问／摘要                 | 按 checkpoint 有界恢复          | 保留并核对授权／轮次       | 按保留政策保留   | 关闭历史选项时清复制数据               | 清除并关闭历史导入       |

### 7.3 停用、恢复、清空三种操作

本地采集与远程预测分开管理。当前采集政策为：先完成排序配置初始化，且不在清空／恢复失败屏障内，然后才按 `Smart ranking || localCollection || historyImport` 启用采集。本地选项默认关闭；没有额外授权时，关闭 Smart ranking 仍停止新增采集。以下语义不再是待执行的目录迁移任务：

- **停用远程排序**：停止模型请求，取消未完成推理并清理临时预测／关系；保留长期历史及 identity 密钥。本地采集或历史选项已明确开启时，继续相应本地记录，不代表继续远程请求。
- **停用全部采集**：Smart ranking、本地采集、历史导入均关闭后，停止新行为采集；仅允许将已接纳的未完成记录收尾为 interrupted，不把停用当成全部候选的负例。关闭历史导入会清除两张历史表及 checkpoint，不删除其他已观察记录。
- **恢复**：重新核对当前标签和权限，从新的观察边界开始；不把停用期间两端页面拼成一次转移，也不补造停用期间的活动。复用仍有效的长期记忆。
- **清除学习数据**：独立明确操作，清原始数据、关联日志、历史访问／摘要和旧身份关联，轮换 dataEpoch／HMAC 密钥。先暂停导入并持久化 `historyImport=false`，避免重启或清空完成后自动灌回已删除证据；原 localCollection 选择保留，恢复后按其与 Smart ranking 的组合决定采集。Key、普通配置、MRU、固定标签、截图和请求预算均不受影响。

`dataEpoch` 仅在明确清空／不兼容重建时轮换。新增 `collectionRevision`（持久化在 meta）在停用／恢复时递增，记录消息同时携带 epoch 与 collectionRevision；旧采集轮次回执不能在停用或恢复后混入新轮次。管理收尾由后台明确执行，不接纳旧端继续追加浏览数据。普通数据清理和旧 local 统计的协调需要记录进度，不能复用会重置凭据的 resetSmartRanking。

撤销 history 权限立即失效旧读取并清除扩展复制的历史访问／摘要／checkpoint，关闭历史选项；独立 localCollection 选择不随之关闭。Chrome 的历史删除事件按受影响页面移除复制数据；全部历史删除或无法安全对应时清除整份复制历史。扩展不改写 Chrome 原始历史。关闭历史选项不等于自动撤销 Chrome 中已授予的权限。

本批已提供独立本地采集，尚未提供影子模型或可切换的展示实验政策。未来若比较 MRU／本地模型／云端影子预测，仍需明确预测执行、实际展示与实验版本；启用历史或本地采集本身不等于同意云端发送历史。

### 7.4 存储介质与实现选择

| 介质                   | 已确认职责                                     | 首版处理                                                         |
| ---------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| chrome.storage.local   | 配置、Key、MRU、固定恢复和现有截图             | 保留原位置与 key；目录迁移不变更这些数据                         |
| chrome.storage.session | 临时预测、文档／实例映射、访问授权等运行期状态 | 保持各模块生命周期；不存长期学习历史                             |
| IndexedDB              | 新行为、决策、预测、展示、结果和诊断记录       | 后台统一写入，模块内按主键／索引读取，不向 UI 暴露任意数据库读写 |

学习库名称为 `popup-tab-switcher-activity`；C1 从 database version 1 开始，C3 升至 version 2 增加诊断索引，本地历史批升至 version 3 增加来源分离的两张历史表。recordVersion／control.schemaVersion 仍为 1，升级保留原记录与密钥。以 `idb` 的 Promise 封装使用 IndexedDB，依赖保持锁定；不引入云同步、ORM 或通用训练平台。不同于 storage.local 的配额，20 MB 是学习库自身的初始逻辑预算，不是 Chrome 对 IndexedDB 的固定上限。

C1 的 HMAC 密钥保存为新库私有 `meta` 中的不可导出 `CryptoKey`；通过结构化克隆保留，原始密钥字节不暴露给查询／导出。清空在同一事务中删除新库记录并写入新 epoch 与新密钥，避免跨存储介质半完成。它与服务商 API Key 无关。`activityRuntime` 是新增的独立 session key；epoch／采集轮次变化立即使旧 token 失效，映射在下一次运行期操作时清空重建。单个运行期最多保存 2,000 个标签实例，达到上限返回缺失而不偷偷替换活跃实例。

`modules/activity` 定义业务 schema、仓储、引用清理和保留政策；`platform/storage` 仅在确有复用时提取连接／事务工具。前端网页脚本的 IndexedDB 属于宿主网页来源，因此不得在那里创建学习库。设置页通过受控 activity API 查询，现有截图 iframe 不承担数据库写入。

原始数据不自动上传；新增记录也不会自动加入现有模型请求。只有后续单独实施的记忆／特征优化才改变模型输入。

## 8. 容量、索引、事务与清理

### 8.1 已确认的初始预算与校准要求

| 内容                             | 建议上限                                   | 清理规则                                                                                              |
| -------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 行为事件                         | 30 天或 50,000 条                          | 先到先清，按时间顺序分批                                                                              |
| 决策族：头／展示／结果及关联快照 | 30 天或 5,000 次                           | 以 decision 为单位清理，禁止只留下孤立结果                                                            |
| 推理记录                         | 30 天或 10,000 次                          | 核对 decision.inferenceLinks 与 presentation 引用后再删除；限额紧张时先淘汰最旧决策族，不无限引用保留 |
| 诊断日志                         | 7 天或 10,000 条                           | 重复错误合并计数，单条 details 建议不超过 2 KB                                                        |
| 浏览历史原始访问                 | 30 天或 20,000 条                          | 与 observed events 分表；按 visitTime 和条数有界淘汰，不把缺失记录补成零                             |
| 浏览历史页面摘要                 | 180 天或 1,000 页                          | 有界 UTC 日桶，14 天半衰期；按更新年龄／条数及总预算淘汰，不保证完整 180 天覆盖                       |
| 总学习数据库逻辑体积             | 约 20 MB                                   | 与截图预算独立；历史复制计入同一预算，先按其限额清理，再沿用日志／决策族／事件的有限清理             |
| 记录体积                         | 单决策快照、单推理各不超过 128 KB          | 不截断成错误 JSON；不完整记录明确标记，UI 仍可使用原预测                                              |
| 页面字典                         | 1,000 个长期聚合身份，近期决策引用可暂保留 | 优先淘汰无近期引用／无活动条目；预算最终受总量约束                                                    |
| 未来转移聚合                     | 5,000 条稀疏边                             | 衰减与闲置淘汰；不存完整页面笛卡尔积                                                                  |

逻辑字节是序列化 payload 估算，不是磁盘真实大小；IndexedDB 索引与实现有额外开销。持久化失败后记录缺口／降级状态，不反复写入同一错误，也不阻塞浮窗。

上述时间、条数和体积按先到上限生效，**30 天是保留目标，不是最低保证**。5,000 次特征丰富的决策可能远超 20 MB，不能只验证条数配置。首版记录平均／高分位样本字节、实际最早样本时间、保留决策数与淘汰原因，用真实分布校准预算；不预先承诺能留足 30 天。

原始样本、短期详细日志、长期派生记忆分别清理。日志到期后，关键锁定与未采用原因仍留在决策投影；原始事件到期后，未来聚合／权重继续按衰减与闲置规则保留，直至明确清学习数据。共享同次推理的决策只引用同一 inferenceId，避免重复复制整个输入；不得为了省空间依赖会变化的页面字典还原旧特征。

C1 的具体口径：页面字典使用 1,000 条最近访问淘汰，不额外保留历史引用条目；历史决策已自带元数据快照，删除字典条目不会改变旧输入。这样不必为字典逐页扫描全部决策。决策头、展示与结果按族删除，预测清理同时检查 decision 与 presentation 两种引用。每批最多处理 100 个清理单位（一个决策族算一个单位，单族最多 128 个展示版本），另有最多 100 条 producer 水位检查；下一次启动／写入继续，不启动循环保活。

数据记录和 producer 缺口台账计入逻辑字节预算；小型固定元信息、容量统计、CryptoKey、索引和数据库引擎开销不等于此数值。写事务超过预算则整体回滚并尝试有限清理，返回 `capacity`，重试必须沿用原 ID；不能清出足够空间时停止接纳，不能无限增长。`quota` 表示浏览器实际配额错误，两者区分。平均体积按当前保留的决策头计算，高分位使用最多 256 个近期保留头部样本，最早时间与淘汰原因由清理结果提供；这不是磁盘测量或无偏采样。

后续校准容量需同时看总保留字节、完整决策族与关联推理的成本、实际保留跨度和淘汰原因。当前决策头平均／高分位不能代替这些成本；先依据真实状态和导出证据判断是否需要新增统计，不提前扩大采集量或承诺最低保留天数。

### 8.2 索引与查询

| Store           | 主键                          | 最小索引                                                                           |
| --------------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| `events`        | eventId                       | occurredAt；[runtimeSessionId, producerId, producerSeq] 唯一；[tabKey, occurredAt] |
| `pages`         | pageKey                       | lastSeenAt                                                                         |
| `decisions`     | decisionId                    | attemptedAt；state；[state, attemptedAt]；[ownerTabKey, attemptedAt]；inferenceIds（multiEntry） |
| `predictions`   | inferenceId                   | startedAt；status；[contextKey, startedAt]                                         |
| `presentations` | [decisionId, displayRevision] | decisionId；renderedAt；inferenceId                                                |
| `outcomes`      | decisionId                    | endedAt；kind                                                                      |
| `logs`          | logId                         | occurredAt；decisionId；inferenceId；[component, code]；内部合并 ID（multiEntry、unique） |
| `historyVisits` | visitKey                      | visitTime；[pageKey, visitTime]（pageTime） |
| `historySummaries` | pageKey                    | updatedAt |
| `meta`          | key                           | 无，存 database schema、epoch、采集水位、版本及预算状态                            |

decisions 与 outcomes 以 decisionId 一对一关联；不存在独立 outcomeId。outcomes 同时有 `endedAt`（首次确定结束事实的时间）和 `updatedAt`（激活结果补全时间），不得用更新时刻覆盖确认时刻。

数据库升级只做必要的 store／索引变更；耗时重算用带 checkpoint 的有限批次完成，不在升级事务等待网络。并发版本处理 `versionchange/blocked`，失败则关闭学习写入并提示可诊断状态，不重置整个扩展。配置与旧截图不会进入新数据库迁移。

### 8.3 幂等与可靠性

1. 每条前端记录携带固定 eventId、producerId、producerSeq；重试不重新生成 ID。后台校验 sender 所有者、epoch 和序号，跨文档不能写入别人决策。只凭“序号小于最大已见值”不能丢弃记录：并发到达可能乱序，应按 eventId／唯一键去重，并标记与补齐序号缺口。
2. 同一逻辑操作在一个 IndexedDB 事务写记录与去重／水位；事务 `complete` 后才返回持久化成功。入队和单个 request success 都不算完整事务成功。
3. 后台是持久业务数据的唯一写入者；前端仍是实际展示、即时锁定和交互状态的权威。UI 立即显示／关闭／切换；记录异步发送，有界重试，不等待日志落盘。突然销毁页面或进程仍可能丢最后一条，不能承诺零丢失。
4. 已知缺口、未获终态、超过保留上限和导出截断分别标记。只将完整且符合标签定义的样本用于相应评估。
5. 新 worker 启动不把所有 open 决策直接判取消：先按所有者文档和 UI decisionId 核对；仍在显示则续接，无法核对先保留短暂待定，最终记 interrupted/unknown。
6. 不依赖 service worker 永久存活或仅存在内存的定时器。清理可在启动／写入时做有界批次，后续若需 alarms 再评估权限；不为清理引入保活。[Chrome worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
7. “清学习数据”先暂停新观察、提升 dataEpoch、取消旧推理，再事务清理并轮换 identity 密钥；恢复只接纳新 epoch。绝不复用当前 `resetSmartRanking()`，它会重置服务商 profiles／Key。

## 9. 调试追踪与消息接入

### 9.1 一次决策的状态顺序

```text
decision_attempted
  → context_frozen / prediction_linked
  → presentation_rendered(revision=0)
  → ranking_applied(revision=1) 或 ranking_not_applied(reason)
  → order_locked(reason)                         # 只记录首次
  → selection_requested(actionId, revision)
  → activation_api_succeeded / failed
  → activation_observed / unknown

或：cancelled / action_completed / interrupted / open_failed
```

真实顺序可以是锁定后预测才返回；上面是允许的事件，不要求机械按行发生。选择后 UI 的关闭属于已确认动作的收尾，不得再次生成取消终态。超时、环境中断、主动取消、新建／分组都单独分类。

### 9.2 对现有流程的必要接入点

| 现有位置                                            | 后续接法                                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `requestPopup()` 先创建 opening，再发 GET_MODEL     | 沿用 opening ID 关联 decision_attempted；失败也能诊断，但不算展示                         |
| `GET_MODEL` 与后台快照                              | 返回附带 inference 引用；epoch／revision 由独立非阻塞握手返回；不把 GET_MODEL 响应当曝光                    |
| UI 真正提交初始／更新列表之后（当前在 popup-store） | 收敛政策后仍由 UI 确认实际 orderedTabKeys 与 displayRevision；后台结果不能代替展示回执    |
| `applyRankingUpdate()`                              | 成功才记 ranking_applied；被锁定等丢弃时记明确原因                                        |
| 第一次键盘／鼠标／滚动锁定                          | 记录 lockReason 与当前 displayRevision，不发送高频移动坐标                                |
| `switchTo()` → SWITCH_TAB                           | 补 decisionId、actionId、确认方式、displayRevision 与目标实例；后台保留激活意图／观察结果 |
| `closePopup()` 的各个调用者                         | 明确 reason；新增独立决策结束通知，不借用 CloseTabPreview 生命周期                        |
| 后台 tabs.onActivated 与窗口焦点                    | 关联有证据的动作；未知浏览器切换仍标 unknown                                              |

**不能复用为训练事实的现有状态：** `popupSnapshots.tabIds` 是初始与补排候选的截图授权并集，不是实际展示顺序；最新 GET_MODEL 也不是当前已打开 UI 的顺序；手势 requestId 是呼出投递 token，不是 inferenceId。设置演示、受限页占位数据、探活消息不记成真实选择样本。

建议的消息组为 `DecisionAttempted / PresentationRendered / DecisionLocked / DecisionEnded / RecordSelection`，实现时可将相关事件有界批量发送。传输承载 eventId、epoch、collectionRevision、decisionId、producerSeq、时间与类型化 payload。UI 不上报任意完整 Chrome Tab；后台凭 sender 和快照校验 tabKey／document 身份。

原消息字符串及功能响应先兼容，记录失败独立返回诊断状态，不能使原有切换失败。重复快捷键仍属于同一个 decision，不能因多次 GET_MODEL 重复计展示。

### 9.3 如何查一次异常

诊断入口支持按时间范围、decisionId、inferenceId、错误 code 查找。返回摘要列表，再按需加载详情，避免读取整库。

单次详情顺序：

1. 呼出方式、当时上下文和完整性。
2. 候选及 MRU／保护角色、实际送模型选项、冻结特征。
3. 预测请求／缓存来源、分布、耗时与版本。
4. 初次与补排后的实际列表、锁定时间和未应用原因。
5. 最终意图、Chrome 激活观察、取消或中断。
6. 关联运行错误与缺失字段，标明可重放范围。

例如：

```text
d-123  shortcut  首次显示 11:40:01.130
  11:40:01.100  缓存失配：relations_revision
  11:40:01.110  启动 i-456，候选 20
  11:40:01.130  展示 revision=0，MRU
  +180ms       pointer 锁定 revision=0
  +730ms       i-456 成功，但未应用：locked
  +900ms       确认 tab-B，点击，revision=0
  +920ms       观察到 tab-B 激活
结论：这次实际采用 MRU，不能把 i-456 当作已展示预测评价。
```

### 9.4 导出与回放

单次调试包为 versioned JSON：`manifest + decision + referenced predictions + presentations + outcome + logs`。包含导出版本、时间范围、记录数、缺失／脱敏说明；Key、identity 密钥、headers、截图不导出。

批量算法数据用 JSONL，每行一个 decision 的冻结上下文、候选、实际展示、结果与版本；引用的推理必要字段展开，保证脱离本地数据库也能分析。缺记录、目标在模型候选外、只完成渲染而不知可见行等情况必须有标记。

默认分享版对标题、域名与运行 ID 使用一致映射脱敏，保持关联；用户主动选择的完整本地版可包含本文允许保留的标题／域名。两者都是显式导出，不自动上传。JSONL 中的单条用户行为可能仍可识别，不承诺匿名。

保存输入与输出能检查原来的计算；本地策略回放需对应代码／特征版本。重新调用远程模型可能得到不同结果，别名模型也可能变化，因此“回放记录”与“再次推理”必须区分。首版实现查询与导出即可，不内置一个新的训练平台。

## 10. 后续实施顺序、交接与验收

实施进度以 [implementation-progress.md](implementation-progress.md) 为唯一状态台账；本文解释设计和验收，不因“已写文档”自动将代码任务标完成。每个阶段记录状态、涉及文件、提交、静态／构建结果、用户手动验收、遗留与下一步。开发完成与用户验收分开标记，状态变化和依据应随实际工作更新。

### 10.1 分批范围与完成条件

| 批次               | 内容                                                           | 完成条件                                                          |
| ------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| 设计文档（已完成） | 本文、82 文件清单、功能 API、运行边界、数据与追踪约定          | 只更新文档；当前源码、配置、Key、运行状态不变                     |
| A：归位（已验收）  | 按第 4 节移动、最小导入／构建／资源映射适配；列明过渡例外      | 产物 URL、入口、样式处理、权限、配置不变；每组可独立审查          |
| B1：接口（已验收） | 功能契约、前端客户端、后台路由与模块装配                       | 原消息兼容；没有新增无意义的 RPC；前端不引入后台实现／Key         |
| B2：职责（已验收） | 排序政策收敛、前端本地控制器、配置／标签服务接管、主题统一接入 | 单一规则来源，清除旧桥接与 legacy；保留即时响应和完整行为         |
| C1：数据底座（已验收） | epoch、数据库、schema、仓储、保留策略、身份映射              | 能持久化、去重、恢复、清理；失败不阻塞 UI；Key 与现有存储不受影响 |
| C2：记录闭环（已验收） | 行为、候选／特征、推理、实际展示、锁定、意图与结果             | 完整决策可串起全链路；缺失明确标记；预测输入和排序行为保持        |
| C3：诊断入口（已验收） | 时间线、单次调试包、JSONL 导出与独立清空                    | 用户反馈可用；不扩展成配额、性能或准确率测量结论                 |
| E1：离线评估工具   | 显式导出输入、配对 MRU／实际展示与精确模型池、覆盖缺口           | 工具开发与合成检查已完成；实际分析待导出数据，不改线上行为        |
| E：后续效果迭代    | 基线、个人模型、System One 记忆／融合                           | 数据支持后再确认优先级；先预测再更新，避免未来信息泄漏            |

E 阶段每批只验证一个主要假设，先写明样本范围、主指标、配对基线、资源上限、回退及推进条件。首轮真实 E1 报告用于确定有效样本量与跨天波动，再讨论数值阈值；合成检查通过、离线指标改善或模型名称更先进，都不能单独证明在线操作收益。Brier／log loss、时间滚动学习和影子实验仍属后续能力，不是现有 E1 工具已经交付的分析。

目录归位、接口收敛、新数据和算法优化分开评审与提交；Git 提交与推送需按用户授权执行。每批应保持可编译，不以所有文件已搬完代替行为验收。允许保留过渡适配，但必须有后续移除条件，最终只保留一个公开调用路径和一个规则实现。

先选择一次完整的切换／排序链路验证边界，再按相同原则扩展到截图、设置和其他功能。不能为了“全部模块化”一次重写所有状态机。不得在同批调整候选规则、概率显示、模型问题文本、配色、按钮、动效或权限。

### 10.2 后续 subagent 的交接方式

以下仅是未来明确授权执行时的工作划分，**任务清单本身不会启动或调度 subagent**。目录归位与接口确认有先后依赖，不能让多个执行者同时各自设计一套协议。

1. 执行前重新读取当前 HEAD、工作区改动、适用 AGENTS 与本文；尊重他人正在进行的更改。文档基线可能已变化，不能按旧清单覆盖新代码。
2. 主执行者先冻结本批接口与职责，明确允许修改的文件、保持不变的行为和验证范围。跨模块契约、Webpack、公共消息路由及共享组件由单一负责人协调。
3. 归位完成并明确接口后，才并行处理非重叠文件。一个执行者不应擅自修改另一模块内部、全局类型或同一个构建文件。
4. 每项交付提供：改动与职责归属、兼容影响、已做检查、未验证行为、残留过渡文件和下一步删除条件。不能将“编译通过”描述为 Chrome 行为已通过。
5. 集成负责人核对实际依赖、入口产物、样式与资源映射、初始化和清理；基于结果决定下一阶段。不能因为某个模块结束就宣告整个架构完成。
6. 各执行者保留现有 Key、配置和行为；协议／时序上的必要调整单独说明。发现与本批无关的功能缺陷，记录后交由主执行者确认范围，不混入目录迁移。
7. 浏览器功能测试由用户自行加载验证；执行者不打开、重载或自动操作 Chrome。类型／构建／其他检查依届时授权进行，避免开发构建中的浏览器 hook。

可选工作包如下，必须由主执行者按依赖和实际资源确定，不要求全部同时启动：

| 工作包         | 主要文件所有权                                                               | 前置条件／交付                                                     |
| -------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 接口与装配集成 | `app`、`platform/messaging`、`ui/api`、构建配置、契约协调                    | 先确定公开接口；保留权限与原消息，统一解决跨模块引用               |
| 排序与标签功能 | `modules/ranking`、`modules/tabs`                                            | 消费冻结接口；核对双处排序与固定恢复，保留统计／请求行为           |
| 浮窗与手势交互 | `ui/switcher`、`modules/switcher` 的约定文件                                 | 即时本地锁定／关闭／手势、补排接收、选中 ID、生命周期              |
| 截图与预览     | `modules/previews`、`ui/preview`                                             | 保留缓存／授权生命周期和 iframe 通道，不碰排序／主题定义           |
| 设置与主题     | `modules/settings`、`ui/settings`、`ui/theme`、`ui/components`、静态资源归位 | 保留表单功能和当前外观，多根主题正确接入；入口变更由集成负责人处理 |
| 数据与诊断     | `modules/activity`；约定的 `platform/storage / logging`                      | 属于后续第三批，基于稳定接口接入，不与结构迁移混做                 |

公共配置 schema、主题 token、UI/API 类型和模块契约只能有一个修改负责人；其他工作包提出需求后统一更新。源码位置与职责存在交叉时，要在派发前进一步划定文件范围，不能用表中的目录概括代替实际所有权。

### 10.3 最小验收清单

以下是各阶段需要覆盖的行为，不表示本次已逐项执行。浏览器部分交用户验证；纯政策与接口可在获授权的检查范围内独立核对。

| 范围       | 必须保持／验证                                                                             |
| ---------- | ------------------------------------------------------------------------------------------ |
| 首次显示   | 缓存直接展示；无缓存先基线；预测失败／慢响应不阻塞打开                                     |
| 排序政策   | 固定、当前、上一个的位置；普通概率降序、同分与 0 概率按 MRU；未知概率保持未知              |
| 补排与锁定 | 及时到达可补排一次；用户按键／鼠标／滚动后立即锁定顺序和概率；迟到结果不应用               |
| 取消与竞态 | Esc、外扩、失焦、隐藏、页面销毁；旧初始响应／预测／截图不能恢复已关闭浮窗                  |
| 连续操作   | 快捷键重复、快速重开、关闭多标签的鼠标位置补偿、固定／取消固定后顺序与选中 ID              |
| 乐观操作   | 立即反馈；失败与过期确认不覆盖较新状态；真实 Chrome 结果可核对                             |
| 手势       | 页面放大先缩回；外扩仅在打开时取消；首个可取消事件处理和尾部消费；网页原缩放保持           |
| 文档身份   | 同文档 URL 改变不误判导航；新文档不能接续旧请求；受限页边界不变                            |
| 环境恢复   | worker 休眠唤醒、重复初始化、扩展重载的中断与恢复；不重复监听／请求／动作                  |
| 权限与 API | 首次申请保留点击上下文；拒绝授权不误开启；可信设置、内容脚本与预览 iframe 的能力边界不扩大 |
| 截图       | 无图不显示空框；最多 30 张／10MB 及现有总预算；重载保留、浏览器启动和关闭标签／功能清理    |
| 界面与主题 | 明暗、自动模式、玻璃与增强、悬停选中、小按钮、底部无提示、130ms 交换、多渲染根             |
| 资源与构建 | 六个入口、最终路径、manifest、字体／图标、SCSS loader、iframe 与 sender URL                |
| 数据闭环   | 真实渲染与未采用结果区分；意图不被关闭通知改写；重复消息幂等；记录失败不影响操作           |
| 清数据     | dataEpoch 更新后拒绝旧回执；Key、MRU、固定、截图和请求预算不被误清                         |
| 样本边界   | 设置演示／探活不计样本；取消和自动激活不冒充明确选择；候选外目标可识别                     |
| 调试       | decisionId 可关联输入、缓存、推理、显示、锁定、操作和缺口；默认导出符合白名单              |

验证先覆盖本批实际影响的边界。源码阅读、类型／构建、纯逻辑检查、Chrome 手动功能检查分别报告；不将任何一种替代另一种。目录迁移不宣称模型预测更准或 UI 更快。

### 10.4 架构完成的判断标准

- UI 组件不再直接拼模型请求、读写业务数据库或维护另一份排序规则；通过约定 API 使用功能。
- 模块没有 JSX／组件样式／DOM 依赖；前端所需纯能力可以独立加载，不携带后台服务副作用。
- `ui/api` 和控制器明确区分同步本地操作与远程异步操作；锁定、关闭、手势热路径保持本地。
- 排序只有一份政策实现，固定／取消固定等特例全部有归属；界面按最终结果绘制。
- 后台业务状态、前端展示状态、诊断投影的权威来源明确；快照和版本阻止迟到覆盖。
- settings、switcher、ranking 等模块不会反向读取整套全局服务；没有循环依赖或万能协调器。
- 主题覆盖全部渲染根，现有视觉值不变；组件局部样式和静态资源归属明确。
- 旧路径和 `*-legacy` 文件在替代完成后清理，文档和构建路径一致；没有未解释的双入口。
- 新数据基础设施完成与否单独验收，不能因为目录重构完成就声称学习闭环已经具备。

## 11. 来源、事实范围与待实施事项

- 当前源码：[background.ts](../src/app/background.ts)、[TabService](../src/modules/tabs/service.ts)、[popup.tsx](../src/ui/switcher/popup.tsx)、[popup-store.ts](../src/ui/switcher/popup-store.ts)、[ranking service（当前路径）](../src/modules/ranking/service.ts)、[ranking policy](../src/modules/ranking/policy.ts)、[共用排序](../src/modules/ranking/ordering.ts)、[浮窗控制器](../src/ui/switcher/controller.ts)、[消息装配](../src/app/message-handlers.ts)、[通用传输](../src/platform/messaging/transport.ts)、[tab-previews.ts](../src/modules/previews/service.ts)、[主题变量](../src/ui/theme/_variables.scss)、[主题解析](../src/ui/theme/use-theme-mode.ts)、[webpack.config.js](../webpack.config.js)。迁移后同步更新这些链接。
- [idea.md](../idea.md)：产品与算法研究，保留原始想法；本文是当前目录、接口与执行边界的依据。
- [Chrome 消息通信](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)：前后台异步通信、序列化与响应边界；客户端函数封装不能消除这些语义。
- [Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage)：local／session 生命周期与访问边界。
- [Chrome worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：worker 会终止，全局变量不持久，需设计恢复。
- [Chrome MessageSender](https://developer.chrome.com/docs/extensions/reference/api/runtime#type-MessageSender)：文档身份与来源；注意版本可用性。
- [Chrome service worker 迁移说明](https://developer.chrome.com/docs/extensions/develop/migrate/to-service-workers)：后台没有 DOM，事件监听和异步生命周期需要明确处理。
- [IndexedDB 使用说明](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB)：事务完成、升级与连接处理；事务完成不能承诺突然断电零丢失。
- [Chrome 存储来源与配额](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies)：扩展与网页脚本的 IndexedDB 来源不同，worker 可访问扩展学习库。
- [idb](https://github.com/jakearchibald/idb)：薄 Promise 封装，C1 已引入 idb 8.0.4；测试用 fake-indexeddb 不进入发布代码。
- [Feature-Sliced Design 的模块／公开 API 原则](https://feature-sliced.design/docs/reference/slices-segments)：参考内聚和公开边界，本项目未采用其完整层级或同层导入规则。
- [VS Code 源码组织说明](https://github.com/microsoft/vscode/blob/main/.github/instructions/source-code-organization.instructions.md)：参考运行环境与依赖边界，不引入其服务容器或完整目录体系。

各阶段的编译版本、代码提交、安装清理及用户验收记录统一见 [实施进度](implementation-progress.md)。旧阶段检查保留历史口径，不自动成为新版本的验证结论。E1 工具的合成验证不等于实际数据分析；浏览器验收仍由用户执行，不能从源码或构建检查推断已经通过。

## 12. 稳定基线、开发隔离与恢复约定

### 12.1 已建立的 Git 恢复点

- 稳定标签：`stable/20261021.1`，指向 `bf002b2a21eee97e96415bcc8a9977956683b344`；用户已确认该版本实际可用。
- 当前源码目录：`/Users/didi/Documents/001-Code/002-Open/popup-tab-switcher`，分支为 `master`。用户确认基础设施阶段可合入后，已从 `bf002b2a21eee97e96415bcc8a9977956683b344` 快进合入 `43bc3851e53e467cf685e712df325c2383fb92c5`，保留全部 16 个开发提交。
- 原开发分支 `refactor/architecture` 从稳定标签建立，合入后保留为源码引用，不再要求后续工作继续使用该分支。
- 原独立 worktree `/Users/didi/Documents/001-Code/002-Open/popup-tab-switcher-dev` 已移除 Git 登记、源码和依赖；用户确认已手动移除调试扩展后，原路径保留的编译产物与整个目录也已删除。
- 移除 worktree 不删除分支、标签或提交历史；原稳定源码仍可通过稳定标签查看或建立独立恢复目录。
- 已按用户要求删除 `popup-tab-switcher-backups/2026-10-22-baseline-bf002b2/` 中的 bundle、源码归档、编译包及说明，并删除空父目录。不继续维护重复归档。
- 本轮不推送远程。标签保护已提交源码，Chrome 中的 Key、权限、设置和运行数据不包含在 Git 中。

### 12.2 调试构建与稳定安装隔离

| 项目         | 稳定版                                                         | 调试版                                               |
| ------------ | -------------------------------------------------------------- | ---------------------------------------------------- |
| 源码／恢复点 | master；stable/20261021.1 保留历史版本                         | master，与稳定版同源                                 |
| 源码目录     | popup-tab-switcher，当前主工作区                               | popup-tab-switcher，按需显式构建                     |
| 构建目录     | /Applications/01-CrhomeExtension/TabPop；交付状态见实施进度 | 产物已清理；未来构建生成当前 checkout 的 build-dev/  |
| 显示名称     | Popup Tab Switcher - Development，现有名称保持不变             | Popup Tab Switcher - Debug                           |
| 扩展 ID      | meonejnmljcnoodabklmloagmnmcmlam，原配置标注；未在 Chrome 核验 | bopagidonhpcicfkpamamhbmooplcolk，由独立公开密钥计算 |
| 配置与数据   | 原有存储保持不变                                               | 独立的权限、设置、Key、截图与运行数据；不自动复制    |
| 重载         | 原安装路径和身份保留；待用户手动重新加载                       | 仅手动加载／重新加载，不打开浏览器，不监听原重载地址 |

`npm run build:dev` 和 `npm start` 默认输出到当前检出的 `build-dev/`，不再写入稳定安装目录。调试 manifest 使用固定的公开 RSA key，使调试扩展 ID 在重新编译和工作目录变化后保持一致；该 key 不是模型 API Key，也不包含私钥。生产构建配置与打包方式保持原样。历史稳定源码由第 12.1 节标签保留，后续交付状态只在实施进度登记。每个交付测试的编译版本均更新版本号并注明代码提交，文档修订不单独触发新编译版本。

稳定安装更新须先在临时目录中校验 production 构建，保留已安装 manifest 的 key、名称和操作图标，不替换为 Debug 身份。核对 manifest 的预期差异、文件集与逐文件 SHA-256，完成后清理临时产物；不得因此恢复已退役开发目录、读取 Chrome 配置／Key 或自动重载浏览器。每次实际交付的文件变化与验证结果记入实施进度。

独立 ID 允许安装两版扩展；日常稳定版与调试版优先使用不同的 Chrome 配置文件。同一配置文件中启用两版仍可能争用快捷键和网页捏合事件，Git 分支或独立 ID 不能自动消除这些冲突。本轮不加载任何扩展，也不复制稳定版设置或 Key。

每个 checkout 使用独立的 `node_modules`，不以符号链接共用可变依赖目录。G1 使用 APFS 文件克隆复用现有依赖文件的磁盘数据块；C1 当时仅在开发 worktree 新增锁定版本的 idb 与开发测试依赖 fake-indexeddb，原依赖版本不变。合入后，主工作区依赖也需与当前锁文件保持一致；换机器或依赖变化时，在实际工作区内按锁文件执行 `npm ci`。

后续调试编译命令在当前源码目录执行：

```bash
npm run build:dev
```

默认输出：`/Users/didi/Documents/001-Code/002-Open/popup-tab-switcher/build-dev/`。G3 在用户确认调试扩展已移除后，删除原 `popup-tab-switcher-dev/` 中的 21 个编译文件及主目录旧 `build-dev/` 中的 19 个文件；两个目录仍不存在。稳定路径随后在本轮按授权更新，不影响该清理结果。未来获授权的调试构建会重新生成默认输出目录，不恢复已退役的旧开发目录。

### 12.3 分批实施与恢复

- 当前 `master` 为本轮基础设施的后续开发起点；新需求从当前 `master` 建立任务分支，必要时另建独立 worktree，按进度表拆成可审查的提交。
- A、B1、B2、C1、C2、C3 已验收并按本次授权合入；E1 工具代码与合成验证完成，真实数据分析仍待导出，后续线上算法调整另行讨论。
- 不移动历史稳定标签，不自动覆盖稳定安装目录，不把源码合入等同于扩展更新、浏览器测试或数据迁移。
- 需要查看历史稳定源码时使用 `stable/20261021.1`；需要独立恢复目录时，从仓库中执行：

```bash
git worktree add --detach ../popup-tab-switcher-recovery stable/20261021.1
```

不在开发目录执行破坏性的 reset／clean。稳定标签中的旧构建配置仍含原安装路径与自动重载钩子，重新构建前须先核对输出和副作用；恢复源码不等于自动恢复浏览器数据或数据库结构，后续数据批次仍需版本兼容设计。

### 12.4 G0／G1 开发隔离验证范围（历史记录）

G0／G1 检查了标签目标、两套 worktree／分支、归档删除、调试构建路径与公开密钥、无自动打开／重载钩子、编译 manifest 及稳定目录逐文件哈希。该批未运行项目功能测试，也未操作 Chrome。后续 A、B1 的代码测试及人工验收状态分别记录在 [实施进度](implementation-progress.md)，不把编译通过写成人工验收通过。


## 独立配置页面（设置批次 S1／S2）

完整配置通过 manifest.options_ui 声明 options/index.html，open_in_tab 为 true。从 20261029.2 起，恢复 action.default_popup 为 settings/index.html：点击图标打开快捷设置，All settings／右键 Options 打开完整配置；唯一自定义命令 next 经 commands.onCommand 投递原浮窗请求。删除上一版 action.onClicked 呼出路径，不保留 previous 反向命令。app/options 与 app/settings 共用控件、设置与主题，没有新增配置副本。

macOS suggested_key 为 Alt+Space（Option+Space），其他平台仍为 Alt+Y。普通 Space 确认、方向键及修饰键释放保持。Chrome／Brave 为工具栏保留浏览器自带的 `_execute_action` 设置入口，它应未分配；不能在保留图标快捷设置时承诺快捷键页只有一行。可用性检查只匹配 next，忽略 action 的绑定；旧／未知命令在读取标签前拒绝。浏览器可能保留上一版 action 的快捷键，用户需手动清空并给 next 分配快捷键，不读取或编辑浏览器配置。

ranking 配置读取、写入和 Test 只向可信顶层 settings/index.html 及 options/index.html 的已知 preferences／smart-ranking／data 路由开放，拒绝其他页面、查询参数和子框架。Diagnostics 查询／导出／清空仍只接受独立诊断页，不因新增配置页而放宽。手势、截图与服务商权限申请继续在原生点击栈内执行。

本批未实现浏览统计，也不将现有事件直接累计为完整访问次数或阅读时长。后续工作见 [配置与浏览统计实施计划](settings-dashboard-plan.md)。
