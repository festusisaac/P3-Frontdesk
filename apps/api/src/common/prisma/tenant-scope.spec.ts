import { Prisma } from '@prisma/client';
import { scopeArgs, TENANT_MODELS, TenantScopeError } from './tenant-scope';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';

describe('tenant scope', () => {
  it('lists every model with a required tenantId field', () => {
    const missing = Prisma.dmmf.datamodel.models
      .filter((m) => m.fields.some((f) => f.name === 'tenantId' && f.isRequired))
      .map((m) => m.name as Prisma.ModelName)
      .filter((name) => name !== 'Tenant' && !TENANT_MODELS.has(name));
    expect(missing).toEqual([]);
  });

  it('forces tenantId into where, overriding a caller-supplied one', () => {
    const out = scopeArgs('Booking', 'findMany', { where: { tenantId: T2, status: 'CONFIRMED' } }, T1);
    expect(out.where).toEqual({ tenantId: T1, status: 'CONFIRMED' });
  });

  it('adds tenantId to findUnique without breaking the unique key', () => {
    const out = scopeArgs('Booking', 'findUnique', { where: { id: 'b1' } }, T1);
    expect(out.where).toEqual({ id: 'b1', tenantId: T1 });
  });

  it('stamps tenantId on create and createMany', () => {
    expect(scopeArgs('Service', 'create', { data: { name: 'Cut' } }, T1).data.tenantId).toBe(T1);
    const many = scopeArgs('Service', 'createMany', { data: [{ name: 'a' }, { name: 'b' }] }, T1);
    expect(many.data.every((d: { tenantId: string }) => d.tenantId === T1)).toBe(true);
  });

  it('refuses to create rows for another tenant', () => {
    expect(() => scopeArgs('Service', 'create', { data: { tenantId: T2 } }, T1)).toThrow(TenantScopeError);
  });

  it('scopes upsert where and create', () => {
    const out = scopeArgs('Customer', 'upsert', { where: { id: 'c' }, create: { phoneE164: '+234' }, update: {} }, T1);
    expect(out.where.tenantId).toBe(T1);
    expect(out.create.tenantId).toBe(T1);
  });
});
