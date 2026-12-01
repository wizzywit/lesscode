import { tenants, withTenant } from '@odudu/db';
import {
  credentialRepository,
  hashPassword,
  subjectRepository,
  userRepository,
} from '@odudu/domain-identity';
import { newId } from '@odudu/kernel';
import { eq } from 'drizzle-orm';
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

type Kind = 'password' | 'totp' | 'webauthn';

interface Person {
  readonly tenant: { id: string; name: string };
  readonly subjectId: string;
  // The ids of the person's credentials of each kind, in the order made.
  readonly ids: Readonly<Record<Kind, readonly string[]>>;
}

// A person in a tenant of their own, holding these credentials.
async function person(holding: readonly Kind[], secondFactorRequired = false): Promise<Person> {
  const tenant = await fixture.createTenant(`guard-${newId()}`);
  if (secondFactorRequired) {
    await fixture.owner.db
      .update(tenants)
      .set({ otpRequired: true })
      .where(eq(tenants.id, tenant.id));
  }
  return withTenant(fixture.app.db, tenant.id, async (tx) => {
    const subject = await subjectRepository(tx).create({ tenantId: tenant.id, type: 'user' });
    await userRepository(tx).create({
      subjectId: subject.id,
      tenantId: tenant.id,
      username: `ada-${newId()}`,
    });
    const credentials = credentialRepository(tx);
    const base = { tenantId: tenant.id, subjectId: subject.id };
    for (const kind of holding) {
      if (kind === 'password') {
        await credentials.insert({
          ...base,
          type: 'password',
          secret: { kind: 'password', hash: await hashPassword('correct horse battery staple') },
        });
      } else if (kind === 'totp') {
        await credentials.insert({
          ...base,
          type: 'totp',
          secret: { kind: 'totp', secret: 'GEZDGNBVGY3TQOJQ', digits: 6, lastStep: 0 },
        });
      } else {
        await credentials.insert({
          ...base,
          type: 'webauthn',
          secret: { kind: 'webauthn', publicKey: 'AAAA', counter: 0, transports: [] },
          lookupKey: `key-${newId()}`,
        });
      }
    }
    const idsOf = async (kind: Kind) =>
      (await credentials.listFor(subject.id, kind)).map((row) => row.id);
    return {
      tenant,
      subjectId: subject.id,
      ids: {
        password: await idsOf('password'),
        totp: await idsOf('totp'),
        webauthn: await idsOf('webauthn'),
      },
    };
  });
}

async function remove(p: Person, credentialId: string | undefined) {
  const token = await fixture.adminToken(p.tenant.name, ['manage-users']);
  return fixture.http.inject({
    method: 'DELETE',
    url: `/admin/tenants/${p.tenant.name}/subjects/${p.subjectId}/credentials/${credentialId ?? ''}`,
    headers: { authorization: `Bearer ${token}` },
  });
}

async function held(p: Person): Promise<string[]> {
  return withTenant(fixture.app.db, p.tenant.id, async (tx) => {
    const credentials = credentialRepository(tx);
    const rows = [
      ...(await credentials.listFor(p.subjectId, 'webauthn')),
      ...(await credentials.listFor(p.subjectId, 'totp')),
    ];
    return rows.map((row) => row.id);
  });
}

describe('an administrator removing one of a person’s credentials', () => {
  it('is refused with 409 for the passkey that is the person’s only way to sign in', async () => {
    const p = await person(['webauthn']);
    const res = await remove(p, p.ids.webauthn[0]);
    expect(res.statusCode).toBe(409);
    expect(await held(p)).toEqual(p.ids.webauthn);
  });

  it('is refused for that passkey when an authenticator app is all that would remain', async () => {
    const p = await person(['webauthn', 'totp']);
    const res = await remove(p, p.ids.webauthn[0]);
    expect(res.statusCode).toBe(409);
    expect(await held(p)).toContain(p.ids.webauthn[0]);
  });

  it('removes a passkey while the person keeps a password', async () => {
    const p = await person(['password', 'webauthn']);
    expect((await remove(p, p.ids.webauthn[0])).statusCode).toBe(204);
    expect(await held(p)).toEqual([]);
  });

  it('removes one passkey while the person keeps another', async () => {
    const p = await person(['webauthn', 'webauthn']);
    expect((await remove(p, p.ids.webauthn[0])).statusCode).toBe(204);
    expect(await held(p)).toEqual([p.ids.webauthn[1]]);
  });

  it('removes an authenticator app, which signs no one in alone', async () => {
    const p = await person(['webauthn', 'totp']);
    expect((await remove(p, p.ids.totp[0])).statusCode).toBe(204);
    expect(await held(p)).toEqual(p.ids.webauthn);
  });

  it('removes the last second factor even where the tenant requires one', async () => {
    const p = await person(['password', 'totp'], true);
    expect((await remove(p, p.ids.totp[0])).statusCode).toBe(204);
    expect(await held(p)).toEqual([]);
  });
});
