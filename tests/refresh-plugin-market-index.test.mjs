import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePluginMarketIndex } from '../scripts/refresh-plugin-market-index.mjs';

const npm = { type: 'npm' };
const tarball = { type: 'tarball', url: 'https://market.example.com/owned-1.0.0.tgz' };
const git = { type: 'git', url: 'https://github.com/example/plugin', commit: 'a'.repeat(40), path: 'packages/plugin' };

function release(version, source = npm) {
  return { version, publishTimestamp: 1_700_000_000, source };
}

function catalog(plugins, metadata) {
  return { format: 1, title: { en: 'Plugins', zh: '插件' }, metadata, plugins };
}

test('the refresh preserves published metadata and archives and adds versions from the same installation source', () => {
  const publishedPlugin = {
    name: 'plugin', title: { en: 'Plugin', zh: '已有插件' }, description: { en: 'Description', zh: '已有说明' },
    icon: 'https://market.example.com/icon.png', versions: [release('1.0.0')],
  };
  const owned = { name: 'owned', versions: [release('1.0.0', tarball)] };
  const fromGit = { name: 'git-plugin', versions: [release('1.0.0', git)] };
  const published = catalog([publishedPlugin, owned, fromGit]);
  const community = catalog([
    { name: 'plugin', title: 'Other title', versions: [release('1.0.0', git), release('1.1.0'), release('0.9.0')] },
    { name: 'owned', versions: [release('2.0.0')] },
    { name: 'git-plugin', versions: [release('1.1.0', { ...git, commit: 'b'.repeat(40) }), release('2.0.0', { ...git, path: 'other' })] },
  ]);
  const npmVersions = new Map([['plugin', [release('1.2.0'), release('1.1.0')]]]);

  const result = mergePluginMarketIndex(published, community, npmVersions);
  assert.equal(result.addedVersions, 3);
  assert.equal(result.addedPlugins, 0);
  assert.equal(result.communityChanged, true);
  assert.deepEqual(result.index.plugins[0], { ...publishedPlugin, versions: [release('1.2.0'), release('1.1.0'), release('1.0.0')] });
  assert.deepEqual(result.index.plugins[1], owned);
  assert.deepEqual(result.index.plugins[2].versions, [community.plugins[2].versions[0], fromGit.versions[0]]);
  assert.equal(publishedPlugin.versions.length, 1);

  const next = mergePluginMarketIndex(result.index, community, npmVersions);
  assert.equal(next.addedVersions, 0);
  assert.equal(next.addedPlugins, 0);
  assert.equal(next.index, result.index);
});

test('new community plugins retain declarations and resolve icons against DSHOpen', () => {
  const published = catalog([{ name: 'existing', versions: [release('1.0.0')] }], { categories: { tools: { title: 'Studio tools' } } });
  const community = catalog([
    { name: 'community', title: { en: 'Community plugin', zh: '社区插件' }, icon: './icons/community.svg',
      metadata: { category: 'tools', labels: ['reviewed'], sortKeys: { recommended: 1 } }, versions: [release('1.0.0')] },
    { name: 'another-tarball', versions: [release('1.0.0', tarball)] },
  ], {
    categories: { tools: { title: 'Community tools' } }, labels: { reviewed: { title: 'Reviewed' } },
    sortKeys: { recommended: { title: 'Recommended', order: 'desc' } },
  });

  const { index, addedPlugins } = mergePluginMarketIndex(published, community);
  assert.equal(addedPlugins, 1);
  assert.deepEqual(index.plugins, [published.plugins[0], { ...community.plugins[0], icon: 'https://dshopen.org/icons/community.svg' }]);
  assert.deepEqual(index.metadata, { ...community.metadata, categories: published.metadata.categories });
});

test('invalid upstream data fails before any candidate is returned', () => {
  const entry = { name: 'example', versions: [release('1.0.0')] };
  const published = catalog([entry]);
  assert.throws(() => mergePluginMarketIndex(published, catalog([entry, entry])), /DSHOpen plugin index: .*duplicates example/u);
  assert.throws(() => mergePluginMarketIndex(published, catalog([{ ...entry, metadata: { labels: ['missing'] } }])), /must refer to a declared label/u);
  assert.throws(() => mergePluginMarketIndex(published, catalog([{ ...entry, icon: 'http://example.com/icon.svg' }])), /must resolve to an HTTPS icon URL/u);
});
