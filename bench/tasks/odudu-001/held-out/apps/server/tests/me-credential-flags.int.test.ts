import { createDatabase, MIGRATIONS_DIR, runMigrations, tenants, withTenant } from '@odudu/db';
import type { DatabaseHandle } from '@odudu/db';
import { signingKeyRepository, signJwt } from '@odudu/crypto';
import { credentialRepository, userCredentials } from '@odudu/domain-identity';
import { loadConfig, meAudienceOfIssuer, newId } from '@odudu/kernel';
import { createAppRole, startTestDatabase, type TestDatabase } from '@odudu/testkit';
import { and, eq } from 'drizzle-orm';
import { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '#/app';
import { seed } from '#/cli/seed';
import { createLogger } from '#/logger';

let container: TestDatabase;
let owner: DatabaseHandle;
let appDb: DatabaseHandle;
let app: FastifyInstance;

const KEK = Buffer.alloc(32, 9);
const BASE = 'https://id.example.com';
const HOST = 'id.example.com';
const DAY_MS = 86_400_000;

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

interface Person {
  readonly tenantId: string;
  readonly name: string;
  readonly issuer: string;
  readonly subjectId: string;
}

// A tenant and a person holding a password, an authenticator app and a passkey.
async function person(): Promise<Person> {
  const name = `flags-${newId()}`;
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
  await withTenant(appDb.db, tenantId, async (tx) => {
    const credentials = credentialRepository(tx);
    await credentials.insert({
      tenantId,
      subjectId,
      type: 'totp',
      secret: { kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', digits: 6, lastStep: 0 },
      label: 'Phone',
    });
    await credentials.insert({
      tenantId,
      subjectId,
      type: 'webauthn',
      secret: { kind: 'webauthn', publicKey: 'public-key', counter: 0, transports: [] },
      label: 'Laptop key',
      lookupKey: `lk-${newId()}`,
    });
  });
  return { tenantId, name, issuer: `${BASE}/tenants/${name}`, subjectId };
}

async function setMaxAge(p: Person, days: number): Promise<void> {
  await owner.db
    .update(tenants)
    .set({ passwordMaxAgeDays: days })
    .where(eq(tenants.id, p.tenantId));
}

// Every credential of the person dated `daysAgo` before now.
async function ageCredentials(p: Person, daysAgo: number): Promise<void> {
  await owner.db
    .update(userCredentials)
    .set({ createdAt: new Date(Date.now() - daysAgo * DAY_MS) })
    .where(and(eq(userCredentials.subjectId, p.subjectId)));
}

async function listed(p: Person): Promise<{ type: string; expired: unknown }[]> {
  const key = await withTenant(appDb.db, p.tenantId, (tx) => signingKeyRepository(tx).active());
  const iat = Math.floor(Date.now() / 1000);
  const token = await signJwt(
    {
      iss: p.issuer,
      sub: p.subjectId,
      aud: [meAudienceOfIssuer(p.issuer)],
      client_id: 'portal',
      scope: 'openid me:read',
      iat,
      exp: iat + 600,
    },
    { key, kek: KEK, typ: 'at+jwt' },
  );
  const res = await app.inject({
    method: 'GET',
    url: `/tenants/${p.name}/me/credentials`,
    headers: { host: HOST, authorization: `Bearer ${token}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ items: { type: string; expired: unknown }[] }>().items;
}

const flags = (items: { type: string; expired: unknown }[]) =>
  Object.fromEntries(items.map((item) => [item.type, item.expired]));

describe('the expired flag on each listed credential', () => {
  it('is true for a password older than the tenant’s maximum age, false for the rest', async () => {
    const p = await person();
    await setMaxAge(p, 90);
    await ageCredentials(p, 120);
    expect(flags(await listed(p))).toEqual({ password: true, totp: false, webauthn: false });
  });

  it('is false for a password younger than the maximum age', async () => {
    const p = await person();
    await setMaxAge(p, 90);
    await ageCredentials(p, 30);
    expect(flags(await listed(p))).toEqual({ password: false, totp: false, webauthn: false });
  });

  it('is false for every credential where the tenant sets no maximum age', async () => {
    const p = await person();
    await setMaxAge(p, 0);
    await ageCredentials(p, 4000);
    expect(flags(await listed(p))).toEqual({ password: false, totp: false, webauthn: false });
  });

  it('follows a change to the tenant’s setting on the next read', async () => {
    const p = await person();
    await ageCredentials(p, 45);
    await setMaxAge(p, 60);
    expect(flags(await listed(p)).password).toBe(false);
    await setMaxAge(p, 30);
    expect(flags(await listed(p)).password).toBe(true);
  });
});
