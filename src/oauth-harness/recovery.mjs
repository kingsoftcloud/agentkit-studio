/** Experimental adapter. Not loaded by ordinary managed-runtime entry points. */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('INVALID_JSON_NUMBER');
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw Error('INVALID_JSON_VALUE');
  // Match the Broker's Python json.dumps(ensure_ascii=True) digest contract.
  return encoded.replace(/[\u0080-\uffff]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

export function verifyCompletion({ command, permit }, { publicKey, issuer, instanceId }, now = Date.now() / 1000) {
  if (typeof permit !== 'string' || permit.length > 16384) throw Error('INVALID_SERVICE_CREDENTIAL');
  const parts = permit.split('.');
  if (parts.length !== 3) throw Error('INVALID_SERVICE_CREDENTIAL');
  const [head, body, signature] = parts;
  const header = JSON.parse(Buffer.from(head, 'base64url'));
  const claims = JSON.parse(Buffer.from(body, 'base64url'));
  if (header.alg !== 'EdDSA' || header.typ !== 'JWT'
      || !verify(null, Buffer.from(head + '.' + body), createPublicKey(publicKey), Buffer.from(signature, 'base64url'))
      || claims.iss !== issuer || claims.aud !== 'mcp-authorization-runtime'
      || claims.sub !== instanceId || command.instance_id !== instanceId
      || !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)
      || claims.iat > now || claims.exp <= now || claims.exp <= claims.iat || claims.exp - claims.iat > 300
      || claims.body_digest !== digest(command)
      || command.schema !== 'mcp.authorization/v1' || command.operation !== 'resolve_external_authorization'
      || !['awaiting_authorization', 'credential_ready', 'cancelled', 'expired'].includes(command.status)
      || !Number.isSafeInteger(command.revision) || command.revision < 1)
    throw Error('INVALID_SERVICE_CREDENTIAL');
  return command;
}

/** Local Docker prototype: shared persistent disk, not a claim of cross-node SQLite support.
 * Completed results are reused. A dispatch with no result is UNKNOWN, never replayed.
 * Tokens/codes/verifiers must never be passed to this store.
 */
export class RecoveryJournal {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS waits(id TEXT PRIMARY KEY, binding TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notices(wait_id TEXT, revision INTEGER, body TEXT NOT NULL,
        PRIMARY KEY(wait_id, revision));
      CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
        status TEXT NOT NULL, result TEXT);`);
  }
  bind(waitId, binding) {
    const text = canonical(binding);
    this.db.prepare('INSERT OR IGNORE INTO waits VALUES (?,?)').run(waitId, text);
    if (this.db.prepare('SELECT binding FROM waits WHERE id=?').get(waitId).binding !== text)
      throw Error('WAIT_BINDING_MISMATCH');
  }
  accept(envelope, authority) {
    const command = verifyCompletion(envelope, authority);
    const row = this.db.prepare('SELECT binding FROM waits WHERE id=?').get(command.wait_id);
    if (!row) throw Error('WAIT_NOT_DURABLE');
    const binding = JSON.parse(row.binding);
    if (binding.run_id !== command.run_id || binding.session_id !== command.session_id)
      throw Error('TASK_BINDING_MISMATCH');
    const result = this.db.prepare('INSERT OR IGNORE INTO notices VALUES (?,?,?)')
      .run(command.wait_id, command.revision, canonical(command));
    const saved = this.db.prepare('SELECT body FROM notices WHERE wait_id=? AND revision=?')
      .get(command.wait_id, command.revision);
    if (saved.body !== canonical(command)) throw Error('NOTICE_BINDING_MISMATCH');
    // Receipt means durably queued, not that the engine has already resumed.
    return { accepted: true, duplicate: result.changes === 0 };
  }
  completed(id, call) {
    const row = this.db.prepare('SELECT * FROM calls WHERE id=?').get(id);
    if (!row || row.status !== 'completed' || row.fingerprint !== digest(call))
      throw Object.assign(Error('TOOL_OUTCOME_UNKNOWN'), {code:'TOOL_OUTCOME_UNKNOWN'});
    return JSON.parse(row.result);
  }
  async execute(id, call, invoke) {
    const fingerprint = digest(call);
    const inserted = this.db.prepare('INSERT OR IGNORE INTO calls VALUES (?,?,?,NULL)')
      .run(id, fingerprint, 'dispatching');
    const row = this.db.prepare('SELECT * FROM calls WHERE id=?').get(id);
    if (row.fingerprint !== fingerprint) throw Error('TOOL_CALL_BINDING_MISMATCH');
    if (!inserted.changes) {
      if (row.status === 'completed') return JSON.parse(row.result);
      throw Error('TOOL_OUTCOME_UNKNOWN');
    }
    const result = await invoke();
    this.db.prepare("UPDATE calls SET status='completed', result=? WHERE id=?")
      .run(canonical(result), id);
    return result;
  }
  notices(waitId) {
    return this.db.prepare('SELECT body FROM notices WHERE wait_id=? ORDER BY revision').all(waitId)
      .map(row => JSON.parse(row.body));
  }
  close() { this.db.close(); }
}
