# 架构与数据改造实施进度

更新时间：2026-10-22。设计依据：[架构与数据契约](architecture-and-data-contracts.md)；产品研究：[idea.md](../idea.md)。

## 当前状态

- **稳定可用源码**：`bf002b2a21eee97e96415bcc8a9977956683b344`，版本 `20261021.1`；用户已确认当前版本实际可用。
- **当前阶段**：A、B1、B2、C1 已由用户验收；C2 决策记录闭环开发完成待用户验收。诊断入口与算法迭代尚未开始。
- **当前工作区**：稳定目录保留 master／bf002b2；开发工作区为 popup-tab-switcher-dev／refactor/architecture。稳定标签和开发分支已创建，构建隔离与工程文档分别提交在开发分支；没有推送远程。
- **最近代码提交**：`4f0214f8b95793954a0585b4e7f35ac9b9231ae1`（C2，`feat: record local ranking decisions and activation outcomes`），调试版本 **`20261022.3`**。后续文档提交记录该代码提交与验收状态。
- **验证边界**：C2 源码及测试类型检查、调试构建、68 项针对性代码测试及资源隔离核对通过；未运行完整测试集、压力测试、真实模型请求或操作 Chrome。

## 阶段台账

状态使用：`未开始 / 进行中 / 开发完成待验收 / 已完成 / 阻塞`。设计确认、代码完成、构建通过和用户手动验收分别记录，不能相互替代。

| ID  | 工作项                   | 状态           | 证据／完成条件                                                                       | 提交／人工验收                         |
| --- | ------------------------ | -------------- | ------------------------------------------------------------------------------------ | -------------------------------------- |
| D0  | 目录、接口和运行边界     | 已完成（设计） | app／ui／modules／platform／assets；即时 UI 路径及原功能受保护                       | A、B1、B2 均已验收        |
| D1  | 存储与生命周期           | 已完成（设计） | IndexedDB ＋ idb、8 stores、停用保留／独立清空、分层保留与可测预算                   | C1 已验收；C2 已接入开关生命周期       |
| D2  | 调试与算法数据           | 已完成（设计） | decisionId 关联预测／真实展示／结果；JSONL、版本与不完整标记                         | C2 已接采集；诊断导出留 C3                   |
| B0  | 移除重复归档             | 已完成         | 已删除原五文件归档及空父目录；稳定源码和安装文件不删                                 | 改用 Git 稳定标签和隔离开发            |
| G0  | 稳定标签、分支与文档入库 | 已完成         | stable/20261021.1 → bf002b2；refactor/architecture 独立 worktree 已建立              | 设计文档与本记录在开发分支入库；未推送 |
| G1  | 调试构建隔离             | 已完成         | build-dev 编译通过；独立 ID；无自动重载；稳定源码 93 文件及安装 19 文件 SHA-256 不变 | 5b52163；开发隔离完成，未操作 Chrome   |
| A   | 文件归位                 | 已完成         | 81 文件迁移＋ 1 保持；类型、调试构建、13 项现有测试与 AST／资源核对通过              | 155ee58；用户反馈测试未发现问题        |
| B1  | 功能 API 与装配          | 已完成         | 五功能纯契约、ui/api、通用传输与 app 消息装配；27 wire 兼容，24 项代码测试通过       | 350d350；用户反馈测试未发现问题        |
| B2  | 职责与主题收敛           | 已完成         | 共用排序政策、本地控制器、模块服务、多根主题；legacy 清除；版本 20261022.1           | e72d5c0；用户反馈测试未发现问题   |
| C1  | 数据底座                 | 已完成         | schema、仓储、epoch／采集轮次、身份、容量、去重恢复；版本 20261022.2                | c9a9728；用户反馈测试未发现问题   |
| C2  | 决策记录闭环             | 开发完成待验收 | 浏览事件、冻结输入、推理、真实渲染、锁定、意图与激活；版本 20261022.3             | 4f0214f；Chrome 手动验收待用户         |
| C3  | 诊断与导出               | 未开始         | 时间线、单次包、JSONL、完整性及脱敏                                                  | 未授权执行；入口 UI 另行确认           |
| E   | 效果迭代                 | 未开始         | 基线、个人学习、System One 记忆／融合，按时间评价                                    | 待可用数据闭环                         |

## 批次前置与当前待办

- [x] 当前源码稳定点明确，目录和存储方案已记录。
- [x] G0／G1 当时核对的开发 manifest 为 20261021.1、19 个文件；C2 当前交付版本为 20261022.3。
- [x] 多余归档已删除；改用 Git 标签保留稳定源码。
- [x] 用户已授权稳定标签、开发分支、独立 worktree、调试构建隔离与文档更新。
- [x] G0／G1 配置／格式／引用检查、调试编译和稳定目录哈希核对完成；构建与文档分别提交。
- [x] 用户已授权 A 批目录归位；执行前核对开发 worktree、882fb5e 与最新设计。
- [x] A 批由当前执行者统一处理源文件迁移、引用、构建和文档；只做必要静态／构建及路径相关测试。
- [x] A 批 `155ee58` 已完成，用户反馈测试未发现问题，并授权继续推进。
- [x] B1 批 `350d350` 已提交，类型检查、调试构建及 24 项小范围代码测试通过。
- [x] 用户反馈 B1 测试未发现问题，已验收。
- [x] 用户授权 B2，保留功能与界面，更新版本号、编译并提交；仅做必要代码检查，Chrome 交用户测试。
- [x] B2 开发、必要检查、调试编译与代码提交 `e72d5c0`；交付版本 `20261022.1`。
- [x] 用户反馈 B2 测试未发现问题，已验收。
- [x] 用户授权 C1：保留现有功能与界面，更新版本号和文档，必要代码检查、编译并提交。
- [x] C1 数据存储底座、必要检查、调试编译与代码提交 `c9a9728`；版本 `20261022.2`。
- [x] 用户反馈 C1 测试未发现问题，已验收并授权 C2。
- [x] C2 实施、必要检查、版本更新、编译与代码提交 `4f0214f`；版本 `20261022.3`。
- [ ] 用户手动验收 C2；C3 诊断入口／导出待后续单独授权。

## 稳定点与开发隔离记录

- 稳定标签：`stable/20261021.1` → `bf002b2a21eee97e96415bcc8a9977956683b344`。
- 稳定工作目录：`/Users/didi/Documents/001-Code/002-Open/popup-tab-switcher`，master 保持原提交。
- 稳定安装目录：`/Applications/01-CrhomeExtension/TabPop`，现有 19 个文件只读核对，不覆盖、不重新加载。
- 开发工作目录：`/Users/didi/Documents/001-Code/002-Open/popup-tab-switcher-dev`，分支 `refactor/architecture`。
- 调试输出：开发工作目录下的 `build-dev/`；名称 `Popup Tab Switcher - Debug`；固定 ID `bopagidonhpcicfkpamamhbmooplcolk`，由有效公开 RSA key 计算，未在 Chrome 核验。
- 调试版独立保存权限、设置、Key 和缓存，不复制稳定版数据；同一 Chrome 配置文件仍可能有快捷键和手势冲突，优先使用独立配置文件。
- 调试构建和源码不再自动打开重载地址或响应稳定版重载地址，由用户手动加载／重新加载。
- 已删除原 `popup-tab-switcher-backups/2026-10-22-baseline-bf002b2/` 及空父目录，移除五文件共 5,945,612 字节；不保留 bundle 或源码／编译包归档。
- 开发依赖为独立目录，采用 APFS 文件克隆复用数据块，没有共享可变 `node_modules` 符号链接。G1 当时没有安装依赖；C1 仅在开发 worktree 新增 idb 与开发测试依赖 fake-indexeddb，原依赖版本不变。
- 恢复方式见 [工程文档第 12 节](architecture-and-data-contracts.md#12-稳定基线开发隔离与恢复约定)；本轮未推送远程。

## G0／G1 验证与提交（开发隔离）

- 构建隔离提交：`5b52163da5bc0aa13312b30db749de637de456f3`（`build: isolate debug extension from stable installation`），仅修改构建配置与旧开发重载监听。
- 文档提交：`882fb5e47283a3682b270de9854d848ab70ed8a4`（`docs: record architecture plan and isolated development workflow`），将设计、研究和实施台账首次纳入开发分支。
- `node --check webpack.config.js` 与构建配置核对通过：调试公开密钥可解析、ID 可复算、只有复制与常量插件、没有打开 Chrome 的钩子；生产 manifest 转换保持原样。
- `npm run build:dev -- --stats errors-warnings` 通过，生成 19 个文件，包含五个入口及设置／预览 HTML；名称 `Popup Tab Switcher - Debug`、版本 `20261021.1`。仅有既有 caniuse-lite／Browserslist 数据过期提示，未升级依赖。
- 稳定目录 93 个受版本控制文件、稳定安装目录 19 个文件的 SHA-256 与本批开始前一致；master 和稳定标签仍指向 bf002b2。
- Prettier、Git whitespace 与 30 个本地文档文件链接核对通过。没有运行单元／浏览器功能测试，没有访问或操作 Chrome，没有读取保存的 Key。
- G0／G1 完成当时没有迁移源文件、修改排序／界面／手势语义、引入数据库或新增采集；当时 A／B／C／E 均未开始。此处保留历史验证记录，当前状态以上方台账为准。

## 每批更新模板

开始与结束本批时更新此节及台账，不仅在最后补写。

```text
批次 ID／范围：
状态与更新时间：
起点提交／实际工作分支：
文件所有权与影响范围：
已完成及对应设计条款：
源码／静态检查：
构建：未做／通过／失败（注明路径与版本）
项目测试：未做／范围与结果（按当次授权）
Chrome 手动验收：待用户／用户反馈／已通过
提交：未提交／实际提交 ID
遗留、过渡文件与移除条件：
阻塞与下一步：
可恢复点／备份：
```

## 执行记录

下表保留各批结束当时的快照；后续验收和进展记录在后续行，当前状态以上方阶段台账为准。

| 日期       | 范围              | 实际完成                                                                                    | 尚未完成                                  |
| ---------- | ----------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 2026-10-22 | 设计与进度        | 记录已确认存储方案；修正 outcome 关联、停用清理和保留口径；建立此台账                       | 结构与数据方案待分批实施                  |
| 2026-10-22 | G0／G1 开发隔离   | 稳定标签与独立 worktree；删除重复归档；调试构建与文档入库；编译及稳定文件哈希核对通过       | 重构与数据阶段未开始；Chrome 手动测试未做 |
| 2026-10-22 | A 目录归位        | 81 文件迁移与引用／构建适配；类型、调试构建、13 项小范围测试和 AST／资源核对通过；文档同步  | Chrome 手动验收待用户；B／C／E 未开始     |
| 2026-10-22 | B1 功能契约与装配 | A 用户验收；完成五功能契约／API、传输分发与后台装配；27 消息兼容、24 项小范围测试及构建通过 | B1 Chrome 手动验收待用户；B2／C／E 未开始 |
| 2026-10-22 | 进度文档核对      | 对照 Git 提交、实际模块与已有检查日志；补齐 B1 提交号及当前待办，明确历史记录口径           | B1 仍待用户验收；本次仅更新文档           |
| 2026-10-22 | B2 职责与主题收敛 | B1 用户验收；代码 e72d5c0；版本 20261022.1；职责迁移、33 项代码测试与调试构建完成           | B2 Chrome 验收待用户；C／E 未开始         |
| 2026-10-22 | C1 数据存储底座   | B2 用户验收；代码 c9a9728；版本 20261022.2；独立数据库、身份、保留政策、28 项代码测试及构建通过 | C1 Chrome 验收待用户；C2／C3／E 未开始 |

后续发现设计变更时，先在主文档写清新规则与适用阶段，再更新本表。不要把将来计划、自动化任务或另一个执行者的未验证报告写成已经完成。

## A 批：目录归位（用户已验收）

- 起点：`882fb5e47283a3682b270de9854d848ab70ed8a4`，开发 worktree 的 `refactor/architecture`。
- 范围：按工程文档第 4 节完成 81 个文件迁移；`solid-jsx.d.ts` 保留原位，82 个文件清单无遗漏、无额外源文件。
- 引用：更新 97 处相对模块路径，涵盖静态导入、动态 require 与 require.resolve／缓存清理；只对修改的导入范围格式化，保留原文件引号和分号风格。
- 构建：五个入口改从 app 加载；明确 manifest 根输出；CSS modules 与原始 SCSS 分开匹配；主题、字体和图标源目录归位，发布 URL 维持原样。
- 文档：README、AGENTS、ranking 模块说明、idea.md 代码链接与工程文档同步；第 4 节保留迁移前路径与实际落点供逐项审查。

### 已做的必要检查

- `npm run test:ts` 通过：源码及全部测试文件的类型／引用检查；未改 tsconfig 或测试发现规则。
- 一次 `npm run build:dev -- --stats errors-warnings` 通过，输出仍为本 worktree 的 `build-dev/`，19 个发布文件路径不变；仅有既有 Browserslist 数据过期提示，未升级依赖。
- 三组现有测试：`app/services-legacy-test.ts`、`modules/tabs/tab-initialization-test.ts`、`modules/ranking/relationship-integration-test.ts`，共 13 项通过。覆盖移动后的服务导入、初始化和动态 require／缓存清理；没有新增测试文件、运行完整测试集或做压力测试。
- 58 个 TS／TSX／JS／声明文件的 AST 和解析后的依赖目标与迁移前一致；仅允许路径和格式变化。21 个样式／资产文件原样保留，另外两份 SCSS 仅更换主题 import／use 路径，ranking README 单独更新。
- 14 个非 JS 发布文件（manifest、HTML、CSS、字体、图标）与迁移前 SHA-256 相同；功能版本 `20261021.1`、权限、命令、调试 key／ID、运行资源 URL 保持不变。
- 稳定 worktree 的 93 个受版本控制文件及稳定安装目录的 19 个文件 SHA-256 与本批开始前一致；master／stable/20261021.1 保持 bf002b2。
- 文档本地链接、变更格式和 Git whitespace 核对通过；未读取已保存 Key、真实浏览数据或操作 Chrome。

### 保留的过渡状态与后续条件

| 过渡状态                                                | 后续批次／移除条件                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| app/services-legacy.ts 与对应测试                       | B2 已迁入 settings/service、tabs/service 并删除；内容脚本初始化移至 switcher/popup-host |
| platform/messaging/messages-legacy.ts                   | B1 已完成迁出并删除；功能契约、前端 API、通用传输与应用装配分别归位                     |
| app 入口中的混合职责、手势窗口桥接、UI 直接 Chrome 调用 | B2 已拆分服务／控制器／主题和预览宿主；原身份、权限和即时处理保留                       |
| ui/api、modules/activity 和新存储／日志                 | ui/api 已在 B1 创建；activity 底座在 C1 实现，实际采集与诊断入口留 C2／C3               |

### 提交与验收

- A 批提交：`155ee58`，文件迁移、引用／构建适配和文档同批在开发分支入库。
- 用户已完成手动测试，反馈“目前没有发现问题”，本批标记已验收；没有据此宣称性能改善。
- A 之后的 B1、B2 已另行验收；C1 数据底座的实施与验证见下文。

## B1 批：功能契约与消息装配（用户已验收）

- 起点：`155ee58`；用户明确反馈 A 批测试未发现问题，已登记验收。
- 公开面：switcher／tabs／ranking／previews／settings 各有纯 contracts；五个 ui/api 客户端封装原请求、权限入口和可释放订阅。ISettingsClient 只表示异步前端服务，后台原同步快照的 ISettingsService 保留。
- 兼容面：27 种消息名、工厂载荷、GET_MODEL／补排／预览／配置返回形状保持原样；保留原 callback 请求或原生 Promise 发送方式，不增加消息／轮询／长连接。统一 IRankingResult 是设计示例；B2 保留现有协议，将真实追踪版本字段留 C2 接入，不伪造尚不存在的数据。
- 后台装配：原处理对象整体移入 app/message-handlers；入口通过显式 context 传入原 map、超时和回调，复用同一状态，不修改监听顺序、发送方／frame／document 校验或请求锁定政策。
- 本地交互：关闭、固定、选择、补排锁定、取消、动效和手势识别仍在原调用位置同步执行；业务发送立即发生，不等待后台后才更新界面。
- 权限：platform/chrome/permissions 同步调用 Chrome，在原回调内读取 lastError；截图、捏合和模型权限仍直接由原生点击触发，拒绝／失败走原 UI 处理。
- 清理：删除已无引用的 messages-legacy 和 grouping-contracts；分组契约并入 tabs/contracts，移除原 UI 内重复配置服务接口。纯默认值／行高函数归 settings/config；没有升级依赖或改存储 key。

### 必要验证

- `npm run test:ts` 通过，覆盖源码及测试文件。
- 一次调试构建通过，仍输出本 worktree 的 build-dev；只有既有 Browserslist 数据过期提示。
- 新的消息／客户端边界测试 11 项，加三组相关现有回归 13 项，共 24 项通过；覆盖超时／迟到回调、runtime／处理错误、异步响应、请求身份、立即发送、权限调用栈与订阅释放。未运行完整测试集、压力测试或 Chrome。
- 逐一核对 27 种旧／新消息枚举和工厂载荷；原后台处理对象 AST、settings sender／迟到结果校验和 requestMessage 超时／错误实现一致。
- 19 个发布路径不变，14 个非 JS 文件（manifest、HTML、CSS、字体、图标）SHA-256 不变；调试 ID、权限、版本、模型 endpoint 和保存的 Key 均未修改或读取。
- 前端 bundle 未混入后台排序／截图／设置存储或 services-legacy；后台、手势、预览 iframe bundle 未混入 SolidJS。此检查不代表已测量延迟、内存或真实浏览器体验。
- 稳定目录 93 个跟踪文件与稳定安装 19 个文件 SHA-256 不变，master／稳定标签仍为 bf002b2。
- 更新工程文档第 4.7 节、README、AGENTS、ranking 模块说明、idea 与本进度记录；本地引用、格式和 Git whitespace 核对通过。

### 当时保留范围与后续进展

- B1 当时保留的 services-legacy、模块到 app 的过渡依赖、双处排序和控制器／主题职责，已在 B2 收敛；activity 与 IndexedDB 底座随后在 C1 实现，采集与诊断入口仍待后续批次。
- 本批提交：`350d3509f646b6bcb9bfcd9ba0e1635cd0533de6`（`refactor: introduce feature contracts and UI clients`），位于 refactor/architecture。没有合并 master、移动稳定标签或推送远程。
- B1 结束时用户反馈测试未发现问题，并授权继续 B2；当时数据阶段尚未开始。

## 2026-10-22：B2 开始前的文档核对（历史记录）

- 核对实际 Git 历史、工作区和源码：五个功能契约及五个前端客户端已经存在；通用传输／分发和后台消息装配已拆出；旧 messages-legacy 与 grouping-contracts 已删除。
- `app/services-legacy.ts`、后台／前端两处排序及原存储仍在；未添加 activity 模块或 idb 依赖，与 B2／C／E 未开始的记录一致。
- 读取 B1 原类型检查、构建和测试日志：构建成功、24 项测试通过；本次没有重跑编译或测试，也未操作 Chrome。
- 用户“测试完成，目前没有发现问题”对应 B1 实施前的 A 批；本次核对请求不视作 B1 的验收反馈。
- 同步修正工程文档中的当前依赖／历史范围说明，以及 README、AGENTS 中仍称为过渡消息的目录说明；只改文档。

## B2 批：职责与主题收敛（用户已验收）

- 起点：`3a0a178`，开发 worktree 的 `refactor/architecture`；用户已明确反馈 B1 测试未发现问题并授权 B2。
- 代码提交：`e72d5c0020956b47e945f04acbec9fcf7f654f6e`（`refactor: consolidate runtime ownership and popup policies`）。未合并 master、移动稳定标签或推送远程。
- 交付版本：源码与 `build-dev/manifest.json` 均为 **`20261022.1`**；调试名称、独立扩展 ID 和输出目录保持原样。以后每次交付新测试编译版均递增版本号，不能只更新提交号。

### 已完成的职责调整

- `settings/service` 接管配置缓存／并发初始化，`tabs/service` 接管注册表、固定恢复和串行持久化；删除 `app/services-legacy.ts`。原存储键、初始化顺序、刷新延时和写入循环保留。
- `tabs/lifecycle` 负责标签激活／更新／关闭与自动切换抑制；`switcher/service` 负责呼出、文档身份、快照、投递重试与补排；`app` 注册事件并组合功能处理器。设置变更影响多个模块的装配保留在 `app/settings-handlers`，避免 settings 反向依赖全部功能。
- 内容脚本的初始化 map、400ms 期限、注入与迟到 resolver 处理移至共享 `switcher/popup-host`；标签注册表不再负责注入。命令与消息仍使用同一实例，原 registry 初始化等待保持。
- `ranking/ordering` 共用一处候选排序／槽位填充实现；后台仍可提入可见限制外候选，前端只调用同一纯模块完成保护区域投影和取消固定恢复。概率、同分 MRU、无预测槽位及固定／当前／上一个标签语义不变。
- 浮窗拆为 `popup.tsx` 展示、`controller.ts` 本地交互、`host.tsx` Shadow DOM 生命周期；`opening-policy` 管理同步锁定、取消失效和请求串行化。键盘、鼠标、动画和补排接受条件保持本地执行。
- 轻量手势事件接入移至 `ui/switcher/pinch`，窗口桥接归 `pinch-bridge`，纯识别器留模块，权限 origin 常量归 platform。捏合首事件、外扩取消和尾部消费逻辑未改。
- `ui/theme/apply-theme` 统一现有 class 应用；设置页高度观察和预览 iframe 渲染有明确宿主与清理。CSS、颜色、动效值、按钮和 HTML 资源未改。

### 必要验证与边界

- `npm run test:ts` 通过，包含源码与测试文件。
- 一次 `npm run build:dev -- --stats errors-warnings` 通过；仅有既有 Browserslist 数据过期提示，未安装／升级依赖。
- 33 项小范围代码测试通过：服务与初始化 12 项、主题／预览订阅 3 项、共用排序与呼出所有权及原排序案例 14 项、排序事件集成 4 项。仅使用本地桩与纯代码；无真实模型调用、完整测试集或 Chrome 操作。
- 迁移代码核对覆盖后台处理、初始化／持久化、手势、前端控制和预览；生产代码中 modules 不再导入 app／ui，platform 不再导入业务模块。原 27 种 wire 消息及契约文件未修改。
- 19 个发布文件路径不变；除 manifest 版本号外，13 个 HTML／CSS／字体／图标资源逐字节一致。前端 bundle 未混入后台服务；后台、手势和预览 iframe bundle 未混入 SolidJS。
- 稳定目录 93 个跟踪文件及稳定安装 19 个文件 SHA-256 与本批开始前一致；master 和 stable/20261021.1 仍指向 bf002b2。没有读取保存的 Key 或真实浏览数据。

### 保留计划与下一步

- B2 不改变 GET_MODEL／补排返回格式。设计中的 contextRevision／resultRevision／displayRevision 等追踪字段，需在 C2 按真实决策记录引入；现阶段不填写占位值或声称已采集。
- scheduler／ranking-store／feature-builder、通用 storage 层仅在实际变化需要时拆分，B2 不为目录完整增加包装；活动库、采集、诊断与算法改进均不在 B2 范围。
- 用户已反馈 B2 测试未发现问题，并授权 C1；此处登记人工验收。

## C1 批：数据存储底座（用户已验收）

- 起点：`d28126c`，开发 worktree 的 `refactor/architecture`；B2 已由用户验收。
- 代码提交：`c9a972883ddafd420b760178fe724f938834835d`（`feat: add isolated activity storage foundation`）；没有合并 master、移动稳定标签或推送远程。
- 交付版本：源码与 `build-dev/manifest.json` 均为 **`20261022.2`**，输出目录、调试名称及独立扩展 ID 保持不变。

### 已完成与设计对应

- 新增 `modules/activity` 的 contracts、database、repository、retention、identity、runtime 和 service。八个 store 与文档字段／索引落地；仅后台初始化，新采集默认关闭，未新增消息或 Chrome 监听。
- 仓储以事务完成作为成功依据；固定 ID 与 producer 唯一键去重，乱序事件补齐有界缺口台账。冻结记录不被重发覆盖，查询投影仅允许受控补全；恢复查询不猜测用户取消。
- 学习清空与 epoch、不可导出的 HMAC 密钥轮换同一事务提交；写入前冻结 token，旧轮次和迟到回调被拒绝。初始化／清空发生同步写入异常时显式回滚；失败不会触碰旧设置或截图。
- 页面身份复用现有 eligibility，保留 URL 标准区分信息，返回最长 180 字符标题和域名。`activityRuntime` 保存运行期 ID 与最多 2,000 个标签实例；worker 恢复保留 session，扩展重载后重建，显式替换衔接，epoch／轮次边界丢弃旧映射。
- 清理按时间、条数和约 20 MB 逻辑预算执行有限批次。决策族一起删除，共享推理核对两种引用；producer 台账计入预算。页字典采用 1,000 条 LRU，历史决策自带原始快照，不依赖字典恢复。超预算事务回滚并返回 capacity；实际浏览器 quota 另行区分。
- 日志允许字段及标量受控，同类重复错误合并且重发不重复计数；存储成功与后续清理失败分别报告。提供保留数量、最早时间、平均／近期样本 p95 和淘汰原因，明确不是实际磁盘大小或最低保留承诺。
- 依赖只增加 `idb@8.0.4` 与开发测试用 `fake-indexeddb@6.2.6`；锁文件保留原有依赖版本。当前只有一个业务库，未增加通用 storage 层。

### 必要验证

- `npm run test:ts` 通过，覆盖源码及测试；`npm run build:dev -- --stats errors-warnings` 通过，最后一处格式修正后重新编译对齐提交。仅有既有 Browserslist 数据过期提示，没有为此升级依赖。
- 共 28 项针对性代码测试通过：身份／运行期 14 项，仓储 11 项，后台装配 3 项。使用内存 IndexedDB、Web Crypto 与 session 桩；覆盖重开持久化、原子回滚、去重／乱序、旧 token、容量／引用清理、日志重试、版本失效与失败隔离。只重跑受后续修正影响的用例，没有完整测试集或大规模压力测试。
- 19 个编译输出路径不变；与 B2 比较仅 `background.js` 和 `manifest.json` 改变，其余 17 个文件 SHA-256 完全一致。前端没有新数据库代码，fake-indexeddb 没有进入后台 bundle；权限、命令、调试 ID 不变。
- 稳定目录 93 个跟踪文件及稳定安装 19 个文件 SHA-256 与本批开始前一致；master／stable/20261021.1 仍指向 bf002b2。未读取真实浏览数据或保存的 Key，未调用模型或操作 Chrome。
- 工程文档、README、AGENTS、idea 工程状态及本进度记录同步；源码格式、Git whitespace 与本地文件链接核对。

### 后续边界

- C1 只初始化数据库与 session 身份，尚无新的实际行为／决策数据。真实采集、sender／document 所有权核对、停用收尾、旧运行期恢复和与现有 Smart ranking 开关协调留 C2；诊断 UI 与导出留 C3。
- 旧开关清理逻辑、模型输入、排序、Key、截图、权限和即时交互均保持。C1 的后台清理 API 不等于已增加用户清空入口。
- 用户已反馈 C1 测试未发现问题并授权 C2；本地代码检查与用户 Chrome 验收分开记录。

## C2 批：决策记录闭环（开发完成待用户验收）

- 起点：`5748aa7`，`refactor/architecture` 开发 worktree；用户已验收 C1。
- 代码提交：`4f0214f8b95793954a0585b4e7f35ac9b9231ae1`（`feat: record local ranking decisions and activation outcomes`）。没有合并 master、移动稳定标签或推送远程。
- 交付版本：源码与 `build-dev/manifest.json` 均为 **`20261022.3`**；名称、独立调试 ID 和输出目录保持不变。

### 已完成与设计对应

- 新增 activity collection／collector／decision-recorder／inference-recorder、版本与受控消息契约，以及 UI 的本地 trace helper／客户端。浏览事件、冻结候选／特征、实际模型请求、真实展示、首次锁定、明确选择和 Chrome 激活可按 decisionId／inferenceId 关联。
- 原功能消息兼容，只增加可选 rankingTrace／selectionTrace 及独立 BeginDecision／RecordDecision／ProbeDecision。握手与持久化不阻塞 GET_MODEL、原 SWITCH_TAB、捏合、取消、动效或本地排序锁定。
- 预测开始即建立关联，缓存复用原 inferenceId；请求失败、两秒截止、上下文失配和 UI 锁定等明确区分。记录供应方有效原始分布和当前既有处理后的分布，缺失元数据保持 null。没有调整候选、概率、模型问题文本、网络请求内容或预算。
- 展示回执核对已挂载的真实 DOM 行；初次／补排／固定／删行有 displayRevision，footer 无高亮时不伪造选中。设置演示不采集，分组只记非终结动作；重复快捷键沿用同次 decision。候选／展示截断有标记，UI 列表不受记录容量限制。
- 意图与实际动作分离：遥测先到不会吞掉真正 SWITCH_TAB，同 ID 补传不重放动作；只有同步明确动作建立激活关联。API resolve 不等于真实激活；未观察到、受限目标、already_current、失焦和中断按真实证据分类，不伪造负例。
- sender、frame、文档、producer、epoch／轮次与允许目标逐层核对。SPA 地址变化不当成文档更换；新的 journal 只保存白名单字段和私有实例映射，不持久化完整 URL／Key／任意消息字段。
- 原始 Chrome 事件独立于 MRU 的抑制逻辑，页面过滤、焦点区间与源端序号有界保存。排除页、失焦、停用与清空打断观察链，休眠或时钟异常时长保持未知；这些区间不是阅读时间。
- 停用 Smart ranking 按设计停止采集／预测并保留长期历史，临时缓存／关系仍清理；显式设置 Reset 维持原有重置范围。学习清空 API 轮换 epoch 后拒绝旧事件，重新核对实例再恢复；没有新增清空界面，也不触碰 Key、截图、固定标签或请求预算。
- worker 恢复通过有界 session journal 与具体文档探测续接，无法核实或新 runtime 则中断；pending 推理只收尾，不重放。暂停管理事务只处理已接纳记录。UI 回执去重／缺口台账、配置版本及管理投影沿用八个 store，仍受原预算约束。
- 旧域名历史／session 特征保留真实数值，`legacy_feature_lineage_unavailable` 明确其尚不能从新库水位完整重建，没有补造过去事件。C3 查询／导出和 E 算法迭代未开始。

### 必要验证

- `npm run test:ts` 最终通过，覆盖源码及测试。`npm run build:dev -- --stats errors-warnings` 通过，构建包含最后的代码修正；仅有既有 Browserslist 数据过期提示，未安装或升级依赖。
- **68 项小范围代码测试通过**：存储／采集核心 25 项（仓储 15、队列 6、浏览事件 4），决策后端 13 项，模型解析／记录／排序事件集成 16 项，前端回执 7 项、原 API 兼容 5 项、真实动作接入桩 2 项。测试采用内存 IndexedDB、Chrome／消息／网络桩；修正后仅重跑受影响检查，没有完整套件或大规模压力测试。
- 检查覆盖快照不可变、回执去重与乱序缺口、停用／清空／恢复、失效文档、SPA、晚到模型和锁定、遥测先于动作、API 返回与实际激活先后顺序、长时间停留后确认，以及任意额外字段不进入 journal。
- 19 个编译输出路径不变；13 个 HTML／CSS／字体／图标资源 SHA-256 不变，preview iframe JS 也未变。后台／内容脚本及共用消息客户端的手势／设置 JS 随接入重新编译；没有样式、颜色、动画参数或控件改动。manifest 仅递增版本，权限和命令不变；调试 ID 仍为 `bopagidonhpcicfkpamamhbmooplcolk`。
- 前端 bundle 没有混入学习数据库，fake-indexeddb 不进入发布代码；modules 不导入 app／ui，platform 不导入业务层。39 个修改的 TypeScript／TSX 源码与测试格式检查、Git whitespace 和文档本地链接核对通过。
- 稳定目录 93 个跟踪文件及稳定安装 19 个文件 SHA-256 与开始前一致；master／stable/20261021.1 的目标提交仍为 bf002b2。没有读取真实浏览数据或保存的 Key，未调用真实模型或操作 Chrome。

### 交付边界与下一步

- 用户手动刷新开发版进行 C2 Chrome 验收；本次代码检查与构建不能代替真实浏览器的运行、配额、耗时或模型效果测量。
- 工程文档第 4.10 节、README、AGENTS、ranking 模块说明、idea 工程状态及本进度记录同步；记录开发完成与用户验收两种状态。
- C3 诊断入口／单次调试包／JSONL 尚未实施，界面方案与执行需后续确认；E 效果迭代也未开始。
