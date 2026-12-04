import { AsyncLocalStorage } from 'node:async_hooks';
import type { Role } from '@p3/shared';

/**
 * Per-request / per-job tenant context (§5, enforcement layer 1).
 *
 * The store is created empty by TenantContextMiddleware at the start of every HTTP
 * request, then filled by the auth guard (admin routes), the public-slug resolver
 * (portal routes), or explicitly by a worker via TenantContext.run().
 */
export interface TenantStore {
  tenantId?: string;
  userId?: string;
  role?: Role;
  isPlatformAdmin?: boolean;
  /** P3 Hub staff acting inside a business through a support session */
  isSupportSession?: boolean;
  requestId?: string;
}

const als = new AsyncLocalStorage<TenantStore>();

export const TenantContext = {
  /**
   * Run `fn` with a fresh store. Workers use this once they know the tenant.
   *
   * Prisma queries are lazy: they start only when `.then()` is called. If `fn` returns a
   * query without awaiting it, the caller's `await` would start it *outside* this context
   * and the tenant extension would refuse it. So a returned thenable is started here.
   */
  run<T>(store: TenantStore, fn: () => T): T {
    return als.run({ ...store }, () => {
      const result = fn();
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        return (result as unknown as PromiseLike<unknown>).then((v) => v) as T;
      }
      return result;
    });
  },

  /** Current store, or undefined outside any context. */
  get(): TenantStore | undefined {
    return als.getStore();
  },

  tenantId(): string | undefined {
    return als.getStore()?.tenantId;
  },

  /** Throws if no tenant is set — use in services that must be tenant-scoped. */
  requireTenantId(): string {
    const id = als.getStore()?.tenantId;
    if (!id) throw new Error('No tenant in context');
    return id;
  },

  /** Fill fields on the current store (set by guards after auth). */
  set(patch: Partial<TenantStore>): void {
    const store = als.getStore();
    if (!store) throw new Error('TenantContext.set() called outside a context');
    Object.assign(store, patch);
  },
};
