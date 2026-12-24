// Creates a throwaway test database and applies the migrations to it.
import pg from "pg";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/tomato_test";
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith("_test")) throw new Error(`refusing to reset non-test database "${name}"`);

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  process.env.DATABASE_URL = url;
  const { migrate } = await import("../src/db/migrate.js");
  const { pool } = await import("../src/db/pool.js");
  await migrate();
  await pool.end();
}
