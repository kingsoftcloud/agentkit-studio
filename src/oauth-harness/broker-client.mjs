import { createHash, sign } from 'node:crypto';
import { canonical } from './recovery.mjs';

/** Workload identity is supplied by the host, never by model/tool arguments. */
export class HarnessBrokerClient {
  constructor({ baseUrl, runId, privateKey, issuer, audience, executeProviderIO }) {
    Object.assign(this, { baseUrl, runId, privateKey, issuer, audience, executeProviderIO });
  }
  async call(operation, fields = {}) {
    const body = { ...fields, run_id: this.runId };
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(canonical(value)).toString('base64url');
    const input = encode({ alg: 'EdDSA', typ: 'JWT' }) + '.' + encode({ iss: this.issuer,
      aud: this.audience, sub: this.runId, iat: now, exp: now + 120,
      body_digest: createHash('sha256').update(canonical(body)).digest('hex') });
    const permit = input + '.' + sign(null, Buffer.from(input), this.privateKey).toString('base64url');
    const response = await fetch(this.baseUrl + '/' + operation, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + permit },
      body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'BROKER_REQUEST_FAILED');
    return result;
  }
  async providerIO(configId, waitId) {
    const operation = await this.call('io', { config_id: configId, ...(waitId ? { wait_id: waitId } : {}) });
    if (operation.status !== 'execute') return operation.status;
    const result = await this.executeProviderIO(operation);
    // If acknowledgement is lost, retry submission, never the provider exchange.
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.call('complete', { operation_id: operation.operation_id, claim: operation.claim, result });
        return 'completed';
      } catch (error) { last = error; }
    }
    throw last;
  }
}
