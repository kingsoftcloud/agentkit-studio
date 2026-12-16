# AgentKit Studio 文档维护规范

## 0. 以当前产品和源码为准

先从用户要完成的任务出发，核对实际界面、权限与失败提示。涉及版本时，分别核对 `package.json`、`studio.plugin.json`、`dsh-pin.json` 和已发布制品。历史变更留在版本说明中，日常操作只维护当前路径。

## 1. 硬约束（违反即失败）

1. **双语 1:1**：每个 `foo.mdx` 必须同时有 `foo.en.mdx`。页面集合、`meta.json` 导航项、标题层级必须一一对应。
2. **不编造**：任何能力、命令、配置项、错误码都必须能在源码里找到依据。不确定就去读代码；读不到就不写。
3. **不写内部信息**：内网域名、凭证值、私有仓链接、分支名、裸 commit SHA、CI 运行号、个人绝对路径、内部模型代号（`deepseek-v4.1-flash-1017`）一律不出现。
4. **不写未实现的能力**：`src/client/pages/domain.mjs` 的四页空态、`resource-retry-design.md` 里的提案部分，都不算已交付能力。要么标 `status: beta`，要么不写。
5. **术语统一**：见 §6。同一个概念只允许一个名字。

---

## 2. 目录与导航

中英文 MDX 与导航位于 `docs-site/content/docs`。每个中文页面都要提供同目录的 `.en.mdx`，导航顺序以各目录 `meta.json` 和 `meta.en.json` 为准。使用现有章节组织任务指南、概念、排障、扩展与发布说明。

升级入口固定在 `releases/upgrade.mdx`。旧书签由静态构建生成相对跳转页，保留语言和站点前缀，不把过期版本重新加入导航。每次发布同步检查首页、安装、兼容表、升级指南、两种语言的版本说明与根目录 `CHANGELOG.md`。区分源码基线、已发布 npm 包和官网可下载的正式版。

## 3. Frontmatter

```yaml
---
title: 页面标题            # 必填，与 H1 语义一致（正文不再写 H1）
description: 一句话说明   # 必填，会进 <meta description> 和 OG 图
status: new               # 可选：new | beta | deprecated，渲染为侧边栏徽章
---
```

- `title` 中文页用中文，英文页用英文。
- `description` 40–90 字，说清「这页解决什么问题」，不要写「本文介绍了……」。
- 正文从 `##` 开始（`title` 已经是 H1）。

---

## 4. 链接规范（最容易出错，务必遵守）

| 场景 | 写法 | 例子 |
| --- | --- | --- |
| 正文 Markdown 链接 | 相对当前文件、带 `.mdx` | `[快速开始](./quickstart.mdx)` / `[概念](../concepts/index.mdx)` |
| `<Card href>` | 绝对路径，中文 `/docs/...`，英文 `/en/docs/...` | `href="/docs/concepts"` / `href="/en/docs/concepts"` |
| 锚点 | 直接 `#小节` | `[见下](#配置) ` |
| 外部链接 | 完整 URL | `https://github.com/...` |

- ❌ 不要写 `./quickstart`（缺 `.mdx`，Fumadocs 不会解析）。
- ❌ 不要写 `./quickstart.html`。
- ❌ 不要写 `docs/quickstart.mdx`（会被当成仓库路径）。
- 英文页的 Markdown 链接同样写中文源路径（`./quickstart.mdx`），运行时按当前语言解析。

---

## 5. 组件用法

```mdx
<Callout type="info" title="可选标题">说明文字</Callout>
<Callout type="warn">风险提示</Callout>
<Callout type="error">会导致失败的操作</Callout>

<Steps>
<Step>### 步骤标题
步骤内容
</Step>
</Steps>

<Tabs items={['macOS', 'Windows']}>
  <Tab value="macOS">内容</Tab>
  <Tab value="Windows">内容</Tab>
</Tabs>

<Cards>
  <Card title="标题" href="/docs/concepts">描述</Card>
</Cards>

<TypeTable
  type={{
    'runtime.type': { description: '运行时类型', type: "'dsh-native' | 'harness' | 'codex'", default: "'dsh-native'" },
  }}
/>
```

- **能用表格就不用卡片**；能用文字就不用图。
- 代码块必须标语言：` ```sh `、` ```json `、` ```ts `、` ```text `。
- 命令行块用 `sh`，Windows 差异单独给一个 `powershell` 块，不要在正文里提一句。

---

## 6. 术语表（唯一正确写法）

| 中文 | English | 代码 / 值 | 说明 |
| --- | --- | --- | --- |
| 智能体 | agent | `agentId` | 一份可复用的能力配置 |
| 修订版本 | revision | `revision` | Agent 的不可变快照 |
| Agent 构建 | build | `buildId` | 把某个 revision 固化 |
| 构建 | build（动词同形） | — | — |
| 会话 | session | `sessionId` | DSH 拥有的对话与转录 |
| 一次运行 | run | `runId` | 一个 turn |
| 运行时类型 | runtime type | `runtime.type` | 见下 |
| DSH 原生 | DSH Native | `dsh-native` | 默认运行时 |
| KSXC | KSXC | `ksxc` | 企业模型运行时 |
| StarOrigin Harness | StarOrigin Harness | `harness` | 独立 Harness 服务（历史别名 AgentKit Harness / Native Harness，**不要再用**） |
| Codex | Codex | `codex` | Codex App Server |
| 资源绑定 | resource binding | `resources` | 挂到 revision 上的资源集合 |
| 托管运行时 | managed runtime | — | 云端常驻运行环境 |
| 冻结运行时 | frozen runtime | — | build 时锁定的运行时配置 |
| 专家模板 | expert template | — | 预置 Agent 模板 |
| 专家团 | team | `teamId` | 多角色协作单元 |
| 插件市场 | plugin market | — | DSH 插件页内的精选索引 |
| 宿主 / Host | Host | — | DeepSeek Harness 进程 |
| 工作区 | workspace | — | 会话绑定的目录 |
| 思考深度 | reasoning effort | — | 模型思考预算 |
| 下一句提示 | prompt prediction | — | 输入预测 |
| 执行策略 | execution policy | `read-only` / `workspace-write` / `danger-full-access` | 默认 `workspace-write` |

**改名规则**：英文术语首次出现时给中文 + 括号英文，之后统一用中文（英文页反之）。
API 字段名、枚举值、错误码**永远不翻译**。

### 6.1 平台支持矩阵（写死，不要自行扩展）

| 平台 | 架构 | 安装包 | 状态 |
| --- | --- | --- | --- |
| macOS | **Apple Silicon (arm64)** | `.dmg` | ✅ 支持 |
| macOS | Intel (x64) | — | ❌ **不支持**，文档里不出现 mac-x64 安装包 |
| Windows | x64 | `.exe`（NSIS） | ✅ 支持 |
| 浏览器（作为 DSH 插件） | — | npm 包 | ✅ 支持 |

> 历史文档里的 `AgentKit-Studio-mac-x64.dmg` 是错误信息，**任何页面都不要写**。

---

## 7. 从源码更新参考页

运行 `node docs-site/scripts/extract-reference.mjs` 刷新生成的中英文参考内容。检查文件头的生成标记，手写导览和说明继续单独维护。协议操作、命令、错误码等数量跟随生成结果，正文链接到对应参考页即可。

DSH 基线变化时，在有固定提交的检出上运行 `pnpm docs:slots --source ../deepseek-harness`，再加 `--check` 验证。检查 `docs-site/lib/dsh-slots.json` 和两种语言的扩展位页面。只保留当前固定版本的清单。实际检出路径可以替换。

## 8. 每类页面的骨架

### 8.1 概念页（concepts/*）
1. 一句话定义（加粗）
2. 为什么需要它（问题场景）
3. 它和相邻概念的关系（表格或 mermaid）
4. 关键规则 / 约束（列表）
5. 相关任务（链接到 guides）
6. 相关参考（链接到 reference）

### 8.2 任务指南（guides/*）
1. 适用版本 / 前置条件（Callout）
2. 操作步骤（`<Steps>`，每步可复制）
3. 成功后的样子（怎么验证）
4. 常见错误（表格：错误码 → 原因 → 处理）
5. 相关参考

### 8.3 参考页（reference/*）
1. 一句话说明这份契约
2. 字段/枚举表（`<TypeTable>` 或 Markdown 表格）
3. 约束与默认值
4. 版本与兼容性
5. 开发者入口（源码路径）

### 8.4 排障页（help/troubleshooting）
按「症状 → 错误码 → 原因 → 处理」四列表组织，错误码可搜索。

---

## 9. 长度与密度

| 页面类型 | 目标行数 | 说明 |
| --- | --- | --- |
| 概念页 | 90–160 | 讲透一个概念，不铺开 |
| 任务指南 | 120–220 | 步骤 + 验证 + 错误处理 |
| 参考页 | 60–200（表格为主） | 密度优先，不写废话 |
| 排障 / FAQ | 80–150 | 条目化 |
| 贡献页 | 100–180 | 可执行命令 |

**禁止**：「需要注意的是」「简单来说」「强大的」「一站式」「无缝」这类填充词。

---

## 10. 提交前自检

跑仓库自己的门禁，不要另写一次性脚本：

```sh
make docs-site-check                       # 双语 1:1、断链、标题层级、frontmatter、公开边界
node scripts/public-surface-audit.mjs      # 仓库级红线：内网主机、凭证形态、个人绝对路径
make docs-site-build                       # 静态导出能编译（MDX 语法与 frontmatter 在这里暴露）
```

门禁通过后，从静态导出中验证中英文导航、页面锚点和旧书签跳转。涉及安装、升级或发版时，核对用户实际下载的构建。
