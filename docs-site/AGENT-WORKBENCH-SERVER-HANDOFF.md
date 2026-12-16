# Agent 工作台与 AgentEngine Server 交接

## 云端发布历史

2026 年 12 月 15 日，Studio 用预发的一条成功发布记录复验了 `ListAgentActivations`、`GetAgentDelivery` 和 `GetAgentLogs`。发布详情返回四个阶段、八个小步骤。按发布时间范围查询和按步骤关键词查询均成功。失败流程使用模拟回包验证。版本差异、回滚和跨账号场景需单独验收。

只有明确提示接口未开放时，Studio 才改为展示已获授权的版本摘要，并标明缺失的历史记录、配置差异或交付阶段。摘要只对比选中版本的可见字段。权限错误和网络异常保留原有报错及重试入口。

| 页面 | 当前 Studio 行为 | 仍需 Server 配合 |
| --- | --- | --- |
| 云端发布记录 | 「查看云端发布记录」进入所选实例的历史。按 `ListAgentActivations(AgentId, Page, PageSize)` 分页，展示发布 ID、版本、来源、发布人、状态、步骤和时间。搜索及状态、来源筛选作用于本页。 | 验证控制台、Studio、回滚及异步失败事件。跨页搜索和排序需要服务端查询参数。 |
| 云端版本与差异 | `ListVersions` 展示版本详情、历史规格、构建状态、摘要及发布 ID。选择基准和目标后调用 `GetAgentVersionDiff`，核对返回的版本对，按 `Changes[].Field/Label/Kind/Before/After` 分页展示，敏感值遮盖。 | 明确发布或回滚前真实的 `FromVersionId`，以及首次发布的返回约定。收到当次操作的基准才显示「查看此次发布的版本差异」。`ParentVersionId` 表示版本血缘。 |
| 云端发布详情 | 从历史事件或带 `ReleaseId` 的版本打开 `GetAgentDelivery(AgentId, ReleaseId)`。展示顶层发布人、状态、时间和耗时。按返回顺序显示 `Stages[]` 的标题、描述和 `Progress`，展开阶段查看 `SubSteps[]` 的耗时、错误码和脱敏详情。兼容旧 `Build`、`Deploy`、`Release` 回包。老版本缺少发布 ID 时保留版本详情。 | 请提供真实的失败和回滚样本，明确 `Retryable` 对应的操作和授权，以及历史发布到实例和日志的关联方式。 |

本机的 `op_…` 任务由 `deployments/publications` 返回，反映 Studio 提交进度。若要与跨端的发布事件合并，需要提交回执和云端事件都提供同一个持久化标识。已有 `GetAgentUpdateOperation` 可以按 Agent 和操作 ID 查询单次更新。

列表／详情使用 `Source=console|studio` 表示 Agent 创建来源，单次发布使用 `ReleaseSource`。Studio 从 `GetAgent.Deployment.Storage` 和顶层 `Network` 展示当前配置；历史版本的规格、构建状态及摘要取自所选版本。当前运行版本由 `GetAgent.DeploymentState` 回读。有关联历史部署回执时，回滚沿用该回执。对仅在云端留有历史版本的托管 Agent，Studio 按当前账号和区域重读目标版本的 `CanRollback` 与运行版本，核验 `RollbackVersion` 权限，并携带 `ExpectedVersionId` 和同一请求的 `ClientToken` 提交。运行版本与目标一致后显示回滚已生效。

`ListInstances` 按 Agent 返回 `InstanceId`、`InstanceName`、`Version`、`CreatedAt`。`GetAgentLogs` 支持按实例名、毫秒时间窗和 `Keyword` 查询。发布流水线上的「查看日志」按所选 Agent 和发布时间窗查询。失败步骤的「查看日志」还会用 `SubSteps[].Code` 作为 `Keyword`。这属于时间和内容筛选，同一时间的其他发布可能也有匹配行，空结果不能证明步骤没有执行。精确关联旧 Pod 仍需平台提供发布到实例的映射和日志保留期。查看当前实例可打开「云端 Agent → 云端运行 → Pod 日志」。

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

## 云端部署授权联调

Studio Host 使用当前 AK/SK 对实际部署 Action 签名。首次发布检查 `CreateAgentProduct`，原地更新检查带目标 `AgentId` 的 `UpdateAgent`，平台版本回滚检查带目标的 `RollbackVersion`。KOP 签名查询参数使用 `DryRun=true`。只有 HTTP 412 且错误码为 `DryRunOperation` 才通过。授权拒绝、凭证无效和连接失败会在构建或上传前阻止提交。确认发布时重新检查，实际写入仍由服务端鉴权。

操作权限通过后，Host 用同一份云端配置调用只读接口 `CheckIamRole`。Server 返回 `Code=0`、`Data.RoleName=KsyunAgentEngineDefaultRole` 和 `Data.HasPermission=true` 时，角色检查才通过。角色缺失、无权查询、服务暂不可用分别提示，均停止提交。角色详情只在 Host 内处理。本地编辑、只读查询和删除无需这项角色检查。

联调时使用同一个预发 Agent，分别用可部署账号和只读子账号打开发布确认。只读账号仍可保存本地草稿，网关拒绝操作后不再查询角色。再使用操作有权限但默认角色缺失的账号，确认界面提示联系管理员授权，且没有 KS3 上传、正式创建或更新请求。预览后撤权再确认也应终止，重新检查并再次确认后才能提交。

## 云端自动化联调

「云端 Agent → 自动化」复用现有的云端调度接口和 Agent 级授权。「定时任务」由 DSH 侧栏管理。云端调度已启用且声明 `agentkit.responses/v1` 时，可为该 Agent 创建和执行任务。

联调 DSH Native、Codex 和 KSXC 时分别核对 `ListAgentSchedules`、手动执行和到点执行。服务端返回的 `Availability.ExecutionPolicy` 同时声明 `PermissionMode=read-only` 和 `OnInteraction=stop` 时，表单展示只读和暂停说明。缺少契约的旧环境仍可读历史。权限或连接不满足时读取 `Availability.UnavailableReason`，执行后读取 `DisabledReason` 和 `ErrorCode`。

验证 KSXC 的原 IAM 用户、企业连接和部署模型。撤销连接后不得换用其他凭据。模拟执行断流时，核对会话、调用 ID 和执行版本，仅在确认同一次调用终态后恢复结果。结果不确定时保留记录并暂停，不自动重投。

用控制台或 API 创建的受支持托管 Agent，在没有本机部署记录的 Studio 中进入「云端 Agent → 自动化」。同一账号下 `GetAgent` 确认身份后读取任务。成功返回空数组时应显示「暂无自动化任务」，撤销读取权限后应显示权限提示，断网时应能重新加载。预发已观察到 `Availability.Enabled=true` 且未返回 `RuntimeContracts` 的情形，任务可读，新建和模板入口等待调度服务声明支持。

联调时用已部署的 Agent 创建一条计划，核对暂停、恢复、立即执行、执行记录和删除。切换至另一台部署实例后，计划及回执应随 Agent 一同切换。

## 运行观测与 Span

工作台「运行观测」可以从本机保留的 Trace 打开 Span，分别查看基本信息、事件和属性。云端会话和 Turn 使用已有 AgentEngine 会话接口。用户可选择会话读取最多 100 条事件，定位最新成功之前的失败。仅在 Agent、云端会话、Invocation 唯一匹配并复核 Trace ID 后才显示本机 Span。若要跨设备查看云端 Trace 全量记录，请提供按当前身份和 `AgentId` 授权的 Trace 分页查询、按 Trace ID 获取 Span 的接口，以及 Turn／Invocation 与 Trace 的关联字段。每个 Span 需要稳定的 ID、父 ID、名称、类型、起止时间、状态、本 Span 自己的事件和脱敏属性。

联调时从另一个设备对同一预发 Agent 发起带工具调用的会话，在 Studio 用 Turn ID 找到对应 Trace，核对父子 Span、事件归属、耗时和 Token 计数。另测无事件的 Span、无权账号、采样缺失和延迟入库。当前会话事件及本机保存的记录各自保留其数据来源。

预发曾在重开会话后的 `RunAgent` 收到业务码 `409`，稍后在同一会话手动重试成功。对照会话重开后可继续，触发条件尚未确定。Studio 保留请求 ID，提示核对执行状态，不自动重发。请 Server 按原请求追查会话并发、未完成轮次及幂等处理，给出可区分的冲突原因和安全重试条件。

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
- 生成草稿后，列表与详情用当前云端凭证范围、云端 Agent ID 和本地草稿保存的来源匹配。核对同名独立 Agent、切换账号和区域、删除本地草稿后重新导入，以及重启后用两个 ID 分别搜索。整个过程只应读取云端，重新导入使用当前运行定义。Studio 只保留上次删除的本地修订号，再次导入沿用原 ID 并增加修订号，使旧编辑窗口和旧构建无法覆盖新草稿。重新导入可恢复云端已发布的定义，本机尚未发布的编辑和本地凭证需另行保留。
- 无本机发布回执的草稿可按原云端 ID 预检单副本、声明式托管实例的原地更新。Studio 核对凭证范围、来源版本、更新权限、规格和镜像，要求重新绑定模型，并展示资源差异。确认后提交 `ExpectedVersionId` 和 `ClientToken`。目标不唯一、版本漂移或需要运行包时停止，禁止改为新建。北京六预发已验证只读预检。写入、重试和回滚已用隔离样例验证，仍需用独立预发实例核对真实回执、并发换版冲突和回滚后的运行定义，确保全程沿用原云端 ID。
- 知识库、记忆库和技能空间在 AgentKit 控制台创建。Studio 支持分别打开对应页面和刷新目录，再按当前云端连接的账号及区域绑定资源。若控制台需要自动切换到 Studio 所选区域，请提供稳定的跳转参数约定。
- 「星流 API-Key」选择 Studio 已配置的星流连接，再用该连接下的模型。新建 Key 跳转星流控制台，凭证录入继续使用 Studio「模型与凭证」。

本地工作台首发按草稿选择的实例规格生成发布预览。更新既有实例时，预览使用该实例的规格，并沿用现有的目标核对和发布确认流程。

## 预发镜像目录一致性

发布预览会核对 Studio 目录中已发布的版本与 Server 托管运行时目录中的版本及镜像摘要。默认版本退出 Server 目录后，首发可使用两个目录中都有效的版本，并在确认页显示所用版本。已指定的版本不可用时，Studio 在提交前提示重新选择。

预发北京六的 DSH Native Studio 默认版本已从 Server 目录移除。Server 对该版本的创建请求会重新选取运行时。请在下架和发布运行时版本时同步更新两个目录，确保默认版本和镜像摘要一致。若没有共同版本，Studio 会阻止发布。
