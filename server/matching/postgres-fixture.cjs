// Explicit verified-dev transaction fixture. Supply DATABASE_URL and PGSSLROOTCERT externally. Always rolls back.
const { randomUUID, randomInt } = require('crypto'),
  assert = require('assert/strict'),
  pool = require('./database').createPool(),
  { MatchingContext } = require('./context'),
  flow = require('./workflows');
(async () => {
  const db = await pool.connect();
  try {
    const ident = (
      await db.query(
        'select current_database() db,inet_server_addr()::text server',
      )
    ).rows[0];
    assert.equal(ident.db, 'treetracker');
    assert.equal(ident.server, '64.227.49.124/32');
    await db.query('BEGIN');
    const org = 'ae7faf5d-46e2-4944-a6f9-5e65986b2e03',
      project = randomUUID(),
      foreignProject = randomUUID(),
      grower = randomUUID(),
      wallet = randomUUID(),
      device = (
        await db.query('select id from field_data.device_configuration limit 1')
      ).rows[0].id;
    for (const p of [project, foreignProject])
      await db.query(
        'insert into stakeholder.project(id,organization_id,code,name) values($1,$2,$3,$3)',
        [p, org, 'fixture-' + p],
      );
    await db.query(
      "insert into treetracker.grower_account(id,wallet,first_name,image_url,first_registration_at) values($1,$2,'Matching rollback fixture','https://example.org/image.jpg',now())",
      [grower, 'fixture-' + grower],
    );
    await db.query(
      "insert into field_data.wallet_registration(id,wallet,user_photo_url,grower_account_id,first_name,last_name,lat,lon,registered_at) values($1,$2,'https://example.org/image.jpg',$3,'Matching','fixture',-5,39,now())",
      [wallet, 'fixture-' + wallet, grower],
    );
    let seq = 0;
    async function capture({
      age = 1,
      lat = -5,
      lon = 39,
      p = project,
      tree = null,
      approved = true,
    } = {}) {
      const session = randomUUID(),
        id = randomUUID(),
        ref = randomInt(100000000, 900000000);
      await db.query(
        "insert into field_data.session(id,device_configuration_id,originating_wallet_registration_id,organization_id,project_id,start_time) values($1,$2,$3,$4,$5,now()-($6::int*interval'1 day'))",
        [session, device, wallet, org, p, age],
      );
      await db.query(
        "insert into field_data.raw_capture(id,reference_id,image_url,lat,lon,status,captured_at,created_at,updated_at,session_id) values($1,$2,'https://example.org/image.jpg',$3,$4,$5,now()-($6::int*interval '1 day')+($8::int*interval '1 second'),now(),now(),$7)",
        [
          id,
          ref,
          lat,
          lon,
          approved ? 'approved' : 'unprocessed',
          age,
          session,
          seq++,
        ],
      );
      await db.query(
        'insert into treetracker.capture(id,reference_id,image_url,lat,lon,estimated_geographic_location,estimated_geometric_location,session_id,device_configuration_id,grower_account_id,planting_organization_id,captured_at,updated_at,tree_id) select id,reference_id,image_url,lat,lon,ST_SetSRID(ST_MakePoint(lon::float8,lat::float8),4326)::geography,ST_SetSRID(ST_MakePoint(lon::float8,lat::float8),4326),session_id,$2,$3,$4,captured_at,clock_timestamp(),$5 from field_data.raw_capture where id=$1',
        [id, device, grower, org, tree],
      );
      return id;
    }
    async function baseline(opts = {}) {
      const c = await capture({ age: 60, ...opts }),
        t = randomUUID();
      await db.query(
        'insert into treetracker.tree(id,latest_capture_id,image_url,lat,lon,estimated_geographic_location,estimated_geometric_location,created_at,updated_at) select $2,id,image_url,lat,lon,estimated_geographic_location,estimated_geometric_location,now(),clock_timestamp() from treetracker.capture where id=$1',
        [c, t],
      );
      await db.query('update treetracker.capture set tree_id=$2 where id=$1', [
        c,
        t,
      ]);
      return t;
    }
    const tree = await baseline(),
      foreign = await baseline({ p: foreignProject }),
      far = await baseline({ lon: 39.001 }),
      young = await baseline({ age: 10 });
    let n = 0,
      sp;
    const wrapped = {
        release() {},
        query(sql, args) {
          if (sql === 'BEGIN') {
            sp = 'match_' + ++n;
            return db.query('SAVEPOINT ' + sp);
          }
          if (sql === 'COMMIT') return db.query('RELEASE SAVEPOINT ' + sp);
          if (sql === 'ROLLBACK')
            return db.query('ROLLBACK TO SAVEPOINT ' + sp);
          return db.query(sql, args);
        },
      },
      context = new MatchingContext({
        query: db.query.bind(db),
        connect: async () => wrapped,
      }),
      req = {
        user: {
          id: randomUUID(),
          policy: { policies: [{ name: 'greenstand-admin' }] },
        },
      };
    await db.query(
      'update treetracker.tree set morphology=\'seedling\',age=2,attributes=\'{"keep":"existing-tree-metadata"}\'::jsonb where id=$1',
      [tree],
    );
    const fresh = await capture(),
      detail = await flow.detail(context, req, fresh, { organizationId: org });
    assert.deepEqual(
      detail.candidates.map((r) => r.id),
      [tree],
    );
    assert(
      !detail.candidates.some((r) => [foreign, far, young].includes(r.id)),
    );
    await assert.rejects(
      flow.detail(context, req, fresh, {
        organizationId: 'a7030f40-e681-4c86-9bbb-0d3a538b67d7',
      }),
      (e) => e.statusCode === 404,
    );
    const body = {
      organizationId: org,
      mode: 'existing_tree',
      treeId: tree,
      treeVersion: detail.candidates[0].version,
      captureVersion: detail.capture.version,
      requestId: randomUUID(),
    };
    await assert.rejects(
      flow.decide(context, req, fresh, {
        ...body,
        captureVersion: '2000-01-01T00:00:00Z',
      }),
      (e) => e.statusCode === 409,
    );
    const result = await flow.decide(context, req, fresh, body);
    assert.equal(result.tree_id, tree);
    assert.equal(
      (
        await db.query(
          'select reason from treetracker.capture_matching_event where capture_id=$1',
          [fresh],
        )
      ).rows[0].reason,
      null,
    );
    assert(
      (await flow.decide(context, req, fresh, { ...body, reason: '   ' }))
        .replayed,
    );
    assert((await flow.decide(context, req, fresh, body)).replayed);
    await assert.rejects(
      flow.decide(context, req, fresh, { ...body, reason: 'Changed reason' }),
      (e) => e.statusCode === 409,
    );
    assert.equal(
      (
        await db.query(
          'select latest_capture_id from treetracker.tree where id=$1',
          [tree],
        )
      ).rows[0].latest_capture_id,
      fresh,
    );
    const snapshot = (
      await db.query(
        'select morphology,age,attributes from treetracker.tree where id=$1',
        [tree],
      )
    ).rows[0];
    assert.equal(snapshot.morphology, 'seedling');
    assert.equal(snapshot.age, 2);
    assert.equal(snapshot.attributes.keep, 'existing-tree-metadata');
    assert(
      (
        await db.query(
          'select previous_latest_capture_id from treetracker.capture_matching_event where capture_id=$1',
          [fresh],
        )
      ).rows[0].previous_latest_capture_id,
    );
    const newCapture = await capture({ lon: 39.01 }),
      newDetail = await flow.detail(context, req, newCapture, {
        organizationId: org,
      }),
      newBody = {
        organizationId: org,
        mode: 'new_tree',
        confirmNewTree: true,
        captureVersion: newDetail.capture.version,
        reason: 'Synthetic rollback: distinct tree',
        requestId: randomUUID(),
      };
    await assert.rejects(
      flow.decide(context, req, newCapture, {
        ...newBody,
        confirmNewTree: false,
      }),
      (e) => e.statusCode === 400,
    );
    const created = await flow.decide(context, req, newCapture, newBody);
    assert(created.tree_id !== tree);
    assert((await flow.decide(context, req, newCapture, newBody)).replayed);
    const event = (
      await db.query(
        "select payload from treetracker.domain_event where payload->>'id'=$1",
        [created.tree_id],
      )
    ).rows[0];
    assert.equal(event.payload.type, 'TreeCreated');
    assert.equal(
      (
        await db.query(
          'select count(*)::int n from treetracker.capture_matching_event where capture_id=any($1::uuid[])',
          [[fresh, newCapture]],
        )
      ).rows[0].n,
      2,
    );
    const pending = await capture({ approved: false });
    await assert.rejects(
      flow.detail(context, req, pending, { organizationId: org }),
      (e) => e.statusCode === 404,
    );
    const tokenCapture = await capture({ lon: 39.02 });
    await db.query(
      'update treetracker.capture set token_issued=true where id=$1',
      [tokenCapture],
    );
    const td = await flow.detail(context, req, tokenCapture, {
      organizationId: org,
    });
    await assert.rejects(
      flow.decide(context, req, tokenCapture, {
        ...newBody,
        requestId: randomUUID(),
        captureVersion: td.capture.version,
      }),
      (e) => e.statusCode === 409,
    );
    assert.equal(
      (
        await db.query('select token_id from treetracker.capture where id=$1', [
          fresh,
        ])
      ).rows[0].token_id,
      null,
    );
    console.log(
      'PASS: six-metre / 30-day rules, project exclusion, pending denial, existing/new tree matching, latest pointers, stale conflicts, request replay/hash mismatch, audit/outbox and token reconciliation gate. All fixtures rolled back.',
    );
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
