# AI WebSocket Client

React Native AI chat WebSocket layer. It handles connection state, auth handshake,
message signing, request correlation, heartbeat, reconnect, text requests, and
streaming audio chunks.

## Basic Usage

```ts
import { AIWebSocketClient } from './ai-ws';

const client = new AIWebSocketClient({
  url: 'wss://api.example.com/ai/ws',
  accessToken,
  userId,
  deviceId,
  signer: async ({ type, requestId, timestamp, nonce, payload }) => {
    // Implement with your RN crypto/HMAC library.
    // Canonical fields should match the server contract.
    return signWithServerAgreedSecret({ type, requestId, timestamp, nonce, payload });
  },
});

client.on('state.change', ({ current }) => {
  console.log('ws state:', current);
});

client.on('message.delta', ({ requestId, text }) => {
  console.log('stream delta:', requestId, text);
});

client.on('asr.final', ({ requestId, text }) => {
  console.log('asr final:', requestId, text);
});

await client.connect();

const response = await client.sendText('你好', {
  conversationId: 'conv_001',
});

console.log(response.text);
```

## Audio Streaming

```ts
const requestId = await client.startAudio({
  conversationId: 'conv_001',
  format: 'opus',
  sampleRate: 16000,
  channels: 1,
});

// Send base64 strings directly, or pass Uint8Array/ArrayBuffer if btoa is
// polyfilled in React Native.
await client.sendAudioChunk(requestId, base64AudioChunk);
await client.sendAudioChunk(requestId, nextBase64AudioChunk);
await client.endAudio(requestId);

const aiResponse = await client.waitForResponse(requestId);
console.log(aiResponse.text);
```

## Protocol

Client messages use this envelope:

```ts
type WSMessage<TPayload> = {
  version: '1.0';
  type: string;
  requestId?: string;
  sessionId?: string;
  timestamp: number;
  nonce?: string;
  payload: TPayload;
  signature?: string;
};
```

Important message types:

- `auth`, `auth_ack`, `auth_error`
- `ping`, `pong`
- `chat.text`, `chat.text.delta`, `chat.text.result`, `chat.text.done`, `chat.text.error`
- `audio.start`, `audio.chunk`, `audio.end`, `audio.error`
- `asr.partial`, `asr.final`
- `cancel`

## Notes

- `connect()` resolves only after `auth_ack`, not just socket `open`.
- Every business request uses `requestId` for response correlation.
- Reconnect uses exponential backoff by default.
- If the server cannot resume in-flight requests after reconnect, pending requests
  should be treated as failed by product logic.
- The module does not bind a crypto library. Inject `signer` from your app layer so
  iOS and Android can share the server-approved signing implementation.
