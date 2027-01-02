import type {
  SyncHttpRequest,
  SyncHttpResponse,
  SyncPermissionStatus,
  SyncTransport,
} from './types.js';

export type MockSyncRequestHandler = (
  req: SyncHttpRequest
) => Promise<SyncHttpResponse> | SyncHttpResponse;

export interface MockSyncTransportOptions {
  handler?: MockSyncRequestHandler;
  initialPermission?: SyncPermissionStatus;
  grantPermissionResult?: boolean;
}

export interface MockSyncTransport extends SyncTransport {
  readonly requests: SyncHttpRequest[];
  setHandler(handler: MockSyncRequestHandler | undefined): void;
  setPermission(status: SyncPermissionStatus): void;
  setGrantPermissionResult(grant: boolean): void;
  clearRequests(): void;
}

/**
 * Deterministic in-memory `SyncTransport` for unit and integration tests.
 * Never touches `fetch`, `XMLHttpRequest`, or any network API.
 */
export function createMockSyncTransport(options: MockSyncTransportOptions = {}): MockSyncTransport {
  let handler = options.handler;
  let permission: SyncPermissionStatus = options.initialPermission ?? 'granted';
  let grantResult = options.grantPermissionResult ?? true;
  const requests: SyncHttpRequest[] = [];

  return {
    requests,
    setHandler(nextHandler: MockSyncRequestHandler | undefined): void {
      handler = nextHandler;
    },
    setPermission(status: SyncPermissionStatus): void {
      permission = status;
    },
    setGrantPermissionResult(grant: boolean): void {
      grantResult = grant;
    },
    clearRequests(): void {
      requests.length = 0;
    },
    async checkPermission(_serverUrl: string): Promise<SyncPermissionStatus> {
      return permission;
    },
    async requestPermission(_serverUrl: string): Promise<boolean> {
      if (!grantResult) {
        permission = 'denied';
        return false;
      }
      permission = 'granted';
      return true;
    },
    async revokePermission(_serverUrl: string): Promise<void> {
      permission = 'prompt';
    },
    async request(req: SyncHttpRequest): Promise<SyncHttpResponse> {
      const recorded: SyncHttpRequest = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        ...(req.body !== undefined ? { body: req.body } : {}),
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
      };
      requests.push(recorded);

      if (!handler) {
        throw new Error('MockSyncTransport has no request handler configured');
      }
      return handler(recorded);
    },
  };
}
