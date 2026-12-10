const express = require('express');
  const { MatchingContext } = require('./context');
  const { authentication } = require('./authentication');
  const flows = require('./workflows');

function createMatchingRouter({ pool, authenticate = authentication() }) {
  const router = express.Router();
    const context = new MatchingContext(pool);
  router.use(authenticate);
  router.use((req, res, next) => {
    if (
      process.env.DEMO_READ_ONLY === 'true' &&
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    )
      return res
        .status(403)
        .json({
          error: 'This demo is read-only. Matching changes are disabled.',
        });
    return next();
  });
  const route = (fn) => (req, res, next) =>
    Promise.resolve()
      .then(() => fn(req))
      .then((result) => res.json(result))
      .catch(next);
  router.get(
    '/',
    route((r) => flows.queue(context, r, r.query)),
  );
  router.get(
    '/history',
    route((r) => flows.audit(context, r, r.query)),
  );
  router.get(
    '/:id',
    route((r) => flows.detail(context, r, r.params.id, r.query)),
  );
  router.get(
    '/:id/trees/:treeId/history',
    route((r) =>
      flows.history(context, r, r.params.id, r.params.treeId, r.query),
    ),
  );
  router.post(
    '/:id/decision',
    route((r) => flows.decide(context, r, r.params.id, r.body)),
  );
  router.use((e, _req, res, _next) =>
    res
      .status(e.statusCode || 503)
      .json({
        error: e.statusCode ? e.message : 'Matching service unavailable',
      }),
  );
  return router;
}
module.exports = { createMatchingRouter };
