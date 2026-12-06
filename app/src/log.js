'use strict';

// Structured JSON logs to stdout. In Kubernetes the container runtime captures stdout,
// so the app never writes log files (which also lets us run with a read-only root filesystem).
function log(level, msg, fields = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }) + '\n');
}

module.exports = {
  info: (msg, f) => log('info', msg, f),
  warn: (msg, f) => log('warn', msg, f),
  error: (msg, f) => log('error', msg, f),
};
