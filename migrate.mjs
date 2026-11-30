import { readFile } from 'node:fs/promises';
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false } });
try { await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8')); console.log('Database schema is ready.'); }
finally { await pool.end(); }
