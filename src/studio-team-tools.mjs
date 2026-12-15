/** Studio selection constraints around the official Agent Teams task authority. */
import { randomUUID } from 'node:crypto';

const roleError = (message) => Object.assign(new Error(message), { code: 'TEAM_ROLE_UNAVAILABLE' });

/** Resolve a role only for Studio-owned spawn/configuration operations. */
export function studioConfiguredRole(run, name) {
  const candidate = String(name || '').trim();
  const role = run?.roles?.find(item => item?.name === candidate && item.name !== 'lead');
  if (!role) throw roleError('成员未在团队配置中，请返回团队编辑器添加');
  return role;
}

/** Reserve the durable child Session id before activation can emit agent/created. */
export function preassignStudioRoleChild(role) {
  const childId = String(role?.nativeMemberId || role?.childSessionId || randomUUID());
  role.nativeMemberId = childId;
  role.childSessionId = childId;
  return childId;
}

/** Build the subagent activation for one Studio-configured teammate. */
export function studioTeammateRequest({ role, parent, prompt, signal, childId, agentPreset } = {}) {
  if (!role || typeof role !== 'object') throw roleError('团队角色来源无效');
  if (!parent) throw roleError('团队主理人会话无效');
  const selectedPreset = String(agentPreset || role.agentPreset || role.agentPresetId || '').trim();
  return {
    parent,
    provider: 'spawn',
    label: String(role.label || role.name || '').trim(),
    name: String(role.name || '').trim(),
    childId: childId || preassignStudioRoleChild(role),
    prompt: [{ type: 'text', text: String(prompt || '') }],
    ...(selectedPreset ? { agentPreset: selectedPreset } : {}),
    signal,
    delivery: 'parent',
  };
}

// Observation flags consumed by the Harness host bridge. Delegation rows are
// present only when the official Lead composition exposes those actual tools.
export const STUDIO_TEAM_HOST_TOOLS = Object.freeze({
  spawn_teammate: false, send_message: false, list_agents: true, wait_agent: true, interrupt_agent: false,
  subagent: false, subagent_fork: false,
  team_task_create: false, team_task_list: true, team_task_get: true, team_task_update: false,
});

function studioPolicy(useOfficialTools) {
  if (useOfficialTools) {
    return '本会话使用官方 Agent Teams 与 subagent 协作工具。Studio 负责已配置角色的 preset 映射；Lead 可按任务需要使用 subagent 或 subagent_fork 创建额外成员。共享任务由 agent-teams 持久保存，消息进入目标成员的 Session inbox。成员必须通过 send_message({agent:"lead",message:"完整报告"}) 向 lead 汇报结果，必要时读取和认领共享任务。inactive 仅表示没有回合执行，不表示任务已完成。所有成员共享当前工作目录，文件写入先分配互不重叠的范围。';
  }
  return '本会话使用 Studio 的 Agent Teams 适配。Studio 自有 spawn_teammate 仅允许主理人启动团队配置中的成员；send_message、list_agents、wait_agent 和 interrupt_agent 使用官方 subagent 控制工具，共享任务由 agent-teams 持久保存。成员必须通过 send_message({agent:"lead",message:"完整报告"}) 向 lead 汇报结果，必要时读取和认领共享任务。inactive 仅表示没有回合执行，不表示任务已完成。所有成员共享当前工作目录，文件写入先分配互不重叠的范围。仅使用已授权资源。';
}

export function installStudioTeamTools(agent,{teams,run,useOfficialTools=false}) {
  const ctx=agent.ctx;
  const string={type:'string'},required={type:'string',required:true};
  const output={schema:{type:'object',properties:{result:{type:'string'}},required:['result']},render:(_args,value)=>[{type:'text',text:value.result}]};
  const disposers=[];
  function tool(name,description,parameters,execute){disposers.push(ctx.tools.register({name,description,parameters:{type:'object',properties:Object.fromEntries(Object.entries(parameters).map(([key,{required,...schema}])=>[key,schema])),required:Object.entries(parameters).filter(([,schema])=>schema.required).map(([key])=>key)},output,execute:async(args,exec)=>({result:JSON.stringify(await execute(args,exec))})}));}
  disposers.push(ctx.systemPrompt.section({name:'studio:team-policy',order:105,text:studioPolicy(useOfficialTools)}));
  // Official Team task tools and shared subagent controls already own their
  // names. Fallback adds only Studio spawn plus the missing task-board tools.
  if(!useOfficialTools){
    tool('spawn_teammate','启动用户已选择的专家成员。仅主理人可调用，名称必须与团队配置一致。',{name:required,prompt:required},async(args,exec)=>{
      const role=studioConfiguredRole(run,args.name);
      await teams.requireLead(exec.agent);
      const members=await teams.listMembers(exec.agent,run);
      const ids=new Set([role.nativeMemberId,role.childSessionId].filter(Boolean));
      const existing=members.find(member=>ids.has(member.id)||member.name===role.name);
      if(existing){
        if(existing.status==='failed')throw new Error('该成员本次启动失败，请停止并新建运行；本次运行不能复用失败成员名');
        return {member:existing,reused:true,next:'使用 send_message({agent:"'+role.name+'",message:"..."}) 向此成员继续分配任务'};
      }
      return teams.spawnTeammate(exec.agent,studioTeammateRequest({
        role,parent:exec.agent,
        prompt:`你是 ${role.label}，团队标识 ${role.name}。职责：${role.instructions}\n当前任务：${args.prompt}\n完成后必须用 send_message({agent:"lead",message:"你的完整报告"}) 汇报。`,
        signal:exec.signal,
      }),run);
    });
    tool('team_task_create','创建共享任务。',{subject:required,description:required,blocked_by:{type:'array',items:string},write_scopes:{type:'array',items:string}},(args,exec)=>teams.createTask(exec.agent,{subject:args.subject,description:args.description,blockedBy:args.blocked_by,writeScopes:args.write_scopes},exec.signal,run));
    tool('team_task_list','读取共享任务及版本、负责人、依赖与状态。',{},(_args,exec)=>teams.listTasks(exec.agent,run));
    tool('team_task_get','更新前读取共享任务的最新版本。',{task_id:required},(args,exec)=>teams.getTask(exec.agent,args.task_id,run));
    tool('team_task_update','使用最新 revision 修改任务。主理人可用 reassign 分配 owner。',{task_id:required,expected_revision:{type:'integer',required:true},action:{type:'string',required:true,enum:['claim','release','edit','set_dependencies','complete','reopen','reassign','delete']},subject:string,description:string,owner:string,blocked_by:{type:'array',items:string},write_scopes:{type:'array',items:string}},(args,exec)=>teams.updateTask(exec.agent,{taskId:args.task_id,expectedRevision:args.expected_revision,action:args.action,subject:args.subject,description:args.description,owner:args.owner,blockedBy:args.blocked_by,writeScopes:args.write_scopes},exec.signal,run));
  }
  return () => {
    for (const dispose of disposers.splice(0).reverse()) if (typeof dispose === 'function') dispose();
  };
}
