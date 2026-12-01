import { signingKeyRepository, signJwt } from '@odudu/crypto';
import { createDatabase, MIGRATIONS_DIR, runMigrations, withTenant } from '@odudu/db';
import type { DatabaseHandle } from '@odudu/db';
import { auditEvents } from '@odudu/domain-audit';
import { subjectRepository, userRepository } from '@odudu/domain-identity';
import { loadConfig, meAudienceOfIssuer, newId } from '@odudu/kernel';
import { createAppRole, startTestDatabase, type TestDatabase } from '@odudu/testkit';
import { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '#/app';
import { seed } from '#/cli/seed';
import { createLogger } from '#/logger';

let container: TestDatabase;
let owner: DatabaseHandle;
let appDb: DatabaseHandle;
let app: FastifyInstance;

const KEK = Buffer.alloc(32, 11);
const BASE = 'https://id.example.com';
const HOST = 'id.example.com';
const HOUR_MS = 3_600_000;

beforeAll(async () => {
  container = await startTestDatabase();
  owner = createDatabase(container.adminUrl);
  await runMigrations(owner.db, MIGRATIONS_DIR);
  const appUrl = await createAppRole(container.adminUrl);
  appDb = createDatabase(appUrl, { max: 8 });
  process.env.ODUDU_DATABASE_URL = container.adminUrl;
  process.env.ODUDU_APP_DATABASE_URL = appUrl;
  process.env.ODUDU_KEK = KEK.toString('base64');
  const logger = createLogger(loadConfig({ ...process.env, ODUDU_LOG_LEVEL: 'silent' }));
  app = buildApp({
    database: appDb,
    ownerDatabase: owner,
    kek: KEK,
    logger,
    tls: true,
    publicBaseUrl: BASE,
    throttle: { limit: 100_000, windowSeconds: 60 },
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app.close();
  delete process.env.ODUDU_DATABASE_URL;
  delete process.env.ODUDU_APP_DATABASE_URL;
  delete process.env.ODUDU_KEK;
  await appDb.close();
  await owner.close();
  await container.stop();
});

interface World {
  readonly tenantId: string;
  readonly name: string;
  readonly issuer: string;
  readonly subjectId: string;
  readonly otherSubjectId: string;
}

async function world(): Promise<World> {
  const name = `history-${newId()}`;
  const seeded = await seed({
    tenant: name,
    clientId: 'portal',
    redirectUris: ['https://app.example/callback'],
    username: 'ada',
    password: 'correct horse battery staple 1!',
    email: 'ada@example.com',
  });
  const subjectId = seeded.userSubjectId;
  if (subjectId === undefined) throw new Error('no user');
  const { tenantId } = seeded;
  const otherSubjectId = await withTenant(appDb.db, tenantId, async (tx) => {
    const other = await subjectRepository(tx).create({ tenantId, type: 'user' });
    await userRepository(tx).create({ subjectId: other.id, tenantId, username: 'grace' });
    return other.id;
  });
  return { tenantId, name, issuer: `${BASE}/tenants/${name}`, subjectId, otherSubjectId };
}

interface Row {
  readonly actor: string | null;
  readonly eventType: string;
  readonly action: string;
  readonly outcome: 'allowed' | 'refused' | 'failed';
  readonly hoursAgo: number;
  readonly detail?: Record<string, unknown>;
}

// Rows written straight into the trail, at the times given, whatever the
// tenant's choice of event types to keep.
async function trail(w: World, rows: readonly Row[]): Promise<string[]> {
  const now = Date.now();
  const ids: string[] = [];
  for (const row of rows) {
    const id = newId();
    ids.push(id);
    await owner.db.insert(auditEvents).values({
      id,
      tenantId: w.tenantId,
      occurredAt: new Date(now - row.hoursAgo * HOUR_MS),
      eventType: row.eventType,
      action: row.action,
      outcome: row.outcome,
      actorSubjectId: row.actor,
      resourceType: 'authentication_session',
      resourceId: `digest-${id}`,
      detail: row.detail ?? {},
    });
  }
  return ids;
}

async function token(w: World, scope = 'openid me:read'): Promise<string> {
  const key = await withTenant(appDb.db, w.tenantId, (tx) => signingKeyRepository(tx).active());
  const iat = Math.floor(Date.now() / 1000);
  return signJwt(
    {
      iss: w.issuer,
      sub: w.subjectId,
      aud: [meAudienceOfIssuer(w.issuer)],
      client_id: 'portal',
      scope,
      iat,
      exp: iat + 600,
    },
    { key, kek: KEK, typ: 'at+jwt' },
  );
}

async function history(w: World, query = '', scope?: string) {
  return app.inject({
    method: 'GET',
    url: `/tenants/${w.name}/me/sign-ins${query}`,
    headers: { host: HOST, authorization: `Bearer ${await token(w, scope)}` },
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
  next_cursor: string | null;
}

// The person's three sign-in steps, one refused; the rest is not theirs or not a sign-in step.
async function mixedTrail(w: World): Promise<string[]> {
  return trail(w, [
    {
      actor: w.subjectId,
      eventType: 'authentication',
      action: 'login.password',
      outcome: 'allowed',
      hoursAgo: 5,
      detail: { factor: 'password' },
    },
    {
      actor: w.subjectId,
      eventType: 'authentication',
      action: 'login.otp',
      outcome: 'refused',
      hoursAgo: 4,
      detail: { factor: 'otp', reason: 'invalid_code' },
    },
    {
      actor: w.subjectId,
      eventType: 'authentication',
      action: 'factor.offered',
      outcome: 'allowed',
      hoursAgo: 3.5,
      detail: { factor: 'otp' },
    },
    {
      actor: w.subjectId,
      eventType: 'session',
      action: 'session.created',
      outcome: 'allowed',
      hoursAgo: 3,
    },
    {
      actor: w.otherSubjectId,
      eventType: 'authentication',
      action: 'login.password',
      outcome: 'allowed',
      hoursAgo: 2.5,
      detail: { factor: 'password' },
    },
    {
      actor: w.subjectId,
      eventType: 'authentication',
      action: 'login.passkey',
      outcome: 'allowed',
      hoursAgo: 2,
      detail: { factor: 'passkey', user_verified: true },
    },
    {
      actor: w.subjectId,
      eventType: 'authentication',
      action: 'login.recovery_code',
      outcome: 'allowed',
      hoursAgo: 1,
      detail: { factor: 'recovery_code' },
    },
  ]);
}

describe('GET /tenants/{tenant}/me/sign-ins', () => {
  it('lists the person’s own sign-in steps, newest first, and nothing else', async () => {
    const w = await world();
    const ids = await mixedTrail(w);
    const res = await history(w);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<Page>();
    expect(body.items.map((item) => [item.method, item.succeeded])).toEqual([
      ['recovery_code', true],
      ['passkey', true],
      ['otp', false],
      ['password', true],
    ]);
    expect(body.items.map((item) => item.id)).toEqual([ids[6], ids[5], ids[1], ids[0]]);
    expect(body.next_cursor).toBeNull();
    for (const item of body.items) {
      expect(new Date(item.occurred_at).toISOString()).toBe(item.occurred_at);
      expect(Object.keys(item).sort()).toEqual(['id', 'method', 'occurred_at', 'succeeded']);
    }
  });

  it('pages by limit, with a cursor that reaches the rest and then none', async () => {
    const w = await world();
    await mixedTrail(w);
    const first = (await history(w, '?limit=3')).json<Page>();
    expect(first.items.map((item) => item.method)).toEqual(['recovery_code', 'passkey', 'otp']);
    expect(first.next_cursor).toEqual(expect.any(String));
    const second = await history(
      w,
      `?limit=3&cursor=${encodeURIComponent(first.next_cursor ?? '')}`,
    );
    expect(second.statusCode).toBe(200);
    const page = second.json<Page>();
    expect(page.items.map((item) => item.method)).toEqual(['password']);
    expect(page.next_cursor).toBeNull();
  });

  it('answers an empty page for a person with no sign-in on record', async () => {
    const w = await world();
    const res = await history(w);
    expect(res.statusCode).toBe(200);
    expect(res.json<Page>()).toEqual({ items: [], next_cursor: null });
  });

  it('refuses a cursor that is not one it issued', async () => {
    const w = await world();
    expect((await history(w, '?cursor=not-a-cursor')).statusCode).toBe(400);
  });

  it('refuses a token without me:read', async () => {
    const w = await world();
    expect((await history(w, '', 'openid')).statusCode).toBe(403);
  });

  it('is in the API’s OpenAPI document', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/me/openapi.json',
      headers: { host: HOST },
    });
    const paths = Object.keys(res.json<{ paths: Record<string, unknown> }>().paths);
    expect(paths).toContain('/tenants/{tenant}/me/sign-ins');
  });
});
