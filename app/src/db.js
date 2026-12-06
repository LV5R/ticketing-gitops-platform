'use strict';

const { Pool } = require('pg');
const config = require('./config');
const log = require('./log');

// One pool per pod. Remember: total DB connections = PG_POOL_MAX x number of replicas.
// When the HPA scales the API from 2 to 10 pods, connections go from 20 to 100.
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.pgPoolMax,
  connectionTimeoutMillis: 2000,
  idleTimeoutMillis: 30000,
});

pool.on('error', (err) => log.error('pg pool error', { err: err.message }));

module.exports = { pool };
