'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const tables = [
  { name: 'fscout_searches', key: 'searchRequests', columns: 'id, keyword, status, created_at, payload',
    values: item => [item.id, item.keyword || '', item.status || '', item.createdAt || 0, JSON.stringify(item)] },
  { name: 'fscout_company_searches', key: 'companySearches', columns: 'id, keyword, created_at, payload',
    values: item => [item.id, item.keyword || '', item.createdAt || 0, JSON.stringify(item)] },
  { name: 'fscout_scan_jobs', key: 'jobs', columns: 'id, label, source, status, created_at, payload',
    values: item => [item.id, item.label || '', item.source || '', item.status || '', item.createdAt || 0, JSON.stringify(item)] }
];

function createStore({ databaseUrl = '', dataDir }) {
  if (!databaseUrl) {
    const file = path.join(dataDir, 'state.json');
    fs.mkdirSync(dataDir, { recursive: true });
    return {
      kind: 'file',
      async load() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } },
      async write(state) { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); },
      async close() {}
    };
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 3, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
  const cache = Object.fromEntries(tables.map(table => [table.key, new Map()]));
  let appCache = null;
  return {
    kind: 'postgres',
    async load() {
      await pool.query('CREATE TABLE IF NOT EXISTS fscout_searches (id text PRIMARY KEY, keyword text NOT NULL, status text NOT NULL, created_at bigint NOT NULL, payload jsonb NOT NULL)');
      await pool.query('CREATE TABLE IF NOT EXISTS fscout_company_searches (id text PRIMARY KEY, keyword text NOT NULL, created_at bigint NOT NULL, payload jsonb NOT NULL)');
      await pool.query('CREATE TABLE IF NOT EXISTS fscout_scan_jobs (id text PRIMARY KEY, label text NOT NULL, source text NOT NULL, status text NOT NULL, created_at bigint NOT NULL, payload jsonb NOT NULL)');
      await pool.query('CREATE TABLE IF NOT EXISTS fscout_app_state (id smallint PRIMARY KEY CHECK (id = 1), paused boolean NOT NULL, pause_reason text NOT NULL, worker jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
      const state = { searchRequests: [], companySearches: [], jobs: [], paused: false, pauseReason: '', worker: {} };
      for (const table of tables) {
        const rows = (await pool.query(`SELECT payload FROM ${table.name} ORDER BY created_at DESC`)).rows;
        state[table.key] = rows.map(row => row.payload);
        for (const item of state[table.key]) cache[table.key].set(item.id, JSON.stringify(item));
      }
      const app = (await pool.query('SELECT paused, pause_reason, worker FROM fscout_app_state WHERE id = 1')).rows[0];
      if (app) {
        state.paused = app.paused; state.pauseReason = app.pause_reason; state.worker = app.worker;
        appCache = JSON.stringify({ paused: state.paused, pauseReason: state.pauseReason, worker: state.worker });
      }
      return app || tables.some(table => state[table.key].length) ? state : null;
    },
    async write(state) {
      const client = await pool.connect();
      const next = Object.fromEntries(tables.map(table => [table.key, new Map()]));
      const nextApp = JSON.stringify({ paused: !!state.paused, pauseReason: state.pauseReason || '', worker: state.worker || {} });
      try {
        await client.query('BEGIN');
        for (const table of tables) {
          for (const item of state[table.key] || []) {
            const serialized = JSON.stringify(item);
            next[table.key].set(item.id, serialized);
            if (cache[table.key].get(item.id) === serialized) continue;
            const values = table.values(item);
            const slots = values.map((_, index) => `$${index + 1}`).join(', ');
            await client.query(`INSERT INTO ${table.name} (${table.columns}) VALUES (${slots}) ON CONFLICT (id) DO UPDATE SET ${table.columns.split(', ').slice(1).map(column => `${column} = EXCLUDED.${column}`).join(', ')}`, values);
          }
          for (const id of cache[table.key].keys()) if (!next[table.key].has(id)) await client.query(`DELETE FROM ${table.name} WHERE id = $1`, [id]);
        }
        if (appCache !== nextApp) await client.query('INSERT INTO fscout_app_state (id, paused, pause_reason, worker) VALUES (1, $1, $2, $3) ON CONFLICT (id) DO UPDATE SET paused = EXCLUDED.paused, pause_reason = EXCLUDED.pause_reason, worker = EXCLUDED.worker, updated_at = now()', [!!state.paused, state.pauseReason || '', JSON.stringify(state.worker || {})]);
        await client.query('COMMIT');
        for (const table of tables) cache[table.key] = next[table.key];
        appCache = nextApp;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async close() { await pool.end(); }
  };
}

module.exports = { createStore };
