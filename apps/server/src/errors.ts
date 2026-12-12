import type { ErrorCode } from '@cic/protocol';

/** An error whose message is safe to show the user, with a stable code. */
export class RpcError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}
