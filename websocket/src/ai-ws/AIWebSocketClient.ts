import { AIWebSocketError, AIWebSocketStateError, AIWebSocketTimeoutError } from './errors';
import {
  buildSignedMessage,
  decodeMessage,
  encodeMessage,
  isTerminalError,
  isTerminalSuccess,
  MessageTypes,
} from './protocol';
import type {
  AITextResponse,
  AIWSErrorEvent,
  AIWSEventMap,
  AIWSEventName,
  AIWebSocketClientConfig,
  AIWSState,
  AudioChunkPayload,
  AudioEndPayload,
  AudioSession,
  ChatDonePayload,
  EventUnsubscribe,
  SendTextOptions,
  StartAudioOptions,
  WSMessage,
} from './types';

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (reason: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
  accumulatedText?: string;
};

type Listener<TEvent extends AIWSEventName> = (payload: AIWSEventMap[TEvent]) => void;

const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 8_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 15_000;
const DEFAULT_RECONNECT_MAX_ATTEMPTS = 5;

export class AIWebSocketClient {
  private readonly config: Required<
    Pick<
      AIWebSocketClientConfig,
      'heartbeatIntervalMs' | 'heartbeatTimeoutMs' | 'requestTimeoutMs'
    >
  > &
    AIWebSocketClientConfig;

  private socket?: WebSocket;
  private state: AIWSState = 'idle';
  private manualClose = false;
  private reconnectAttempts = 0;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private heartbeatTimeoutTimer?: ReturnType<typeof setTimeout>;
  private authPromise?: Promise<void>;
  private authResolve?: () => void;
  private authReject?: (reason: unknown) => void;
  private pendingRequests = new Map<string, PendingRequest>();
  private pendingResponsePromises = new Map<string, Promise<any>>();
  private activeAudioSessions = new Map<string, AudioSession>();
  private listeners = new Map<AIWSEventName, Set<(payload: any) => void>>();

  constructor(config: AIWebSocketClientConfig) {
    this.config = {
      ...config,
      heartbeatIntervalMs: config.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      heartbeatTimeoutMs: config.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
      requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    };
  }

  getState(): AIWSState {
    return this.state;
  }

  connect(): Promise<void> {
    if (this.state === 'ready') {
      return Promise.resolve();
    }

    if (this.authPromise) {
      return this.authPromise;
    }

    this.manualClose = false;
    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    this.authPromise = new Promise<void>((resolve, reject) => {
      this.authResolve = resolve;
      this.authReject = reject;

      try {
        const socket = new WebSocket(this.config.url, this.config.protocols);
        this.socket = socket;

        socket.onopen = () => {
          this.setState('authenticating');
          this.sendAuth().catch((error) => this.failAuth(error));
        };

        socket.onmessage = (event) => this.handleMessage(event.data);

        socket.onerror = (event) => {
          this.emitError({ message: 'WebSocket error', cause: event });
        };

        socket.onclose = () => {
          this.stopHeartbeat();
          const wasReady = this.state === 'ready' || this.state === 'authenticating';
          const authReject = this.authReject;
          this.authPromise = undefined;
          this.authResolve = undefined;
          this.authReject = undefined;

          if (this.manualClose) {
            this.rejectAllPending(new AIWebSocketError('WebSocket closed', 'SOCKET_CLOSED'));
            this.setState('closed');
            return;
          }

          if (wasReady && this.shouldReconnect()) {
            authReject?.(new AIWebSocketError('WebSocket disconnected during authentication', 'SOCKET_DISCONNECTED'));
            this.scheduleReconnect();
            return;
          }

          this.rejectAllPending(new AIWebSocketError('WebSocket disconnected', 'SOCKET_DISCONNECTED'));
          this.setState('closed');
        };
      } catch (error) {
        this.authPromise = undefined;
        this.failAuth(error);
      }
    });

    return this.authPromise;
  }

  disconnect(reason = 'client_disconnect'): void {
    this.manualClose = true;
    this.stopHeartbeat();
    this.rejectAllPending(new AIWebSocketError(reason, 'CLIENT_DISCONNECT'));
    this.activeAudioSessions.clear();
    this.socket?.close();
    this.socket = undefined;
    this.authPromise = undefined;
    this.setState('closed');
  }

  async sendText(text: string, options: SendTextOptions = {}): Promise<AITextResponse> {
    this.assertReady();

    const requestId = this.createRequestId();
    const payload = {
      text,
      conversationId: options.conversationId,
      metadata: options.metadata,
    };

    const promise = this.createPendingRequest<AITextResponse>(requestId, options.timeoutMs);
    try {
      await this.sendSigned(MessageTypes.ChatText, payload, requestId);
    } catch (error) {
      this.rejectPending(requestId, error);
      throw error;
    }

    return promise;
  }

  async startAudio(options: StartAudioOptions): Promise<string> {
    this.assertReady();

    const requestId = this.createRequestId();
    const session: AudioSession = {
      requestId,
      nextSequence: 0,
      conversationId: options.conversationId,
    };

    this.activeAudioSessions.set(requestId, session);
    this.createPendingRequest<ChatDonePayload & { requestId: string }>(
      requestId,
      options.timeoutMs,
    ).catch(() => undefined);

    try {
      await this.sendSigned(
        MessageTypes.AudioStart,
        {
          conversationId: options.conversationId,
          format: options.format,
          sampleRate: options.sampleRate,
          channels: options.channels,
          bitDepth: options.bitDepth,
          metadata: options.metadata,
        },
        requestId,
      );
    } catch (error) {
      this.activeAudioSessions.delete(requestId);
      this.rejectPending(requestId, error);
      throw error;
    }

    return requestId;
  }

  async sendAudioChunk(requestId: string, chunk: ArrayBuffer | Uint8Array | string): Promise<void> {
    this.assertReady();
    const session = this.getAudioSession(requestId);
    const payload: AudioChunkPayload = {
      sequence: session.nextSequence,
      data: this.encodeAudioChunk(chunk),
    };

    session.nextSequence += 1;
    await this.sendSigned(MessageTypes.AudioChunk, payload, requestId);
  }

  async endAudio(requestId: string): Promise<void> {
    this.assertReady();
    const session = this.getAudioSession(requestId);
    const payload: AudioEndPayload = {
      sequence: session.nextSequence,
    };

    this.activeAudioSessions.delete(requestId);
    await this.sendSigned(MessageTypes.AudioEnd, payload, requestId);
  }

  waitForResponse(requestId: string): Promise<AITextResponse> {
    const promise = this.pendingResponsePromises.get(requestId);
    if (!promise) {
      return Promise.reject(
        new AIWebSocketError(`Request ${requestId} not found`, 'REQUEST_NOT_FOUND'),
      );
    }

    return promise;
  }

  async cancel(requestId: string): Promise<void> {
    this.assertReady();
    this.activeAudioSessions.delete(requestId);
    this.rejectPending(requestId, new AIWebSocketError('Request cancelled', 'REQUEST_CANCELLED'));
    await this.sendSigned(MessageTypes.Cancel, { requestId }, requestId);
  }

  on<TEvent extends AIWSEventName>(
    eventName: TEvent,
    listener: Listener<TEvent>,
  ): EventUnsubscribe {
    const listeners = this.listeners.get(eventName) ?? new Set();
    listeners.add(listener as (payload: any) => void);
    this.listeners.set(eventName, listeners);

    return () => {
      listeners.delete(listener as (payload: any) => void);
      if (listeners.size === 0) {
        this.listeners.delete(eventName);
      }
    };
  }

  private async sendAuth(): Promise<void> {
    await this.sendSigned(MessageTypes.Auth, {
      accessToken: this.config.accessToken,
      userId: this.config.userId,
      deviceId: this.config.deviceId,
      appId: this.config.appId,
    });
  }

  private handleMessage(raw: unknown): void {
    let message: WSMessage;

    try {
      message = decodeMessage(raw);
    } catch (error) {
      this.emitError({ message: 'Failed to decode WebSocket message', cause: error });
      return;
    }

    switch (message.type) {
      case MessageTypes.AuthAck:
        this.reconnectAttempts = 0;
        this.setState('ready');
        this.startHeartbeat();
        this.authResolve?.();
        this.authPromise = undefined;
        this.emit('auth.success', {
          connectionId: (message.payload as { connectionId?: string })?.connectionId,
        });
        return;

      case MessageTypes.AuthError:
        this.failAuth(
          new AIWebSocketError(
            this.getErrorPayload(message).message,
            this.getErrorPayload(message).code,
          ),
        );
        return;

      case MessageTypes.Pong:
        this.clearHeartbeatTimeout();
        return;

      case MessageTypes.ChatTextDelta:
        try {
          this.handleDelta(message);
        } catch (error) {
          this.emitError({ message: 'Failed to handle chat delta', cause: error });
        }
        return;

      case MessageTypes.ASRPartial:
        this.emit('asr.partial', {
          requestId: message.requestId ?? '',
          ...(message.payload as any),
        });
        return;

      case MessageTypes.ASRFinal:
        this.emit('asr.final', {
          requestId: message.requestId ?? '',
          ...(message.payload as any),
        });
        return;

      default:
        try {
          this.handleTerminalMessage(message);
        } catch (error) {
          this.emitError({ message: 'Failed to handle WebSocket message', cause: error });
        }
    }
  }

  private handleDelta(message: WSMessage): void {
    const requestId = this.requireMessageRequestId(message);
    const pending = this.pendingRequests.get(requestId);
    const payload = message.payload as { text?: string; conversationId?: string };

    if (pending && payload.text) {
      pending.accumulatedText = `${pending.accumulatedText ?? ''}${payload.text}`;
    }

    this.emit('message.delta', {
      requestId,
      text: payload.text ?? '',
      conversationId: payload.conversationId,
    });
  }

  private handleTerminalMessage(message: WSMessage): void {
    if (!message.requestId) {
      return;
    }

    if (isTerminalSuccess(message.type)) {
      const pending = this.pendingRequests.get(message.requestId);
      const payload = message.payload as ChatDonePayload;
      const response = {
        ...payload,
        text: payload.text ?? pending?.accumulatedText ?? '',
        requestId: message.requestId,
      };

      this.resolvePending(message.requestId, response);
      this.emit('message.done', response);
      return;
    }

    if (isTerminalError(message.type)) {
      const errorPayload = this.getErrorPayload(message);
      this.rejectPending(
        message.requestId,
        new AIWebSocketError(errorPayload.message, errorPayload.code),
      );
      this.emitError({
        requestId: message.requestId,
        code: errorPayload.code,
        message: errorPayload.message,
      });
    }
  }

  private async sendSigned<TPayload>(
    type: string,
    payload: TPayload,
    requestId?: string,
  ): Promise<void> {
    const message = await buildSignedMessage({
      type,
      payload,
      requestId,
      nonce: this.createNonce(),
      signer: this.config.signer,
    });

    this.sendRaw(encodeMessage(message));
  }

  private sendRaw(data: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new AIWebSocketStateError('WebSocket is not open');
    }

    this.socket.send(data);
  }

  private createPendingRequest<TResponse>(
    requestId: string,
    timeoutMs = this.config.requestTimeoutMs,
  ): Promise<TResponse> {
    const promise = new Promise<TResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        this.pendingResponsePromises.delete(requestId);
        this.emit('request.timeout', { requestId });
        reject(new AIWebSocketTimeoutError(`Request ${requestId} timed out`));
      }, timeoutMs);

      this.pendingRequests.set(requestId, { resolve, reject, timeout });
    });

    this.pendingResponsePromises.set(requestId, promise);
    return promise;
  }

  private resolvePending(requestId: string, value: unknown): void {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingRequests.delete(requestId);
    this.pendingResponsePromises.delete(requestId);
    pending.resolve(value);
  }

  private rejectPending(requestId: string, reason: unknown): void {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingRequests.delete(requestId);
    this.pendingResponsePromises.delete(requestId);
    pending.reject(reason);
  }

  private rejectAllPending(reason: unknown): void {
    for (const requestId of this.pendingRequests.keys()) {
      this.rejectPending(requestId, reason);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.state !== 'ready') {
        return;
      }

      this.sendSigned(MessageTypes.Ping, {}).catch((error) => {
        this.emitError({ message: 'Failed to send heartbeat', cause: error });
      });

      this.clearHeartbeatTimeout();
      this.heartbeatTimeoutTimer = setTimeout(() => {
        this.emitError({ message: 'Heartbeat timeout', code: 'HEARTBEAT_TIMEOUT' });
        this.socket?.close();
      }, this.config.heartbeatTimeoutMs);
    }, this.config.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    this.clearHeartbeatTimeout();
  }

  private clearHeartbeatTimeout(): void {
    if (this.heartbeatTimeoutTimer) {
      clearTimeout(this.heartbeatTimeoutTimer);
      this.heartbeatTimeoutTimer = undefined;
    }
  }

  private shouldReconnect(): boolean {
    const reconnect = this.config.reconnect;
    return reconnect?.enabled !== false && this.reconnectAttempts < (reconnect?.maxAttempts ?? DEFAULT_RECONNECT_MAX_ATTEMPTS);
  }

  private scheduleReconnect(): void {
    this.reconnectAttempts += 1;
    const reconnect = this.config.reconnect;
    const baseDelay = reconnect?.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const maxDelay = reconnect?.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    const delayMs = Math.min(baseDelay * 2 ** (this.reconnectAttempts - 1), maxDelay);

    this.setState('reconnecting');
    this.emit('reconnect', { attempt: this.reconnectAttempts, delayMs });

    setTimeout(() => {
      this.connect().catch((error) => {
        this.emitError({ message: 'Reconnect failed', cause: error });
      });
    }, delayMs);
  }

  private failAuth(error: unknown): void {
    const wsError = this.normalizeError(error, 'Authentication failed');
    this.setState('error');
    this.authReject?.(wsError);
    this.authPromise = undefined;
    this.emit('auth.failed', { code: wsError.code, message: wsError.message });
    this.emitError({ code: wsError.code, message: wsError.message, cause: wsError.cause });
    this.socket?.close();
  }

  private setState(nextState: AIWSState): void {
    if (this.state === nextState) {
      return;
    }

    const previous = this.state;
    this.state = nextState;
    this.emit('state.change', { previous, current: nextState });
  }

  private emit<TEvent extends AIWSEventName>(
    eventName: TEvent,
    payload: AIWSEventMap[TEvent],
  ): void {
    const listeners = this.listeners.get(eventName);
    if (!listeners) {
      return;
    }

    listeners.forEach((listener) => {
      try {
        listener(payload);
      } catch (error) {
        this.config.logger?.error?.('AIWebSocketClient listener error', error);
      }
    });
  }

  private emitError(payload: AIWSErrorEvent): void {
    this.emit('error', payload);
    this.config.logger?.error?.(payload.message, payload.cause ?? payload.code);
  }

  private assertReady(): void {
    if (this.state !== 'ready') {
      throw new AIWebSocketStateError(`WebSocket is not ready, current state: ${this.state}`);
    }
  }

  private getAudioSession(requestId: string): AudioSession {
    const session = this.activeAudioSessions.get(requestId);
    if (!session) {
      throw new AIWebSocketError(`Audio session ${requestId} not found`, 'AUDIO_SESSION_NOT_FOUND');
    }

    return session;
  }

  private encodeAudioChunk(chunk: ArrayBuffer | Uint8Array | string): string {
    if (typeof chunk === 'string') {
      return chunk;
    }

    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    let binary = '';

    for (let index = 0; index < bytes.length; index += 1) {
      binary += String.fromCharCode(bytes[index]);
    }

    if (typeof globalThis.btoa === 'function') {
      return globalThis.btoa(binary);
    }

    throw new AIWebSocketError(
      'No base64 encoder available. Pass base64 audio strings or polyfill btoa in React Native.',
      'BASE64_ENCODER_MISSING',
    );
  }

  private createNonce(): string {
    return this.config.nonceFactory?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  }

  private createRequestId(): string {
    return (
      this.config.requestIdFactory?.() ??
      `req_${Date.now()}_${Math.random().toString(36).slice(2)}`
    );
  }

  private requireMessageRequestId(message: WSMessage): string {
    if (!message.requestId) {
      throw new AIWebSocketError(`Message ${message.type} missing requestId`, 'REQUEST_ID_MISSING');
    }

    return message.requestId;
  }

  private getErrorPayload(message: WSMessage): { code?: string; message: string } {
    const payload = message.payload as { code?: string; message?: string } | undefined;
    return {
      code: payload?.code,
      message: payload?.message ?? 'WebSocket request failed',
    };
  }

  private normalizeError(error: unknown, fallbackMessage: string): AIWebSocketError {
    if (error instanceof AIWebSocketError) {
      return error;
    }

    if (error instanceof Error) {
      return new AIWebSocketError(error.message, undefined, error);
    }

    return new AIWebSocketError(fallbackMessage, undefined, error);
  }
}
