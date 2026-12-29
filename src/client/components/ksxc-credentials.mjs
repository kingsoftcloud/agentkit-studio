import { reportFailure } from './action-error.mjs';
import { externalLink } from './external-link.mjs';
import { createFormKit } from './form-kit.mjs';
import { beginCloudWpsLogin, pollCloudWpsLogin } from './ksxc-wps-login.mjs';
import { changedKsxcGatewayOrigin, KSXC_ORIGIN_CHANGE_FAILURE } from '../../ksxc-auth-env.mjs';

export const emptyKsxcCredentials = () => ({ token: '', baseUrl: '', companyCode: '' });

export function ksxcCredentialFields({ h, Field, Input, values, onChange, disabled = false, placeholders = {} }) {
  const input = (field, label, properties) => Field({ label }, Input({ 'aria-label': label, value: values[field], disabled,
    placeholder: placeholders[field], onChange: event => onChange({ ...values, [field]: event.target.value }), ...properties }));
  return h('div', { className: 'af-stack' },
    input('token', 'KSXC_AUTH_TOKEN', { type: 'password', autoComplete: 'new-password', spellCheck: false }),
    input('baseUrl', 'KSXC_BASE_URL', { type: 'url', spellCheck: false }),
    input('companyCode', 'KSXC_COMPANY_CODE', { spellCheck: false }),
    /^http:\/\//i.test(values.baseUrl || placeholders.baseUrl || '')
      ? h('small', null, 'AgentEngine 将通过 HTTP 向该企业网关发送 Token。请核对网关地址。') : null);
}

export function createKsxcCloudAuthForm({ React, showError, hostRemote }) {
  const { createElement: h, useEffect, useState } = React;
  const { Section, Field, Select, Input, Button, Note } = createFormKit({ React });
  return function KsxcCloudAuthForm({ agentId }) {
    const [editing, setEditing] = useState(false);
    const [status, setStatus] = useState(null);
    const [mode, setMode] = useState('environment');
    const [values, setValues] = useState(emptyKsxcCredentials);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [revision, setRevision] = useState(0);
    const [wpsLogin, setWpsLogin] = useState(null);
    useEffect(() => {
      if (!editing) return;
      const controller = new AbortController();
      hostRemote.ksxcCloudAuth({ agentId }, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        setStatus(result);
      }, reason => { if (!controller.signal.aborted) setError(reason?.message || '读取 KSXC 认证状态失败。'); });
      return () => controller.abort();
    }, [agentId, editing, revision]);
    const needsToken = status?.auth?.configured && changedKsxcGatewayOrigin(status.auth.baseUrl, values.baseUrl) && !values.token.trim();
    const canSubmit = status?.ready && (mode === 'wps' || values.token.trim()
      || status.auth?.configured && !needsToken && (values.baseUrl.trim() || values.companyCode.trim()));
    const close = () => { setEditing(false); setValues(emptyKsxcCredentials()); setStatus(null); setMode('environment'); setError(''); setWpsLogin(null); };
    const submit = async () => {
      if (busy || wpsLogin || !status?.auth || !canSubmit) return;
      setBusy(true); setError('');
      try {
        await hostRemote.ksxcCloudAuth({ agentId, expectedVersionId: status.versionId, clientToken: crypto.randomUUID(),
          credentials: mode === 'wps' ? { clear: true } : values });
        close();
        setNotice('KSXC 认证更新已提交，请等待云端实例就绪。');
      } catch (reason) {
        reportFailure(showError, setError, reason?.message || 'KSXC 认证更新失败。');
        if (reason?.code === 'KSXC_AUTH_VERSION_CHANGED') { setStatus(null); setRevision(value => value + 1); }
      } finally { setBusy(false); }
    };
    const setWpsAuthorization = async (linked, { versionId = status?.versionId, allowLogin = true, signal } = {}) => {
      if (busy || !status?.ready || typeof status.wpsLinked !== 'boolean') return;
      setBusy(true); setError(''); setNotice('');
      try {
        await hostRemote.ksxcCloudAuth({ agentId, expectedVersionId: versionId, clientToken: crypto.randomUUID(), wpsLinked: linked }, signal);
        setStatus(null);
        setRevision(value => value + 1);
        setNotice('WPS 授权变更已提交，请等待云端实例就绪。');
      } catch (reason) {
        if (signal?.aborted) return;
        if (linked && allowLogin && reason?.code === 'KSXC_WPS_CONNECTION_REQUIRED' && hostRemote.ksxcCloudLogin && hostRemote.ksxcCloudLoginResult) {
          try { setWpsLogin({ ...(await beginCloudWpsLogin(hostRemote)), versionId }); return; }
          catch (error) { reportFailure(showError, setError, error?.message || '无法打开 WPS 授权页。'); return; }
        }
        reportFailure(showError, setError, reason?.message || '更新此 Agent 的 WPS 授权失败。');
        if (reason?.code === 'KSXC_AUTH_VERSION_CHANGED') { setStatus(null); setRevision(value => value + 1); }
      } finally { setBusy(false); }
    };
    useEffect(() => {
      if (!wpsLogin) return;
      const controller = new AbortController();
      let timer;
      const poll = async () => {
        try {
          const result = await pollCloudWpsLogin(hostRemote, wpsLogin.id, controller.signal);
          if (controller.signal.aborted) return;
          if (result.status === 'pending') { timer = setTimeout(poll, 2000); return; }
          await setWpsAuthorization(true, { versionId: wpsLogin.versionId, allowLogin: false, signal: controller.signal });
          if (!controller.signal.aborted) setWpsLogin(null);
        } catch (reason) {
          if (controller.signal.aborted) return;
          reportFailure(showError, setError, reason?.message || '无法读取 WPS 授权结果。');
          setWpsLogin(null);
        }
      };
      timer = setTimeout(poll, 1200);
      return () => { controller.abort(); clearTimeout(timer); };
    }, [agentId, wpsLogin]);
    if (!hostRemote.ksxcCloudAuth) return null;
    return Section({ title: 'KSXC 云端认证' },
      editing ? h('div', { className: 'af-stack' },
        status?.auth ? h(React.Fragment, null,
          Note(null, status.auth.configured ? '当前使用环境变量认证。留空的网关地址和公司代码保留原值。更换网关地址时需要输入 Token。' : '当前使用 WPS 企业账号。留空的网关地址和公司代码使用平台默认值。'),
          Field({ label: '更新认证方式' }, Select({ 'aria-label': '更新 KSXC 认证方式', value: mode, disabled: busy, onChange: event => { setMode(event.target.value); setValues(emptyKsxcCredentials()); } },
            h('option', { value: 'environment' }, '环境变量'),
            status.auth.configured ? h('option', { value: 'wps' }, '切换到 WPS 企业账号') : null)),
          mode === 'environment' ? ksxcCredentialFields({ h, Field, Input, values, onChange: setValues, disabled: busy,
            placeholders: status.auth }) : null,
          mode === 'environment' && needsToken ? Note({ role: 'status' }, KSXC_ORIGIN_CHANGE_FAILURE.message) : null,
          mode === 'wps' ? Note(null, status.wpsReady ? '保存后将清除 Token、网关地址和企业代码，使用 WPS 授权。'
            : '保存后将清除 Token、网关地址和企业代码。Agent API Key 调用模型前需要关联有效的 WPS 授权。') : null,
          status.ready ? null : Button({ disabled: busy, onClick: () => setRevision(value => value + 1) }, '刷新实例状态'),
          Button({ variant: 'primary', disabled: busy || Boolean(wpsLogin) || !canSubmit, onClick: submit }, busy ? '正在提交…' : '保存 KSXC 认证'),
          typeof status.wpsLinked === 'boolean' ? Section({ title: 'Agent API Key 的 WPS 授权' },
            Note(null, '关联当前 WPS 企业账号后，此 Agent 的 API Key 可使用该授权调用模型。已配置的环境变量凭据优先。'),
            status.wpsLinked && !status.wpsReady ? Note(null, '此 Agent 的 WPS 授权已失效，需要重新关联。') : null,
            !status.wpsLinked || !status.wpsReady ? Button({ disabled: busy || Boolean(wpsLogin) || !status.ready, onClick: () => setWpsAuthorization(true) }, '关联当前 WPS 企业账号') : null,
            status.wpsLinked ? Button({ disabled: busy || Boolean(wpsLogin) || !status.ready, onClick: () => setWpsAuthorization(false) }, '解除 Agent 的 WPS 授权') : null,
            wpsLogin ? Note({ role: 'status' },
              externalLink(h, wpsLogin.url, '打开 WPS 授权页'),
              ' · 登录后将为此 Agent 关联授权',
              Button({ disabled: busy, size: 'sm', onClick: () => setWpsLogin(null) }, '取消授权')) : null) : null)
          : Note(null, status ? '当前环境尚未开放此设置。' : error ? '可关闭后重新读取。' : '正在读取认证状态…'),
        Button({ disabled: busy, onClick: close }, '关闭'),
        error ? Note({ role: 'alert', tone: 'danger' }, error) : null)
        : Button({ onClick: () => { setNotice(''); setEditing(true); } }, '配置 KSXC 认证'),
      notice ? Note({ role: 'status' }, notice) : null);
  };
}
