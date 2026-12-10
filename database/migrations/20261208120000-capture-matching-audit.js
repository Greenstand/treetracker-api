const fs=require('fs'),path=require('path');
exports.up=db=>db.runSql(fs.readFileSync(path.join(__dirname,'sqls','20261208120000-capture-matching-audit-up.sql'),'utf8'));
exports.down=db=>db.runSql(fs.readFileSync(path.join(__dirname,'sqls','20261208120000-capture-matching-audit-down.sql'),'utf8'));
exports._meta={version:1};
