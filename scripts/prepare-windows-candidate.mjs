/** Reuse signed Windows bytes only after checking their original build and transport digest. */
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { readGitHubJobLogs } from './github-job-logs.mjs';
import { verifyWindowsCandidateEvidence } from './windows-candidate-evidence.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { candidateArchive } from '../ci/candidate-archive.mjs';
const execute=promisify(execFile);
const {values}=parseArgs({options:{...Object.fromEntries(['repository','run','source','version','output','cache'].map(key=>[key,{type:'string'}])),
  'require-ui':{type:'boolean',default:false},'telemetry-qualification':{type:'boolean',default:false}}});
const {repository,run,source,version}=values;
const telemetryQualification=values['telemetry-qualification'];
if(telemetryQualification&&values['require-ui'])throw Error('Telemetry fixtures are for qualification runs only');
if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository||'')||!/^\d+$/.test(run||'')||!/^[0-9a-f]{40}$/.test(source||''))throw Error('Invalid candidate identity');
const api=async path=>JSON.parse((await execute('gh',['api',`repos/${repository}/${path}`],{maxBuffer:32*1024*1024})).stdout);
const original=await api(`actions/runs/${run}`);
const jobs=await api(`actions/runs/${run}/jobs`);
const job=jobs.jobs.find(value=>value.name==='windows-x64');
const {reused,installedUiVerified}=verifyWindowsCandidateEvidence(original,job,{requireUi:values['require-ui']});
let logs;
try { logs=await readGitHubJobLogs(execute,`repos/${repository}/actions/jobs/${job.id}/logs`); }
catch { throw Error('Original candidate job logs could not be read safely'); }
const sources=[...new Set([...logs.matchAll(/\bSTUDIO_SHA:\s*([0-9a-f]{40})\b/g)].map(value=>value[1]))];
const versions=[...new Set([...logs.matchAll(/\bBUILD_VERSION:\s*([0-9A-Za-z.-]+)/g)].map(value=>value[1]))];
if(sources.length!==1||sources[0]!==source||versions.length!==1||versions[0]!==version)throw Error('Candidate source or version differs from the original immutable build');
const artifacts=await api(`actions/runs/${run}/artifacts`);
const artifactName=`agentkit-studio-${version}-win-x64${telemetryQualification?'-telemetry-qualification':''}`;
const artifact=artifacts.artifacts.find(value=>value.name===artifactName&&!value.expired);
if(!artifact||!/^sha256:[0-9a-f]{64}$/.test(artifact.digest||''))throw Error('Candidate artifact or GitHub SHA-256 digest unavailable');
const root=resolve(values.output||'.artifacts/windows-candidate');await mkdir(root,{recursive:true});
const {sha256,bytes,cacheHit}=await candidateArchive({artifact,root,cache:values.cache});
await writeFile(join(root,'provenance.json'),JSON.stringify({sourceCommit:source,version,candidateRunId:Number(run),artifactId:artifact.id,sha256,bytes,cacheHit,originalSignedStagesVerified:true,signedCandidateReused:reused,installedUiVerified,telemetryQualification},null,2));
console.log('Signed candidate original source, version, signing stages and transport digest verified.');
