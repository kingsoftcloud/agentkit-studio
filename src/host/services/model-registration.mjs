import { Service } from '@deepseek-ai/cordis';

// Only the pi-ai row resolves this scoped service. Keep registrations on
// the caller's fiber so unloading or replacing that row releases its routes.
export default class StudioModelRegistration extends Service {
  static inject = ['studioModelRegistry'];

  constructor(ctx) {
    super(ctx, 'llm');
    this.native = ctx.studioModelRegistry.native;
  }

  registerAdapter(routes, adapter) {
    return this.ctx.reflect.trace(this.native).registerAdapter(routes, adapter);
  }

  registerConfigurableProviders(entries) {
    return this.ctx.reflect.trace(this.native).registerConfigurableProviders(entries);
  }

  registerModelDiscovery(namespace, discover) {
    // A provider alone can query pi-ai's built-in catalog. Never pass a
    // client-supplied endpoint, credential or headers to its network path.
    return this.ctx.reflect.trace(this.native).registerModelDiscovery(namespace, (request, signal) => {
      if (request.baseURL !== undefined || typeof request.provider !== 'string') {
        throw new Error('请在 Studio 模型设置中检查在线模型');
      }
      return discover({ provider: request.provider }, signal);
    });
  }
}
