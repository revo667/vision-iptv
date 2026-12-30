const path = require('node:path');
const { createApp } = require('./app');

const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const app = createApp({ dbPath: path.join(DATA, 'vision.db') });

function nightly() {
  try { app.db.purge(); console.log('Yedek alındı:', app.db.backup(path.join(DATA, 'backups'))); } catch (e) { console.error('Bakım başarısız', e); }
}
function schedule() {
  const next = new Date();
  next.setHours(4, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  setTimeout(() => { nightly(); schedule(); }, next - new Date());
}
schedule();

app.server.listen(Number(process.env.PORT) || 8791, process.env.HOST || '127.0.0.1', () => console.log('Vision sunucusu hazır', app.server.address()));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => app.close().then(() => process.exit(0)));
