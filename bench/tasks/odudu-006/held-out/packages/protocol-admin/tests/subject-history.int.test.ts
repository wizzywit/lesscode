import { withTenant } from '@odudu/db';
import { auditEvents } from '@odudu/domain-audit';
import { subjectRepository, userRepository } from '@odudu/domain-identity';
import { newId } from '@odudu/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAdminFixture, type AdminFixture } from '#/testing/admin-fixture';

let fixtureHandle: AdminFixture | undefined;
let fixture: AdminFixture;
beforeAll(async () => {
  fixtureHandle = await startAdminFixture();
  fixture = fixtureHandle;
}, 180_000);
afterAll(async () => {
  await fixtureHandle?.stop();
});

const HOUR_MS = 3_600_000;

interface World {
  readonly tenant: { id: string; name: string };
  readonly subjectId: string;
  readonly otherSubjectId: string;
}

async function world(): Promise<World> {
  const tenant = await fixture.createTenant(`history-${newId()}`);
  const [subjectId, otherSubjectId] = await withTenant(fixture.app.db, tenant.id, async (tx) => {
    const ids: string[] = [];
    for (const username of ['ada', 'grace']) {
      const subject = await subjectRepository(tx).create({ tenantId: tenant.id, type: 'user' });
      await userRepository(tx).create({
        subjectId: subject.id,
        tenantId: tenant.id,
        username: `${username}-${newId()}`,
      });
      ids.push(subject.id);
    }
    return ids;
  });
  if (subjectId === undefined || otherSubjectId === undefined) throw new Error('no subjects');
  return { tenant, subjectId, otherSubjectId };
}

interface Row {
  readonly actor: string;
  readonly eventType: string;
  readonly action: string;
  readonly outcome: 'allowed' | 'refused';
  readonly hoursAgo: number;
}

// Rows written straight into the trail, whatever the tenant keeps.
async function trail(w: World, rows: readonly Row[]): Promise<string[]> {
  const now = Date.now();
  const ids: string[] = [];
  for (const row of rows) {
    const id = newId();
    ids.push(id);
    await fixture.owner.db.insert(auditEvents).values({
      id,
      tenantId: w.tenant.id,
      occurredAt: new Date(now - row.hoursAgo * HOUR_MS),
      eventType: row.eventType,
      action: row.action,
      outcome: row.outcome,
      actorSubjectId: row.actor,
      resourceType: 'authentication_session',
      resourceId: `digest-${id}`,
      detail: {},
    });
  }
  return ids;
}

async function mixedTrail(w: World): Promise<string[]> {
  const step = (
    action: string,
    outcome: Row['outcome'],
    hoursAgo: number,
    actor = w.subjectId,
  ) => ({
    actor,
    eventType: 'authentication',
    action,
    outcome,
    hoursAgo,
  });
  return trail(w, [
    step('login.password', 'allowed', 5),
    step('login.otp', 'refused', 4),
    step('factor.offered', 'allowed', 3.5),
    { ...step('session.created', 'allowed', 3), eventType: 'session' },
    step('login.password', 'allowed', 2.5, w.otherSubjectId),
    step('login.passkey', 'allowed', 2),
    step('login.recovery_code', 'allowed', 1),
  ]);
}

async function list(w: World, query = '', capabilities: readonly string[] = ['view-users']) {
  const token = await fixture.adminToken(w.tenant.name, capabilities);
  return fixture.http.inject({
    method: 'GET',
    url: `/admin/tenants/${w.tenant.name}/subjects/${w.subjectId}/sign-ins${query}`,
    headers: { authorization: `Bearer ${token}` },
  });
}

interface Item {
  id: string;
  occurred_at: string;
  method: string;
  succeeded: boolean;
}

interface Page {
  items: Item[];
  next?: string;
}

describe('GET /admin/tenants/{tenant}/subjects/{id}/sign-ins', () => {
  it('lists the subject’s own sign-in steps, newest first, in the account API’s item shape', async () => {
    const w = await world();
    const ids = await mixedTrail(w);
    const res = await list(w);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<Page>();
    expect(body.items.map((item) => [item.method, item.succeeded])).toEqual([
      ['recovery_code', true],
      ['passkey', true],
      ['otp', false],
      ['password', true],
    ]);
    expect(body.items.map((item) => item.id)).toEqual([ids[6], ids[5], ids[1], ids[0]]);
    expect(body.next).toBeUndefined();
    for (const item of body.items) {
      expect(new Date(item.occurred_at).toISOString()).toBe(item.occurred_at);
      expect(Object.keys(item).sort()).toEqual(['id', 'method', 'occurred_at', 'succeeded']);
    }
  });

  it('pages by limit, with a next cursor that reaches the rest', async () => {
    const w = await world();
    await mixedTrail(w);
    const first = await list(w, '?limit=3');
    const page = first.json<Page>();
    expect(page.items.map((item) => item.method)).toEqual(['recovery_code', 'passkey', 'otp']);
    expect(page.next).toEqual(expect.any(String));
    expect(first.headers.link).toContain('rel="next"');
    const second = (
      await list(w, `?limit=3&cursor=${encodeURIComponent(page.next ?? '')}`)
    ).json<Page>();
    expect(second.items.map((item) => item.method)).toEqual(['password']);
    expect(second.next).toBeUndefined();
  });

  it('answers an empty list for a subject with no sign-in on record', async () => {
    const w = await world();
    const res = await list(w);
    expect(res.statusCode).toBe(200);
    expect(res.json<Page>().items).toEqual([]);
  });

  it('answers 404 for a subject that does not exist', async () => {
    const w = await world();
    const token = await fixture.adminToken(w.tenant.name, ['view-users']);
    const res = await fixture.http.inject({
      method: 'GET',
      url: `/admin/tenants/${w.tenant.name}/subjects/${newId()}/sign-ins`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('refuses a cursor it did not issue, and a caller without view-users', async () => {
    const w = await world();
    expect((await list(w, '?cursor=not-a-cursor')).statusCode).toBe(400);
    expect((await list(w, '', ['view-audit'])).statusCode).toBe(403);
  });
});
