# AGENTS.md — Popup Tab Switcher

## Project Overview

Chrome extension (Manifest V3) for convenient tab switching via a popup overlay.
Built with SolidJS, TypeScript, SCSS, and Webpack.

## Build / Lint / Test Commands

```bash
# Build
npm run build:dev        # Debug build → this checkout's build-dev/
npm run build:prod       # Production build → build-prod_<timestamp>/

# Dev server (watch mode)
npm run start            # webpack watch --env development

# Type check
npm run test:ts          # tsc --noEmit

# Lint
npm run lint             # eslint --ext .ts,.js ./

# Unit tests (mocha + ts-node)
npm test                 # mocha --bail ./src/**/*-test.{js,ts}
# Run a single test file:
npx mocha --require ts-node/register --bail ./src/modules/tabs/tab-registry-test.js

```

## Project Structure

```
src/
├── app/                       # Extension entries, page lifecycle, assembly
│   ├── background.ts
│   ├── content.ts
│   ├── pinch.ts
│   ├── options/                # Full settings tab; no popup preview lifecycle
│   ├── settings/
│   ├── preview/
│   ├── diagnostics/            # Dedicated extension tab, separate from popup lifecycle
│   └── manifest.json
├── ui/                        # Rendering and immediate interaction
│   ├── switcher/
│   ├── settings/
│   ├── preview/
│   ├── diagnostics/            # Local decision timeline, queries, exports and clear
│   ├── components/
│   ├── theme/
│   └── api/                   # Feature clients; preserve synchronous UI behavior
├── modules/                   # Tabs, switcher, ranking, previews, settings, activity
├── platform/                  # Chrome helpers, generic messaging, logging
├── assets/                    # Icons and fonts; published URLs stay unchanged
└── solid-jsx.d.ts
```

Phases A, B1, B2, C1, C2 and C3 were accepted by the user. C2 connects the activity
storage foundation to browser events, predictions and actual popup decisions.
C3 adds diagnostics UI/export. E1 adds explicit-file offline evaluation.
The v2 candidate policy excludes the fixed section from model choices. New history
features, local training and online experiments remain later E work.
`app/services-legacy.ts` is removed. Settings and tab services own initialization
and persistence; `modules/switcher/popup-host.ts` owns content-script readiness.
UI components use `ui/api` and local controllers. Keep selection, locking,
cancellation and animation local; use `modules/ranking/ordering.ts` for ordering.
Permission adapters must call Chrome synchronously within the native click stack.
Production modules must not import app/UI; platform must not import business modules.

## Code Style

### Language & Framework

- **TypeScript** with `strict: true` (tsconfig.json)
- **SolidJS** for UI (JSX via `jsxImportSource: "solid-js"`)
- **SCSS** for styles; content-script uses raw SCSS strings, settings uses CSS modules (`*.module.scss`)

### Imports

- Use relative paths (`../api/tabs`, `../../modules/tabs/contracts`, `./popup-tab`)
- Group: SolidJS → local styles → utilities → types
- Named exports preferred; default exports only for legacy modules

### Naming Conventions

- **Files**: kebab-case (`popup-tab.tsx`, `tab-registry-test.js`)
- **Interfaces**: `I` prefix (`ISettings`, `IProps`, `ITab`)
- **Components**: PascalCase (`PopupTab`, `SettingsForm`)
- **Functions/variables**: camelCase (`selectNextTab`, `isMouseOverCard`)
- **Constants**: UPPER_SNAKE_CASE or camelCase for module-level (`MOUSE_IDLE_DURATION`)
- **CSS classes**: BEM-ish (`tab_selected`, `tab__closeButton`, `tab__pinButton_pinned`)
- **CSS variables**: kebab-case with component prefix (`--tab-height`, `--tab_accent-color`)

### Types

- Prefer `interface` over `type` for object shapes
- Use `chrome.tabs.Tab` directly or alias as `type ITab = chrome.tabs.Tab`
- Avoid `any`; use `unknown` if needed
- Global declarations in `webpack.d.ts` for build-time constants (`DEVELOPMENT`, `PRODUCTION`)

### Components (SolidJS)

- Props interface named `IProps` in the same file
- Destructure store/actions at top of component function
- Place JSX return before helper functions (see popup.tsx pattern)
- Use `classList` for conditional classes, not string concatenation
- Use `Show` and `For` from `solid-js/web` for conditional/list rendering

### Error Handling

- No global error boundary; rely on Chrome extension error reporting
- Use `log()` from `platform/logging/logger` for debug logging
- Guard against undefined with early returns

### Formatting

- Use Prettier on changed files while preserving existing file conventions
- ESLint CLI is retained; no project rule configuration is currently checked in
- No semicolons in some files (mixed style); follow existing file convention
- Double quotes for strings in TypeScript

## Version Numbering

Version in `src/app/manifest.json` follows `MAJOR.MINOR.PATCH`, starting at `0.1.0`:

- Bump the major version for significant releases, the minor version for features, and the patch version for fixes.
- Keep `package.json` and `package-lock.json` aligned with the manifest. Release tags use the same version prefixed with `v`.
- Record user-facing changes for every release in `CHANGELOG.md` under an exact `## vMAJOR.MINOR.PATCH` heading. The workflow uses that section as the release draft body.
- Bump the version for each newly compiled revision delivered for browser testing. Documentation-only changes need no version bump.
- The release workflow creates a GitHub draft. The maintainer publishes it manually.

## Build Output

- `master` in the primary `popup-tab-switcher` checkout contains the accepted infrastructure work. Start future task branches from current `master`; the former `refactor/architecture` worktree is retired.
- `build-dev/` — checkout-local debug output with a dedicated extension ID; removed during cleanup and recreated only by a future debug build
- The former `../popup-tab-switcher-dev/` directory is fully removed. Do not recreate its retired output path; the user removed the debug extension and keeps the stable installation below.
- `/Applications/01-CrhomeExtension/TabPop` — 用户已授予持续授权：今后完成获准的代码更新后，编译并直接更新此原安装目录，作为同一次交付完成，无需再次询问安装确认。2026-10-23 的授权覆盖 20261023.4 及后续常规版本更新。
- 自动交付保留原 manifest 身份 key、扩展 ID、名称和操作图标，不读取、复制或重置已保存的 API Key／配置。可在临时目录编译核对，但核对通过后应立即更新目标目录，不以临时产物作为最终交付或等待第二次确认；不套用 Debug 身份，不创建重复归档。Chrome 的刷新和实际测试始终由用户操作。
- `build-prod_<timestamp>/` — production build and ZIP archive (gitignored)
- Debug builds use the name `Popup Tab Switcher - Debug` and a fixed public manifest key, separate from the stable extension
- Builds never open Chrome or automatically reload extensions; loading and reloading are manual
- Prefer a separate Chrome profile for debug to avoid shortcut and pinch gesture conflicts
- Keep each checkout's dependencies independent; do not share a mutable `node_modules` through symlinks

## Key Patterns

- **Message passing**: feature enums/contracts in `modules/*/contracts.ts`; generic dispatch/transport in `platform/messaging`; registry and handlers in `app/message-handlers.ts`
- **Settings**: `ISettings` interface in `modules/settings/contracts.ts`, pure defaults in `modules/settings/config.ts`, storage/cache in `modules/settings/service.ts`
- **Store**: `createPopupStore()` in `ui/switcher/popup-store.ts` returns reactive state + actions
- **Popup UI**: `popup.tsx` renders, `controller.ts` owns immediate interaction, and `host.tsx` owns Shadow DOM lifecycle
- **Opening**: `modules/switcher/opening-policy.ts` is pure local ownership/locking; backend document snapshots live in `modules/switcher/service.ts`
- **Ordering**: `modules/ranking/ordering.ts` shares slot ranking between backend candidate promotion and local protected-row projection
- **Activity storage**: backend-only `modules/activity`, separate IndexedDB and session identity; never wait for it in popup/gesture paths. 当前采集由 Smart ranking、本地采集或可选历史导入共同启用；清空恢复期间全部暂停。历史导航记录与真实切换分离，v3 两张历史表共享原存储预算；关闭历史导入清除该来源，明确清学习数据禁止自动回导。Preserve explicit event ownership, actual presentation receipts and evidence-based activation outcomes. Keep identity keys private and learning-data clearing separate from settings, provider keys and previews.
- **Diagnostics**: `All settings → Data & diagnostics → Open diagnostics` opens an extension-owned tab. Queries/details/exports/clear accept only its top-level sender; UI never reads IndexedDB. Query pages scan at most 200 decisions, detail responses at most 2 MiB. Exports default to consistent pseudonyms; full local export requires explicit selection. Explicit learning clear records a durable pending marker and preserves credentials/settings/request budgets.
- **SCSS variables**: Theme colors defined in `src/ui/theme/_variables.scss` via mixins

## Settings surfaces

- 从 20261029.2 起，工具栏图标点击恢复 `settings/index.html` 快捷设置，`options/index.html` 为完整配置页。唯一自定义快捷键 `next` 通过 commands.onCommand 呼出浮窗，macOS 默认 Option+Space；浏览器自带 `_execute_action` 打开快捷设置，保持未分配快捷键。不能为追求快捷键页仅一行而把图标点击改成呼出浮窗。复用既有设置键、控件及 API Save／即时开关边界，分区切换保留 API 草稿。
- Full options pages never open a switcher demo or hold the toolbar popup port. Ordinary settings subscriptions synchronize views; external readback never triggers preview. Dispose subscriptions on teardown.
- Use the shared settings theme and controls for light, dark and Auto. Routing must stay within overview / preferences / smart-ranking / data; update trusted sender checks and tests together when adding routes. Diagnostics access remains separately restricted.
- Browsing overview uses modules/activity/statistics through ui/api/statistics. Query only on the full page, bound indexed reads and response sizes, preserve epoch/permission checks and Diagnostics isolation. Keep history visits, activations and confirmed/current foreground estimates separate; null means unknown. Focus ledger lives in existing meta; atomically seal focus_interval events and use trackingSinceAt to avoid legacy overlap. Checkpoint with alarms only during enabled foreground collection; checkpoint-only wakes must not trigger model prefetch. Restore both collection sources before changing revisions. Bound unverified gaps/session/clock changes; never fabricate metrics, silently enable collection or feed aggregates into ranking.

## Page gesture triggers

- The historical pinch-gesture.js entry and pinch-registration.ts now serve independent pinch/hold settings. Reuse shared permission, document readiness, retry and revocation paths; preserve the registered script ID and entry URL.
- hold-gesture.ts owns the press timer and originating release guard; ui/switcher/hold.ts owns DOM eligibility and temporary event listeners. Default off, 650 ms, bounds 400–1200 ms. Never block ordinary input before a deliberate hold or add polling.
- Page gesture messages contain only the three gesture preferences or a typed pinch/hold source, point and request identity. Check the requested source at backend and popup boundaries; revoke stale requests locally. Diagnostic trigger hold is distinct from pinch and does not change model inputs or the database schema.

## Detached popup actions

- `.card`, `.popup-actions` and its transparent bridge stay siblings under `.overlay`; changing the card's offset parent would break continuous-close anchoring. Treat all three as one safe hover/outside-click region.
- `ui/switcher/action-toolbar-layout.ts` owns pure placement; `action-toolbar.ts` caches it per opening and observes size changes. Choose the opening pointer's side, fall back for space, reserve the third Undo slot, and retain the side on viewport clamping. Do not follow hover/selection or add persistent listeners/polling.
- Keep action buttons24px/icons16px, shared theme/effects and existing motion timing. Screenshot previews reserve all toolbar bounds, including above/below fallback. Remove obsolete footer layout tokens rather than maintaining both layouts.
