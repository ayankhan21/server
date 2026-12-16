import app from './app.js';
import { initDb } from './db/init.js';
import { pool } from './db/pool.js';

const PORT = Number(process.env.PORT) || 4000;
const HOST = '0.0.0.0';

await initDb();

const server = app.listen(PORT, HOST, () => {
  console.log(`Blog API listening on http://${HOST}:${PORT}/api`);
});

const shutdown = () => {
  server.close(() => pool.end().finally(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
