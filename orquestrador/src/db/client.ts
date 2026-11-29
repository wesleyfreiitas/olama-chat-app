import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config';
import * as schema from './schema';

export const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? config.DATABASE_URL, max: 20 });
pool.on('error', (err) => console.error('[db] erro em conexão ociosa:', err.message));

export const db = drizzle(pool, { schema });
export type Db = typeof db;
export { schema };
