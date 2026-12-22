import {readdir, readFile} from "node:fs/promises";
import {join} from "node:path";
import {pool} from "./pool.js";

const dir = join(import.meta.dirname, "../migrations");

async function migrate(){
    await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();

  for(const file of files){
    const done = await pool.query(
        "SELECT 1 FROM schema_migrations WHERE name = $1",
        [file],
    );
    if (done.rowCount) continue;

    const sql = await readFile(join(dir, file), "utf8");

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log("applied", file);
    } catch(err){
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
  }
}


migrate()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());