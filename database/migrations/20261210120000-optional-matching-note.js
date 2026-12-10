const fs = require('fs'),
  path = require('path');
exports.up = (db) =>
  db.runSql(
    fs.readFileSync(
      path.join(
        __dirname,
        'sqls',
        '20261210120000-optional-matching-note-up.sql',
      ),
      'utf8',
    ),
  );
exports.down = (db) =>
  db.runSql(
    fs.readFileSync(
      path.join(
        __dirname,
        'sqls',
        '20261210120000-optional-matching-note-down.sql',
      ),
      'utf8',
    ),
  );
exports._meta = { version: 1 };
