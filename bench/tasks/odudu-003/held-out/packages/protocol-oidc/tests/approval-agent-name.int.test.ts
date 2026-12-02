import {
  createDatabase,
  MIGRATIONS_DIR,
  runMigrations,
  withTenant,
  type DatabaseHandle,
} from '@odudu/db';
import { FakeClock } from '@odudu/kernel';
import { createAppRole, startTestDatabase, type TestDatabase } from '@odudu/testkit';
import formbody from '@fastify/formbody';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { oidcRoutes } from '#/index';
import { NO_CLIENT_KEY_FETCHER } from '#/repository/client-keys';
import { cibaRequestRepository } from '#/repository/ciba-requests';
import { UNLIMITED_AUDIT_REFUSAL_BUDGET } from '#/service/audit-refusal-budget';
import { hashAuthReqId } from '#/service/ciba';
import { noBreachedLookup } from '#/testing/breached-check';
import { seedCibaWorld, CIBA_KEK, type CibaClient, type CibaWorld } from '#/testing/ciba-fixture';
import { signedInCookie } from '#/testing/signed-in-cookie';

let container: TestDatabase;
let owner: DatabaseHandle;
let app: DatabaseHandle;
let http: FastifyInstance;
const clock = new FakeClock(new Date());

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

beforeAll(async () => {
  container = await startTestDatabase();
  owner = createDatabase(container.adminUrl);
  await runMigrations(owner.db, MIGRATIONS_DIR);
  app = createDatabase(await createAppRole(container.adminUrl), { max: 8 });
  http = Fastify();
  await http.register(formbody);
  await http.register(
    oidcRoutes({
      breachedPasswordCheck: noBreachedLookup,
      tls: false,
      database: app,
      ownerDatabase: owner,
      kek: CIBA_KEK,
      clock,
      clientSecretLimiter: {
        check: () => ({ allowed: true, retryAfterSeconds: 0 }),
      },
      auditRefusalBudget: UNLIMITED_AUDIT_REFUSAL_BUDGET,
      clientKeySet: NO_CLIENT_KEY_FETCHER,
      cibaLimiter: { check: () => ({ allowed: true, retryAfterSeconds: 0 }) },
      approvalSignIn: (tenant, back) =>
        `https://signin.test/login?tenant=${tenant}&return_to=${encodeURIComponent(back)}`,
    }),
  );
  await http.ready();
}, 120_000);

afterAll(async () => {
  await http.close();
  await app.close();
  await owner.close();
  await container.stop();
});

function basic(client: CibaClient): Record<string, string> {
  return {
    authorization: `Basic ${Buffer.from(`${client.clientId}:${client.secret}`).toString('base64')}`,
  };
}

// A tenant whose pages are offered in these languages, whose agent carries
// these names, and an approval it asked alice for.
async function asked(
  label: string,
  languages: readonly string[],
  names: Record<string, string>,
): Promise<{ world: CibaWorld; path: string; cookie: string }> {
  const world = await seedCibaWorld(app, label);
  await owner.db.execute(
    sql`update tenants set supported_locales = ${sql.raw(`ARRAY[${languages.map((l) => `'${l}'`).join(',')}]`)} where id = ${world.tenantId}`,
  );
  await owner.db.execute(
    sql`update clients set name_i18n = ${JSON.stringify(names)}::jsonb where tenant_id = ${world.tenantId} and client_id = ${world.agent.clientId}`,
  );
  const res = await http.inject({
    method: 'POST',
    url: `/tenants/${world.tenant}/protocol/openid-connect/bc-authorize`,
    headers: { ...FORM, ...basic(world.agent) },
    payload: new URLSearchParams({
      scope: 'openid',
      login_hint: 'alice',
    }).toString(),
  });
  expect(res.statusCode, res.body).toBe(200);
  const authReqId = res.json<{ auth_req_id: string }>().auth_req_id;
  const row = await withTenant(app.db, world.tenantId, (tx) =>
    cibaRequestRepository(tx).byHash(hashAuthReqId(authReqId)),
  );
  const approvalId = row?.approvalId;
  if (approvalId === null || approvalId === undefined) throw new Error('no approval was made');
  const cookie = await signedInCookie(app, world, world.alice.subjectId, clock.now());
  return {
    world,
    path: `/tenants/${world.tenant}/approval/${approvalId}`,
    cookie,
  };
}

async function pageIn(
  opened: { path: string; cookie: string },
  acceptLanguage: string,
): Promise<string> {
  const res = await http.inject({
    method: 'GET',
    url: opened.path,
    headers: { cookie: opened.cookie, 'accept-language': acceptLanguage },
  });
  expect(res.statusCode).toBe(200);
  return res.body;
}

const BASE_NAME = 'Client agent';

describe('the agent named on the approval page', () => {
  it('is the name in the page’s language when the client has one', async () => {
    const opened = await asked('names-exact', ['en', 'de'], {
      de: 'Kalender-Assistent',
    });
    const body = await pageIn(opened, 'de');
    expect(body).toContain('Kalender-Assistent');
    expect(body).not.toContain(BASE_NAME);
  });

  it('falls back from a regional language to its base language', async () => {
    const opened = await asked('names-region', ['en', 'fr-CA'], {
      fr: 'Assistant agenda',
    });
    const body = await pageIn(opened, 'fr-CA');
    expect(body).toContain('Assistant agenda');
    expect(body).not.toContain(BASE_NAME);
  });

  it('prefers the exact regional name over the base language’s', async () => {
    const opened = await asked('names-prefer', ['en', 'fr-CA'], {
      fr: 'Assistant agenda',
      'fr-CA': 'Adjoint agenda',
    });
    const body = await pageIn(opened, 'fr-CA');
    expect(body).toContain('Adjoint agenda');
    expect(body).not.toContain('Assistant agenda');
  });

  it('is the base name where the client has no name in the page’s language', async () => {
    const opened = await asked('names-none', ['en', 'de'], {
      fr: 'Assistant agenda',
    });
    const body = await pageIn(opened, 'de');
    expect(body).toContain(BASE_NAME);
    expect(body).not.toContain('Assistant agenda');
  });
});
