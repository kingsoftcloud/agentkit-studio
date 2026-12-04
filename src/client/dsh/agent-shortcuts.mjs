// Register shortcuts with the same composer and session services as the built-in commands.
export function installAgentShortcuts(ctx, { window, CustomEvent, actions, navigateStudio }) {
  ctx.inject(['commandUi', 'sessions', 'uiWorkspace', 'workspaces', 'remoteAccess', 'modelDirectories'], scope => {
    scope.effect(() => {
      const { commandUi, sessions, uiWorkspace, workspaces, remoteAccess, modelDirectories } = scope;
      const snapshot = () => sessions.list.getSnapshot();
      const topLevel = sessionId => sessions.subagentAddress(sessionId) === undefined;
      const archived = () => new Set(workspaces.list.getSnapshot().archivedSessionIds);
      const canOpen = (session, archivedIds) => session && !session.blank && session.origin !== 'subagent' && !archivedIds.has(session.id);
      const report = error => actions.confirm({
        title: '无法完成指令', detail: error?.message || '请稍后重试',
        confirmLabel: '知道了',
      });
      const command = (name, label, description, ui, available = () => true) => commandUi.register({
        name, label: () => label, description: () => description, available, ui,
      });
      const action = (name, label, description, run, available) =>
        command(name, label, description, {
          kind: 'action',
          run: session => { void Promise.resolve().then(() => run(session)).catch(report); },
        }, available);

      const requireOpenable = id => {
        const { ids, byId } = snapshot();
        if (!ids.includes(id) || !canOpen(byId[id], archived())) {
          throw new Error('该会话已不可用');
        }
      };
      const navigationTimers = new Set();
      const sessionPicker = (name, label, description) => command(name, label, description, {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: '搜索会话',
          empty: '没有可打开的会话',
          noResults: '没有匹配的会话',
        }),
        async options({ sessionId }, signal) {
          signal.throwIfAborted();
          const catalog = snapshot();
          const archivedIds = archived();
          return catalog.ids.flatMap(id => {
            const session = catalog.byId[id];
            return !canOpen(session, archivedIds) ? [] : [{
              id, label: session.displayTitle, detail: session.cwd, active: id === sessionId,
            }];
          });
        },
        onSelect({ id }, { sessionId }) {
          requireOpenable(id);
          // The popup consumes its command using the source composer after onSelect returns.
          // Keep that Session retained until consumption has settled.
          const timer = window.setTimeout(() => {
            navigationTimers.delete(timer);
            if (!snapshot().byId[sessionId]?.retainedBy?.mainView) return;
            try { requireOpenable(id); uiWorkspace.openSession(id); }
            catch (error) { void report(error); }
          }, 0);
          navigationTimers.add(timer);
        },
      });
      const canClone = ({ sessionId }) => {
        const session = snapshot().byId[sessionId];
        return topLevel(sessionId) && canOpen(session, archived()) && !session.running;
      };
      let cloning = false;
      const supportsModelSelection = ({ sessionId }) => topLevel(sessionId);
      const currentReasoning = ({ groups, current }) => groups.find(group => group.id === current?.provider)
        ?.models.find(model => model.id === current.model)?.reasoning;
      const effortId = (current, effort) => JSON.stringify([current.provider, current.model, effort]);
      const select = async (directory, selection) => {
        const result = await directory.select(selection);
        if (!result.ok) throw result.error;
      };
      const showSession = ({ sessionId }) => {
        const session = snapshot().byId[sessionId];
        if (!session) return;
        const detail = [session.running ? '正在运行' : '当前空闲', session.cwd, sessionId].filter(Boolean).join('\n');
        return actions.confirm({ title: session.displayTitle, detail, confirmLabel: '关闭' });
      };
      const hasSession = ({ sessionId }) => Boolean(snapshot().byId[sessionId]);
      const disposers = [
        sessionPicker('sessions', '会话列表', '搜索并打开已有会话'),
        sessionPicker('resume', '恢复会话', '从历史记录打开一个会话'),
        action('settings', '设置', '打开 Studio 设置', () =>
          window.dispatchEvent(new CustomEvent('agentkit-studio:open-settings'))),
        action('agents', '智能体', '管理 Studio 智能体', () => navigateStudio('agents')),
        action('session', '会话信息', '查看会话 ID、工作区和运行状态', showSession, hasSession),
        action('status', '状态', '查看当前会话是否正在运行', showSession, hasSession),
        action('clone', '复制会话', '从最近完成的轮次创建会话副本', async session => {
          if (cloning || !canClone(session)) return;
          cloning = true;
          try {
            const childId = await uiWorkspace.forkSession(session.sessionId, undefined, { allowMigration: false });
            if (snapshot().byId[session.sessionId]?.retainedBy?.mainView > 0) {
              uiWorkspace.openSession(childId);
            }
          } finally { cloning = false; }
        }, canClone),
        action('mcp', 'MCP', '打开 MCP 资源管理', () => {
          try { window.localStorage.setItem('agentkit-studio:resource-kind', 'mcp'); } catch {}
          navigateStudio('studio-resources');
        }),
        command('thinking', '推理', '调整当前模型的思考等级', {
          kind: 'popupSelect',
          searchLabels: () => ({
            placeholder: '搜索思考等级', empty: '当前模型未提供可选思考等级', noResults: '没有匹配的思考等级',
          }),
          async options({ sessionId }, signal) {
            const state = await modelDirectories.directoryFor(sessionId).load();
            signal.throwIfAborted();
            const reasoning = currentReasoning(state);
            if (!reasoning) return [];
            const effort = state.current.reasoningEffort ?? reasoning.defaultEffort;
            return reasoning.efforts.map(level => ({
              id: effortId(state.current, level.id), label: level.name, active: level.id === effort,
            }));
          },
          async onSelect({ id }, { sessionId }) {
            if (!topLevel(sessionId)) throw new Error('子智能体思考等级由其任务配置决定');
            const directory = modelDirectories.directoryFor(sessionId);
            const state = directory.store.getSnapshot();
            const level = currentReasoning(state)?.efforts.find(item => effortId(state.current, item.id) === id);
            if (!level) throw new Error('当前模型的思考等级已变更，请重新选择');
            await select(directory, { provider: state.current.provider, model: state.current.model, reasoningEffort: level.id });
          },
        }, supportsModelSelection),
      ];
      disposers.push(remoteAccess.whenAccess('session/create', () => [
        action('new', '新建会话', '在当前工作区新建会话', () => {
          uiWorkspace.startSession();
        }),
      ]));
      return () => {
        for (const timer of navigationTimers) window.clearTimeout(timer);
        navigationTimers.clear();
        disposers.reverse().forEach(dispose => dispose());
      };
    }, 'agentkit-studio: Agent shortcuts');
  });
}
