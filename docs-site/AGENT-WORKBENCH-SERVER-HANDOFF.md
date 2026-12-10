# Agent 工作台与 AgentEngine Server 交接

## 云端发布历史

本节对照《端云协同-平台改造接口设计》，范围为云端 `ManagedRuntime`。Studio `main@6e4b9f5e` 已有版本列表、回滚和实例日志，Host 白名单尚未接入 `ListAgentActivations`、`GetAgentVersionDiff`、`GetAgentDelivery`。核对的 Server `master@368bee98` 中也尚未找到这三个 Action 路由。联调时需确认这些接口在目标预发的路由、授权和真实响应。

### 发布记录

- **现有实现**。本地 Agent 的「发布记录」通过 `deployments/publications` 读取当前凭证范围内的 Studio 任务，按 `op_…` 展示本机发布进度和回执。搜索、筛选、排序及分页针对已加载的最近 100 条记录。「查看云端发布记录」目前打开所选 Agent 的「版本管理」，云端版本页读取 `ListVersions`。
- **可按接口文档接入**。用云端 `AgentId`、`Page`、`PageSize` 请求 `ListAgentActivations`，用 `Items`、`Total`、`Page`、`PageSize` 做事件分页。记录可直接映射 `ReleaseId`、`ReleaseState`、`ReleaseSource`、`VersionId` / `VersionName`、`Publisher`、`StartAt` / `EndAt`，并用 `DeployStatus`、`CurrentStep`、`FailedStep`、`ErrorCode` 展示状态详情。详情通过选中的 `AgentId` 和 `ReleaseId` 打开。
- **待联调确认**。`ReleaseId` 是云端发布事件 ID，Studio 的 `op_…`、部署回执 ID 和预览中的运行时镜像 `releaseId` 各有独立用途。若要把本地进度和云端结果合并成同一条，请在提交回执或云端记录中提供可稳定匹配的 `ReleaseId` 或持久化的操作关联标识。文档中的列表请求只有分页。若保留全量发布 ID 搜索、状态／来源／目标版本筛选和起止时间排序，需要 Server 约定查询参数及稳定排序。仅本页筛选时应标明范围。
- **状态及旧数据**。文档确认 `success` 和 `rolled`，`publishing`、`rolling`、`failed` 还需要异步操作记录。异步记录接入前，将未识别状态显示为待核对，继续用本机回执跟踪 Studio 发起的操作。现有 `GetAgentUpdateOperation` 可按 `AgentId` 和 `OperationId` 查单次更新，发布记录仍按事件分页读取。老 Agent 的版本派生记录需要确认是否有可查询的 `ReleaseId`。缺失时显示暂无发布详情。

### 云端版本和版本差异

- **可直接复用**。云端版本表已通过 `ListVersions` 读取版本号、标签、时间和状态，使用 `TotalCount` 分页。运行版本由 `GetAgent.DeploymentState` 回读，`ListVersions.Status=current` 用于标识平台当前版本。托管回滚沿用 `CanRollback`、`RollbackDisabledReason`、已关联的 Studio 部署回执和 `ExpectedVersionId` 核对。
- **版本展示要补**。文档约定的 `ListVersions.BuildStatus`、`Location`、`Spec`、`Summary`、`ReleaseId`、`ParentVersionId` 需要扩展回包及 Studio 的版本表／详情抽屉。老版本允许 `ReleaseId` 为空。`Summary` 用于展示摘要，若要校验制品需另有 digest。文档中 `BuildStatus` 目前只有 `built`，真实构建失败需单独回执。读取历史版本时使用该版本的规格。若展示模型、技能或配置快照，也需由历史版本数据提供。当前 `ListAgents`、`GetAgent` 的 Studio 调用可复用，文档新增的 `Source=console|studio` 待两端透传，用于展示 Agent 来源。`ReleaseSource` 则用于展示单次发布来源。
- **历史差异要接**。现有「对比构建定义」按两个本地构建读取冻结快照，「发布前配置对比」使用当前云端配置和候选草稿。历史发布详情可复用对比展示，数据改接 `GetAgentVersionDiff(AgentId, FromVersionId, ToVersionId, Page, PageSize)`。核对返回的版本 ID 和版本名，按 `Changes[].Field/Label/Kind/Before/After` 渲染，使用 `Total` 分页。密钥值按 Server 脱敏结果展示。发布记录已有目标 `VersionId`，仍需确定每次发布或回滚开始前的版本。请明确在事件或详情中如何取得 `FromVersionId`，以及首次发布无基准版本时的返回约定。`ParentVersionId` 用于版本血缘，回滚时仍需按当次操作确定对比方向。

### 发布详情

- **可直接复用**。`GetAgent` 提供当前 Agent 状态、存储和网络。核对的回包路径是 `Deployment.Storage` 和顶层 `Network`，Studio 详情需按需投影。Host 部署客户端已有 `ListInstances` 和 `GetAgentLogs` 调用能力。现有「发布日志」按本机阶段显示四步进度，实例日志从所选本地部署回执读云端最近的 `Stdout`。
- **云端详情要接**。`GetAgentDelivery(AgentId, ReleaseId)` 提供 `Build`、`Deploy`、`Release` 阶段及 `Deploy.Steps[]`。Studio 要新增以云端发布事件为范围的详情入口，显示阶段时间、当前及失败步骤、`FailedSubStep`、`ErrorCode` 和脱敏摘要。部署事件使用文档约定的 `deploy_started`、`prepare`、`init_container`、`network_prepare`、`workload_start` 和 `health_check`。部署步骤为空时显示阶段摘要。文档的 `Retryable` 和 `Attempt` 可展示重试信息，接入「重试部署」前需确认可调用的操作及授权。
- **实例和日志范围待联调**。`ListInstances` 能按 Agent 查实例及状态，返回 `InstanceId`、`InstanceName`、`Version`、`CreatedAt`，请求暂无发布 ID。历史详情需确认发布如何关联实例、`Version` 能否匹配平台版本 ID，以及实际启动时间的来源。`GetAgentLogs` 支持 `Instance`、毫秒级 `StartTime/EndTime`、`Keyword` 和分页。需确认旧实例日志的保留情况及失败步骤能否用实例和时间窗准确定位。关联不足时只标注为 Agent 运行日志或暂无历史日志。

### 联调验收

1. 在同一预发区域和子账号下，先核对三条新增 Action 的授权、响应外层及 `RequestId`。使用隔离的托管 Agent，记录每次操作的 `AgentId`、发布 ID、版本 ID 和可关联的操作回执。
2. 在同一 Agent 先从 Studio 发版，再用控制台更新并回滚。另用隔离资源触发一次部署失败。核对每个云端事件的来源、状态、目标版本和时间，刷新后各出现一次。核对本机进度与云端事件按同一个操作的关联标识合并。将 `PageSize` 调小以核对跨页和空页，并测试老版本缺发布 ID 时的显示及异步状态缺省。
3. 打开更新及回滚的变更对比，确认基准和目标对应当次操作。比较测试提示词、模型或资源变化，检查字段排序、分页、空差异、密钥脱敏，以及首次发布无基准版本的状态。新版就绪后核对当前运行版本仍以实例回读为准。
4. 分别打开成功及失败的发布详情，逐项核对阶段与步骤、时间、失败码和脱敏详情。验证实例列表、按实例和时间窗读取的日志，以及旧发布缺步骤或缺历史日志时的显示。确认重试契约后，再用失败样本验重试回执。
5. 在同一个本地 Agent 的两个云端实例之间切换，确认发布列表、差异、详情和日志跟随所选实例。使用错误的 Agent、版本、发布 ID 组合和无权的测试身份验证授权拒绝。保存脱敏回包及页面截图，清理验收资源。

### 托管实例就绪、对话连通性与 Pod 日志

- 预发联调已见到同一时刻控制面返回 `Basic.Status=RUNNING`、`Basic.ReadyReplicas=1`、`DeploymentState.Ready=true` 且期望版本等于运行版本，本机访问运行入口却报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。Studio 按 Server 的 `Basic.Status` 展示运行状态，按目标版本核对原地更新和回滚。状态刷新仅读取控制面，对话开始时核验运行入口。请网关同事核对预发入口的证书链与桌面 Host 的信任链。验收时用原始证书校验访问该入口，再从 Studio 发起一次实际对话。
- 首次创建、原地更新、回滚分别记录目标 Agent ID、目标版本、运行版本和就绪副本。返回列表观察状态自动变化。更新和回滚应保持同一云端 ID，回滚后晚于运行版本的本地草稿应显示「有未发布变更」。预发曾在 `RUNNING` 时短暂返回目标与运行版本不一致，也出现过一次 IAM 身份查询失败。联调时分别记录控制面回包与时间，确认发布预览可在恢复后重新检查，期间不重复提交。
- 预发 `ListInstances.InstanceName` 是可传给 `GetAgentLogs.Instance` 的 Pod 名称，`InstanceId` 可以是独立的 UUID。「云端运行 → Pod 日志」按 Agent 和所选 Pod 跟随最近 200 行 stdout，每 5 秒重新查询。请用有多个副本和超过 200 行的实例核对隔离及分页尾部。历史发布对应的旧 Pod、日志保留期和可续读的流式接口仍请 Server 确认。

## 云端自动化联调

「云端 Agent → 自动化」复用现有的云端调度接口和 Agent 级授权。「定时任务」由 DSH 侧栏管理。云端调度已启用且声明 `agentkit.responses/v1` 时，可为该 Agent 创建和执行任务。支持渠道投递的环境还需要声明 `ChannelOutbox/v1`。

联调时用已部署的 Agent 创建一条计划，核对暂停、恢复、立即执行、执行记录和删除。切换至另一台部署实例后，计划及回执应随 Agent 一同切换。

## 云端官方诊断

「云端 Agent → 云端运行 → 云端会话」用 `ListSessions(IncludeLatestTurn=true)` 读取最近 Turn，用 `GetSession` 核对会话归属，再用 `ListSessionEvents` 拉取所选会话的运行和工具事件。官方诊断需要 Server 以同一轮次为单位提供可展示的诊断结果。Studio 的「AI 辅助诊断」由本地配置的默认模型根据事件元数据生成。

### 接口和字段

建议提供一个只读 Action `GetSessionTurnDiagnosis`，入参为 `AgentId`、`SessionId`、`InvocationId`，其中 `InvocationId` 对应页面上的 Turn ID。沿用现有 Action 响应外层和身份授权。成功响应将下表字段放在 `Data` 中。Server 按当前身份、账号和区域校验 Agent、会话及轮次的归属，尤其在同一会话中有多个 Turn 时，按请求中的轮次返回。Agent、会话或轮次不在可见范围内时返回 `404`。签名无效和身份认证失败沿用现有错误响应。

| 响应字段 | 说明 |
| --- | --- |
| `AgentId`、`SessionId`、`InvocationId` | 必填。回显已校验的作用域，Studio 用这三个字段核对结果归属。 |
| `TurnStatus`、`DiagnosisStatus` | 必填。前者沿用运行事件中的状态。后者用 `ready` 表示有结果，`pending` 表示正在生成，`unavailable` 表示暂无可展示结果。 |
| `DataSource`、`UpdatedAt`、`Degraded` | 诊断依据的数据来源、结果更新时间，以及证据是否降级。来源沿用 `runtime`、`control`、`control_fallback` 的约定。时间带时区。 |
| `ErrorCode`、`FailureStage`、`RunRequestId`、`VersionId` | 有证据时返回。失败阶段沿用 Studio 已可识别的值，例如 `model`、`tool`、`authorization`。`RunRequestId` 是当时执行的请求 ID，外层 `RequestId` 用于追踪本次诊断查询。`VersionId` 指该 Turn 实际运行的版本。 |
| `Diagnosis.Summary`、`Diagnosis.CauseStatus`、`Diagnosis.RootCause` | `ready` 时返回可展示摘要和根因状态。`CauseStatus` 区分 `confirmed`、`suspected`、`unknown`。按根因状态给出已确认原因、疑似原因或证据不足的说明。 |
| `Diagnosis.Evidence[]`、`Diagnosis.NextSteps[]` | 返回结构化证据和排查建议文本列表。证据项包含脱敏的 `Summary`，并附可用的 `EventType`、`SeqId`、`Timestamp` 和 `ErrorCode`。 |
| `UnavailableReason` | 暂无结果时的可选原因码，例如 `NOT_RECORDED` 或 `RUNTIME_UNSUPPORTED`。读取超时或服务错误走 Action 错误响应，Studio 据此显示可重试状态。 |

诊断响应只传可展示的脱敏摘要和关联标识。会话正文、提示词、工具参数、凭证及原始日志留在各自的授权数据源中。只有 `AUTH` 一类错误码时，可给出认证或授权失败的判断，具体到凭证过期、被撤销等原因需要独立证据。

### 联调验收

北京六预发已用隔离的 `ManagedRuntime` 验证 `failed / AUTH` 的事件回读和 Studio 的「AI 辅助诊断」。官方诊断接口就绪后按以下场景联合验收。

1. 在同一区域用已授权的子账号创建一个隔离的 `ManagedRuntime`。在同一会话先跑一次成功对话，再用无效测试模型凭证触发真实鉴权失败，记录 `AgentId`、`SessionId`、`InvocationId` 以及 Server 回执。刷新「云端会话」，确认失败轮次出现在默认的异常列表。
2. 点「查看异常 Turn → 读取并查看」。核对时间线与官方诊断返回的三个作用域字段一致。用预发回执核对错误码、失败阶段和可用的执行请求 ID。检查页面按证据强度呈现根因、证据和建议，并用独立测试配置验证官方结果可在 Studio 未配置诊断模型时读取。
3. 打开正常 Turn 和暂无官方结果的异常 Turn，核对已完成状态和暂无结果提示。若 Server 支持异步生成，核对刷新后从 `pending` 转到 `ready`。分别核对部分证据和临时读失败，页面显示对应状态，仍可查看已读到的时间线，「AI 辅助诊断」保留独立入口。
4. 在同一会话中切换两个 Turn，再切换会话和 Agent，核对报告跟随所选轮次。用预发测试资源验证错误的 Agent、Session 或 Invocation 组合，以及无权的第二个测试身份，均收到既有授权约定的拒绝响应。更新测试实例后再读历史 Turn，有 `VersionId` 时应回显历史运行版本。
5. 保留脱敏的请求与响应、请求 ID 和页面截图，清理验收专用资源。

## 托管运行时、模型和资源

- Studio 的云端新建及生命周期验收覆盖 `ManagedRuntime`。本地 Agent 草稿通过现有发布流程创建或更新云端实例。
- 无本地部署回执时，DSH、Codex 和 KSXC 可从已就绪的云端版本生成草稿。Studio 从 `GetAgent` 核对 `DeploymentState.Ready`、相同的 `DesiredVersionId` 和 `ObservedVersionId`，并校验 `RuntimeConfig.ManifestFormat`、`ManifestSha256` 及实际 `ManagedRuntimeConfig.Manifest`。工作区保存运行时类型、名称、描述、系统提示词和来源版本，模型与资源由用户在本地绑定。
- 知识库、记忆库和技能空间在 AgentKit 控制台创建。Studio 支持分别打开对应页面和刷新目录，再按当前云端连接的账号及区域绑定资源。若控制台需要自动切换到 Studio 所选区域，请提供稳定的跳转参数约定。
- 「星流 API-Key」选择 Studio 已配置的星流连接，再用该连接下的模型。新建 Key 跳转星流控制台，凭证录入继续使用 Studio「模型与凭证」。

本地工作台首发按草稿选择的实例规格生成发布预览。更新既有实例时，预览使用该实例的规格，并沿用现有的目标核对和发布确认流程。

## 预发镜像目录一致性

发布预览会核对 Studio 目录中已发布的版本与 Server 托管运行时目录中的版本及镜像摘要。默认版本退出 Server 目录后，首发可使用两个目录中都有效的版本，并在确认页显示所用版本。已指定的版本不可用时，Studio 在提交前提示重新选择。

预发北京六的 DSH Native Studio 默认版本已从 Server 目录移除。Server 对该版本的创建请求会重新选取运行时。请在下架和发布运行时版本时同步更新两个目录，确保默认版本和镜像摘要一致。若没有共同版本，Studio 会阻止发布。
