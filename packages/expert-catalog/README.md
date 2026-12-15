# Studio Expert Catalog

本包提供 DSH 目录服务、校验器和 React 视图。专家定义、团队分工、连接器配置、图片和技能文件随目录独立分发。更新内容时递增模板版本和目录 revision，无需重发 Studio。

## 目录来源

- Studio Host 通过 `config.catalog` 注入服务。默认使用 AgentEngine Server 和对应环境的公开 KS3 快照。仅在查看详情或创建时读取完整定义，技能文件在安装时按摘要下载。
- 独立插件可以提供 `catalog` 或 `catalogFile`。未配置时返回空目录。原 `./seed` 导出已移除，调用 `createExpertCatalog(source)` 时请传入完整目录。
- 本地预览可以设置 `AGENTKIT_TEMPLATE_CATALOG_FILE`，值为已评审的 `catalog.json` 绝对路径。技能目录以该文件所在目录为基准。个人导入内容不能直接用于公共分发。

## 发布与回放

1. 使用 `exportTemplateDefinition` 从 Agent Revision 提取可复用字段。它会移除环境绑定，将资源引用转成要求。仍需检查提示词、来源许可和依赖文件。
2. 准备完整目录。用 `collection: "studio"` 标注精选内容，其余内容进入社区。仅供组队的角色加 `teamRoleOnly: true`，团队通过模板 ID、版本和摘要引用角色。发布脚本不会自动合并样例或上一次的目录。
3. 运行 `validateReviewedCatalog`，再用 `auditTeamTemplateCatalog` 检查分工和角色定义。核对模型、知识库、记忆库、技能和连接器均由使用者绑定。定义兼容不代表已验证模型输出。
4. 先校验不可变资源和完整快照，再切换对应环境的目录版本。目录按账号、环境与类型隔离，同一进程复用 30 秒内的请求。断网可查看上次成功的列表，首次离线会提示重试。

## 接入

`src/index.mjs` 通过 Cordis 提供 `studioTemplates`。`src/catalog.mjs` 提供 `list/get/prepare` 和定义导出。`src/client.mjs` 接受 Studio 注入的 Host RPC 与创建页。

`agentkit.studio.templates/v1` 沿用 `templates/list`、`templates/prepare` 和 `templates/export`。创建和编辑继续使用 `agents/create-local` 与 `agents/update-local`。`metadata.templateSource.catalog` 中的 `studio-builtin` 用于兼容历史记录，具体版本由 `catalogId`、模板 ID 和摘要定位。变更目录不会改写已创建的专家和团队。
