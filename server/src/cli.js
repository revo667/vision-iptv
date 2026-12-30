const path = require('node:path');
const { openDb } = require('./db');

const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const cmd = process.argv[2];
const db = openDb(path.join(DATA, 'vision.db'));
if (cmd === 'invite') console.log(db.createInvite());
else if (cmd === 'backup') console.log(db.backup(path.join(DATA, 'backups')));
else console.log('Kullanım: node src/cli.js invite | backup');
db.close();
