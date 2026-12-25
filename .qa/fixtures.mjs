import React from 'react';
import {createRoot} from 'react-dom/client';
import {createResourceDialog} from '../src/client/components/resource-dialog.mjs';
import {createCloudTraceDetail} from '../src/client/components/cloud-trace-detail.mjs';
import {createAgentPublication} from '../src/client/pages/agent-publication.mjs';
import {createObservabilityPage} from '../src/client/pages/observability.mjs';
import {createCloudSessionTurns} from '../src/client/pages/cloud-session-turns.mjs';
import {createNavigation} from '../src/client/components/navigation.mjs';
import {createOperationalComponents} from '../src/client/components/operational.mjs';
import theme from '../src/client/styles/agent-theme.css.mjs';
import workbench from '../src/client/styles/agent-workbench.css.mjs';
import form from '../src/client/styles/forms.css.mjs';
import agentForm from '../src/client/styles/agent-form.css.mjs';
import obs from '../src/client/styles/observability.css.mjs';
import detail from '../src/client/styles/cloud-trace-detail.css.mjs';
import traceParts from '../src/client/styles/trace-components.css.mjs';

const h=React.createElement;
const ui={React,EmptyState:'div',Pill:'span',Metric:'div',OperationalPageHeading:'div',buttonStyle:()=>({}),inputStyle:()=>({}),pagerButtonStyle:()=>({}),ResourceDialog:createResourceDialog({React,buttonStyle:()=>({})})};
Object.assign(ui,createNavigation({ui}),createOperationalComponents({ui}));
const agentId='ar-local-0123456789abcdef',start=new Date().toISOString();
const resources={cpu:2,memoryGiB:4,replicas:1,storageGiB:20};
const version={resources,model:'example-model',revision:2,bindings:{tools:[],skills:[],mcpServers:[]}};
const row={id:'op-1',agentId,agentName:'Studio QA',revision:2,state:'running',stage:'verify',mode:'update',deploymentId:'dep-1',cloudAgentId:'ar-test',createdAt:start,environment:'pre-online',region:'cn-beijing-6',targetPlatformVersionId:'v2'};
const local={agentId,traceId:'trace-1',status:'completed',executionLocation:'local',durationMs:125,sessionId:'local-session',startedAt:start};
const turn={runId:'test-run',status:'failed',timeline:[]};
const hostRemote={
  preparePublication: async input=>({...input,previewId:'preview',resources,releaseId:'runtime-qa',environment:row.environment,region:row.region,
    comparison:{running:input.deploymentId?{...version,revision:1}:null,candidate:version}}),
  publishAgent: async()=>{window.writes++;return {id:row.id}},
  agentPublications: async()=>({items:[{...row,state:window.state,failure:window.state==='unknown'?{message:'请核对部署结果'}:null}],total:1}),
  refreshDeployment:async()=>{window.checks++; window.state='succeeded'},
  tracesOverview:async()=>({total:1}),traces:async()=>({items:[local]}),trace:async()=>local,agents:async()=>({items:[]}),
  cloudSessions:async()=>({agentId,items:[{sessionId:'s-1',latest:turn}]}),
  cloudTurns:async()=>({agentId,sessionId:'s-1',items:[turn]}),
  cloudAgentTrace:async ({TraceId,AgentId,Page,PageSize})=>({AgentId,Trace:{TraceId,SessionId:'session-1',Name:'QA',StartedAt:start,DurationMs:200},ContentIncluded:false,Page,PageSize,NextPage:null,Total:1,
    Observations:[{ObservationId:'root',Name:'root',Type:'SPAN',Level:'DEFAULT',StartedAt:start,EndedAt:start,ParentObservationId:null}]})
};
const {PublishConfirm,PublicationPanel}=createAgentPublication({ui,hostRemote});
const Obs=createObservabilityPage({ui,hostRemote,actions:{sessionListSnapshot:()=>({ids:[]})}});
const Turns=createCloudSessionTurns({ui,hostRemote});
const Detail=createCloudTraceDetail(ui,hostRemote);
const style=document.createElement('style');
style.textContent=form+agentForm+workbench+obs+detail+traceParts+theme;
document.head.append(style);
const shell=document.createElement('main');
shell.dataset.studioPage='agents';
shell.style.cssText='position:fixed;inset:0;z-index:999999;background:var(--agent-panel);padding:48px 32px;overflow:auto;box-sizing:border-box;color:var(--agent-body)';
document.body.append(shell);
const root=createRoot(shell);
window.state='running';window.writes=0;window.checks=0;
window.qaMount=mode=>{
  const publish=mode==='create'||mode==='update';
  const target=mode==='update'?'dep-1':null;
  const element=publish?h(PublishConfirm,{agentId,agentName:'Studio QA',revision:2,targets:target?[{...row,id:target}]:[],initialTarget:target,onClose:()=>root.render(null),onStarted:()=>window.qaMount('panel')})
    :mode==='panel'?h(PublicationPanel,{agentId,startedId:row.id,onComplete:()=>{}})
    :mode==='trace'?h(Obs,{focus:{agentId,section:'observe',source:'local'},embedded:true})
    :mode==='turn'?h(Turns,{agentId})
    :mode==='span'?h(Detail,{agentId,agentName:'Studio QA',trace:{TraceId:'trace-1',SessionId:'session-1',RunStatus:'SUCCEEDED'},onBack(){}}):null;
  root.render(h('div',{key:mode},element));
};
