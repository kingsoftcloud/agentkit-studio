export async function beginCloudWpsLogin(hostRemote) {
  const value = await hostRemote.ksxcCloudLogin();
  const url = new URL(value?.LoginUrl);
  if (value.Status !== 'pending' || typeof value.AttemptId !== 'string' || !value.AttemptId || url.protocol !== 'https:' || url.username || url.password) {
    throw Error('托管 KSXC 服务返回了无效授权入口。');
  }
  return { id: value.AttemptId, url: url.href };
}

export async function pollCloudWpsLogin(hostRemote, id, signal) {
  const value = await hostRemote.ksxcCloudLoginResult(id, signal);
  if (value?.Status === 'pending') return { status: 'pending' };
  if (value?.Status === 'connected') return { status: 'connected', connection: { connected: true, account: value.Account } };
  throw Error('托管 KSXC 授权已结束，请重新登录。');
}
