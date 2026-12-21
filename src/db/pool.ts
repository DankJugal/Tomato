// src/db/pool.ts
import pg from "pg";
import { config } from "../common/config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
});