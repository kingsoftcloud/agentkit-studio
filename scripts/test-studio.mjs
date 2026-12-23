import { studioTestFiles } from '../ci/studio-test-files.mjs';
import { spawnSync } from 'node:child_process';

const shard = process.env.AGENTKIT_CI_TEST_SHARD;
const files = studioTestFiles(shard);
if (shard) console.log('Studio test shard %s · %d files', shard, files.length);
const concurrency = process.env.AGENTKIT_TEST_CONCURRENCY;
if (concurrency !== undefined && !/^[1-9][0-9]*$/.test(concurrency)) throw Error('Invalid test concurrency');
const result = spawnSync(process.execPath, ['--test', ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), ...files],
  { stdio: 'inherit', env: process.env });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
