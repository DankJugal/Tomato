import pg from "pg";
import { config } from "../common/config.js";

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

// An idle connection dropping must not crash the process.
pool.on("error", (err) => console.error("[db] idle client error:", err.message));

// Everything inside fn runs on ONE connection, in one transaction.
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
