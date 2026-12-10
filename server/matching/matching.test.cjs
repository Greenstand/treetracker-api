const { test, before } = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
const {
  generateKeyPair,
  SignJWT,
  exportJWK,
  createLocalJWKSet,
} = require('jose');
const { authentication } = require('./authentication'),
  { createMatchingRouter } = require('./router');
const org = '11111111-2222-4333-8444-555555555555',
  actor = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  issuer = 'https://identity.example/realms/test';
let pair, auth;
before(async () => {
  pair = await generateKeyPair('RS256');
  const key = await exportJWK(pair.publicKey);
  key.kid = 'fixture';
  auth = authentication({
    issuer,
    clientIds: ['matching-fixture'],
    keySet: createLocalJWKSet({ keys: [key] }),
  });
});
async function token(roles = ['greenstand-admin'], override = {}) {
  return new SignJWT({
    azp: 'matching-fixture',
    organization_id: '178',
    realm_access: { roles },
    ...override,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setSubject(actor)
    .setIssuer(override.iss || issuer)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
}
async function request({ path = '', method = 'GET', bearer, body, pool } = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    '/admin/matching',
    createMatchingRouter({
      authenticate: auth,
      pool: pool || {
        query: async (sql) =>
          sql.includes('FROM stakeholder.stakeholder')
            ? { rows: [{ id: org }], rowCount: 1 }
            : sql.includes('FROM stakeholder.organization_user')
            ? { rows: [{ permissions: [] }], rowCount: 1 }
            : { rows: [], rowCount: 0 },
      },
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((r) =>
      server.listening ? r() : server.once('listening', r),
    );
    const res = await fetch(
      'http://127.0.0.1:' + server.address().port + '/admin/matching' + path,
      {
        method,
        headers: {
          ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      },
    );
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((r) => server.close(r));
  }
}
test('missing and forged identities cannot access capture matching', async () => {
  assert.equal((await request()).status, 401);
  const signed = await token();
  assert.equal(
    (await request({ bearer: signed.slice(0, -3) + 'xxx' })).status,
    401,
  );
});
test('other issuer and authorized client are refused', async () => {
  for (const overrides of [
    { iss: 'https://other.example' },
    { azp: 'other-client' },
  ])
    assert.equal(
      (await request({ bearer: await token(undefined, overrides) })).status,
      401,
    );
});
test('platform matching requires an explicit organization', async () => {
  assert.equal((await request({ bearer: await token() })).status, 400);
});
test('an org user cannot select a different stakeholder', async () => {
  assert.equal(
    (
      await request({
        path: '?organizationId=' + actor,
        bearer: await token(['org-admin-saas']),
      })
    ).status,
    403,
  );
});
test('an organization staff member without verification permission is denied', async () => {
  assert.equal(
    (
      await request({
        path: '?organizationId=' + org,
        bearer: await token(['org']),
      })
    ).status,
    403,
  );
});
test('authorized queue returns the explicit radius/date policy and an empty scoped page', async () => {
  const res = await request({
    path: '?organizationId=' + org,
    bearer: await token(),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.rows, []);
  assert.deepEqual(res.body.rules, { radius_m: 6, minimum_tree_age_days: 30 });
});
test('read-only mode refuses decision writes before database access', async () => {
  const previous = process.env.DEMO_READ_ONLY;
  process.env.DEMO_READ_ONLY = 'true';
  try {
    assert.equal(
      (
        await request({
          path: '/' + actor + '/decision',
          method: 'POST',
          body: {},
          bearer: await token(),
          pool: {
            query() {
              throw Error('Must not query');
            },
          },
        })
      ).status,
      403,
    );
  } finally {
    if (previous === undefined) delete process.env.DEMO_READ_ONLY;
    else process.env.DEMO_READ_ONLY = previous;
  }
});
