import { readdirSync } from 'node:fs';

const directories = ['tests', 'tests/native-host/integration', 'packages/expert-catalog/test'];

export function studioTestFiles(shard = '') {
  const files = directories.flatMap(directory => readdirSync(directory)
    .filter(name => name.endsWith('.test.mjs')).sort().map(name => directory + '/' + name));
  if (!files.length) throw Error('No Studio tests discovered');
  if (!shard) return files;
  // Round-robin across sorted paths, so the Native suites are distributed
  // without a hand-maintained list that can omit new files.
  if (!/^[123]\/3$/.test(shard)) throw Error('Invalid Studio CI test shard');
  const selected = files.filter((_, index) => index % 3 === Number(shard[0]) - 1);
  if (!selected.length) throw Error('Empty Studio CI test shard');
  return selected;
}
