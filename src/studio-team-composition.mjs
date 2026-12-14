const CONTROL_MODULE='@deepseek-ai/dsh-tool-subagent-control';
const DELEGATION_MODULE='@deepseek-ai/dsh-tool-subagent';

function controlRow(row){
  return row.id==='tool-subagent-control'||row.name===CONTROL_MODULE||String(row.name||'').startsWith(`${CONTROL_MODULE}/`);
}

function ordinaryDelegationRow(row){
  const id=String(row.id||'');
  if(id.startsWith('tool-subagent')&&!controlRow(row))return true;
  if(row.name===DELEGATION_MODULE)return true;
  // Workflow delegation can create nested spawn children even when the two
  // model-facing subagent tools are absent.
  return ['workflow-ptc','tool-workflow'].includes(id)
    ||['@deepseek-ai/dsh-workflow-ptc','@deepseek-ai/dsh-tool-workflow'].includes(row.name);
}

/**
 * Keep shared subagent controls in every Team composition. Only an official
 * Lead retains ordinary delegation; fallback Leads use Studio spawn_teammate
 * and teammates cannot create nested delegations.
 */
export function teamBasePlugins(rows,{lead=false,officialLead=false}={}) {
  const keepDelegation=lead&&officialLead;
  const visit=row=>{
    if(controlRow(row))return {...row,config:{...(row.config||{}),interrupt:true}};
    if(!keepDelegation&&ordinaryDelegationRow(row))return null;
    if(row.group===true&&Array.isArray(row.config))return {...row,config:row.config.map(visit).filter(Boolean)};
    return row;
  };
  return rows.map(visit).filter(Boolean);
}
