import { readFile, unlink, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { connectStudioRelay, connectStudioRelayTls } from './connector.mjs';
import { requestMobileStudioPairing } from './pairing.mjs';
import { readPrivateRelayFile } from './provisioning.mjs';
import { startStudioRelay } from './server.mjs';

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const tokenFile = process.env.STUDIO_RELAY_TOKEN_FILE;
  const token = tokenFile ? (await readFile(tokenFile, 'utf8')).trim() : process.env.STUDIO_RELAY_TOKEN;
  let relay;
  if (command === 'serve' && args.length === 0) {
    const routingFile = process.env.STUDIO_RELAY_ROUTING_FILE;
    let routing;
    if (routingFile) {
      routing = JSON.parse(await readFile(routingFile, 'utf8'));
      if (!routing || !Object.hasOwn(routing, 'hosts') || !Object.hasOwn(routing, 'gatewayToken')
        || Object.keys(routing).some(key => !['hosts', 'gatewayToken', 'allowDesktopPairing'].includes(key))) {
        throw new Error('Invalid Studio Relay routing file');
      }
    }
    relay = await startStudioRelay({ token, hosts: routing?.hosts, gatewayToken: routing?.gatewayToken,
      allowDesktopPairing: routing?.allowDesktopPairing });
    console.log('Studio Relay is listening');
  } else if (command === 'connect') {
    const { values } = parseArgs({ args, options: { url: { type: 'string' }, port: { type: 'string' },
      'host-id': { type: 'string' }, 'tls-key': { type: 'string' }, 'tls-cert': { type: 'string' } } });
    if (!values.url || !values.port) throw new Error('Use connect --url https://relay.example/ --port <studio-port>');
    const options = {
      url: values.url, localPort: Number(values.port), token, hostId: values['host-id'],
      onStatus: state => console.log('Studio Relay ' + state),
    };
    const tlsKey = values['tls-key'];
    const tlsCert = values['tls-cert'];
    if (Boolean(tlsKey) !== Boolean(tlsCert)) throw new Error('Studio Relay requires both --tls-key and --tls-cert');
    relay = tlsKey ? await connectStudioRelayTls({
      ...options, key: await readPrivateRelayFile(tlsKey), cert: await readFile(tlsCert, 'utf8'),
    }) : connectStudioRelay(options);
  } else if (command === 'pair') {
    const { values } = parseArgs({ args, options: { url: { type: 'string' }, 'host-id': { type: 'string' },
      'invitation-file': { type: 'string' }, output: { type: 'string' }, 'confirmation-output': { type: 'string' } } });
    if (!values.url || !values['host-id'] || !values['invitation-file'] || !values.output || !values['confirmation-output']) {
      throw new Error('Use pair --url <mobile-origin> --host-id <host> --invitation-file <private-file> --output <new-file> --confirmation-output <separate-new-file>');
    }
    const pairing = await requestMobileStudioPairing({
      url: values.url, hostId: values['host-id'], token,
      invitation: (await readPrivateRelayFile(values['invitation-file'])).trim(),
    });
    await writeFile(values['confirmation-output'], pairing.confirmationCode + '\n', { mode: 0o600, flag: 'wx' });
    try { await writeFile(values.output, pairing.url + '\n', { mode: 0o600, flag: 'wx' }); }
    catch (error) {
      await unlink(values['confirmation-output']).catch(() => {});
      throw error;
    }
    console.log('Studio 手机配对链接和电脑确认码已分别写入私有文件');
    return;
  } else {
    throw new Error('Use serve, connect or pair');
  }
  async function stop() {
    await relay.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

try {
  await main();
} catch (error) {
  // URLs or credential file paths may appear in an underlying exception.
  console.error('Studio Relay startup failed', error.code || error.name);
  process.exitCode = 1;
}
