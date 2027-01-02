import type { ClockProvider, SyncHttpResponse, SyncTransport } from '@everywhere-auth/platform';
import type { z } from 'zod';
import { SyncAuthError, SyncConflictError, SyncNetworkError, SyncPairingError } from '../errors.js';
import { sanitizeDeviceLabel } from './pairing.js';
import { HEADER_PAIR_TOKEN, signSyncRequest } from './request-signer.js';
import {
  CompletePairingResponseSchema,
  CreatePairingResponseSchema,
  CreateVaultResponseSchema,
  JoinPairingResponseSchema,
  PairingBlobResponseSchema,
  PairingStatusResponseSchema,
  RotateVaultResponseSchema,
  SyncConflictResponseBodySchema,
  SyncResponseBodySchema,
  type CompletePairingResponse,
  type CreatePairingResponse,
  type CreateVaultResponse,
  type JoinPairingResponse,
  type PairingBlobResponse,
  type PairingStatusResponse,
  type RotateVaultResponse,
  type SyncConflictResponseBody,
  type SyncPushItem,
  type SyncResponseBody,
  type SyncRotateItem,
} from './types.js';

export type SyncClientResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; kind: 'conflict'; status: 409; conflict: SyncConflictResponseBody };

function parseValidatedJson<T>(
  res: SyncHttpResponse,
  schema: z.ZodType<T>,
  context: string,
  errorKind: 'network' | 'pairing' = 'network'
): T {
  let raw: unknown;
  try {
    raw = JSON.parse(res.body);
  } catch (cause) {
    if (errorKind === 'pairing') {
      throw new SyncPairingError(`Invalid JSON response for ${context}`, { cause });
    }
    throw new SyncNetworkError(`Invalid JSON response for ${context}`, res.status, { cause });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues[0]?.message ?? 'schema mismatch';
    if (errorKind === 'pairing') {
      throw new SyncPairingError(`Invalid response schema for ${context}: ${detail}`);
    }
    throw new SyncNetworkError(`Invalid response schema for ${context}: ${detail}`, res.status);
  }
  return parsed.data;
}

/**
 * Typed HTTP client over `PlatformAdapter.syncTransport` implementing all `/v1/*` endpoints.
 * Never references `fetch`, `XMLHttpRequest`, or `WebSocket`.
 */
export class SyncClient {
  private readonly transport: SyncTransport;
  private readonly clock: ClockProvider;

  constructor(transport: SyncTransport, clock: ClockProvider) {
    this.transport = transport;
    this.clock = clock;
  }

  private async send(params: {
    serverUrl: string;
    method: 'GET' | 'POST' | 'DELETE';
    path: string;
    body?: string;
    authKey?: Uint8Array;
    pairToken?: string;
  }): Promise<SyncHttpResponse> {
    const body = params.body ?? '';
    const headers: Record<string, string> = {};
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (params.authKey) {
      const signed = await signSyncRequest({
        authKey: params.authKey,
        method: params.method,
        path: params.path,
        body,
        timestampMs: this.clock.now(),
      });
      Object.assign(headers, signed);
    }
    if (params.pairToken) {
      headers[HEADER_PAIR_TOKEN] = params.pairToken;
    }

    try {
      return await this.transport.request({
        method: params.method,
        url: `${params.serverUrl}${params.path}`,
        headers,
        ...(params.body !== undefined ? { body: params.body } : {}),
        timeoutMs: 15_000,
      });
    } catch (cause) {
      throw new SyncNetworkError(
        cause instanceof Error ? cause.message : 'Sync network request failed',
        undefined,
        { cause }
      );
    }
  }

  async createVault(
    serverUrl: string,
    vaultId: string,
    authVerifier: string
  ): Promise<CreateVaultResponse> {
    const res = await this.send({
      serverUrl,
      method: 'POST',
      path: '/v1/vaults',
      body: JSON.stringify({ vaultId, authVerifier }),
    });
    if (res.status === 409) {
      throw new SyncConflictError('Vault already exists on sync server', [vaultId]);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncNetworkError(`Failed to create remote vault (${res.status})`, res.status);
    }
    return parseValidatedJson(res, CreateVaultResponseSchema, 'createVault');
  }

  async sync(params: {
    serverUrl: string;
    vaultId: string;
    authKey: Uint8Array;
    lastKnownSeq: number;
    push: SyncPushItem[];
  }): Promise<SyncClientResult<SyncResponseBody>> {
    const res = await this.send({
      serverUrl: params.serverUrl,
      method: 'POST',
      path: `/v1/vaults/${params.vaultId}/sync`,
      body: JSON.stringify({
        lastKnownSeq: params.lastKnownSeq,
        push: params.push,
      }),
      authKey: params.authKey,
    });

    if (res.status === 401) {
      throw new SyncAuthError('Sync key rejected by server (401)');
    }
    if (res.status === 409) {
      const conflict = parseValidatedJson(res, SyncConflictResponseBodySchema, 'sync conflict');
      return { ok: false, kind: 'conflict', status: 409, conflict };
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncNetworkError(`Sync request failed (${res.status})`, res.status);
    }
    return {
      ok: true,
      status: res.status,
      data: parseValidatedJson(res, SyncResponseBodySchema, 'sync'),
    };
  }

  async rotateVaultKey(params: {
    serverUrl: string;
    vaultId: string;
    oldAuthKey: Uint8Array;
    newAuthVerifier: string;
    expectedSeq: number;
    records: SyncRotateItem[];
  }): Promise<RotateVaultResponse> {
    const res = await this.send({
      serverUrl: params.serverUrl,
      method: 'POST',
      path: `/v1/vaults/${params.vaultId}/rotate`,
      body: JSON.stringify({
        newAuthVerifier: params.newAuthVerifier,
        expectedSeq: params.expectedSeq,
        records: params.records,
      }),
      authKey: params.oldAuthKey,
    });

    if (res.status === 401) {
      throw new SyncAuthError('Sync key rejected during rotation (401)');
    }
    if (res.status === 409) {
      throw new SyncConflictError('Remote vault changed during key rotation; sync and retry');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncNetworkError(`Key rotation failed (${res.status})`, res.status);
    }
    return parseValidatedJson(res, RotateVaultResponseSchema, 'rotateVaultKey');
  }

  async deleteVault(serverUrl: string, vaultId: string, authKey: Uint8Array): Promise<void> {
    const res = await this.send({
      serverUrl,
      method: 'DELETE',
      path: `/v1/vaults/${vaultId}`,
      authKey,
    });
    if (res.status === 401) {
      throw new SyncAuthError('Sync key rejected during vault deletion (401)');
    }
    if (res.status === 404) {
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncNetworkError(`Failed to delete remote vault (${res.status})`, res.status);
    }
  }

  async createPairing(params: {
    serverUrl: string;
    authKey: Uint8Array;
    pairId: string;
    hostTokenHash: string;
    pk1: string;
  }): Promise<CreatePairingResponse> {
    const res = await this.send({
      serverUrl: params.serverUrl,
      method: 'POST',
      path: '/v1/pair',
      body: JSON.stringify({
        pairId: params.pairId,
        hostTokenHash: params.hostTokenHash,
        pk1: params.pk1,
      }),
      authKey: params.authKey,
    });
    if (res.status === 401) {
      throw new SyncAuthError('Sync key rejected while creating pairing session (401)');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncPairingError(`Failed to create pairing session (${res.status})`);
    }
    return parseValidatedJson(res, CreatePairingResponseSchema, 'createPairing', 'pairing');
  }

  async joinPairing(params: {
    serverUrl: string;
    pairId: string;
    pk2: string;
    joinTokenHash: string;
    deviceLabel: string;
  }): Promise<JoinPairingResponse> {
    const res = await this.send({
      serverUrl: params.serverUrl,
      method: 'POST',
      path: `/v1/pair/${params.pairId}/join`,
      body: JSON.stringify({
        pk2: params.pk2,
        joinTokenHash: params.joinTokenHash,
        deviceLabel: params.deviceLabel,
      }),
    });
    if (res.status === 404 || res.status === 410) {
      throw new SyncPairingError('Pairing code has expired or does not exist');
    }
    if (res.status === 409) {
      throw new SyncPairingError('Pairing session has already been joined');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncPairingError(`Failed to join pairing session (${res.status})`);
    }
    return parseValidatedJson(res, JoinPairingResponseSchema, 'joinPairing', 'pairing');
  }

  async getPairingStatus(
    serverUrl: string,
    pairId: string,
    hostToken: string
  ): Promise<PairingStatusResponse> {
    const res = await this.send({
      serverUrl,
      method: 'GET',
      path: `/v1/pair/${pairId}/status`,
      pairToken: hostToken,
    });
    if (res.status === 404 || res.status === 410) {
      throw new SyncPairingError('Pairing session expired');
    }
    if (res.status === 401) {
      throw new SyncPairingError('Invalid pairing host token');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncPairingError(`Failed to poll pairing status (${res.status})`);
    }
    const parsed = parseValidatedJson(
      res,
      PairingStatusResponseSchema,
      'getPairingStatus',
      'pairing'
    );
    if (parsed.deviceLabel !== undefined) {
      return {
        ...parsed,
        deviceLabel: sanitizeDeviceLabel(parsed.deviceLabel),
      };
    }
    return parsed;
  }

  async completePairing(params: {
    serverUrl: string;
    pairId: string;
    hostToken: string;
    ciphertext: string;
  }): Promise<CompletePairingResponse> {
    const res = await this.send({
      serverUrl: params.serverUrl,
      method: 'POST',
      path: `/v1/pair/${params.pairId}/complete`,
      body: JSON.stringify({ ciphertext: params.ciphertext }),
      pairToken: params.hostToken,
    });
    if (res.status === 404 || res.status === 410) {
      throw new SyncPairingError('Pairing session expired');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncPairingError(`Failed to complete pairing (${res.status})`);
    }
    return parseValidatedJson(res, CompletePairingResponseSchema, 'completePairing', 'pairing');
  }

  async getPairingBlob(
    serverUrl: string,
    pairId: string,
    joinToken: string
  ): Promise<PairingBlobResponse> {
    const res = await this.send({
      serverUrl,
      method: 'GET',
      path: `/v1/pair/${pairId}/blob`,
      pairToken: joinToken,
    });
    if (res.status === 202) {
      return { status: 'waiting_approval' };
    }
    if (res.status === 404 || res.status === 410) {
      throw new SyncPairingError('Pairing session expired or already consumed');
    }
    if (res.status === 401) {
      throw new SyncPairingError('Invalid pairing join token');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SyncPairingError(`Failed to fetch pairing blob (${res.status})`);
    }
    return parseValidatedJson(res, PairingBlobResponseSchema, 'getPairingBlob', 'pairing');
  }

  async deletePairing(serverUrl: string, pairId: string, hostToken: string): Promise<void> {
    const res = await this.send({
      serverUrl,
      method: 'DELETE',
      path: `/v1/pair/${pairId}`,
      pairToken: hostToken,
    });
    if (res.status === 404 || res.status === 410 || (res.status >= 200 && res.status < 300)) {
      return;
    }
    if (res.status === 401) {
      throw new SyncPairingError('Invalid pairing host token');
    }
    throw new SyncPairingError(`Failed to cancel pairing session (${res.status})`);
  }
}
