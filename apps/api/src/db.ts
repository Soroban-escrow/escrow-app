import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

export type Db = PrismaClient & { pool: Pool };

export function createDb(url: string): Db {
  const pool = new Pool({ connectionString: url });
  return Object.assign(new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true }) }), { pool });
}
