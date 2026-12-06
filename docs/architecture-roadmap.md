# 墨鉴 · 架构审计与优化路线图

> 审计基线：`e6d33cc`（章节保存乐观锁 + 插件内核自插件化）
> 审计范围：`src/`、`server/app/`、`plugins/`、`docs/plugin-architecture.md`
> 审计方式：逐文件阅读 + 实际运行 `uv run pytest -q`（71 passed）、`npm run typecheck`、`npm run build`
> 约束：本文只做审计与规划，不修改源码、不修改 `server/config.yaml`、不复述任何密钥

## 0. 结论摘要

项目已经具备可运行的双端插件内核：后端把一致性检查、伏笔、重复检测统一注册为 `plugin_id="core"` 的 hook，前端把 5 个 Tab 改为注册表面板，示例插件 `sample-paragraph` 能前后端闭环。后端 71 项测试全部通过，前端类型检查与生产构建通过。

但当前最需要处理的不是“再加功能”，而是四个边界问题：

1. **保存链路正确性**：切章、冲突、并发保存、索引失败四类场景存在真实的覆盖/误报冲突风险；
2. **插件执行隔离**：注册表只有异常捕获，没有超时与熔断，单个插件可以拖死唯一的任务 worker；
3. **Schema 演进**：数据库没有版本号，迁移只有启动时一条 `ALTER`，插件表和后续数据模型没有安全落点；
4. **契约漂移**：`types/api.ts` 契约冻结，但前后端映射全靠手写适配层，且没有契约快照测试与前端自动化测试。

建议第一迭代只做这四项 P0，不碰插件市场、不碰 UI 大改、不碰编辑器重写。

---

## 1. 现状评估

### 1.1 后端分层与真实耦合

| 层 | 主要文件 | 现状 | 评价 |
| --- | --- | --- | --- |
| 路由层 | [content.py](file:///e:/aiCode/mojian/server/app/routers/content.py)、[analysis.py](file:///e:/aiCode/mojian/server/app/routers/analysis.py)、[knowledge.py](file:///e:/aiCode/mojian/server/app/routers/knowledge.py)、[plugins.py](file:///e:/aiCode/mojian/server/app/routers/plugins.py) | 路由很薄，直接调用 `db` 与服务函数；无独立 repository | 本地单机工具可接受，但路由层承担了保存、索引、任务触发的编排 |
| 服务层 | [analysis.py](file:///e:/aiCode/mojian/server/app/services/analysis.py)、[knowledge.py](file:///e:/aiCode/mojian/server/app/services/knowledge.py)、[retrieval.py](file:///e:/aiCode/mojian/server/app/services/retrieval.py)、[qa.py](file:///e:/aiCode/mojian/server/app/services/qa.py)、[vectors.py](file:///e:/aiCode/mojian/server/app/services/vectors.py)、[embeddings.py](file:///e:/aiCode/mojian/server/app/services/embeddings.py) | 业务逻辑集中，但服务之间直接互相 import；部分服务自己 import 全局 `db` | 分层清晰，但“服务 → 全局注册表/全局连接”的隐式依赖较重 |
| 基础设施 | [db.py](file:///e:/aiCode/mojian/server/app/db.py)、[config.py](file:///e:/aiCode/mojian/server/app/config.py)、[llm.py](file:///e:/aiCode/mojian/server/app/llm.py)、[jobs.py](file:///e:/aiCode/mojian/server/app/jobs.py) | 单 SQLite 连接 + `RLock`；`lru_cache` 配置；LLM provider 注册表；asyncio 单 worker 任务队列 | 简洁，但全局状态多，测试与 reload 需要额外小心 |
| 插件内核 | [manager.py](file:///e:/aiCode/mojian/server/app/plugins/manager.py)、[registry.py](file:///e:/aiCode/mojian/server/app/plugins/registry.py)、[manifest.py](file:///e:/aiCode/mojian/server/app/plugins/manifest.py)、[config.py](file:///e:/aiCode/mojian/server/app/plugins/config.py)、[types.py](file:///e:/aiCode/mojian/server/app/plugins/types.py) | 清单校验、目录扫描、模块加载、hook/类型/路由注册 | 第一阶段目标已达成，但生命周期、迁移、超时、权限声明尚未落地 |

一个容易被忽略的耦合：**核心 hook 是在模块 import 时注册的**。`analysis.py` 末尾注册三类 issue 源与 issue 类型，`content.py` 末尾注册 `content.saved` 的 reindex，`retrieval.py` 末尾注册 FTS/向量/融合 hook，`llm.py` 末尾注册 `openai-compatible` provider，`jobs.py` 末尾注册 `analyze` job 类型。见 [analysis.py#L692-L714](file:///e:/aiCode/mojian/server/app/services/analysis.py#L692-L714)、[content.py#L143-L150](file:///e:/aiCode/mojian/server/app/routers/content.py#L143-L150)、[retrieval.py#L114-L125](file:///e:/aiCode/mojian/server/app/services/retrieval.py#L114-L125)、[llm.py#L173](file:///e:/aiCode/mojian/server/app/llm.py#L173)、[jobs.py#L112-L114](file:///e:/aiCode/mojian/server/app/jobs.py#L112-L114)。

这意味着：

- 导入顺序是隐式契约。测试里 `PluginRegistry()` 新实例不会自动带上 core hook，只有全局 `plugin_registry` 有；当前测试通过是因为 `from app...` 触发了模块 import。
- 未来做“插件 reload”时，不能简单重新 import 核心模块，否则重复注册会直接抛错；必须先明确“核心注册只在进程启动时发生一次”。

### 1.2 数据访问与迁移

**连接模型**：全局单连接 `_conn`，`check_same_thread=False`，所有读写通过 `RLock` 串行化；`transaction()` 在锁内 `commit/rollback`。见 [db.py#L164-L236](file:///e:/aiCode/mojian/server/app/db.py#L164-L236)。

**Schema 模型**：`SCHEMA` 常量包含全部核心表，`_connect()` 每次新建连接都 `executescript(SCHEMA)`，然后调用 `_migrate()`。`_migrate()` 目前只做一件事：给旧库补 `timeline_events.evidence_quote` 列。见 [db.py#L11-L154](file:///e:/aiCode/mojian/server/app/db.py#L11-L154)、[db.py#L191-L197](file:///e:/aiCode/mojian/server/app/db.py#L191-L197)。

问题不在“现在有没有坏”，而在于：

- 没有 `schema_migrations` / `PRAGMA user_version`，无法知道当前库是第几版；
- 后续每加一列都要在 `_migrate()` 里堆一个 `PRAGMA table_info` 判断，迁移顺序不可追踪；
- 插件没有 `plugin_migrations`，`PluginContext` 也没有 `db` 句柄（见 [types.py#L53-L61](file:///e:/aiCode/mojian/server/app/plugins/types.py#L53-L61)），插件想存派生数据只能改核心表或自己 import 全局 `db`，两种都不安全；
- `chunks_vec` 不在 `SCHEMA` 里，由 [vectors.py#L37-L68](file:///e:/aiCode/mojian/server/app/services/vectors.py#L37-L68) 在运行期按维度创建/重建；维度变化会 `DROP TABLE chunks_vec`，这属于“隐式迁移”，没有版本记录。

**风险**：SQLite DDL 本身支持事务，但当前没有迁移事务包装、没有迁移前备份、没有失败回滚策略。对一个本地写作工具，最坏情况不是“启动失败”，而是“启动成功但库处于半迁移状态”。

### 1.3 分析链路

`run_analysis` 是一条写死的线性管线：重建 FTS 索引 → 重建向量 → 分块 → LLM 抽取 → 写人物/事实/关系/时间线 → 一致性检查 → 伏笔 → 重复 → 落 issue。见 [analysis.py#L24-L189](file:///e:/aiCode/mojian/server/app/services/analysis.py#L24-L189)。

关键行为与瓶颈：

1. **重复索引**：保存正文时已经触发 `reindex_chapter + vectors.index_chapter`（[content.py#L143-L145](file:///e:/aiCode/mojian/server/app/routers/content.py#L143-L145)），分析开始时又做一遍（[analysis.py#L36-L38](file:///e:/aiCode/mojian/server/app/services/analysis.py#L36-L38)）。保存后立即分析时，同一章的 FTS 与向量会被重建两次。
2. **LLM 调用是主要成本**：`_extract_all` 对每个 chunk 调一次 `complete_json`，再对整章做一次一致性检查；并发受 `llm.max_concurrency` 限制。见 [analysis.py#L209-L234](file:///e:/aiCode/mojian/server/app/services/analysis.py#L209-L234)。
3. **一致性 prompt 无预算**：`_check_consistency` 把全部人物、全部当前有效事实、全部设定、全部进行中伏笔、全部章节列表拼进 prompt，只有正文截断到 12000 字。见 [analysis.py#L457-L522](file:///e:/aiCode/mojian/server/app/services/analysis.py#L457-L522)。长篇连载时事实与章节列表会线性增长，存在上下文超限、成本失控与关键信息被挤掉的风险。
4. **抽取 fail-fast**：`asyncio.gather` 中任意一个 chunk 的 LLM 调用失败，整次分析失败；没有单 chunk 重试、部分结果保留或降级。`llm.chat_json` 只对“JSON 解析失败”重试，不对 HTTP 429/5xx/超时重试。见 [analysis.py#L221-L234](file:///e:/aiCode/mojian/server/app/services/analysis.py#L221-L234)、[llm.py#L111-L126](file:///e:/aiCode/mojian/server/app/llm.py#L111-L126)。
5. **issue 重建语义**：`_save_issues` 只删除本章 `status='open'` 的 issue，再按 `(type,message,start_offset)` 去重写入；作者已处理的 issue 会保留。见 [analysis.py#L623-L652](file:///e:/aiCode/mojian/server/app/services/analysis.py#L623-L652)。这是有意的，但意味着 issue id 每次分析都会变化，前端不能按 id 持久化关联。
6. **插件失败记录是全局的**：`plugin_registry.pop_failures()` 清空的是全进程失败列表，而 `run_analysis` 与检索/问答可能并发运行；检索 hook 的失败可能被算进分析结果的 `plugin_failures`。见 [registry.py#L107-L111](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L107-L111)、[analysis.py#L161-L162](file:///e:/aiCode/mojian/server/app/services/analysis.py#L161-L162)。

### 1.4 检索与问答

`hybrid_search` 是同步入口，内部 `asyncio.run()` 调异步注册表；FTS 与向量两路 source 通过 RRF 融合，再做章节多样性限制。见 [retrieval.py#L13-L68](file:///e:/aiCode/mojian/server/app/services/retrieval.py#L13-L68)。

实际风险：

- **每次查询都可能全量回填**：`_vector_source` 在检索后会调用 `vectors.ensure_book_indexed(book_id)`，该方法会查出本书全部 chunk、再查全部现有 rowid、再补缺失向量。见 [retrieval.py#L42-L50](file:///e:/aiCode/mojian/server/app/services/retrieval.py#L42-L50)、[vectors.py#L106-L129](file:///e:/aiCode/mojian/server/app/services/vectors.py#L106-L129)。书越大，查询越慢，而且是在请求线程里同步做嵌入。
- **向量模型懒加载**：`embeddings._get_model()` 首次调用才加载 fastembed，失败还会走 HF 镜像重试；如果模型未下载，第一次保存/检索会长时间阻塞或直接报错。见 [embeddings.py#L29-L55](file:///e:/aiCode/mojian/server/app/services/embeddings.py#L29-L55)。
- **同步 `asyncio.run` 的边界**：`hybrid_search` 目前只被 `qa.answer_question` 通过 `asyncio.to_thread` 调用，暂时安全；但如果未来插件或其他异步路径直接调用它，会抛 “asyncio.run() cannot be called from a running event loop”。见 [qa.py#L18](file:///e:/aiCode/mojian/server/app/services/qa.py#L18)。
- **问答引用偏移**：`_chapter_chunk_offsets` 用 `map_chunk_offsets` 把 chunk 文本映射回章节偏移；重叠 chunk 与重复文本时采用“从 cursor 往后找”的策略，属于可用但有边界误差的实现。见 [qa.py#L107-L115](file:///e:/aiCode/mojian/server/app/services/qa.py#L107-L115)、[text.py#L129-L143](file:///e:/aiCode/mojian/server/app/text.py#L129-L143)。

### 1.5 任务链路

`JobQueue` 是 asyncio 队列 + 单 worker，任务状态落在 `jobs` 表；服务启动时把 `queued/running` 全部标记为 `error`（服务重启，任务中断）。见 [jobs.py#L18-L56](file:///e:/aiCode/mojian/server/app/jobs.py#L18-L56)、[main.py#L17-L28](file:///e:/aiCode/mojian/server/app/main.py#L17-L28)。

- **单 worker 串行**：`analyze` 任务本身可能跑数分钟；期间其他章节的分析只能排队。这是有意的“避免本地 LLM 被并发打爆”，但对多章批量分析不友好。
- **没有超时/取消/重试**：`_run_job` 直接调用 handler，没有 `wait_for`；前端只能轮询 5 分钟后报“分析超时”，后端任务仍在跑。见 [jobs.py#L58-L94](file:///e:/aiCode/mojian/server/app/jobs.py#L58-L94)、[useIssueStore.ts#L13-L41](file:///e:/aiCode/mojian/src/store/useIssueStore.ts#L13-L41)。
- **job.type 已可注册但没有入队入口**：`plugin_registry.add_job_type` 存在，但只有 `analyze` 被注册；插件没有 API 创建自己的 job，`/api/chapters/{id}/analyze` 也固定只创建 `analyze`。见 [registry.py#L80-L89](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L80-L89)、[jobs.py#L112-L114](file:///e:/aiCode/mojian/server/app/jobs.py#L112-L114)、[routers/analysis.py#L24-L48](file:///e:/aiCode/mojian/server/app/routers/analysis.py#L24-L48)。

### 1.6 插件生命周期

当前生命周期是“启动时一次性扫描并加载”，没有依赖拓扑、没有迁移、没有卸载、没有 reload。见 [manager.py#L60-L155](file:///e:/aiCode/mojian/server/app/plugins/manager.py#L60-L155)。

| 设计文档承诺 | 当前实现 | 影响 |
| --- | --- | --- |
| `dependencies.plugins` + 拓扑排序 | 只按目录名字母排序 | 插件互相依赖时加载顺序不可控 |
| `backend.hooks` 声明白名单 | manifest 解析了 `hooks`，但注册时未校验 | 插件可注册未声明的 hook，违反最小权限面 |
| `plugin_migrations` | 不存在 | 插件无法安全建表/演进 |
| `ctx.db` 受限句柄 | `PluginContext` 只有 `meta/config/plugin_dir/logger` | 插件只能直接 `from app import db`，或完全不碰 DB |
| `config.yaml` + 环境变量覆盖 | 只合并 manifest defaults 与插件 `config.yaml` | 无法按环境覆盖插件配置 |
| `POST /api/plugins/{id}/reload` | 只有 `GET /api/plugins` | 后端改插件必须重启进程 |
| 每 hook 超时 + 熔断 | 只有 `try/except` | 同步 hook 阻塞事件循环；异步 hook 永不超时 |
| `/api/plugins` 返回 `compatible/degraded` | 只返回 `id/name/version/enabled/backend_loaded/frontend_entry/error` | 前端无法区分“后端失败”和“前端未启用” |

另外两个具体行为：

- `PluginManager._load_backend()` 捕获 `Exception`，`register()` 抛异常会回滚该插件已注册的 hook（`remove_plugin`），这一点做得对。见 [manager.py#L109-L118](file:///e:/aiCode/mojian/server/app/plugins/manager.py#L109-L118)、[registry.py#L113-L140](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L113-L140)。
- `AnalysisContext` 是 `frozen=True`，但 `chapter` 和 `extraction` 是普通 dict，插件可以原地修改核心数据。见 [types.py#L28-L38](file:///e:/aiCode/mojian/server/app/plugins/types.py#L28-L38)。当前插件可信，但这会破坏“只读上下文”的约定。

### 1.7 前端状态管理与保存/冲突链路

前端按领域拆了多个 Zustand store：`useAppStore`（主题/右栏/Tab/沉浸）、`useBookStore`（书/章节/保存/冲突）、`useIssueStore`（issue/分析）、`useCharacterStore`、`useForeshadowStore`、`useTimelineStore`、`useQaStore`、`useJumpStore`。见 [src/store](file:///e:/aiCode/mojian/src/store)。

保存链路的真实分布是：

- **计时器与 pending 在组件里**：`EditorPane` 持有 `pendingRef`、`autosaveTimerRef`，停止输入 2 秒后调用 `useBookStore.saveContent`。见 [EditorPane.tsx#L78-L107](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L78-L107)。
- **保存状态与冲突在 store 里**：`saveContent` 负责乐观锁、409 处理、成功后触发分析；`conflict` 存在 `useBookStore`。见 [useBookStore.ts#L129-L164](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L129-L164)。
- **切章在 store 里**：`selectChapter` 无条件重置 `conflict: null`、`savedAt: null`、`saveStatus: 'idle'`。见 [useBookStore.ts#L91-L112](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L91-L112)。
- **冲突 UI 在编辑器顶部**：不使用弹窗，符合低干扰约束。见 [EditorPane.tsx#L239-L268](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L239-L268)。

这套分布在“正常路径”下工作，但存在四个真实竞态：

1. **切章时丢失 `base_updated_at`**：`selectChapter` 先把 store 里的 `chapter` 换成新章节，`EditorPane` 的 effect 之后才执行 `flushPending()`；此时 `saveContent(oldChapterId, oldContent)` 里 `state.chapter?.id === chapterId` 为 false，`baseUpdatedAt` 变成 `null`，保存退化为“强制覆盖”。见 [EditorPane.tsx#L120-L128](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L120-L128)、[useBookStore.ts#L133-L134](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L133-L134)。
2. **切章会清掉未处理冲突**：`selectChapter` 重置 `conflict: null`；随后 `flushPending` 看到无冲突，继续保存，可能直接覆盖服务器上的新版本，本地冲突提示也随之消失。见 [useBookStore.ts#L98-L106](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L98-L106)。
3. **并发保存响应乱序会回退版本**：自动保存、Ctrl+S、切章 flush 可能同时在途；`saveContent` 成功后无条件用响应里的 `updated_at` 覆盖 `chapter.updated_at`。如果旧请求后返回，会把版本回退到旧值，下一次保存就出现假 409。见 [useBookStore.ts#L138-L149](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L138-L149)。
4. **pending 在请求前被清空，失败不重试**：`flushPending` 在调用 `saveContent` 之前清空 `pendingRef`；网络失败时内容只存在于编辑器 DOM，切章或刷新后丢失。见 [EditorPane.tsx#L99-L107](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L99-L107)。

### 1.8 前端插件宿主

注册表本身是干净的：`Map` + `order` + 注册顺序，`useSyncExternalStore` 驱动右栏；内置 5 个 Tab 以内置插件身份注册，第三方面板 order 默认 100，排在内置之后。见 [registry.ts#L16-L54](file:///e:/aiCode/mojian/src/plugins/registry.ts#L16-L54)、[builtin/index.tsx#L15-L24](file:///e:/aiCode/mojian/src/plugins/builtin/index.tsx#L15-L24)、[RightPanel.tsx#L24-L58](file:///e:/aiCode/mojian/src/components/layout/RightPanel.tsx#L24-L58)。

加载器也做到了失败隔离：`import.meta.glob` 扫描 `plugins/*/frontend/index.tsx`，只加载 `/api/plugins` 里 `enabled` 的插件，注册中途失败会逆序 dispose。见 [loader.ts#L13-L105](file:///e:/aiCode/mojian/src/plugins/loader.ts#L13-L105)。

但宿主能力与设计文档仍有明显差距：

| 设计文档 | 当前实现 |
| --- | --- |
| `PanelProps` 含 `api.call` | 只有 `bookId/chapterId/chapter/issues/ui`，插件无法拉自己的后端数据。见 [types.ts#L12-L23](file:///e:/aiCode/mojian/src/plugins/types.ts#L12-L23) |
| `registerIssueType` | 未实现；未知类型靠 `resolveIssueVisual()` 兜底为 info。见 [issueMeta.ts#L45-L52](file:///e:/aiCode/mojian/src/utils/issueMeta.ts#L45-L52) |
| `registerEditorExtension` / `registerCommand` / `registerDecorationSource` | 未实现；`EditorPane` 的 `extensions` 仍是常量数组。见 [EditorPane.tsx#L36-L58](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L36-L58) |
| 样式隔离：`data-plugin-id` + 核心注入 `<link>` | 未实现；插件若 `import './styles.css'`，CSS 会随异步 chunk 注入，未做选择器约束 |
| `PluginErrorBoundary` | 全仓库没有 ErrorBoundary；某个插件面板 render 抛错会影响右栏甚至整个应用 |
| 只加载 `enabled && compatible && backend_loaded` | 只检查 `enabled`；后端加载失败（`backend_loaded=false` / `error!=null`）的插件，前端仍会出现空面板。见 [loader.ts#L55-L62](file:///e:/aiCode/mojian/src/plugins/loader.ts#L55-L62) |

示例插件 [sample-paragraph/frontend/index.tsx](file:///e:/aiCode/mojian/plugins/sample-paragraph/frontend/index.tsx) 目前只消费 `issues` 快照，正好说明当前宿主只够“展示分析结果”，还不够“插件自有数据面”。

### 1.9 构建体积

`npm run build` 当前结果（gzip 为 Vite 统计）：

| 产物 | 未压缩 | gzip |
| --- | ---: | ---: |
| `dist/assets/index-*.js` | 1076.33 kB | 341.23 kB |
| `dist/assets/index-*.css` | 21.70 kB | 5.07 kB |
| `dist/assets/frontend-*.js`（示例插件 chunk） | 1.70 kB | 0.90 kB |
| 中文字体 woff2 两份 | 1142.55 + 1509.73 kB | — |
| 中文字体 woff 两份 | 1564.08 + 2073.29 kB | — |

主 JS 超过 Vite 500 kB 警告线，主要原因是 `cytoscape` 被静态引入：`CharactersTab` → `CharacterGraph` → `cytoscape`，而 `CharactersTab` 是右栏内置面板，首屏就会进入主 bundle。见 [CharacterGraph.tsx#L6](file:///e:/aiCode/mojian/src/components/panel/CharacterGraph.tsx#L6)、[CharactersTab.tsx#L10](file:///e:/aiCode/mojian/src/components/panel/CharactersTab.tsx#L10)。

字体是更大的体积项：两套中文字体、woff2 + woff 双格式约 6.3 MB。对本地工具问题不大，但如果未来做 Web 分发或低配机器首启，这是第一优先级之外的优化项。

### 1.10 测试与契约

- 后端：71 项测试通过，覆盖内容保存、记忆/事实、issue、检索、问答、插件加载、插件异常隔离、乐观锁。见 [server/tests](file:///e:/aiCode/mojian/server/tests)。
- 前端：`tsc -b` 与 `vite build` 通过；**没有测试框架/测试依赖**（`package.json` 无 vitest/jest/playwright/testing-library），`src/` 下没有测试文件。
- 契约：`types/api.ts` 冻结，但真实后端与契约的差异全部收敛在 [adapters.ts](file:///e:/aiCode/mojian/src/services/adapters.ts)：id 整数转字符串、`severity` 的 `error/warning/info` 转 `high/medium/low`、`evidence.quote` 转 `excerpt`、`expected_payoff` 转 `planned_payoff`、伏笔状态四值映射、时间线按章节分组摊平。这些映射目前只靠人工维护，没有快照测试。
- 现有后端测试是“行为断言”，不是“形状断言”：例如保存测试断言 `word_count`、`updated_at`，但没有断言完整响应字段集合；序列化层字段改名不会必然触发失败。见 [test_optimistic_lock.py](file:///e:/aiCode/mojian/server/tests/test_optimistic_lock.py)。

### 1.11 真正的瓶颈与最容易出问题的地方

按“对写作体验的破坏程度 × 发生概率”排序：

| 排序 | 问题 | 证据 | 为什么最危险 |
| --- | --- | --- | --- |
| 1 | 切章/冲突/并发保存导致覆盖或假冲突 | 1.7 节四个竞态 | 直接伤正文，违背“绝不丢字、绝不自动改正文”的核心体验 |
| 2 | 保存请求内同步做向量嵌入，且失败返回 502 | [content.py#L121-L126](file:///e:/aiCode/mojian/server/app/routers/content.py#L121-L126)、[content.py#L143-L145](file:///e:/aiCode/mojian/server/app/routers/content.py#L143-L145) | 正文已落库却告诉前端失败；下一次自动保存用旧版本，直接进入假冲突循环 |
| 3 | 插件 hook 无超时/熔断，单 worker 串行 | [registry.py#L142-L156](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L142-L156)、[jobs.py#L45-L56](file:///e:/aiCode/mojian/server/app/jobs.py#L45-L56) | 一个插件 `sleep` 或死循环就能让“分析中”永远不结束 |
| 4 | 数据库无版本，迁移只有一条 ALTER | [db.py#L191-L197](file:///e:/aiCode/mojian/server/app/db.py#L191-L197) | 下一步做插件表、章节快照、资源账本时没有安全落点 |
| 5 | 契约无快照、前端无测试 | 1.10 节 | 每次迭代都可能悄悄改坏 id/枚举/字段映射，且回归靠手测 |
| 6 | 分析 prompt 无预算、抽取 fail-fast | 1.3 节 | 长篇越写越慢、越写越贵，单 chunk 失败整章失败 |
| 7 | 插件宿主缺少 ErrorBoundary / api / 样式隔离 | 1.8 节 | 第三方插件质量不可控时，右栏稳定性不可控 |
| 8 | 主包 1.07 MB + 字体 6.3 MB | 1.9 节 | 本地可接受，Web 分发/低配机器首启体验差 |

---

## 2. P0 / P1 / P2 路线图

### P0-1 保存链路正确性（前后端一起做）

**问题与证据**

- 切章时 `flushPending` 丢失 `base_updated_at`，退化为强制覆盖：[EditorPane.tsx#L120-L128](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L120-L128)、[useBookStore.ts#L133-L134](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L133-L134)。
- 切章无条件清空 `conflict`，未处理冲突被静默丢弃：[useBookStore.ts#L98-L106](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L98-L106)。
- 并发保存响应乱序会回退 `updated_at`：[useBookStore.ts#L138-L149](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L138-L149)。
- `pending` 在请求前清空，失败不重试：[EditorPane.tsx#L99-L107](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L99-L107)。
- 保存请求内同步嵌入，向量失败把已成功的保存变成 502：[content.py#L91-L127](file:///e:/aiCode/mojian/server/app/routers/content.py#L91-L127)、[content.py#L143-L145](file:///e:/aiCode/mojian/server/app/routers/content.py#L143-L145)。

**建议方案**

后端：

1. `PUT /chapters/{id}/content` 只在“正文 + `word_count` + `updated_at` + `books.updated_at`”事务提交后返回 200；索引刷新改为独立任务（复用 `jobs` 表，新增 `type=index`）或提交后的 best-effort。
2. 响应增加 `index_status: "pending" | "done" | "failed"` 与可选 `index_error`；索引失败不再 502，不影响保存成功语义。
3. `content.saved` 继续通知插件，但核心 reindex 从“请求内同步”改为“索引任务/后台任务”；分析开始时如果索引版本已是最新则跳过重复重建。
4. 索引任务失败可重试（指数退避），并在 `jobs` / 状态栏可见；不要让用户看到“保存失败”。

前端：

1. 新增 `saveController`（可放在 `src/store/useSaveStore.ts` 或 `src/services/saveController.ts`），按 `chapterId` 维护串行队列与 `pending`，捕获“入队时刻”的 `baseUpdatedAt`，而不是发送时刻从 store 读取。
2. 每个保存请求带 `revision`；响应只接受 `revision >= latestAppliedRevision` 的结果，避免旧响应回退版本。
3. 切章前先 flush 当前章并等待结果（或在后台继续队列），新章节加载不依赖旧章保存完成；旧章保存失败时保留草稿，不阻塞切章。
4. `conflict` 按章节保存（`Record<chapterId, SaveConflict>`），`selectChapter` 不再无条件清空；切到有冲突的章节时继续显示顶部提示。
5. 未保存草稿写入内存 + `localStorage`（key 含 `chapterId` 与 base 版本），刷新/崩溃后可恢复；保存成功后清理。
6. `EditorPane` 只负责“文档变化 → 通知 saveController”，不再持有保存计时器与 pending 细节。

**迁移步骤**

1. 先补失败用例：切章覆盖、冲突后切章、并发保存乱序、索引失败 502、网络失败草稿恢复。
2. 后端改保存响应与索引任务；保留旧字段，新增字段向后兼容。
3. 前端引入 saveController，逐个把 `EditorPane` 的计时器/`pendingRef` 迁出。
4. 移除 `selectChapter` 对 `conflict` 的无条件重置；改为按章节状态。
5. 全量回归：保存、切章、Ctrl+S、冲突重载/覆盖、分析触发。

**风险**

- 索引任务化后，保存后立即问答可能短时间检索不到新内容；需要在 UI 上以“索引中”状态表达，而不是假装完成。
- `localStorage` 草稿涉及正文隐私，必须只存本机、可清理；不要把草稿发到任何远端。
- 响应新增字段属于向后兼容变更，但需同步更新 `types/api.ts` 的 `SaveContentResult`（在人工确认后）。

**验收标准**

- 在章节 A 输入后 2 秒内切到 B：A 的保存请求带正确 `base_updated_at`；若服务器版本已变，返回 409 而不是覆盖。
- 章节 A 有未处理冲突时切到 B 再切回 A：冲突提示仍在，本地内容未丢。
- 两个保存请求并发：最终 `chapter.updated_at` 与数据库一致，不出现旧版本回退。
- 关闭向量/让嵌入失败：保存返回 200，状态栏显示“已保存（索引失败）”，下一次保存不产生假冲突。
- 断网保存失败后切章/刷新：草稿可恢复，且不会静默覆盖服务器版本。

**预估工作量**：5–7 人日（后端 2–3，前端 3–4，含测试）。

---

### P0-2 插件 hook 超时与熔断

**问题与证据**

- `PluginRegistry.invoke()` 只做 `try/except`，没有 `asyncio.wait_for`、没有熔断、没有总预算：[registry.py#L142-L156](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L142-L156)。
- 同步 hook 直接在事件循环里执行；`analysis.check` 的 core hook 是 async，但第三方插件可以是同步函数。
- 任务队列单 worker，一个 hook 卡住就卡住所有分析：[jobs.py#L45-L56](file:///e:/aiCode/mojian/server/app/jobs.py#L45-L56)。
- 设计文档已经承诺超时/熔断（20s/10s/5s/3s 分级、连续 3 次失败熔断），但实现没有落地：[plugin-architecture.md#L298-L318](file:///e:/aiCode/mojian/docs/plugin-architecture.md#L298-L318)。

**建议方案**

1. 在注册表实现 `safe_invoke(kind, hook, *args)`：
   - async handler：`await asyncio.wait_for(handler(...), timeout)`；
   - sync handler：`await asyncio.wait_for(asyncio.to_thread(handler, ...), timeout)`，避免阻塞事件循环；
   - 超时/异常只记录失败，不向上抛（core 除外，保持现有语义）。
2. 按 hook 类型设置预算：`analysis.check` 20s、`analysis.extract.post` 10s、`content.saved` 5s、`retrieval.*` 3s；预算集中在 `registry.py` 常量。
3. 熔断器按 `(plugin_id, hook_kind)` 计数：连续 3 次失败 → 本次进程内跳过，状态 `degraded`；`/api/plugins` 暴露原因与恢复时间。
4. manifest 的 `backend.hooks` 白名单在注册时校验：未声明的 hook 直接拒绝该次注册；插件整体标记失败并回滚。
5. 失败收集按调用上下文隔离：`invoke` 返回 `(results, failures)`，或提供 `failure_sink`；避免分析与检索并发时 `pop_failures` 串台。

**迁移步骤**

1. 先补故障注入测试：async `sleep(60)`、sync `sleep(60)`、连续抛异常、注册未声明 hook。
2. 实现 `safe_invoke` 并替换 `invoke` / `transform` 的内部调用。
3. 加熔断状态与 `/api/plugins` 字段；前端状态栏/设置页可见（低干扰，不弹窗）。
4. 校验 manifest hooks；更新示例插件与文档。

**风险**

- Python 线程无法被强制杀死：`wait_for` 只能让调用方超时返回，不能终止正在 `sleep`/死循环的同步线程。对“可信任本地插件”这是可接受的 best-effort；如果未来要求硬隔离，需要子进程，成本高，放到 P2。
- `to_thread` 会改变插件的线程上下文；依赖事件循环的同步插件需要改为 async。
- 熔断误伤：需要提供手动重置（重启进程或 `/api/plugins/{id}/reset`）。

**验收标准**

- async 插件 hook `sleep(60)`：分析在 20s 内继续，`plugin_failures` 记录 timeout，其他 hook 正常执行。
- sync 插件 hook 抛异常：不影响后续插件与核心分析；连续 3 次后 `/api/plugins` 显示 `degraded`。
- 插件注册未在 `backend.hooks` 声明的 hook：注册被拒绝，插件标记失败，核心启动不受影响。
- 检索 hook 失败不会被算进同一时刻分析任务的 `plugin_failures`。

**预估工作量**：3–4 人日。

---

### P0-3 数据库 Schema 版本化与插件迁移

**问题与证据**

- 没有版本表/`user_version`，`_migrate()` 只有一条 `ALTER TABLE timeline_events`：[db.py#L191-L197](file:///e:/aiCode/mojian/server/app/db.py#L191-L197)。
- `PluginContext` 没有 `db`，插件没有合法建表方式：[types.py#L53-L61](file:///e:/aiCode/mojian/server/app/plugins/types.py#L53-L61)。
- 设计文档要求的 `plugin_migrations`、受限 DB 句柄、迁移静态校验均未实现：[plugin-architecture.md#L346-L373](file:///e:/aiCode/mojian/docs/plugin-architecture.md#L346-L373)。

**建议方案**

1. 新增 `schema_migrations(version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`；核心迁移以有序列表放在 `server/app/db/migrations.py`（或 `db.py` 内常量列表）。
2. 把现有 `SCHEMA` 作为 baseline v1；把 `evidence_quote` 的 ALTER 变成 v2；`_connect()` 在 `executescript(SCHEMA)` 后执行“未应用的迁移”，每个迁移独立事务。
3. 新增 `plugin_migrations(plugin_id, version, applied_at)`；插件 manifest 的 `backend.migrations` 指向 `NNN_name.sql`；按文件名排序执行；已应用跳过。
4. 插件迁移静态校验：包含 `DROP TABLE` / `DROP COLUMN` / `ALTER COLUMN` 的迁移拒绝执行并报错；迁移只能新建/增列。
5. `PluginContext` 增加受限 `db`：
   - `query(sql, params)`：只允许 SELECT，表白名单为核心表；
   - `plugin_table(name)`：返回 `plugin_<id>_<name>`；
   - `transaction()`：只允许操作 `plugin_` 前缀表；
   - 插件不直接拿全局 `db` 连接。
6. 迁移前备份：本地库在启动迁移前复制一份 `data/moJian.db.bak-<version>`（保留最近 N 份），失败时提示人工恢复。

**迁移步骤**

1. 写迁移 runner + baseline；在现有测试库与真实库副本上验证幂等。
2. 把 `_migrate` 的 ALTER 移入 v2；补“legacy DB 升级到最新”的测试。
3. 加 `plugin_migrations` 与受限 `db`；给示例插件加一个可选迁移做契约测试。
4. 更新设计文档与插件脚手架说明。

**风险**

- 现有真实库没有版本记录，需要“首次运行视为 v1”并正确识别 `evidence_quote` 是否已存在。
- SQLite 的 `ALTER TABLE` 能力有限；复杂变更需要“建新表 → 拷贝 → 改名”，必须在迁移中显式处理。
- 插件迁移失败时，核心不能启动失败；应标记该插件 `failed`，核心继续运行。
- 迁移前备份会占用磁盘；需要保留策略与手动清理说明。

**验收标准**

- 新库从 0 直接到最新版本；旧库（无版本、已有 `evidence_quote`）也能到最新版本，且不重复执行。
- 迁移失败时事务回滚，库保持在迁移前版本，日志给出明确原因。
- 插件迁移只执行一次；重复启动不重复建表。
- 含 `DROP TABLE` 的插件迁移被拒绝，插件标记失败，核心 API 正常。
- 插件只能写 `plugin_<id>_*` 表；越界 SQL 被拒绝。

**预估工作量**：3–4 人日。

---

### P0-4 API 契约快照测试

**问题与证据**

- 契约冻结在 [types/api.ts](file:///e:/aiCode/mojian/src/types/api.ts)，但映射靠人工维护：[adapters.ts](file:///e:/aiCode/mojian/src/services/adapters.ts)。
- 后端序列化层 [serializers.py](file:///e:/aiCode/mojian/server/app/serializers.py) 直接返回 dict，没有 schema 校验。
- 现有测试是行为断言，不是完整响应形状断言；前端零测试、零测试依赖（`package.json` 无 vitest/jest/testing-library）。

**建议方案**

1. 建立 `contracts/` 目录，按端点放 golden JSON：`books.list.json`、`chapters.detail.json`、`issues.list.json`、`relations.list.json`、`timeline.list.json`、`query.json`、`jobs.detail.json`、`plugins.list.json`、`save_content.json`、`conflict_409.json`。
2. 后端 pytest 断言“响应 JSON 去掉动态字段（id/时间戳/正文）后 == golden”；动态字段用规范化函数处理。
3. 前端 vitest 用同一批 golden 跑 `adapters.ts`，断言映射后的 `Book/Chapter/Issue/...` 形状与枚举。
4. 加 `npm run test:contract` 与 `uv run pytest -k contract`，在提交前/CI 运行；任何一侧改字段都会失败。

**迁移步骤**

1. 先固定当前契约：从真实后端抓一份响应，人工确认后落 golden。
2. 后端加快照测试；前端加 vitest + adapter 测试。
3. 把“契约变更”写入开发流程：先改 golden，再改实现，双侧通过才算完成。

**风险**

- golden 维护成本：时间戳、id、顺序需要稳定化；建议只冻结“字段名/类型/枚举”，不冻结具体值。
- 插件自定义 issue 类型不在核心契约内，不纳入 golden；只验证核心 6 种类型与通用字段。
- 过度快照会让无害的字段新增也失败；需明确“新增可选字段允许，删除/改名必须人工确认”。

**验收标准**

- `serializers.py` 删除或改名一个字段 → 后端快照测试失败，并指出具体字段。
- `adapters.ts` 改错映射 → 前端 adapter 测试失败。
- 核心 `MoJianApi` 的每个方法至少有一个响应 fixture。
- 新插件类型（如 `long_paragraph`）走 `resolveIssueVisual()` 兜底，不影响核心契约测试。

**预估工作量**：2–3 人日。

---

### P1 路线图

| 编号 | 问题与证据 | 建议方案 | 迁移步骤 | 风险 | 验收标准 | 工作量 |
| --- | --- | --- | --- | --- | --- | --- |
| P1-1 前端保存协调器与状态边界 | P0-1 做了最小修复，但计时器仍在组件、状态分散在 3 个 store，后续容易回归：[EditorPane.tsx#L78-L107](file:///e:/aiCode/mojian/src/components/editor/EditorPane.tsx#L78-L107)、[useBookStore.ts#L129-L164](file:///e:/aiCode/mojian/src/store/useBookStore.ts#L129-L164) | 抽出 `saveController`：`dirty → saving → saved/conflict/error` 状态机；按章节串行队列；组件只发 `change` 事件；分析由 `saved` 事件触发 | 先加 store 单测；再迁移 EditorPane；最后删除组件内计时器 | 状态机引入新复杂度；需保证不改变“2s 自动保存/Ctrl+S”手感 | 保存相关逻辑集中在 1 个模块；组件不再直接调 `api.saveChapterContent`；所有竞态测试通过 | 3–4 人日 |
| P1-2 插件宿主补全 | 无 ErrorBoundary、无 `ctx.api`、无样式隔离、后端失败仍加载前端：[loader.ts#L55-L62](file:///e:/aiCode/mojian/src/plugins/loader.ts#L55-L62)、[types.ts#L12-L40](file:///e:/aiCode/mojian/src/plugins/types.ts#L12-L40) | 加 `PluginErrorBoundary`；`PanelProps` 增加 `api.call`（只允许 `/api/plugins/{id}`）；`<div data-plugin-id>` 容器 + 核心注入插件 CSS；只加载 `enabled && backend_loaded && !error` | 先加边界与容器；再加 api；最后补样式注入与加载状态 | 插件 API 需要后端路由前缀校验；样式隔离无法 100% 强制 | 插件面板 render 抛错只坏自己；插件可拉自有数据；后端失败插件不出现空面板 | 4–6 人日 |
| P1-3 分析上下文预算与资源账本 | 一致性 prompt 拼全部事实/设定/章节，无 token 预算：[analysis.py#L457-L522](file:///e:/aiCode/mojian/server/app/services/analysis.py#L457-L522)；LLM 调用无用量记录 | 加 prompt 预算器：优先保留“当前章相关 + 最近 N 章”事实，超出时摘要/截断；记录每次调用的 token/耗时/模型到 `llm_usage` 表 | 先加用量记录；再加预算裁剪；最后在状态栏/设置页展示成本 | 裁剪可能漏掉远距离伏笔；摘要本身要调 LLM，增加成本 | 单章分析 prompt 有硬上限；超限时按规则裁剪并有日志；每次分析可查到 token 用量 | 4–6 人日 |
| P1-4 章节快照与 issue 版本绑定 | 当前 issue 偏移基于“分析开始时的正文”，用户继续编辑后标注可能错位；无快照无法复现 | 核心新增 `chapter_snapshots`（chapter_id, content, content_hash, word_count, created_at, source, job_id）；分析开始时冻结快照；issue 增加 `snapshot_id`/`content_hash`；前端按快照与当前文本匹配 | 先建表与迁移；分析写入快照；issue 落 snapshot_id；前端 `resolveTextRange` 增加版本校验 | 全文快照占用空间；需要保留/清理策略 | 分析结果可追溯到唯一快照；正文变化后标注不误标；可按快照复现分析 | 4–6 人日 |
| P1-5 索引与检索一致性 | 保存后立即嵌入阻塞事件循环；每次查询全量回填：[content.py#L143-L145](file:///e:/aiCode/mojian/server/app/routers/content.py#L143-L145)、[vectors.py#L106-L129](file:///e:/aiCode/mojian/server/app/services/vectors.py#L106-L129) | 引入索引状态（chapter 级 `indexed_at`/`content_hash`）；保存后异步入队；查询只补“缺失且未在队列”的 chunk；批量回填改为后台任务 | 先加状态字段；再把 embed 移出请求；最后优化查询路径 | 索引延迟会影响即时问答；需要状态可见 | 保存 P95 不因嵌入变慢；查询不扫描全书 chunk；索引失败可重试且可见 | 3–4 人日 |
| P1-6 前端自动化测试 | 无 vitest/RTL；保存、adapter、注册表、偏移解析全靠手测 | 引入 vitest + @testing-library/react + jsdom；覆盖 adapters、issueMeta、registry、resolveTextRange、saveController、插件加载失败回滚 | 先搭测试环境；再补纯函数；最后补 store/组件 | 测试维护成本；Tiptap 组件测试需要 jsdom 适配 | 核心纯函数覆盖率 ≥ 80%；保存竞态有回归测试；CI 可跑 | 3–5 人日 |
| P1-7 任务队列可观测性与取消 | 单 worker、无超时/取消/重试；前端只能 5 分钟轮询超时：[jobs.py#L58-L94](file:///e:/aiCode/mojian/server/app/jobs.py#L58-L94) | `jobs` 增加 `cancel_requested`/`timeout_at`/`attempt`；任务支持协作式取消；分析按章分阶段检查取消；前端状态栏提供“取消分析” | 先加字段与取消 API；再在 run_analysis 关键阶段检查；最后补重试策略 | 取消点不足时仍会跑完当前 LLM 调用；重试可能重复计费 | 用户可取消排队/运行中任务；超时任务标记 error；崩溃后状态可恢复 | 3–4 人日 |

### P2 路线图

| 编号 | 问题与证据 | 建议方案 | 验收标准 | 工作量 |
| --- | --- | --- | --- | --- |
| P2-1 构建体积 | 主 JS 1076 kB（gzip 341 kB），cytoscape 静态进入主包；字体约 6.3 MB：[CharacterGraph.tsx#L6](file:///e:/aiCode/mojian/src/components/panel/CharacterGraph.tsx#L6) | `React.lazy` 懒加载 `CharacterGraph`；Vite `manualChunks` 拆 cytoscape；字体只保留 woff2 或做子集化 | 首屏主 JS < 700 kB（未压缩）；图谱 chunk 独立；字体请求量下降 | 2–3 人日 |
| P2-2 插件依赖与热重载 | manifest 有 `order/dependencies`，实现只按目录名排序；无 reload：[manager.py#L65-L67](file:///e:/aiCode/mojian/server/app/plugins/manager.py#L65-L67) | 拓扑排序；`POST /api/plugins/{id}/reload`（无运行中任务时）；`.state.json` 启用/禁用 UI；`degraded` 状态展示 | 依赖缺失标记 `blocked`；禁用插件不加载/不建表；reload 后行为一致 | 4–6 人日 |
| P2-3 LLM/检索 hook 正式契约 | `llm.provider`、`retrieval.source/rerank` 已可注册，但无示例、无契约测试 | 补 `llm.provider` 示例（本地 ollama）与 `retrieval.rerank` 示例；写 hook 签名文档与 fixture 插件 | 切换 provider 后现有测试语义不变；rerank 可开/关；hook 签名变更会触发契约测试 | 3–5 人日 |
| P2-4 人物/时间线数据质量 | 关系历史行多、响应已按 `(from,to,label)` 取最新但库内仍累积；时间线关联靠 difflib 阈值 | 关系写入前去重/合并；时间线关联增加“同章 + 归一化 + 唯一命中”规则测试；人物别名合并加回归样本 | 关系接口无重复边；时间线误标率可度量；人物不分裂 | 3–5 人日 |
| P2-5 部署与版本升级 | 无 `/health`、无版本号、无一键启动脚本；依赖 Python 3.11、uv、fastembed 模型下载 | 增加 `/health` 与 `version` 字段；写 `start.ps1`/`start.sh`；文档化首次模型下载与离线缓存 | 新机器按文档可启动；升级前自动备份；健康检查能区分 DB/LLM/向量状态 | 2–3 人日 |

---

## 3. 重点评估

### 3.1 数据库 Schema 版本化迁移（当前多处启动时 ALTER）

**现状**：`SCHEMA` + `_migrate()` 一条 ALTER；没有版本表；`chunks_vec` 由运行期按维度创建/重建。见 [db.py#L11-L197](file:///e:/aiCode/mojian/server/app/db.py#L11-L197)、[vectors.py#L37-L68](file:///e:/aiCode/mojian/server/app/services/vectors.py#L37-L68)。

**判断**：这是“现在还能忍、下一步必须做”的债务。只要开始做章节快照、资源账本、插件表，就必须先有迁移版本，否则每张新表都会变成新的启动期 ALTER。

**建议落点**：

- 核心迁移：`server/app/db/migrations.py`（或 `server/app/migrations/`），每条迁移一个函数/一段 SQL，带版本号与名称。
- 版本表：`schema_migrations(version, name, applied_at)`，启动时按序执行未应用项，每项独立事务。
- 插件迁移：`plugin_migrations(plugin_id, version, applied_at)`；插件 manifest 的 `backend.migrations` 指向目录；文件名 `NNN_name.sql`；静态禁止 `DROP`。
- 迁移前备份：复制 `data/moJian.db` 到 `data/backups/`，保留最近 5 份；失败时提示人工恢复。
- 测试：新库、旧库（无版本/已有 `evidence_quote`）、迁移失败回滚、插件迁移幂等、`DROP` 拒绝。

**不要做**：不要引入 Alembic/SQLAlchemy。当前只有 SQLite + 手写 SQL，Alembic 的复杂度远大于收益。

### 3.2 插件 hook 超时/熔断

**现状**：只有 `try/except`；同步 hook 在事件循环执行；单 worker 串行；失败记录全局共享。见 [registry.py#L142-L156](file:///e:/aiCode/mojian/server/app/plugins/registry.py#L142-L156)、[jobs.py#L45-L56](file:///e:/aiCode/mojian/server/app/jobs.py#L45-L56)。

**判断**：这是插件体系从“示例可用”到“可交给第三方写”之间最关键的一步。没有它，插件质量直接等于核心稳定性。

**建议**：

- `safe_invoke` 统一入口；async 用 `wait_for`，sync 用 `to_thread + wait_for`。
- 按 hook 分级预算；总分析预算单独设置（例如所有插件合计不超过 30s）。
- 熔断按 `(plugin, hook)`；3 次失败 → `degraded`；提供手动 reset。
- manifest `backend.hooks` 白名单；注册时校验。
- 失败记录按调用上下文隔离，避免 `pop_failures` 串台。
- 诚实记录限制：Python 无法强杀线程；硬隔离需要子进程，放到 P2 或明确不做。

### 3.3 前端保存与状态边界

**现状**：`EditorPane` 管计时器与 pending；`useBookStore` 管保存/冲突；`useIssueStore` 管分析；组件直接读写多个 store。

**判断**：保存是产品核心，当前边界让“切章/冲突/并发”三个场景互相耦合，任何一个改动都可能引入回归。

**建议边界**：

```
EditorPane（纯编辑）
  └─ onDocChange(content) ──► saveController（唯一保存编排者）
                                 ├─ per-chapter queue / pending / revision
                                 ├─ api.saveChapterContent
                                 ├─ conflict state machine
                                 └─ onSaved(chapterId, contentHash) ──► useIssueStore.runAnalysis
useBookStore（只存数据与状态，不编排网络）
useIssueStore（只消费 saved 事件与 job 轮询）
```

具体规则：

- `baseUpdatedAt` 在“入队时刻”捕获，不能在发送时从当前 store 读取。
- 同一章节同一时间只允许一个在途保存；后续变更合并为最新 pending。
- 响应按 `revision` 应用，过期响应丢弃。
- `conflict` 按章节保存，不因切章清空。
- 未保存草稿可恢复；保存成功后清理。
- 分析由 `onSaved` 触发，并带 `contentHash`，内容未变不重复分析。

### 3.4 API 契约快照测试

**现状**：契约冻结 + 手写 adapters + 无快照。**判断**：这是“低成本、高杠杆”的保险，应该在 P1-6 前端测试之前先做。

**建议**：

- `contracts/` 放 golden JSON；后端与前端共用。
- 后端快照断言字段名/类型/枚举；动态字段规范化。
- 前端 adapter 测试用同一批 golden，断言映射结果。
- 契约变更流程：先改 golden，再改实现，双侧通过。
- 不把插件自定义类型纳入核心 golden；用 `resolveIssueVisual` 兜底测试覆盖。

### 3.5 前端自动化测试

**现状**：零测试依赖。**判断**：不需要一上来做组件全覆盖；先覆盖“纯函数 + 竞态 + 契约”，性价比最高。

**建议顺序**：

1. 纯函数：`adapters.ts`、`issueMeta.ts`、`offsets.ts`、`resolveTextRange`。
2. 注册表：`registerPanelTab` 排序/去重/dispose、`usePanelTabs` 快照。
3. store/编排：`saveController` 的串行、乱序、冲突、草稿恢复（用 fake api，不依赖真实网络）。
4. 插件加载：mock `import.meta.glob` 的模块表，验证启用过滤、失败回滚。
5. 组件 smoke：`RightPanel` 空状态/插件面板/错误边界；Tiptap 相关只测偏移解析，不做重 DOM 快照。
6. 不追求覆盖率数字；以“回归能抓住 P0/P1 的 bug”为准。

### 3.6 章节快照/资源账本等新数据模型该落在哪一层

**判断标准**：

- 跨功能共用、核心链路依赖、需要统一保留/清理策略 → **核心层**；
- 只服务于某个插件、插件禁用后可以整体丢弃 → **插件层**（`plugin_<id>_*`）；
- 既是核心事实又需要插件扩展 → 核心表 + 插件只读视图/派生表，不要让插件写核心表。

**章节快照（建议核心层）**

- 表：`chapter_snapshots(id, chapter_id, content, content_hash, word_count, created_at, source, job_id)`。
- 写入时机：分析开始时冻结一份；可选在保存时按内容哈希去重写入（不必每次保存都存全文）。
- 用途：分析输入可复现；issue 偏移可绑定快照；冲突恢复/历史对比；插件检查基于稳定输入。
- 保留策略：核心统一管理（例如每章最近 N 份 + 分析快照），插件只能读。
- 不建议放插件层：保存、分析、冲突、索引都依赖它，放插件会导致核心反向依赖插件。

**资源账本（建议核心层）**

- 表：`llm_usage(id, job_id, provider, model, purpose, prompt_chars, prompt_tokens, completion_tokens, duration_ms, status, plugin_id, created_at)`。
- 写入方：核心 LLM 客户端/任务层统一记录；插件通过 `ctx.llm` 代理调用时也记在核心账本，`plugin_id` 标记归属。
- 用途：成本可见、限流/预算、问题排查、按插件统计。
- 不建议放插件层：插件可以伪造/遗漏自己的用量，账本会失真；核心需要跨插件汇总。

**插件派生数据（插件层）**

- 例如“段落长度分布”“视角分布”这类只服务某个面板的数据，放 `plugin_<id>_*`，由插件迁移建表；核心不读，卸载可保留或清理。
- 如果插件需要引用章节，只存 `chapter_id` 与 `content_hash`/`snapshot_id`，不做跨核心表外键，避免插件禁用/重建时破坏核心。

---

## 4. 明确不该做的

以下事项现在不要碰，做了大概率是过度设计：

1. **不做远程插件市场、签名校验、权限沙箱**。本地可信插件是既定前提；当前真正缺的是超时/熔断/迁移，不是分发体系。
2. **不引入 PostgreSQL/Redis/消息队列/微服务**。单机单用户、SQLite + asyncio 队列足够；换基础设施会把本地部署复杂度放大一个数量级。
3. **不引入 ORM/Alembic**。手写 SQL + 轻量迁移 runner 更符合当前代码体量。
4. **不重写 Tiptap 编辑器、不做富文本、不做协同编辑**。正文是纯文本 + 段落，这是偏移量体系稳定的前提。
5. **不把保存链路开放给插件**。2s 自动保存、Ctrl+S、冲突处理必须由核心独占；插件只能监听 `saved` 事件。
6. **不开放正文写入 API、全局快捷键抢占、全局弹窗/Toast**。低干扰、心流保护是产品硬约束。
7. **不为插件方便修改 `types/api.ts`、`issue_out` 形状或核心表结构**。插件类型走注册表 + 兜底解析。
8. **不引入向量数据库/重排模型**。FTS5 + sqlite-vec + RRF 在当前数据规模足够；先把索引状态和查询路径做稳。
9. **不做多用户/云同步/账号体系**。与本地写作工具定位冲突。
10. **不在 P0 之前优化字体和主包体积**。构建体积影响首启，但保存正确性与插件稳定性优先级更高。

---

## 5. 未来 2–3 个迭代的建议顺序

### 迭代 1：把“会伤正文/会拖死分析”的问题清掉（P0）

范围：

- P0-1 保存链路正确性（前后端）
- P0-2 插件 hook 超时/熔断
- P0-3 Schema 版本化 + 插件迁移骨架
- P0-4 API 契约快照测试

为什么先做：

- 保存是写作工具的生命线；当前切章/冲突/并发/索引失败四类场景都可能让作者丢字或看到假冲突。
- 插件体系已经对外可见，但没有超时/熔断；先修这个，再谈“让第三方写插件”。
- 章节快照、资源账本、插件表都依赖迁移版本；先有版本化，后面的数据模型才不会继续堆 ALTER。
- 契约快照是后续所有迭代的回归保险，越早做越省事。

建议验收：71 项后端测试 + 新增保存/插件/迁移/契约测试全绿；前端 build/typecheck 通过；手工冒烟覆盖切章、冲突、索引失败、插件故障注入。

### 迭代 2：把“插件能用、分析可控”做扎实（P1 前半）

范围：

- P1-1 前端保存协调器与状态边界
- P1-2 插件宿主补全（ErrorBoundary / api / 样式 / 状态）
- P1-3 分析上下文预算与资源账本
- P1-6 前端自动化测试（至少覆盖 adapters、registry、saveController、resolveTextRange）

为什么：

- 迭代 1 解决了“不出事”，迭代 2 解决“可扩展、可观测”。
- 插件宿主补全后，第三方插件才真正能拉自己的数据、渲染自己的面板、失败时不拖垮右栏。
- 分析预算是长篇写作的长期成本控制；没有预算，写得越久越慢越贵。
- 前端测试在保存协调器落地后补，能直接锁住迭代 1 的修复。

### 迭代 3：把“可复现、可运维”补齐（P1 后半 + P2）

范围：

- P1-4 章节快照与 issue 版本绑定
- P1-5 索引/检索一致性
- P1-7 任务队列可观测性与取消
- P2-1 构建体积（cytoscape 懒加载、字体）
- P2-2 插件依赖/热重载（如果确实有第三方插件需求）

为什么：

- 章节快照让分析结果可复现，也让“正文继续编辑后标注错位”有系统性解法。
- 索引一致性决定问答与标注的长期可信度。
- 任务取消/超时是可运维性的最后一块；构建体积与热重载属于体验优化，放在核心稳定之后。

---

## 附录：本次审计动作与验证结果

实际执行（未修改任何源码、未修改 `server/config.yaml`）：

| 命令 | 结果 |
| --- | --- |
| `uv run pytest -q` | 71 passed，仅 1 条 Starlette/httpx 弃用 warning |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过；主 JS 1076.33 kB（gzip 341.23 kB）；Vite 提示 chunk > 500 kB |

说明：

- `server/config.yaml` 已被 `server/.gitignore` 忽略，未纳入 Git；本文不复述其中的任何密钥。
- 本文中的文件链接均指向当前工作区 `e:\aiCode\mojian` 的实际文件。
- 工作量估算按“熟悉项目的一名工程师”计，单位为“人日”，不含需求评审与设计讨论。
