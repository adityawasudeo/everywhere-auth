import { serve } from '@hono/node-server';
import type { Server as HttpServer } from 'node:http';
import { createSyncServerApp } from './app.js';
import { loadConfig } from './config.js';
import { SqliteSyncRepository } from './sqlite-repository.js';

const config = loadConfig();
const repository = new SqliteSyncRepository(config.dbPath);
const app = createSyncServerApp({ repository, config });

// Periodically purge expired pairing rows
const cleanupTimer = setInterval(() => {
  try {
    void Promise.resolve(repository.purgeExpiredPairings(Date.now())).catch(() => undefined);
  } catch {
    // Ignore transient SQLITE_BUSY errors; next tick will retry
  }
}, 60_000);
cleanupTimer.unref?.();

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    console.log(`Everywhere Auth sync server listening on http://${info.address}:${info.port}`);
  }
);

// Tighten HTTP server timeouts to defend against slowloris attacks
const httpServer = server as unknown as Partial<HttpServer>;
httpServer.requestTimeout = 30_000;
httpServer.headersTimeout = 10_000;
httpServer.keepAliveTimeout = 5_000;

let isShuttingDown = false;

function closeRepositorySafely(): void {
  try {
    void Promise.resolve(repository.close()).catch(() => undefined);
  } catch {
    // Already closed
  }
}

server.on('error', (err) => {
  clearInterval(cleanupTimer);
  closeRepositorySafely();
  console.error(`Sync server error: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exit(1);
});

function shutdown(): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  clearInterval(cleanupTimer);

  const forceTimer = setTimeout(() => {
    closeRepositorySafely();
    process.exit(1);
  }, 5_000);
  forceTimer.unref?.();

  httpServer.closeIdleConnections?.();
  server.close(() => {
    clearTimeout(forceTimer);
    closeRepositorySafely();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
