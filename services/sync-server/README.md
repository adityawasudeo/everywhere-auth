# Everywhere Auth — Zero-Knowledge Sync Server

A lightweight, self-hostable, zero-knowledge HTTP sync relay for Everywhere Auth built on **Node.js `>= 22.13`**, **Hono**, **`@hono/node-server`**, and Node's built-in **`node:sqlite`** (`DatabaseSync` in WAL mode — zero native C++ build dependencies).

The server **never** sees plaintext account names, issuers, emails, Base32 secrets, `MasterKey`, `VaultKey`, or raw `AuthKey` values. It stores only:

- `vault_id` (random UUID)
- `auth_verifier` (`SHA-256(AuthKey)`, Base64URL, unique-indexed)
- `sync_records` (512-byte bucket-padded `AES-256-GCM` ciphertexts bound by AAD)
- Ephemeral 60-second ECDH P-256 `pairing_sessions` (deleted immediately on blob consumption, key rotation, or expiry)

## Quick Start (Docker Compose)

```bash
cd services/sync-server
docker compose up -d --build
curl http://127.0.0.1:8787/health
```

`docker-compose.yml` binds strictly to `127.0.0.1:8787` with a read-only root filesystem, `cap_drop: [ALL]`, and `no-new-privileges:true`. Always terminate TLS in front of port `8787`.

## Local Development

```bash
pnpm install
pnpm --filter @everywhere-auth/sync-server build
pnpm --filter @everywhere-auth/sync-server start
```

Or run with auto-restart on bundle changes:

```bash
pnpm --filter @everywhere-auth/sync-server dev
```

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8787` | HTTP listen port (`1..65535`) |
| `HOST` | `0.0.0.0` | HTTP bind host |
| `DB_PATH` | `./data/sync.db` | SQLite database file path (`:memory:` supported for tests) |
| `MAX_VAULTS` | `10000` | Maximum total vaults allowed on this server |
| `MAX_VAULT_RECORDS` | `10000` | Maximum stored records (including tombstones) per vault |
| `MAX_BLOB_BYTES` | `16384` | Maximum Base64 ciphertext size per record/pairing blob |
| `MAX_REQUEST_BODY_BYTES` | `2097152` | Maximum HTTP JSON request body size (2 MiB, enforced while streaming) |
| `MAX_ACTIVE_PAIRINGS_PER_VAULT` | `5` | Maximum concurrent active pairing sessions per vault |
| `RATE_LIMIT_PER_MIN` | `120` | Sliding-window request limit per IP / authenticated vault |
| `PAIRING_TTL_MS` | `60000` | Ephemeral pairing slot lifetime (60 seconds) |
| `CLOCK_SKEW_MS` | `300000` | Maximum allowed HMAC timestamp skew (±5 minutes) |
| `TRUST_PROXY` | `false` | Set to `true` ONLY behind a trusted reverse proxy that overwrites `X-Real-IP` / `X-Forwarded-For` |
| `REGISTRATION_TOKEN` | *(unset)* | Optional shared secret required in `X-Ewa-Registration-Token` on `POST /v1/vaults` for private instances |

## Reverse-Proxy TLS

Everywhere Auth clients require **HTTPS** for all non-loopback sync server URLs. Terminate TLS in front of `127.0.0.1:8787` using Caddy, Nginx, or Cloudflare Tunnel (set `TRUST_PROXY=true` when behind a reverse proxy):

```caddyfile
sync.example.com {
  reverse_proxy 127.0.0.1:8787 {
    header_up X-Real-IP {remote_host}
  }
}
```

## Backups

Because SQLite runs in WAL mode, back up `/data/sync.db` cleanly using SQLite's online backup command or by stopping the container briefly before copying `sync.db`, `sync.db-wal`, and `sync.db-shm`. Every blob in the database is end-to-end encrypted.

## Zero Logging Policy

This server does **not** log request bodies, authorization headers, pairing tokens, stack traces, or ciphertexts.
