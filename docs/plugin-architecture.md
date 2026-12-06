# 墨鉴 · 本地插件架构设计

> 版本：v1（设计稿）
> 范围：仅设计，不修改现有前后端源码；本文档不落地任何代码。
> 前提：插件只在本机开发使用、可信任；不做沙箱、不做远程安装与分发。

---

## 0. 设计目标与总原则

| 目标 | 落地方式 |
| --- | --- |
| 新增功能不改核心文件 | 核心只保留「注册表 + 槽位」，功能以插件形式挂在 hook / 面板槽位上 |
| 一个插件同时扩展两端 | 单个插件目录内同时放 `backend/` 与 `frontend/`，共用一份 `plugin.json` |
| 现有功能零回归 | 先把内核自身改造成「内置插件」，行为与现在逐字节一致，再开放外部加载 |
| 写作体验不被破坏 | 插件 UI 只能挂进右栏槽位与状态栏提示位，禁止弹窗、禁止改正文、禁止自动选中 |
| 插件坏掉不拖垮主流程 | 每个 hook 独立 try/except + 超时 + 熔断，失败只降级该插件 |

三条硬性设计约束（贯穿全文）：

1. **契约不动**：`src/types/api.ts` 的 `Issue`/`Chapter` 等形状与 `docs` 里的 API 契约不得为插件而改；插件类型一律走「注册表 + 兜底解析」。
2. **配置不混**：`server/config.yaml` 是核心配置，插件不得写入；插件配置只读 `plugins/<id>/config.yaml`。
3. **数据不越界**：插件只能写自己的 `plugin_<id>_*` 表；核心表只读。

---

## 1. 现状耦合点与需要抽出的扩展点

### 1.1 后端耦合点

| 位置 | 现状 | 问题 | 需要抽成的扩展点 |
| --- | --- | --- | --- |
| [analysis.py](file:///e:/aiCode/mojian/server/app/services/analysis.py#L22-L170) `run_analysis` | 一条写死的线性管线：重建索引 → 抽取 → 写人物/事实/关系/时间线 → 一致性检查 → 伏笔 → 重复 → 落 issue | 任何新分析能力都要改这个 150 行函数 | `analysis.extract.post`、`analysis.check` 两个 hook；issue 产出统一走 `IssueDraft` 列表 |
| [analysis.py](file:///e:/aiCode/mojian/server/app/services/analysis.py#L151-L153) | 三类 issue 来源硬编码拼接：`_check_consistency` / `_foreshadow_issues` / `_repetition_issues` | 无法插第三方检查规则 | 三者改为「内置 issue 源」，通过同一注册表收集，外部插件走同一条路 |
| [analysis.py](file:///e:/aiCode/mojian/server/app/services/analysis.py#L16) `ISSUE_TYPES` | 类型白名单写死在模块级常量，`_normalize_issues` 直接丢弃未知类型 | 插件自定义类型必然被过滤 | `issue.types` hook + `IssueTypeRegistry`；`_normalize_issues` 校验改为查注册表 |
| [analysis.py](file:///e:/aiCode/mojian/server/app/services/analysis.py#L604-L633) `_save_issues` | 重跑分析时 `DELETE ... WHERE chapter_id=? AND status='open'` | 插件若自己写 issues 表，会被核心清空；若走 hook 则安全 | 明确约定：插件 issue 必须经 `IssueDraft` 进入 `_save_issues`，不直写表 |
| [jobs.py](file:///e:/aiCode/mojian/server/app/jobs.py#L72-L74) | `if job["type"] != "analyze": raise ValueError` | 插件无法注册自己的异步长任务 | `job.type` hook：`(target_id, progress) -> result dict`，并复用 `jobs` 表 |
| [llm.py](file:///e:/aiCode/mojian/server/app/llm.py#L148-L160) | `_client` 模块级单例 + `get_llm()` + `complete_json()`，协议固定为 OpenAI 兼容 `/chat/completions` | 换模型协议、加本地推理、做多模型路由都要改核心 | `llm.provider` hook：`name + factory(settings) -> Provider`，Provider 只需实现 `chat` / `chat_json` / `is_configured` |
| [retrieval.py](file:///e:/aiCode/mojian/server/app/services/retrieval.py#L9-L27) | `hybrid_search` 写死 FTS + 向量 + RRF + 章节多样性 | 无法替换检索策略或加 rerank | `retrieval.strategy` hook（候选源）与 `retrieval.rerank` hook（排序后处理） |
| [content.py](file:///e:/aiCode/mojian/server/app/routers/content.py#L88-L106) | 保存正文后同步重建 FTS/向量 | 插件想响应「保存完成」只能改路由 | `content.saved` 事件 hook（保存后、索引后触发，失败不影响保存返回） |
| [db.py](file:///e:/aiCode/mojian/server/app/db.py#L11-L154) | `SCHEMA` 常量 + `_migrate` 只处理 `timeline_events.evidence_quote` 一列 | 没有版本表，插件无法安全建表/演进 | `plugin_migrations` 版本表 + 插件自带 `migrations/*.sql`，核心只在启动时按序执行 |
| [config.py](file:///e:/aiCode/mojian/server/app/config.py#L54-L97) | `get_settings()` 是 `lru_cache` 的强类型 dataclass，字段固定 | 插件配置无处存放，也不该污染它 | 独立 `PluginConfig`：`plugins/<id>/config.yaml` + 环境变量覆盖，默认值来自 manifest |
| [main.py](file:///e:/aiCode/mojian/server/app/main.py#L16-L28) | lifespan 只做 `init_db` + 重启任务回收 + 启动 job queue | 没有插件装载/卸载生命周期 | lifespan 中插入 `plugin_manager.load_all()` / `shutdown()` |
| [routers/analysis.py](file:///e:/aiCode/mojian/server/app/routers/analysis.py#L17) | `ISSUE_STATUSES` 固定四种 | 插件若引入新状态需改核心 | 本期不开放新状态，仅文档说明 |
| [serializers.py](file:///e:/aiCode/mojian/server/app/serializers.py#L127-L140) | `issue_out` 固定字段 | 插件想加字段只能改核心 | 本期不开放；插件专属数据放自有端点返回 |

### 1.2 前端耦合点

| 位置 | 现状 | 问题 | 需要抽成的扩展点 |
| --- | --- | --- | --- |
| [RightPanel.tsx](file:///e:/aiCode/mojian/src/components/layout/RightPanel.tsx#L14-L35) | `TABS` 常量数组 + `renderTab` 的 `switch` | 加一个 Tab 要同时改三处 | `registerPanelTab()` 注册表；5 个内置 Tab 改为内置插件注册 |
| [useAppStore.ts](file:///e:/aiCode/mojian/src/store/useAppStore.ts#L4) | `PanelTab` 是字符串字面量联合 | 插件 Tab id 不在联合里，`setActiveTab` 类型报错 | `PanelTab = CoreTabId | (string & {})`，对外仍保留核心 id 常量 |
| [EditorPane.tsx](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L36-L58) | `extensions` 常量数组（StarterKit + Placeholder + IssueHighlight） | 插件无法加 Tiptap 扩展 | `registerEditorExtension()` + 启动时聚合 extensions |
| [EditorPane.tsx](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L75-L89) | 2s 自动保存、`pendingRef`、`flushPending` 都内联在组件里 | 插件无法感知「正文变化/保存」且不该碰保存逻辑 | 保存逻辑保持不动；只暴露只读事件 `editor.change`（节流）与 `editor.saved` |
| [EditorPane.tsx](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L170-L186) | Ctrl+S 监听写死在组件 | 插件快捷键无入口 | `registerCommand()`：`{ id, keys, when, run }`，核心统一 keydown 分发 |
| [EditorPane.tsx](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L195-L202) | 点击 `[data-issue-id]` 固定跳审阅 Tab | 插件 issue 类型无法自定义点击行为 | `registerIssueType({ onClick })` 可选覆盖，缺省仍走审阅 Tab |
| [IssueHighlight.ts](file:///e:/aiCode/mojian/src/editor/extensions/IssueHighlight.ts#L99-L137) | 单一 PluginKey，只画 issue 波浪线 | 插件想画自己的标注只能改这个文件 | 新增通用 `registerDecorationSource()`（见 4.3），IssueHighlight 降级为其中一个 source |
| [api.ts](file:///e:/aiCode/mojian/src/services/api.ts#L35-L78) | `MoJianApi` 接口 + `IS_MOCK` 构建期常量 | 插件无法声明自己的 API，也无法感知 mock/真实切换 | `pluginApi.call()` 走 `/api/plugins/{id}`；`IS_MOCK` 保留，插件不参与 mock |
| [types/api.ts](file:///e:/aiCode/mojian/src/types/api.ts#L60-L66) | `IssueType` 联合固定 6 种 | 插件类型不在联合内 | 不改联合；在 `utils/issueMeta.ts` 引入带兜底的 `resolveIssueVisual()` |
| [issueMeta.ts](file:///e:/aiCode/mojian/src/utils/issueMeta.ts#L6-L22) | `Record<IssueType, ...>` 穷尽映射 | 未知 type 取值为 `undefined`，UI 直接崩样式 | 改为注册表 + 默认值兜底（`info` / 原文 type 作为标签） |
| [useIssueStore.ts](file:///e:/aiCode/mojian/src/store/useIssueStore.ts#L79-L121) | 分析编排、节流、签名比对都在 store 里 | 插件无法参与「分析完成」后的刷新 | `registerAnalysisListener()` 只读回调（拿到新 issue 数组） |
| [main.tsx](file:///e:/aiCode/mojian/src/main.tsx#L14-L18) | 同步 render，无异步启动阶段 | 插件加载必须插在 render 前或 render 后渐进 | 先渲染骨架，再 `loadPlugins()`；新 Tab 渐进出现，右栏宽度固定 420px，不影响正文排版 |
| [index.css](file:///e:/aiCode/mojian/src/index.css#L7-L26) | `@theme` 定义全局 token | 插件 CSS 容易污染全局 | 插件根节点 `data-plugin-id` + 强制前缀/`@scope`，核心 token 只读 |

### 1.3 边界结论

- **后端稳定扩展点**：`analysis.check`、`issue.types`、`llm.provider`、`retrieval.strategy`、`content.saved`、`job.type`、`http.router`、配置、迁移。
- **前端稳定扩展点**：右栏 Tab、面板 props、编辑器扩展、命令、标注源、issue 类型注册、插件命名空间 API。
- **明确不开放**：保存链路（2s 自动保存/Ctrl+S）、正文读写、`types/api.ts` 契约、核心表结构、`server/config.yaml`、API Key 读取。

---

## 2. 插件目录与清单

### 2.1 目录结构

```
e:\aiCode\mojian\
├─ src\                      # 核心前端（不新增业务代码，只加插件运行时）
├─ server\app\               # 核心后端（只加 plugins/ 包与路由挂载）
├─ plugins\                  # 插件根目录（新增）
│  ├─ .state.json            # 启用状态覆盖（本地文件，可手改）
│  └─ pov-guard\
│     ├─ plugin.json         # 清单（唯一入口声明）
│     ├─ config.yaml         # 插件配置（可选）
│     ├─ backend\
│     │  ├─ plugin.py        # 后端入口，必须暴露 register(registry)
│     │  └─ migrations\
│     │     └─ 001_init.sql
│     └─ frontend\
│        ├─ index.tsx        # 前端入口，必须暴露 activate(context)
│        ├─ PovPanel.tsx
│        └─ styles.css
└─ docs\plugin-architecture.md
```

约定：
- 插件目录名必须等于 `plugin.json` 的 `id`（正则 `^[a-z][a-z0-9-]{2,39}$`）。
- 后端入口、前端入口缺一不可为空；只做后端能力的插件，前端入口可只导出空 `activate`。
- 所有插件路径解析都基于 `plugins/` 根，禁止 `..` 越界。

### 2.2 清单字段（`plugin.json`）

```json
{
  "id": "pov-guard",
  "name": "视角守卫",
  "version": "0.1.0",
  "apiVersion": 1,
  "minAppVersion": "0.1.0",
  "description": "检测同一场景内人称混用，并在右栏给出分布面板。",
  "author": "local",
  "enabled": true,
  "order": 100,
  "dependencies": {
    "plugins": { "character-heatmap": ">=0.1.0" }
  },
  "backend": {
    "entry": "backend/plugin.py",
    "hooks": ["issue.types", "analysis.check", "http.router"],
    "migrations": "backend/migrations"
  },
  "frontend": {
    "entry": "frontend/index.tsx",
    "styles": ["frontend/styles.css"],
    "panels": [{ "id": "pov-guard", "label": "视角", "order": 60 }]
  },
  "config": {
    "defaults": { "threshold": 2, "severity": "warning" }
  },
  "permissions": ["chapter.read", "issue.write", "db.plugin"]
}
```

字段语义与校验：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 全局唯一，同时是数据库表前缀与 API 命名空间 |
| `version` | 是 | 语义化版本，用于依赖解析与展示 |
| `apiVersion` | 是 | 插件 API 主版本，核心 `PLUGIN_API_VERSION = 1`，不相等即拒绝加载 |
| `minAppVersion` | 否 | 低于核心版本则跳过并给出原因 |
| `enabled` | 否 | 默认 `true`；可被 `.state.json` 覆盖 |
| `order` | 否 | 同层 hook 调用顺序，越小越先；默认 100 |
| `dependencies.plugins` | 否 | `{id: semver range}`，拓扑排序；缺失/被禁用则跳过并标记 `blocked` |
| `backend.hooks` | 否 | **声明用途**：实际注册的 hook 若不在列表内，注册被拒绝（防止插件偷偷挂未知钩子） |
| `backend.migrations` | 否 | 迁移目录；按文件名排序执行 |
| `frontend.entry` | 否 | ESM 模块，导出 `activate(ctx)`，返回清理函数 |
| `frontend.styles` | 否 | 由核心注入 `<link>`，插件不得自行插入全局样式 |
| `config.defaults` | 否 | 与 `config.yaml` 深合并后的默认值 |
| `permissions` | 否 | **文档性**用途（可信任环境不做强制），但 `chapter.read` / `issue.write` / `llm.call` / `db.plugin` 会被运行时按能力开关裁剪 ctx |

### 2.3 启用/禁用与状态

优先级从高到低：

1. 环境变量 `MOJIAN_PLUGINS_DISABLED=pov-guard,xxx`（调试用，最高优先）
2. `plugins/.state.json` → `{ "pov-guard": { "enabled": false } }`
3. `plugin.json` 的 `enabled`

禁用语义：**不加载、不注册、不建表、不迁移**；已有数据保留。重新启用后迁移会补齐。

### 2.4 版本兼容策略

- `apiVersion` 是硬门槛：核心只保证同主版本可用；`1` 期间允许新增可选字段与新增 hook，不删既有签名。
- 破坏性变更（删除 hook、改参数形状）→ `PLUGIN_API_VERSION` 升到 `2`，核心同时支持 `1`/`2` 一个发布周期，`/api/plugins` 返回 `compatible: false` 与原因。
- `minAppVersion` 用于插件侧限制（插件用到新 hook 时自行声明）。

---

## 3. 后端插件 API

### 3.1 新增模块（计划文件，本次不创建）

| 文件 | 职责 |
| --- | --- |
| `server/app/plugins/__init__.py` | 对外导出 `plugin_manager`、`registry` |
| `server/app/plugins/types.py` | `PluginManifest`、`AnalysisContext`、`IssueDraft`、`IssueTypeSpec`、事件 dataclass |
| `server/app/plugins/manifest.py` | 清单解析 + 校验 + 依赖拓扑排序 |
| `server/app/plugins/loader.py` | `importlib.util.spec_from_file_location` 加载 `plugin.py`，异常隔离 |
| `server/app/plugins/registry.py` | hook 注册、优先级、`safe_invoke`、熔断、内置 hook 实现 |
| `server/app/plugins/config.py` | 插件配置合并（defaults ← config.yaml ← 环境变量） |
| `server/app/plugins/db.py` | `plugin_migrations` 表、迁移执行、受限 DB 句柄 |
| `server/app/routers/plugins.py` | `GET /api/plugins`、`POST /api/plugins/{id}/reload`、挂载插件自己的 router |

### 3.2 注册表

```python
# 形态示意，不是最终代码
class PluginRegistry:
    def add_hook(self, kind: str, handler, *, plugin_id: str, priority: int = 100) -> None: ...
    async def invoke(self, kind: str, *args, **kwargs) -> list[Any]:
        """按 priority 顺序调用；单个失败只记录，不影响其余。"""

    def add_issue_type(self, spec: IssueTypeSpec, *, plugin_id: str) -> None: ...
    def add_router(self, router: APIRouter, *, plugin_id: str) -> None: ...
    def add_job_type(self, name: str, handler, *, plugin_id: str) -> None: ...
```

规则：

- 每个 `(kind, plugin_id)` 只允许注册一次；重复注册抛 `PluginRegistrationError`，该插件整体标记失败。
- 同 `kind` 内按 `priority` 升序，同优先级按插件加载顺序（拓扑序）。
- 内核自身的三类 issue 源以 `plugin_id="core"` 注册，享受同一套调用、超时与异常隔离——这是「现有功能不被破坏」的关键：**内部先走一遍插件管线，再开放给外部**。
- 注册表在 `lifespan` 启动阶段构建为不可变视图（`MappingProxyType`），运行期只允许通过显式 reload 替换。

### 3.3 生命周期

```
启动：读 plugins/ → 校验清单 → 拓扑排序 → 过滤禁用/不兼容
      → 执行 plugin_migrations → import 模块 → register(plugin_ctx)
      → 挂载 routers → 标记 ready
请求：路由命中 → 插件 handler
分析：run_analysis → registry.invoke(...)
关闭：on_shutdown（逆序）→ 取消未完成 hook → 关闭插件连接
reload：仅允许在无 running job 时；重新执行 加载 → 迁移 → 注册，旧实例丢弃
```

钩子函数（可选，全部非必填）：

| 钩子 | 签名 | 时机 |
| --- | --- | --- |
| `on_load(ctx)` | `(PluginContext) -> None` | 模块 import 后、register 前 |
| `on_startup(ctx)` | `async (PluginContext) -> None` | 所有插件注册完、app 就绪后 |
| `on_shutdown(ctx)` | `async (PluginContext) -> None` | 服务关闭，逆序执行，超时 5s 后强弃 |

`PluginContext` 提供：`meta`（只读清单）、`config`（只读 Mapping）、`logger`（带插件前缀）、`db`（受限句柄）、`llm`（代理，见 3.7）、`locate`（引文定位）、`app_version`。

### 3.4 Hook 签名（第一批）

```python
# 1) 抽取后处理：可增删改 extraction 结果，返回 None 表示不改
async def analysis_extract_post(ctx: AnalysisContext, extraction: dict) -> dict | None: ...

# 2) 检查规则：返回 0..N 条 issue 草稿
async def analysis_check(ctx: AnalysisContext) -> list[IssueDraft]: ...

# 3) issue 类型声明：必须在 analysis.check 返回该类型前注册
def issue_types() -> list[IssueTypeSpec]: ...

# 4) LLM Provider 工厂
class LLMProvider(Protocol):
    async def chat(self, system: str, user: str, temperature: float | None = None) -> str: ...
    async def chat_json(self, system: str, user: str, retries: int = 1) -> dict: ...
    def is_configured(self) -> bool: ...

def llm_provider(name: str) -> Callable[[LLMProviderConfig], LLMProvider]: ...

# 5) 检索策略：候选源或重排，二者独立注册
async def retrieval_source(ctx: RetrievalContext, query: str) -> list[dict]: ...
async def retrieval_rerank(ctx: RetrievalContext, query: str, hits: list[dict]) -> list[dict]: ...

# 6) 正文保存事件（只读，不可阻断）
async def content_saved(event: ContentSavedEvent) -> None: ...

# 7) 任务类型
async def job_handler(target_id: int, progress: ProgressFn) -> dict: ...

# 8) HTTP 路由
def http_router() -> APIRouter: ...
```

`AnalysisContext` 字段（只读快照，全部为 `dict`/`str` 拷贝，防止插件改到核心状态）：

```python
@dataclass(frozen=True)
class AnalysisContext:
    book_id: int
    chapter: dict            # chapters 行
    content: str
    chapter_no: int
    facts: list[dict]
    characters: list[dict]
    settings: list[dict]
    foreshadows: list[dict]
    chapters: list[dict]
    extraction: Mapping      # merged 抽取结果（只读）
    locate: Callable[[str], tuple[int, int] | None]  # 引文 → (start, end)，失败返回 None
    progress: Callable[[int, str], None]             # 只允许 0..100，核心限幅
```

`IssueDraft`：

```python
@dataclass
class IssueDraft:
    type: str            # 必须已注册；建议 "pluginId.kind" 命名
    severity: str        # error | warning | info
    start_offset: int
    end_offset: int
    excerpt: str
    message: str
    evidence: list[dict] = field(default_factory=list)
```

核心在收集后统一做：范围裁剪 → 空摘录丢弃 → 去重（`type+message+start_offset`）→ 与内置 issue 一起写入 `issues` 表。**插件不直接写 `issues` 表**，从而自动获得「重跑分析时只清 open 条目」的现有语义。

### 3.5 异常隔离

```python
async def safe_invoke(kind, plugin_id, handler, *args, timeout: float = 20.0):
    if breaker.is_open(plugin_id, kind):
        return None
    try:
        return await asyncio.wait_for(_maybe_await(handler(*args)), timeout)
    except asyncio.TimeoutError:
        breaker.record(plugin_id, kind, "timeout")
        logger.warning(...)
    except Exception:
        breaker.record(plugin_id, kind, "error")
        logger.exception(...)
    return None
```

- 超时：`analysis.check` 单插件 20s；`analysis.extract.post` 10s；`content.saved` 5s；`retrieval.*` 3s。数值集中在 `plugins/registry.py` 常量，可按 hook 配置。
- 熔断：同一 `(plugin, hook)` 连续失败 3 次 → 该 hook 本次进程内跳过，状态置 `degraded`；`/api/plugins` 暴露原因。
- 失败不影响主流程：分析任务仍 `done`，`result` 中追加 `plugin_failures: [{plugin, hook, reason}]`（新增字段，向后兼容）。
- 插件在 `register()` 里抛异常 → 整个插件 `failed`，不注册任何东西，核心照常启动。

### 3.6 配置读取

```yaml
# plugins/pov-guard/config.yaml
threshold: 3
severity: warning
```

合并顺序（后者覆盖前者）：`manifest.config.defaults` → `config.yaml` → 环境变量 `MOJIAN_PLUGIN_POV_GUARD_THRESHOLD`（id 中 `-` 转 `_`，全大写）。

- `ctx.config` 是只读 Mapping；插件要热改配置，走自己的 `/api/plugins/{id}/config`（可选能力，默认不提供）。
- 插件**不读** `server/config.yaml`，也拿不到 `llm.api_key`；需要模型能力时用 `ctx.llm.call()` 代理。

### 3.7 LLM 能力代理（不泄露 key）

```python
# 插件看到的接口
await ctx.llm.call(system=..., user=..., temperature=0.2)     # -> str
await ctx.llm.call_json(system=..., user=...)                 # -> dict
ctx.llm.is_configured()                                       # -> bool
```

- 默认走核心当前 provider（`get_settings().llm`）。
- 插件若通过 `llm.provider` 注册了新 provider，可在自己的代码里直接实例化并自持配置；核心只负责在 `llm.provider` 里选中哪个作为全局默认（由**核心配置**决定，插件不能抢占默认）。
- 插件日志、异常信息、HTTP 响应里不得出现 `api_key`；核心的 `safe_invoke` 在记录异常时对形如 `sk-...` 的串做脱敏。

### 3.8 数据表与迁移责任

新增核心表：

```sql
CREATE TABLE IF NOT EXISTS plugin_migrations(
    plugin_id TEXT NOT NULL,
    version   TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY(plugin_id, version)
);
```

插件侧规则：

1. 表名必须是 `plugin_<id_with_underscores>_*`，由 `ctx.db.plugin_table("events")` 自动加前缀，禁止裸表名。
2. 迁移文件 `NNN_name.sql`，按文件名排序；每个文件在独立事务中执行；执行成功写 `plugin_migrations`。已应用的跳过。
3. 迁移**只能新建/增列**；删表、删列、改类型需人工确认（文档层面禁止，可加校验：迁移文本包含 `DROP TABLE` / `DROP COLUMN` 时拒绝执行并报错）。
4. 卸载插件：默认**保留数据**；显式删除走单独的管理命令（本期不做 UI）。
5. 核心不读插件表；插件若要参与分析，结果必须经 `IssueDraft` 或自己的 API 返回。

受限 DB 句柄能力：

```python
ctx.db.query(sql, params)          # 只允许 SELECT，且只允许核心表白名单
ctx.db.plugin_table(name)          # 返回 "plugin_pov_guard_name"
ctx.db.transaction()               # 只允许操作 plugin_ 前缀表（执行前校验 SQL）
```

### 3.9 路由挂载

- `main.py` 只新增一行：`app.include_router(plugins_router, prefix="/api")`。
- 插件路由统一挂在 `/api/plugins/{plugin_id}` 下，由核心在启动时 `include_router(router, prefix=f"/api/plugins/{pid}")`。
- 核心路由与插件路由冲突时核心优先；`/api/plugins/*` 是保留前缀。

---

## 4. 前端插件 API

### 4.1 新增模块（计划文件，本次不创建）

| 文件 | 职责 |
| --- | --- |
| `src/plugins/types.ts` | `PluginManifest`、`FrontendPluginContext`、各 Contribution 类型 |
| `src/plugins/registry.ts` | 注册表：面板、编辑器扩展、命令、issue 类型、标注源 |
| `src/plugins/loader.ts` | 拉取 `/api/plugins` → 动态 import → `activate(ctx)` |
| `src/plugins/runtime.tsx` | `PluginErrorBoundary`、`PluginRoot`（样式隔离容器）、`usePluginContributions` |
| `src/plugins/api.ts` | `pluginApi(id).call(path, init)` |
| `src/plugins/slots/RightPanelSlots.tsx` | 右栏槽位渲染（含内置 Tab） |
| `src/plugins/builtin/*.tsx` | 把现有 5 个 Tab 改成内置插件注册 |

### 4.2 注册方式

```ts
export interface FrontendPluginContext {
  id: string
  meta: PluginManifest

  // 右栏 Tab：唯一合法的面板入口
  registerPanelTab(tab: {
    id: string
    label: string
    icon: LucideIcon
    order?: number          // 默认 100，内置为 10..50
    component: ComponentType<PanelProps>
  }): Disposable

  // 编辑器扩展：工厂函数，避免多实例共享状态
  registerEditorExtension(factory: () => Extension): Disposable

  // 命令 / 快捷键：只在「非编辑输入框聚焦」时触发
  registerCommand(cmd: {
    id: string
    keys: string[]          // 例如 ['Mod-Alt-P']
    when?: 'editor' | 'global'
    run: (args: CommandArgs) => void | Promise<void>
  }): Disposable

  // issue 类型外观：不注册时用兜底样式
  registerIssueType(spec: {
    id: string              // 必须与后端一致
    label: string
    visual?: 'error' | 'warning' | 'info' | 'foreshadow'
    onClick?: (issue: Issue) => void
  }): Disposable

  // 只读数据与受控动作
  api: { call<T>(path: string, init?: RequestInit): Promise<T> }
  ui: {
    openTab(tabId: string): void
    jumpToText(chapterId: string, start: number, end: number, excerpt?: string): void
    notify(message: string): void   // 只进状态栏，不弹窗
  }

  // 插件自有状态：隔离、卸载即销毁
  createStore<T extends object>(initial: T): PluginStore<T>
}

export interface PanelProps {
  bookId: string | null
  chapterId: string | null
  chapter: Chapter | null
  issues: Issue[]          // 当前章节快照
  api: FrontendPluginContext['api']
  ui: FrontendPluginContext['ui']
}
```

内置 5 个 Tab 的改造方式：`RightPanel.tsx` 的 `TABS`/`renderTab` 删除，改为 `registry.panels()` 排序渲染；`useAppStore` 的 `activeTab` 初值仍为 `'review'`，若 `'review'` 不在（极端情况）则回落到第一个面板。

### 4.3 编辑器扩展与标注

- `EditorPane.tsx` 的 `extensions` 常量改为 `buildExtensions()`：`[...coreExtensions, ...registry.editorExtensions()]`。
- 通用标注源（避免插件改 `IssueHighlight`）：

```ts
registerDecorationSource({
  id: 'pov-guard-marks',
  key: new PluginKey('povGuardMarks'),
  build: (doc, ctx) => Decoration[],   // 纯函数，禁止 dispatch
})
```

- 约束：`build` 必须是纯函数；插件只能通过自己的 `ctx` 数据触发重建，不能直接 `editor.commands.*` 改正文。
- 若插件确实需要 Tiptap 命令（例如只读高亮），走 `registerEditorExtension` 自己维护 ProseMirror 插件，仍禁止 `insertContent`/`replaceWith` 类写操作（代码评审 + 文档约束；可信环境不做运行时拦截）。

### 4.4 插件能访问的状态边界

| 层级 | 能做什么 | 不能做什么 |
| --- | --- | --- |
| L0 只读 | `PanelProps` 的 book/chapter/issues 快照；`api.call` 拿自己的数据 | 直接 `useBookStore.setState`、订阅别人的内部 ref |
| L1 受控动作 | `ui.openTab`、`ui.jumpToText`、`ui.notify` | 改 `activeTab` 之外的核心 store、改正文、改选区 |
| L2 自有命名空间 | 自有 store（`createStore`）、自有后端表、自有路由 | 读写核心表、读写 `server/config.yaml`、拿 API key |
| 禁止 | 全局 DOM 操作、`document.body` 挂载、全局 CSS、弹窗/`alert`、自动 focus 抢焦点 | — |

实现方式：`PanelProps` 与 `ui` 都是显式构造的窄接口，不把 store 实例交给插件；`api` 只在 `/api/plugins/{id}` 前缀内拼接路径（防止插件打核心写接口）。

### 4.5 动态加载

**方案 A（第一期采用）**：Vite 构建期 glob + 运行期动态 import。

```ts
const modules = import.meta.glob('/plugins/*/frontend/index.tsx')  // 不 eager
const enabled = await fetch(`${API_BASE}/api/plugins`).then(r => r.json())
for (const p of enabled.filter(p => p.enabled && p.compatible)) {
  const loader = modules[`/plugins/${p.id}/frontend/index.tsx`]
  if (!loader) continue
  const mod = await loader()
  mod.activate?.(createContext(p))
}
```

- 优点：支持 TS/TSX、HMR、类型检查；禁用插件不会进入首屏包。
- 缺点：新增插件需要 Vite 重新扫描（dev 下自动，生产需 rebuild）。
- 这是本地单机工具，可接受。

**方案 B（备选，后续）**：后端 `StaticFiles` 挂 `plugins/<id>/frontend/dist`，前端 `import(/* @vite-ignore */ url)`。免构建热插拔，但只接受浏览器原生 ESM（不能直接写 TSX），且需要插件自己打包。作为「不想动核心打包」的逃生通道写进文档，第一期不做。

加载时序：

1. `main.tsx` 同步 render 骨架（左栏/编辑区/右栏/状态栏）。
2. `loadPlugins()` 异步执行；每加载成功一个插件，注册表 `notify()` → 右栏 Tab 逐个出现。
3. 右栏宽度固定 420px，Tab 增加只压缩 Tab 自身宽度，**不影响编辑区宽度与正文排版**。
4. 插件加载失败：只记录，右栏不出现该 Tab；状态栏不主动提示（低干扰），在 `/api/plugins` 与设置入口可见。

### 4.6 样式隔离

- 每个插件面板渲染在 `<div class="mj-plugin-root" data-plugin-id="pov-guard">` 内。
- `frontend.styles` 由核心注入 `<link rel="stylesheet" data-plugin-css="pov-guard">`，卸载时移除。
- 规则（文档 + 脚手架模板保证）：
  1. 选择器必须以 `.mj-plugin-root[data-plugin-id="<id>"]` 开头，或使用 `@scope`。
  2. 禁止 `:root` / `html` / `body` / `*` / `.mojian-prose` / `.issue-mark` 选择器。
  3. 禁止 `!important` 覆盖核心 token。
  4. 配色优先用核心 token（`--bg` `--panel` `--ink` `--border` `--muted` `--hover` `--error` `--warning` `--info` `--foreshadow`），保证明暗主题自动跟随。
- 插件面板外层再加 `PluginErrorBoundary`：渲染异常只让该面板显示「插件不可用」，不影响其他 Tab 与编辑器。

---

## 5. 最小示例插件：`pov-guard`（视角守卫）

能力：检测同一段落内第一人称与第三人称混用 → 后端产出一条自定义 issue（`pov_guard.person_shift`）；前端注册该 issue 的外观，并新增「视角」面板展示本章每段的人称分布，点击可跳转正文。

### 5.1 清单

```json
{
  "id": "pov-guard",
  "name": "视角守卫",
  "version": "0.1.0",
  "apiVersion": 1,
  "enabled": true,
  "order": 60,
  "backend": {
    "entry": "backend/plugin.py",
    "hooks": ["issue.types", "analysis.check", "http.router"]
  },
  "frontend": {
    "entry": "frontend/index.tsx",
    "styles": ["frontend/styles.css"],
    "panels": [{ "id": "pov-guard", "label": "视角", "order": 60 }]
  },
  "config": { "defaults": { "threshold": 2, "severity": "warning" } },
  "permissions": ["chapter.read", "issue.write"]
}
```

### 5.2 后端入口（骨架）

```python
# plugins/pov-guard/backend/plugin.py
from fastapi import APIRouter, Query

from app.plugins.types import IssueDraft, IssueTypeSpec, AnalysisContext
from app.plugins.db import plugin_db

ISSUE_TYPE = "pov_guard.person_shift"

FIRST_PERSON = ("我", "我们", "咱", "咱们")
THIRD_PERSON = ("他", "她", "它", "他们", "她们")


def register(registry):
    registry.add_issue_type(
        IssueTypeSpec(id=ISSUE_TYPE, label="人称混用", default_severity="warning", visual="info")
    )
    registry.add_hook("issue.types", issue_types)
    registry.add_hook("analysis.check", check_person_shift)
    registry.add_hook("http.router", http_router)


def issue_types() -> list[IssueTypeSpec]:
    return [IssueTypeSpec(id=ISSUE_TYPE, label="人称混用", default_severity="warning", visual="info")]


async def check_person_shift(ctx: AnalysisContext) -> list[IssueDraft]:
    threshold = int(ctx.config.get("threshold", 2))
    severity = str(ctx.config.get("severity", "warning"))
    issues: list[IssueDraft] = []
    for paragraph in _paragraphs_with_offsets(ctx.content):
        first = sum(paragraph["text"].count(word) for word in FIRST_PERSON)
        third = sum(paragraph["text"].count(word) for word in THIRD_PERSON)
        if first < threshold or third < threshold:
            continue
        issues.append(
            IssueDraft(
                type=ISSUE_TYPE,
                severity=severity,
                start_offset=paragraph["start"],
                end_offset=paragraph["end"],
                excerpt=paragraph["text"][:300],
                message=f"本段同时出现第一人称（{first} 处）与第三人称（{third} 处），请确认视角是否统一。",
            )
        )
    return issues


def http_router() -> APIRouter:
    router = APIRouter(tags=["plugin:pov-guard"])

    @router.get("/paragraphs")
    def paragraphs(chapter_id: int = Query(...)) -> list[dict]:
        """面板数据源：只读核心 chapters 表，由受限句柄保证。"""
        row = plugin_db.query_one("SELECT content FROM chapters WHERE id = ?", (chapter_id,))
        if not row:
            return []
        return [
            {**item, "first": _count_first(item["text"]), "third": _count_third(item["text"])}
            for item in _paragraphs_with_offsets(row["content"] or "")
        ]

    return router
```

要点：
- 偏移由插件自己算（段落切分是纯文本操作，与核心「纯文本偏移」语义一致）；若用引文定位，应优先用 `ctx.locate(quote)`。
- 面板数据走 `/api/plugins/pov-guard/paragraphs`，不新增核心端点。
- `plugin_db.query_one` 只允许 SELECT 核心表；写操作只允许 `plugin_pov_guard_*`。

### 5.3 前端入口（骨架）

```tsx
// plugins/pov-guard/frontend/index.tsx
import type { FrontendPluginContext, PanelProps } from '@/plugins/types'
import { PovPanel } from './PovPanel'
import './styles.css'

export function activate(ctx: FrontendPluginContext) {
  ctx.registerIssueType({
    id: 'pov_guard.person_shift',
    label: '人称混用',
    visual: 'info',
    onClick: (issue) => ctx.ui.jumpToText(issue.chapter_id, issue.start_offset, issue.end_offset, issue.excerpt),
  })

  ctx.registerPanelTab({
    id: 'pov-guard',
    label: '视角',
    icon: Eye,
    order: 60,
    component: PovPanel,
  })

  return () => {
    /* 可选清理：定时器、订阅 */
  }
}
```

```tsx
// plugins/pov-guard/frontend/PovPanel.tsx
import { useEffect, useState } from 'react'
import type { PanelProps } from '@/plugins/types'

export function PovPanel({ chapterId, issues, api, ui }: PanelProps) {
  const [rows, setRows] = useState<{ start: number; text: string; first: number; third: number }[]>([])

  useEffect(() => {
    if (!chapterId) return setRows([])
    let alive = true
    void api.call(`/paragraphs?chapter_id=${chapterId}`).then((data) => {
      if (alive) setRows(data as typeof rows)
    })
    return () => {
      alive = false
    }
  }, [chapterId, api])

  return (
    <div className="pov-panel">
      {rows.map((row) => {
        const mixed = row.first >= 2 && row.third >= 2
        return (
          <button key={row.start} onClick={() => ui.jumpToText(chapterId!, row.start, row.start + row.text.length, row.text)}>
            <span>{mixed ? '人称混用' : '一致'}</span>
            <span>{row.text.slice(0, 40)}</span>
          </button>
        )
      })}
    </div>
  )
}
```

```css
/* plugins/pov-guard/frontend/styles.css */
.mj-plugin-root[data-plugin-id='pov-guard'] .pov-panel { padding: 12px; color: var(--ink); }
.mj-plugin-root[data-plugin-id='pov-guard'] .pov-panel button { width: 100%; text-align: left; }
```

### 5.4 一次分析里发生了什么

```
保存正文 → 触发分析 job
  → run_analysis
     → 内置 issue 源（一致性 / 伏笔 / 重复）
     → registry.invoke("analysis.check")  ← pov-guard 在此追加 IssueDraft
     → 核心统一校验：type 已注册、偏移裁剪、去重
     → _save_issues 写入 issues 表
  → 前端轮询结束 → useIssueStore 刷新
     → IssueHighlight 画波浪线（用注册表里的 visual=info）
     → 点击标注 → 默认跳审阅 Tab；pov-guard 覆盖为直接跳正文
     → 「视角」面板按需拉 /api/plugins/pov-guard/paragraphs
```

---

## 6. 分阶段迁移计划

### 第一阶段：内核自插件化（不改任何行为，先证明管线可插拔）

1. 新增 `server/app/plugins/types.py` / `registry.py`（无外部加载逻辑）。
2. 把 `analysis.py` 中三类 issue 源改为以 `plugin_id="core"` 注册到注册表：
   - `_check_consistency` → `analysis.check`
   - `_foreshadow_issues` → `analysis.check`
   - `_repetition_issues` → `analysis.check`
   - `ISSUE_TYPES` 常量 → `issue.types` 注册表 + 保留常量做初始值
3. `run_analysis` 改为：`builtin issues + registry.invoke("analysis.check")` 合并，再走原 `_save_issues`。
4. 前端把 `RightPanel` 的 `TABS`/`renderTab` 改为注册表，5 个 Tab 用内置插件注册（行为、顺序、图标、宽度完全保持）。
5. `issueMeta.ts` 增加 `resolveIssueVisual()` 兜底（未知 type → `info`，标签回落为原文 type），现有 6 种映射不变。

**验收标准**：`server/tests` 全绿；对同一 fixture 章节跑分析，issue 的 `type/severity/start_offset/end_offset/message` 列表与改造前完全一致（新增快照测试）；前端 5 个 Tab 的渲染与交互零差异。

### 第二阶段：后端加载器 + 检查规则 hook（第一个外部插件跑通）

1. `manifest.py` / `loader.py` / `config.py` / `db.py`（`plugin_migrations`）/ `routers/plugins.py`。
2. `main.py`：lifespan 里 `plugin_manager.load_all()`；挂 `/api/plugins`。
3. 开放 hook：`issue.types`、`analysis.check`、`http.router`。
4. `_normalize_issues` / `_save_issues` 的类型校验改查注册表。
5. 落地 `plugins/pov-guard` 后端 + `server/tests/test_plugins.py`。

**验收标准**：禁用/启用插件只影响本次 issue 结果；插件抛异常/超时后主分析仍 `done`，`plugin_failures` 有记录；`/api/plugins` 能列出 `enabled/compatible/degraded` 与原因。

### 第三阶段：前端面板与加载（插件双端闭环）

1. `src/plugins/*` 运行时 + `RightPanelSlots` 接入。
2. `main.tsx` 插入 `loadPlugins()`（渐进式，不阻塞首屏）。
3. `PanelProps`、`PluginErrorBoundary`、样式隔离容器。
4. `registerIssueType` 与 `resolveIssueVisual` 打通。
5. 落地 `plugins/pov-guard` 前端。

**验收标准**：插件面板出现不影响编辑区宽度与正文；面板抛错只坏自己；禁用插件后其 Tab 与标注样式全部消失、核心功能不变；明暗主题下插件配色正确。

### 第四阶段：模型与检索扩展

1. `llm.provider`：先支持「多 provider 并存 + 核心配置选择」，不做插件抢占默认。
2. `retrieval.source` / `retrieval.rerank`：先接一个 rerank 示例（纯本地规则，不引入新依赖）。
3. `job.type`：复用 `JobQueue`，开放长任务。
4. `content.saved`。

**验收标准**：切换 provider 后 `test_llm_config.py` 语义不变；检索结果与现状在 `vector_enabled=false` 时一致；插件任务失败不影响分析任务队列。

### 第五阶段（可选）：编辑器扩展与命令

1. `registerEditorExtension` / `registerCommand` / `registerDecorationSource`。
2. 明确「只读标注可以，写正文禁止」的评审清单。

### 测试策略

| 层级 | 手段 | 覆盖点 |
| --- | --- | --- |
| 后端单测 | `pytest`（沿用 `server/tests/conftest.py` 的临时库） | 清单校验、拓扑排序、禁用、版本不兼容、注册表去重、迁移幂等 |
| 后端隔离 | 故障注入插件（每个 hook 各抛一次 / sleep 超时） | 主流程不受影响、熔断生效、`plugin_failures` 正确 |
| 后端回归 | 快照对比（改造前后 issue 列表 + 任务 result） | 「行为零变化」这一硬指标 |
| 契约测试 | 测试用插件 `tests/fixtures/plugins/echo/` | hook 签名、`IssueDraft` 校验、路由挂载、`ctx.config` 合并 |
| 前端单测 | 注册表纯函数测试（需引入 vitest，单独确认依赖变更） | 面板排序/去重/卸载、`resolveIssueVisual` 兜底、命令分发 |
| 前端集成 | 浏览器手工冒烟（开/关插件各跑一遍） | Tab 出现/消失、面板报错隔离、主题、跳转定位 |
| 兼容性 | 每次改 hook 签名跑全部 fixture 插件 | `apiVersion` 策略有效 |

### 回滚策略

- 环境变量 `MOJIAN_PLUGINS=off`：后端跳过全部外部插件加载（内核注册表仍在，行为等同改造前）。
- 前端 `VITE_PLUGINS=off`：不拉 `/api/plugins`，只渲染内置 Tab。
- 两个开关互相独立，任一可单独关闭。

---

## 7. 风险与取舍

| 风险 | 影响 | 取舍与对策 |
| --- | --- | --- |
| `IssueType` 是冻结联合类型 | 插件新类型在 TS 侧不在联合内，`Record` 映射取到 `undefined`，样式崩 | **不改契约**：`Issue` 的 `type` 保持 `IssueType`（运行期以字符串承载），新增 `resolveIssueVisual()` 兜底；插件类型命名强制 `pluginId.kind`，避免与未来核心类型冲突 |
| 重跑分析会重建 open issue | 插件若自建 issue 存储会与核心不一致；若依赖 issue id 会失效（既有已知问题） | 插件 issue 统一经 `IssueDraft` 落核心表，天然共享「只清 open」语义；文档明确禁止按 id 持久化，改用 `type+offsets+message` 签名 |
| 插件必须与核心同进程 | 插件异常可能影响 API 进程 | 每 hook 超时 + 熔断 + 兜底异常处理；插件注册阶段失败只损失自身；不引入子进程（本地工具，复杂度不值） |
| 热更新能力有限 | 后端改代码需重启；前端 HMR 仅 dev | 明确「热更新 = 前端 dev HMR + 后端 `reload` 接口（无运行中任务时）」，不做运行时代码替换；换取确定性与可调试性 |
| 动态 import 与构建方式绑定（方案 A） | 新增插件需 Vite 重新扫描；生产需 rebuild | 接受：本地单机、插件数量少；保留方案 B（后端静态托管 + 原生 ESM）作为逃生通道 |
| 无沙箱 | 插件可执行任意 Python/JS，能读本机文件 | 用户已明确「可信任、不做沙箱」；仍做**最小权限面**：不发 key、不给核心表写权限、不给 store setter、`ctx.db` 只放行白名单；异常信息脱敏 |
| 插件 UI 破坏「低干扰/不弹窗」体验 | 出现弹窗、抢焦点、正文跳动 | 只提供右栏槽位 + 状态栏 `notify`；不提供 modal/toast API；面板容器内渲染，加载是异步渐进但不改编辑区宽度；评审清单列为硬性要求 |
| 配置文件双份 | 插件配置与核心配置漂移 | 插件配置独立在 `plugins/<id>/config.yaml`，核心 `server/config.yaml` 不动；`ctx.config` 只读，来源可追溯 |
| 迁移误删数据 | 插件迁移执行 `DROP` 导致数据丢失 | 迁移文本静态校验，出现 `DROP TABLE`/`DROP COLUMN` 拒绝执行；迁移只允许新增；卸载默认删表需人工命令 |
| hook 增加分析耗时 | 单章分析变慢，影响心流 | 每 hook 超时（3–20s 分级）+ 全插件总预算；`analysis.check` 在 LLM 检查之后串行执行，慢插件不阻塞进度条推进（进度回调按核心阶段汇报） |
| 前端插件面板拉数据过频 | 切章时并发请求打爆后端 | `PanelProps` 变化才触发；面板默认懒加载（首次打开 Tab 才挂载，沿用现有 `visited` 机制）；`api.call` 由插件自行做 `alive` 取消 |
| 依赖解析复杂 | 插件互相依赖导致加载失败 | 只支持「插件 → 插件」单向声明 + 拓扑排序；缺依赖 → `blocked` 并给出原因；不支持循环依赖（检测到直接拒绝） |

### 明确不做的事

- 不做远程插件市场、不做签名校验、不做进程/权限沙箱。
- 不开放新 issue 状态、不改 `issue_out` 形状、不改 `types/api.ts`。
- 不让插件参与「保存 → 分析」的链路控制（节流、轮询、自动触发仍由核心独占）。
- 不提供全局弹窗、全局快捷键抢占、正文写入 API。

---

## 附录 A：第一期改动清单（人工确认后再动手）

> 以下为设计落地时需要触碰的核心文件，仅列清单，本次不修改。

后端：

- `server/app/main.py`：lifespan 加载插件、挂 `/api/plugins` 路由（+2 行）
- `server/app/services/analysis.py`：issue 源改为注册表调用、类型校验查注册表（局部重构，行为不变）
- `server/app/db.py`：新增 `plugin_migrations` 表（新增一张表，不动现有表）
- 新增 `server/app/plugins/*`、`server/app/routers/plugins.py`
- `server/tests/` 新增插件相关测试（不改现有测试断言）

前端：

- `src/components/layout/RightPanel.tsx`：`TABS`/`renderTab` → 注册表渲染
- `src/store/useAppStore.ts`：`PanelTab` 放宽为 `string` 兼容，保留核心 id 常量
- `src/utils/issueMeta.ts`：新增 `resolveIssueVisual()` / `resolveIssueLabel()` 兜底
- `src/editor/EditorPane.tsx`：`extensions` → `buildExtensions()`（第一期可只做空聚合）
- `src/main.tsx`：插入 `loadPlugins()`（由 `VITE_PLUGINS` 控制）
- 新增 `src/plugins/*`
- `vite.config.ts`：如需 `@` 别名与 `plugins` 目录白名单，加 alias（不改构建产物结构）

明确不动：

- `server/config.yaml`
- `src/types/api.ts`
- 保存链路（2s 自动保存 / Ctrl+S / `flushPending`）
- `src/editor/extensions/IssueHighlight.ts` 现有行为（第一期只做扩展点预留，不重写）
- `src/services/adapters.ts` 的契约映射
