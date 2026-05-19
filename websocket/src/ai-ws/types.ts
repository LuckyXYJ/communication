export type AIWSState =
  | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'ready'
  | 'reconnecting'
  | 'closed'
  | 'error';

export type AIWSEventMap = {
  'state.change': { previous: AIWSState; current: AIWSState };
  'auth.success': { connectionId?: string };
  'auth.failed': { code?: string; message: string };
  'message.delta': ChatDeltaPayload & RequestScoped;
  'message.done': ChatDonePayload & RequestScoped;
  'asr.partial': ASRPayload & RequestScoped;
  'asr.final': ASRPayload & RequestScoped;
  'request.timeout': { requestId: string };
  reconnect: { attempt: number; delayMs: number };
  error: AIWSErrorEvent;
};

export type AIWSEventName = keyof AIWSEventMap;

export type EventUnsubscribe = () => void;

export type SignInput = {
  type: string;
  requestId?: string;
  timestamp: number;
  nonce: string;
  payload: unknown;
};

export type Signer = (input: SignInput) => string | Promise<string>;

export type NonceFactory = () => string;

export type RequestIdFactory = () => string;

export type Logger = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;

export type AIWebSocketClientConfig = {
  url: string;
  accessToken: string;
  userId: string;
  deviceId: string;
  appId?: string;
  signer: Signer;
  protocols?: string | string[];
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  requestTimeoutMs?: number;
  reconnect?: {
    enabled?: boolean;
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
  };
  nonceFactory?: NonceFactory;
  requestIdFactory?: RequestIdFactory;
  logger?: Logger;
};

export type RequestScoped = {
  requestId: string;
  conversationId?: string;
};

export type WSMessage<TPayload = unknown> = {
  version: '1.0';
  type: string;
  requestId?: string;
  sessionId?: string;
  timestamp: number;
  nonce?: string;
  payload: TPayload;
  signature?: string;
};

export type AuthPayload = {
  accessToken: string;
  userId: string;
  deviceId: string;
  appId?: string;
};

export type AuthAckPayload = {
  connectionId?: string;
};

export type ErrorPayload = {
  code?: string;
  message: string;
};

export type SendTextOptions = {
  conversationId?: string;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
};

export type ChatTextPayload = {
  text: string;
  conversationId?: string;
  metadata?: Record<string, unknown>;
};

export type ChatDeltaPayload = {
  text: string;
  conversationId?: string;
};

export type ChatDonePayload = {
  text: string;
  conversationId?: string;
  finishReason?: string;
  messageId?: string;
};

export type AITextResponse = ChatDonePayload & {
  requestId: string;
};

export type AudioFormat = 'pcm' | 'opus';

export type StartAudioOptions = {
  conversationId?: string;
  format: AudioFormat;
  sampleRate: number;
  channels: number;
  bitDepth?: number;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
};

export type AudioStartPayload = {
  conversationId?: string;
  format: AudioFormat;
  sampleRate: number;
  channels: number;
  bitDepth?: number;
  metadata?: Record<string, unknown>;
};

export type AudioChunkPayload = {
  sequence: number;
  data: string;
};

export type AudioEndPayload = {
  sequence: number;
};

export type AudioSession = {
  requestId: string;
  nextSequence: number;
  conversationId?: string;
};

export type ASRPayload = {
  text: string;
  conversationId?: string;
  isFinal?: boolean;
};

export type AIWSErrorEvent = {
  code?: string;
  message: string;
  requestId?: string;
  cause?: unknown;
};
