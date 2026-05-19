import type { Signer, WSMessage } from './types';

export const WS_VERSION = '1.0' as const;

export const MessageTypes = {
  Auth: 'auth',
  AuthAck: 'auth_ack',
  AuthError: 'auth_error',
  Ping: 'ping',
  Pong: 'pong',
  Error: 'error',
  ChatText: 'chat.text',
  ChatTextDelta: 'chat.text.delta',
  ChatTextResult: 'chat.text.result',
  ChatTextDone: 'chat.text.done',
  ChatTextError: 'chat.text.error',
  AudioStart: 'audio.start',
  AudioChunk: 'audio.chunk',
  AudioEnd: 'audio.end',
  AudioError: 'audio.error',
  ASRPartial: 'asr.partial',
  ASRFinal: 'asr.final',
  Cancel: 'cancel',
} as const;

export type MessageType = (typeof MessageTypes)[keyof typeof MessageTypes];

type BuildMessageParams<TPayload> = {
  type: string;
  payload: TPayload;
  requestId?: string;
  sessionId?: string;
  nonce: string;
  signer: Signer;
};

export async function buildSignedMessage<TPayload>({
  type,
  payload,
  requestId,
  sessionId,
  nonce,
  signer,
}: BuildMessageParams<TPayload>): Promise<WSMessage<TPayload>> {
  const timestamp = Date.now();
  const signature = await signer({ type, requestId, timestamp, nonce, payload });

  return {
    version: WS_VERSION,
    type,
    requestId,
    sessionId,
    timestamp,
    nonce,
    payload,
    signature,
  };
}

export function encodeMessage(message: WSMessage): string {
  return JSON.stringify(message);
}

export function decodeMessage(raw: unknown): WSMessage {
  const text = typeof raw === 'string' ? raw : String(raw);
  const parsed = JSON.parse(text) as WSMessage;

  if (!parsed || parsed.version !== WS_VERSION || typeof parsed.type !== 'string') {
    throw new Error('Invalid WebSocket message');
  }

  return parsed;
}

export function isTerminalSuccess(type: string): boolean {
  return type === MessageTypes.ChatTextResult || type === MessageTypes.ChatTextDone;
}

export function isTerminalError(type: string): boolean {
  return (
    type === MessageTypes.Error ||
    type === MessageTypes.ChatTextError ||
    type === MessageTypes.AudioError
  );
}
