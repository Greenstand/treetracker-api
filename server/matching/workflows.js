/* eslint-disable no-restricted-syntax -- Matching writes and source-session locks are ordered. */
const { randomUUID, createHash } = require('crypto');
const { DomainError, uuid, text, paging } = require('./validation');

const radius = 6;
const minDays = 30;
async function scope(s, req, q) {
  const org = await s.organization(req, q.organizationId, true);
  await s.requirePermission(req, org, 'verify_captures');
  return org;
}
const sourceSql = `SELECT c.*,c.updated_at::text AS version,s.project_id,p.name AS project_name,
 nullif(trim(concat_ws(' ',g.first_name,g.last_name)),'') AS grower_name
 FROM treetracker.capture c JOIN field_data.raw_capture r ON r.id=c.id AND r.status='approved'
 JOIN field_data.session s ON s.id=c.session_id
 JOIN stakeholder.stakeholder o ON o.id=c.planting_organization_id AND o.active AND lower(o.type)='organization'
 LEFT JOIN stakeholder.project p ON p.id=s.project_id AND p.organization_id=o.id
 LEFT JOIN treetracker.grower_account g ON g.id=c.grower_account_id
 WHERE c.status='active' AND c.tree_id IS NULL AND c.planting_organization_id=$1
 AND (s.organization_id=o.id::text OR s.organization_id=o.entity_id::text)
 AND (s.project_id IS NULL OR p.id IS NOT NULL)`;
const candidateSql = `SELECT t.id,t.latest_capture_id,t.image_url,t.lat,t.lon,t.species_id,t.updated_at::text AS version,
 ST_Distance(t.estimated_geographic_location,$2::geography) AS distance_m,
 min(h.captured_at) AS first_observed,max(h.captured_at) AS last_observed,count(*)::int AS capture_count
 FROM treetracker.tree t JOIN treetracker.capture h ON h.tree_id=t.id AND h.status='active'
 JOIN field_data.session hs ON hs.id=h.session_id
 WHERE t.status='active' AND ST_DWithin(t.estimated_geographic_location,$2::geography,6)
 AND h.planting_organization_id=$1 AND hs.project_id IS NOT DISTINCT FROM $3::uuid
 AND NOT EXISTS(SELECT 1 FROM treetracker.capture x LEFT JOIN field_data.session xs ON xs.id=x.session_id
   WHERE x.tree_id=t.id AND x.status='active' AND (x.planting_organization_id IS DISTINCT FROM $1::uuid OR xs.id IS NULL OR xs.project_id IS DISTINCT FROM $3::uuid))
 GROUP BY t.id HAVING min(h.captured_at)+interval '30 days'<=$4::timestamptz AND max(h.captured_at)<$4::timestamptz
 ORDER BY distance_m,t.id LIMIT 51`;
async function source(db, org, id) {
  const row = (await db.query(`${sourceSql} AND c.id=$2`, [org, uuid(id)]))
    .rows[0];
  if (!row)
    throw new DomainError(
      404,
      'Approved unmatched capture not found in this organization',
    );
  if (!row.estimated_geographic_location || !row.captured_at)
    throw new DomainError(
      409,
      'Matching needs a valid location and capture date',
    );
  return row;
}
async function candidates(db, org, c) {
  return (
    await db.query(candidateSql, [
      org,
      c.estimated_geographic_location,
      c.project_id,
      c.captured_at,
    ])
  ).rows;
}
async function queue(s, req, q) {
  const org = await scope(s, req, q);
  const { size, offset } = paging(q);
  const session = q.sessionId ? uuid(q.sessionId) : null;
  const project = q.projectId ? uuid(q.projectId) : null;
  const start = q.startDate ? new Date(q.startDate) : null;
  const end = q.endDate ? new Date(q.endDate) : null;
  if (
    (start && !Number.isFinite(+start)) ||
    (end && !Number.isFinite(+end)) ||
    (start && end && start > end)
  )
    throw new DomainError(400, 'Invalid date range');
  const capture = q.captureId ? uuid(q.captureId) : null;
  const { rows } = await s.pool.query(
    `${sourceSql} AND ($2::uuid IS NULL OR c.session_id=$2) AND ($3::uuid IS NULL OR s.project_id=$3)
 AND ($6::timestamptz IS NULL OR c.captured_at >= $6) AND ($7::timestamptz IS NULL OR c.captured_at < $7::timestamptz+interval '1 day') AND ($8::uuid IS NULL OR c.id=$8) ORDER BY c.captured_at,c.id LIMIT $4 OFFSET $5`,
    [org, session, project, size + 1, offset, start, end, capture],
  );
  return {
    ...s.page(rows, size),
    rules: { radius_m: radius, minimum_tree_age_days: minDays },
    organizationId: org,
  };
}
async function detail(s, req, id, q) {
  const org = await scope(s, req, q);
  const capture = await source(s.pool, org, id);
  const rows = await candidates(s.pool, org, capture);
  return {
    capture,
    candidates: rows.slice(0, 50),
    candidatesTruncated: rows.length > 50,
    rules: { radius_m: radius, minimum_tree_age_days: minDays },
  };
}
async function history(s, req, captureId, treeId, q) {
  const org = await scope(s, req, q);
  const capture = await source(s.pool, org, captureId);
  const rows = await candidates(s.pool, org, capture);
  if (!rows.some((t) => t.id === uuid(treeId)))
    throw new DomainError(404, 'Candidate not available');
  const { size, offset } = paging(q);
  return s.page(
    (
      await s.pool.query(
        `SELECT id,image_url,captured_at,lat,lon,session_id FROM treetracker.capture WHERE tree_id=$1 AND status='active' ORDER BY captured_at DESC,id LIMIT $2 OFFSET $3`,
        [treeId, size + 1, offset],
      )
    ).rows,
    size,
  );
}
async function decide(s, req, captureId, b) {
  const org = await scope(s, req, b);
  const actor = uuid(req.user.id, 'Reviewer');
  const capture = uuid(captureId);
  const request = uuid(b.requestId, 'Request');
  const mode = text(b.mode, 'Decision', true, 20);
  if (!['existing_tree', 'new_tree'].includes(mode))
    throw new DomainError(400, 'Choose an existing or new tree');
  const version = text(b.captureVersion, 'Capture version', true, 100);
  const reason = text(b.reason, 'Reason', false, 2000);
  const tree = mode === 'existing_tree' ? uuid(b.treeId, 'Tree') : null;
  const treeVersion =
    mode === 'existing_tree'
      ? text(b.treeVersion, 'Tree version', true, 100)
      : null;
  if (
    !Number.isFinite(Date.parse(version)) ||
    (treeVersion && !Number.isFinite(Date.parse(treeVersion)))
  )
    throw new DomainError(400, 'Invalid version');
  if (mode === 'new_tree' && b.confirmNewTree !== true)
    throw new DomainError(400, 'Confirm that this is a distinct new tree');
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        org,
        actor,
        capture,
        mode,
        version,
        tree,
        treeVersion,
        reason,
        confirmNewTree: mode === 'new_tree',
      }),
    )
    .digest('hex');
  const db = await s.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `capture-match-request:${request}`,
    ]);
    const prior = (
      await db.query(
        'SELECT * FROM treetracker.capture_matching_event WHERE request_id=$1',
        [request],
      )
    ).rows[0];
    if (prior) {
      if (prior.request_hash !== hash)
        throw new DomainError(409, 'Request was already used');
      await db.query('COMMIT');
      return { tree_id: prior.tree_id, replayed: true };
    }
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `matching-organization:${org}`,
    ]);
    const before = await source(db, org, capture);
    const sessionIds = (
      await db.query(
        `SELECT session_id FROM treetracker.capture WHERE id=$1 OR ($2::uuid IS NOT NULL AND tree_id=$2) ORDER BY session_id`,
        [capture, tree],
      )
    ).rows.map((r) => r.session_id);
    for (const session of [...new Set(sessionIds)].filter(Boolean).sort())
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `contract-allocation-session:${session}`,
      ]);
    await db.query(
      'SELECT id FROM treetracker.capture WHERE id=$1 FOR UPDATE',
      [capture],
    );
    if (tree)
      await db.query('SELECT id FROM treetracker.tree WHERE id=$1 FOR UPDATE', [
        tree,
      ]);
    const c = await source(db, org, capture);
    if (c.session_id !== before.session_id)
      throw new DomainError(409, 'Capture session changed; refresh');
    const valid = (
      await db.query(
        'SELECT updated_at=$2::timestamptz AS matches FROM treetracker.capture WHERE id=$1',
        [capture, version],
      )
    ).rows[0];
    if (!valid.matches)
      throw new DomainError(409, 'Capture changed; refresh before matching');
    if (c.token_id || c.token_issued)
      throw new DomainError(
        409,
        'Token-linked unmatched captures require reconciliation',
      );
    let selected = null;
    if (tree) {
      const row = (
        await db.query(
          'SELECT updated_at=$2::timestamptz AS matches FROM treetracker.tree WHERE id=$1',
          [tree, treeVersion],
        )
      ).rows[0];
      if (!row?.matches)
        throw new DomainError(409, 'Tree changed; refresh candidates');
      selected = (await candidates(db, org, c)).find((t) => t.id === tree);
      if (!selected)
        throw new DomainError(
          409,
          'Tree no longer meets project, organization, distance or date criteria',
        );
    }
    const linkedTree = tree || randomUUID();
    if (!tree)
      await db.query(
        `INSERT INTO treetracker.tree(id,latest_capture_id,image_url,lat,lon,estimated_geometric_location,estimated_geographic_location,gps_accuracy,morphology,age,species_id,attributes,created_at,updated_at)
 SELECT $2,id,image_url,lat,lon,estimated_geometric_location,estimated_geographic_location,gps_accuracy,morphology,age,species_id,attributes,clock_timestamp(),clock_timestamp() FROM treetracker.capture WHERE id=$1`,
        [capture, linkedTree],
      );
    await db.query(
      'UPDATE treetracker.capture SET tree_id=$2,updated_at=clock_timestamp() WHERE id=$1',
      [capture, linkedTree],
    );
    if (tree)
      await db.query(
        `UPDATE treetracker.tree t SET latest_capture_id=c.id,image_url=c.image_url,lat=c.lat,lon=c.lon,estimated_geometric_location=c.estimated_geometric_location,estimated_geographic_location=c.estimated_geographic_location,gps_accuracy=c.gps_accuracy,morphology=coalesce(c.morphology,t.morphology),age=coalesce(c.age,t.age),species_id=coalesce(c.species_id,t.species_id),updated_at=clock_timestamp() FROM treetracker.capture c WHERE t.id=$2 AND c.id=$1`,
        [capture, tree],
      );
    const eventId = randomUUID();
    await db.query(
      `INSERT INTO treetracker.capture_matching_event(id,request_id,request_hash,capture_id,tree_id,organization_id,project_id,reviewer_id,decision,reason,capture_version,tree_version,distance_m,policy,previous_latest_capture_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        eventId,
        request,
        hash,
        capture,
        linkedTree,
        org,
        c.project_id,
        actor,
        mode,
        reason,
        version,
        treeVersion,
        selected?.distance_m ?? null,
        JSON.stringify({ radius_m: radius, minimum_tree_age_days: minDays }),
        selected?.latest_capture_id ?? null,
      ],
    );
    // Keep the existing owner outbox contract, but never publish from this manual demo module.
    if (!tree)
      await db.query(
        `INSERT INTO treetracker.domain_event(id,payload,status,created_at,updated_at) SELECT $1,to_jsonb(t)||jsonb_build_object('type','TreeCreated'),'raised',clock_timestamp(),clock_timestamp() FROM treetracker.tree t WHERE id=$2`,
        [randomUUID(), linkedTree],
      );
    await db.query('COMMIT');
    return { tree_id: linkedTree, decision: mode, event_id: eventId };
  } catch (e) {
    await db.query('ROLLBACK');
    if (e.code === '23505')
      throw new DomainError(
        409,
        'Capture already matched or request already used',
      );
    throw e;
  } finally {
    db.release();
  }
}
async function audit(s, req, q) {
  const org = await scope(s, req, q);
  const { size, offset } = paging(q);
  return s.page(
    (
      await s.pool.query(
        'SELECT id,capture_id,tree_id,project_id,reviewer_id,decision,reason,distance_m,policy,previous_latest_capture_id,created_at FROM treetracker.capture_matching_event WHERE organization_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3',
        [org, size + 1, offset],
      )
    ).rows,
    size,
  );
}
module.exports = {
  scope,
  queue,
  detail,
  history,
  decide,
  audit,
  radius,
  minDays,
};
