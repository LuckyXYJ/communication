export class AIWebSocketError extends Error {
  readonly code?: string;
  readonly cause?: unknown;

  constructor(message: string, code?: string, cause?: unknown) {
    super(message);
    this.name = 'AIWebSocketError';
    this.code = code;
    this.cause = cause;
  }
}

export class AIWebSocketTimeoutError extends AIWebSocketError {
  constructor(message: string, code = 'REQUEST_TIMEOUT') {
    super(message, code);
    this.name = 'AIWebSocketTimeoutError';
  }
}

export class AIWebSocketStateError extends AIWebSocketError {
  constructor(message: string, code = 'INVALID_STATE') {
    super(message, code);
    this.name = 'AIWebSocketStateError';
  }
}
