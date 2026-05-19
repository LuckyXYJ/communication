# AI WebSocket 模块设计文档

## 1. 背景

手机 App 的 AI 模块需要支持用户与大模型闲聊。用户可以发送文本，也可以发送语音。客户端与服务端之间通过 WebSocket 通信：

- 用户输入文本后，客户端发送文本消息到服务端。
- 服务端调用大模型并返回回复，客户端收到后展示在页面上。
- 用户发送语音时，客户端以流式 PCM/Opus 分片发送到服务端。
- 服务端完成 ASR 识别后，将识别文本和 AI 回复返回给客户端。
- 建立连接时需要认证，业务消息需要字段签名。

本文档描述 React Native 客户端 WebSocket 层的设计，不包含 UI 页面、录音采集实现和服务端大模型实现。

## 2. 设计目标

- 封装 WebSocket 连接生命周期，页面不直接操作原生 WebSocket。
- 支持连接认证、业务字段签名、防重放参数。
- 支持文本请求和语音流请求。
- 支持请求和响应通过 `requestId` 关联。
- 支持服务端流式返回 AI 回复。
- 支持 ASR 中间结果和最终结果回调。
- 支持心跳、断线重连、请求超时、请求取消。
- 协议、签名、连接管理、业务事件分层，方便后续替换协议或升级服务端。

## 3. 模块边界

当前封装位置：

```txt
src/ai-ws/
  AIWebSocketClient.ts
  protocol.ts
  signer.ts
  types.ts
  errors.ts
  index.ts
```

职责划分：

| 模块 | 职责 |
| --- | --- |
| `AIWebSocketClient` | WebSocket 生命周期、认证、心跳、重连、收发消息、请求管理 |
| `protocol` | 消息类型定义、消息编码、消息解码、终态消息判断 |
| `signer` | 生成稳定签名载荷，具体 HMAC/加密实现由业务注入 |
| `types` | 对外类型、事件、消息 payload 类型 |
| `errors` | WebSocket 相关错误类型 |

不在 WebSocket 层内实现：

- UI 展示逻辑。
- 聊天列表状态管理。
- 录音权限、录音采集、PCM/Opus 编码。
- 具体 HMAC/证书/密钥存储方案。
- 服务端 ASR 和大模型调用。

## 4. 总体架构

```txt
AIChatScreen
  ↓
ChatController / useAIChat
  ↓
AIWebSocketClient
  ↓
protocol / signer / errors / types
  ↓
React Native WebSocket
  ↓
AI Gateway Server
```

页面层只调用：

- `connect()`
- `sendText()`
- `startAudio()`
- `sendAudioChunk()`
- `endAudio()`
- `waitForResponse()`
- `cancel()`
- `on(event, listener)`

页面层不感知：

- WebSocket 原始事件。
- 鉴权握手细节。
- 签名字段拼接。
- 心跳和重连。
- 服务端消息类型分发。

## 5. 连接状态机

客户端维护以下状态：

```ts
type AIWSState =
  | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'ready'
  | 'reconnecting'
  | 'closed'
  | 'error';
```

状态流转：

```txt
idle
  ↓ connect()
connecting
  ↓ socket open
authenticating
  ↓ auth_ack
ready
  ↓ socket close / heartbeat timeout
reconnecting
  ↓ reconnect success
authenticating
  ↓ auth_ack
ready
```

异常流转：

```txt
authenticating
  ↓ auth_error
error

ready
  ↓ disconnect()
closed

ready
  ↓ reconnect exhausted
closed
```

约束：

- `connect()` 只有收到 `auth_ack` 后才算成功。
- WebSocket `open` 只代表 TCP/WebSocket 通道建立，不代表业务可用。
- 非 `ready` 状态下调用 `sendText()`、`startAudio()`、`sendAudioChunk()` 会抛出状态错误。

## 6. 连接认证

连接建立后，客户端立即发送 `auth` 消息：

```json
{
  "version": "1.0",
  "type": "auth",
  "timestamp": 1710000000000,
  "nonce": "1710000000000_xxx",
  "payload": {
    "accessToken": "token",
    "userId": "user_001",
    "deviceId": "device_001",
    "appId": "app_001"
  },
  "signature": "signature"
}
```

服务端成功返回：

```json
{
  "version": "1.0",
  "type": "auth_ack",
  "timestamp": 1710000000100,
  "payload": {
    "connectionId": "conn_001"
  }
}
```

服务端失败返回：

```json
{
  "version": "1.0",
  "type": "auth_error",
  "timestamp": 1710000000100,
  "payload": {
    "code": "AUTH_FAILED",
    "message": "invalid token"
  }
}
```

## 7. 消息协议

统一消息信封：

```ts
type WSMessage<TPayload = unknown> = {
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

字段说明：

| 字段 | 说明 |
| --- | --- |
| `version` | 协议版本 |
| `type` | 消息类型 |
| `requestId` | 一次业务请求的唯一 ID，用于关联响应 |
| `sessionId` | 预留字段，可用于服务端会话恢复 |
| `timestamp` | 客户端发送时间戳 |
| `nonce` | 一次性随机串，防重放 |
| `payload` | 业务数据 |
| `signature` | 字段签名 |

主要消息类型：

| 类型 | 方向 | 说明 |
| --- | --- | --- |
| `auth` | C -> S | 客户端认证 |
| `auth_ack` | S -> C | 认证成功 |
| `auth_error` | S -> C | 认证失败 |
| `ping` | C -> S | 心跳 |
| `pong` | S -> C | 心跳响应 |
| `chat.text` | C -> S | 发送文本 |
| `chat.text.accepted` | S -> C | 服务端确认已接收文本请求 |
| `chat.text.delta` | S -> C | AI 回复流式片段 |
| `chat.text.result` | S -> C | AI 回复完整结果 |
| `chat.text.done` | S -> C | AI 回复完成 |
| `chat.text.error` | S -> C | 文本请求失败 |
| `chat.status.query` | C -> S | 查询请求处理状态 |
| `chat.status.result` | S -> C | 返回请求处理状态 |
| `audio.start` | C -> S | 开始语音流 |
| `audio.chunk` | C -> S | 发送语音分片 |
| `audio.chunk.ack` | S -> C | 确认已接收语音分片 |
| `audio.end` | C -> S | 结束语音流 |
| `audio.error` | S -> C | 语音请求失败 |
| `asr.partial` | S -> C | ASR 临时识别结果 |
| `asr.final` | S -> C | ASR 最终识别结果 |
| `resume` | C -> S | 重连后恢复未完成请求 |
| `resume.result` | S -> C | 返回恢复结果 |
| `cancel` | C -> S | 取消请求 |

## 8. 签名设计

WebSocket 层不直接绑定具体加密库，而是通过 `signer` 注入：

```ts
type Signer = (input: SignInput) => string | Promise<string>;

type SignInput = {
  type: string;
  requestId?: string;
  timestamp: number;
  nonce: string;
  payload: unknown;
};
```

推荐 canonical payload：

```txt
type
requestId
timestamp
nonce
payloadHash
```

其中 `payloadHash` 建议由稳定 JSON 序列化后计算 SHA-256：

```ts
[
  input.type,
  input.requestId ?? '',
  String(input.timestamp),
  input.nonce,
  sha256(stableStringify(input.payload)),
].join('\n')
```

然后使用客户端和服务端约定的密钥或证书机制生成签名：

```txt
signature = hmacSha256(secret, canonicalPayload)
```

安全要求：

- 服务端校验 `timestamp` 不能超过允许窗口。
- 服务端校验 `nonce` 不能重复使用。
- 服务端按同样规则计算 `payloadHash`。
- 服务端校验 `signature`。
- `accessToken` 应该只在认证消息中传输，不建议每条业务消息重复传 token。

## 9. 文本消息流程

客户端调用：

```ts
const response = await client.sendText('你好', {
  conversationId: 'conv_001',
});
```

客户端发送：

```json
{
  "version": "1.0",
  "type": "chat.text",
  "requestId": "req_001",
  "timestamp": 1710000000000,
  "nonce": "nonce_001",
  "payload": {
    "text": "你好",
    "conversationId": "conv_001"
  },
  "signature": "signature"
}
```

服务端流式返回：

服务端建议先返回接收确认：

```json
{
  "version": "1.0",
  "type": "chat.text.accepted",
  "requestId": "req_001",
  "timestamp": 1710000000500,
  "payload": {
    "conversationId": "conv_001",
    "status": "accepted"
  }
}
```

`chat.text.accepted` 的作用是明确告诉客户端：服务端已经收到请求并接管处理。客户端收到该消息后，不应在重连时盲目重新发送原始问题，而应通过状态查询或恢复机制继续处理。

```json
{
  "version": "1.0",
  "type": "chat.text.delta",
  "requestId": "req_001",
  "timestamp": 1710000001000,
  "payload": {
    "text": "你好，",
    "conversationId": "conv_001"
  }
}
```

服务端完成返回：

```json
{
  "version": "1.0",
  "type": "chat.text.done",
  "requestId": "req_001",
  "timestamp": 1710000002000,
  "payload": {
    "text": "你好，我可以帮你什么？",
    "conversationId": "conv_001",
    "finishReason": "stop",
    "messageId": "msg_001"
  }
}
```

客户端处理：

- 发送前生成 `requestId`。
- 将 Promise 存入 pending map。
- 收到 `chat.text.accepted` 时将消息状态标记为 `accepted`。
- 收到 `chat.text.delta` 时触发 `message.delta` 事件。
- 收到 `chat.text.done` 或 `chat.text.result` 时 resolve Promise。
- 收到 `chat.text.error` 时 reject Promise。
- 超时未收到终态消息时 reject Promise。

## 10. 语音流流程

语音发送分三段：

```txt
audio.start
audio.chunk
audio.end
```

客户端调用：

```ts
const requestId = await client.startAudio({
  conversationId: 'conv_001',
  format: 'opus',
  sampleRate: 16000,
  channels: 1,
});

await client.sendAudioChunk(requestId, base64Chunk);
await client.sendAudioChunk(requestId, nextBase64Chunk);
await client.endAudio(requestId);

const response = await client.waitForResponse(requestId);
```

开始语音：

```json
{
  "version": "1.0",
  "type": "audio.start",
  "requestId": "req_audio_001",
  "timestamp": 1710000000000,
  "nonce": "nonce_001",
  "payload": {
    "conversationId": "conv_001",
    "format": "opus",
    "sampleRate": 16000,
    "channels": 1
  },
  "signature": "signature"
}
```

发送分片：

```json
{
  "version": "1.0",
  "type": "audio.chunk",
  "requestId": "req_audio_001",
  "timestamp": 1710000000100,
  "nonce": "nonce_002",
  "payload": {
    "sequence": 0,
    "data": "base64-audio-data"
  },
  "signature": "signature"
}
```

服务端建议对语音分片返回 ack：

```json
{
  "version": "1.0",
  "type": "audio.chunk.ack",
  "requestId": "req_audio_001",
  "timestamp": 1710000000150,
  "payload": {
    "sequence": 0
  }
}
```

`audio.chunk.ack` 用于记录服务端已经成功接收的最后音频分片。断线后客户端可以从 `lastAckSequence + 1` 继续发送，避免重复发送整段音频，也避免遗漏分片。

结束语音：

```json
{
  "version": "1.0",
  "type": "audio.end",
  "requestId": "req_audio_001",
  "timestamp": 1710000002000,
  "nonce": "nonce_020",
  "payload": {
    "sequence": 19
  },
  "signature": "signature"
}
```

服务端返回 ASR：

```json
{
  "version": "1.0",
  "type": "asr.partial",
  "requestId": "req_audio_001",
  "timestamp": 1710000001000,
  "payload": {
    "text": "帮我查",
    "conversationId": "conv_001",
    "isFinal": false
  }
}
```

```json
{
  "version": "1.0",
  "type": "asr.final",
  "requestId": "req_audio_001",
  "timestamp": 1710000002100,
  "payload": {
    "text": "帮我查一下天气",
    "conversationId": "conv_001",
    "isFinal": true
  }
}
```

随后服务端可继续返回 `chat.text.delta` 和 `chat.text.done`。

## 11. 请求管理

客户端维护 pending map：

```ts
Map<string, PendingRequest>
```

每个 pending request 包含：

- `resolve`
- `reject`
- `timeout`
- `accumulatedText`

处理规则：

- `requestId` 是请求唯一标识。
- `requestId` 同时作为服务端幂等键，同一个 `requestId` 重复提交不能产生重复业务效果。
- 发送文本时立即创建 pending request。
- 开始语音时立即创建 pending request。
- 收到 `chat.text.accepted` 时将请求标记为服务端已接收。
- 收到 `audio.chunk.ack` 时记录服务端最后确认的音频分片序号。
- 收到 delta 时累计文本。
- 收到 done/result 时清理 pending 并 resolve。
- 收到 error 时清理 pending 并 reject。
- 超时后清理 pending 并触发 `request.timeout` 事件。
- 断开连接时清理所有 pending。

建议 pending request 记录以下扩展字段：

```ts
type PendingRequest = {
  requestId: string;
  conversationId?: string;
  requestType: 'text' | 'audio';
  status: 'sending' | 'accepted' | 'streaming' | 'interrupted' | 'failed' | 'done';
  payload?: unknown;
  accumulatedText?: string;
  lastReplySequence?: number;
  lastAckAudioSequence?: number;
  createdAt: number;
  updatedAt: number;
};
```

如果需要重连后恢复，pending request 不能只存在内存中。业务层需要根据产品要求决定是否持久化到本地，例如使用 MMKV、SQLite 或 AsyncStorage 存储关键字段。

## 12. 心跳设计

默认配置：

```txt
heartbeatIntervalMs = 20000
heartbeatTimeoutMs = 8000
```

流程：

```txt
ready
  ↓ every 20s
send ping
  ↓ wait pong
clear heartbeat timeout
```

如果超过 `heartbeatTimeoutMs` 没有收到 `pong`：

- 触发 `error` 事件。
- 主动关闭 WebSocket。
- 进入重连流程。

## 13. 连接重连设计

默认使用指数退避：

```txt
1s -> 2s -> 4s -> 8s -> 15s
```

默认最大重试次数：

```txt
5
```

配置示例：

```ts
const client = new AIWebSocketClient({
  url,
  accessToken,
  userId,
  deviceId,
  signer,
  reconnect: {
    enabled: true,
    maxAttempts: 5,
    baseDelayMs: 1000,
    maxDelayMs: 15000,
  },
});
```

重连限制：

- 当前实现重连后会重新认证。
- 当前实现属于连接级重连，只保证 WebSocket 可以重新建立。
- 连接级重连不等于消息级可靠投递。
- 如果服务端不支持请求恢复，断线期间的 pending 请求应视为失败或中断。
- 如果需要可靠恢复，必须引入 `accepted`、`status.query`、`resume`、`audio.chunk.ack` 等协议。

重试多次仍失败时：

```txt
reconnect exhausted
  ↓
state = closed
  ↓
pending request -> failed / interrupted
  ↓
UI 展示连接失败
  ↓
用户手动点击重试后重新 connect
```

建议 UI 不要无限自动重连。超过最大重试次数后，应停止自动重试，给用户明确反馈。

## 14. 断联恢复与消息重试

### 14.1 核心原则

断联后不能简单地把上一条消息重新发送一遍，因为客户端无法仅凭本地状态判断服务端是否已经收到、是否已经开始处理、是否已经生成了部分回复。

可靠恢复需要满足以下原则：

- `requestId` 必须全局唯一，并作为服务端幂等键。
- 服务端必须能根据 `requestId` 查询处理状态。
- 服务端收到重复 `requestId` 时不能重复创建业务任务。
- 流式回复需要 `sequence`、`eventId` 或等价字段标识进度。
- 音频分片需要 `sequence` 和服务端 ack。
- 重连后优先恢复或查询，不能盲目重发。

### 14.2 消息状态

建议业务层维护消息状态：

```ts
type MessageStatus =
  | 'sending'
  | 'accepted'
  | 'streaming'
  | 'interrupted'
  | 'failed'
  | 'done';
```

状态含义：

| 状态 | 含义 |
| --- | --- |
| `sending` | 客户端正在发送，尚未确认服务端接收 |
| `accepted` | 服务端已经确认接收并开始或等待处理 |
| `streaming` | 已收到部分 AI 回复 |
| `interrupted` | 收到部分回复后连接中断 |
| `failed` | 请求失败，不会自动继续 |
| `done` | 请求完成 |

### 14.3 断联场景处理

| 场景 | 客户端已知信息 | 推荐处理 |
| --- | --- | --- |
| 消息还没调用 `socket.send()` 就失败 | 明确未发送 | 标记 `failed`，允许用户重试 |
| 调用了 `socket.send()`，但没收到 `accepted` | 服务端是否收到未知 | 重连后用相同 `requestId` 查询状态；服务端支持幂等时可重发 |
| 已收到 `accepted`，但还没收到回复 | 服务端已接收 | 重连后发送 `chat.status.query` 或 `resume` |
| 已收到部分 `delta`，但没收到 `done` | 回复中断 | 重连后按 `lastReplySequence` 恢复；不支持恢复则标记 `interrupted` |
| 已收到 `done` | 请求完成 | 不需要重发 |
| 语音 chunk 发送中断 | 只知道本地发送序号 | 根据服务端 `audio.chunk.ack` 从最后确认分片后继续 |
| 语音没有 ack 机制 | 服务端接收进度未知 | 不建议自动续传，提示用户重新录音或整段重传 |

### 14.4 文本请求幂等与查询

客户端发送文本时生成 `requestId`，服务端必须以 `requestId` 作为幂等键。

断联后，如果客户端不确定服务端是否收到消息，先发送状态查询：

```json
{
  "version": "1.0",
  "type": "chat.status.query",
  "requestId": "req_001",
  "timestamp": 1710000010000,
  "nonce": "nonce_query_001",
  "payload": {
    "conversationId": "conv_001"
  },
  "signature": "signature"
}
```

服务端返回：

```json
{
  "version": "1.0",
  "type": "chat.status.result",
  "requestId": "req_001",
  "timestamp": 1710000010100,
  "payload": {
    "status": "processing",
    "conversationId": "conv_001",
    "messageId": "msg_001",
    "lastReplySequence": 3
  }
}
```

服务端状态建议：

| 状态 | 说明 | 客户端动作 |
| --- | --- | --- |
| `not_found` | 服务端没有该请求 | 可用同一 `requestId` 重发原始消息 |
| `accepted` | 已接收但未开始返回 | 等待或发送 `resume` |
| `processing` | 正在生成回复 | 发送 `resume` |
| `completed` | 已完成 | 服务端直接返回最终结果，客户端补齐 UI |
| `failed` | 服务端处理失败 | 标记失败，允许用户重试 |

### 14.5 流式回复恢复

如果服务端返回流式回复，建议每个 delta 带 `sequence`：

```json
{
  "version": "1.0",
  "type": "chat.text.delta",
  "requestId": "req_001",
  "timestamp": 1710000001000,
  "payload": {
    "sequence": 3,
    "text": "可以帮你",
    "conversationId": "conv_001"
  }
}
```

客户端记录最后收到的 `sequence`。重连认证成功后，发送恢复请求：

```json
{
  "version": "1.0",
  "type": "resume",
  "requestId": "req_001",
  "timestamp": 1710000010000,
  "nonce": "nonce_resume_001",
  "payload": {
    "conversationId": "conv_001",
    "lastReplySequence": 3
  },
  "signature": "signature"
}
```

服务端返回：

```json
{
  "version": "1.0",
  "type": "resume.result",
  "requestId": "req_001",
  "timestamp": 1710000010100,
  "payload": {
    "resumed": true,
    "fromSequence": 4
  }
}
```

如果服务端不能恢复：

```json
{
  "version": "1.0",
  "type": "resume.result",
  "requestId": "req_001",
  "timestamp": 1710000010100,
  "payload": {
    "resumed": false,
    "reason": "expired"
  }
}
```

客户端收到 `resumed: false` 后，应将消息标记为 `interrupted`，并允许用户重新发送。

### 14.6 语音流恢复

语音流必须通过 `sequence` 和 `audio.chunk.ack` 处理断线恢复。

客户端本地记录：

```ts
type AudioSendState = {
  requestId: string;
  nextSequence: number;
  lastAckSequence: number;
  chunks: string[];
};
```

断线后重连成功：

```txt
lastAckSequence = 服务端最后确认的 sequence
从 lastAckSequence + 1 开始继续发送
```

如果客户端本地没有保留音频 chunk，或者服务端没有 ack，则无法可靠续传。此时建议：

- 结束当前语音请求。
- UI 提示“语音发送中断，请重新录音”。
- 将原请求标记为 `failed` 或 `interrupted`。

### 14.7 重试次数耗尽

超过最大重连次数后，客户端处理：

```txt
1. 停止自动重连
2. state = closed
3. pending 请求全部标记为 failed 或 interrupted
4. UI 显示连接失败
5. 用户点击重试后重新建立连接
```

不同消息的最终状态：

| 原状态 | 失败后状态 | UI 建议 |
| --- | --- | --- |
| `sending` | `failed` | 显示发送失败，可重发 |
| `accepted` | `failed` 或 `interrupted` | 显示处理中断，可查询或重试 |
| `streaming` | `interrupted` | 保留已收到内容，提示未完成 |
| `done` | `done` | 不受影响 |

### 14.8 当前实现与目标能力

当前 `AIWebSocketClient` 已具备：

- WebSocket 断线自动重连。
- 重连后重新认证。
- 请求超时。
- pending 请求管理。
- 文本和语音通过 `requestId` 关联。
- 语音 chunk 带 `sequence`。

当前仍需服务端配合或后续补齐：

- `chat.text.accepted` 处理。
- `chat.status.query` / `chat.status.result`。
- `resume` / `resume.result`。
- `audio.chunk.ack`。
- delta `sequence`。
- pending 请求本地持久化。
- 重连后自动恢复策略。

## 15. 事件设计

客户端通过事件向业务层通知状态变化和消息：

```ts
client.on('state.change', listener);
client.on('auth.success', listener);
client.on('auth.failed', listener);
client.on('message.delta', listener);
client.on('message.done', listener);
client.on('asr.partial', listener);
client.on('asr.final', listener);
client.on('request.timeout', listener);
client.on('reconnect', listener);
client.on('error', listener);
```

典型 UI 处理：

| 事件 | UI 行为 |
| --- | --- |
| `state.change` | 更新连接状态 |
| `message.delta` | 追加助手回复流式文本 |
| `message.done` | 标记助手回复完成 |
| `asr.partial` | 展示实时识别文本 |
| `asr.final` | 展示最终识别文本 |
| `request.timeout` | 提示请求超时，可重试 |
| `error` | 展示错误提示或上报日志 |
| `reconnect` | 展示重连中状态 |

## 16. 错误处理

错误类型：

| 错误 | 说明 |
| --- | --- |
| `AIWebSocketError` | 通用 WebSocket 错误 |
| `AIWebSocketTimeoutError` | 请求超时 |
| `AIWebSocketStateError` | 状态不允许当前操作 |

常见错误码：

| 错误码 | 说明 |
| --- | --- |
| `INVALID_STATE` | 当前连接状态不允许操作 |
| `REQUEST_TIMEOUT` | 请求超时 |
| `REQUEST_CANCELLED` | 请求被客户端取消 |
| `SOCKET_CLOSED` | WebSocket 已关闭 |
| `SOCKET_DISCONNECTED` | WebSocket 异常断开 |
| `AUDIO_SESSION_NOT_FOUND` | 语音会话不存在 |
| `BASE64_ENCODER_MISSING` | RN 环境缺少 base64 编码能力 |

## 17. React Native 注意事项

### 17.1 WebSocket 二进制

RN WebSocket 对二进制支持在不同版本和平台上表现可能不同。当前封装默认用 JSON + base64 传输音频分片，联调和排查更简单。

如果后续确认二进制帧稳定，可以扩展：

- `audio.chunk` metadata 走 JSON。
- 原始音频数据走 binary frame。
- 服务端按 `requestId + sequence` 关联。

### 17.2 Base64

`sendAudioChunk()` 支持传入：

- base64 字符串。
- `Uint8Array`。
- `ArrayBuffer`。

如果传入二进制对象，运行环境需要支持 `globalThis.btoa`。否则建议录音模块直接输出 base64 字符串。

### 17.3 签名库

RN 项目中可以根据实际情况选择：

- 原生模块封装 HMAC。
- 使用已有安全 SDK。
- 使用服务端下发的临时密钥。

WebSocket 层只依赖注入的 `signer`，不直接持有密钥。

## 18. 接入示例

```ts
import { AIWebSocketClient } from './src/ai-ws';

const client = new AIWebSocketClient({
  url: 'wss://api.example.com/ai/ws',
  accessToken,
  userId,
  deviceId,
  signer: async (input) => {
    return signMessage(input);
  },
});

client.on('state.change', ({ current }) => {
  setConnectionState(current);
});

client.on('message.delta', ({ requestId, text }) => {
  appendAssistantMessage(requestId, text);
});

client.on('asr.final', ({ requestId, text }) => {
  updateVoiceText(requestId, text);
});

await client.connect();

const response = await client.sendText('你好', {
  conversationId: 'conv_001',
});
```

语音接入：

```ts
const requestId = await client.startAudio({
  conversationId: 'conv_001',
  format: 'opus',
  sampleRate: 16000,
  channels: 1,
});

recorder.onChunk(async (base64Chunk) => {
  await client.sendAudioChunk(requestId, base64Chunk);
});

recorder.onStop(async () => {
  await client.endAudio(requestId);
  const response = await client.waitForResponse(requestId);
  renderAssistantMessage(response.text);
});
```

## 19. 后续扩展

- 实现服务端会话恢复：`resume`、`sessionId`、`lastMessageId`。
- 实现服务端请求状态查询：`chat.status.query`、`chat.status.result`。
- 实现文本请求接收确认：`chat.text.accepted`。
- 实现语音分片确认：`audio.chunk.ack`。
- 实现流式回复序号：`sequence` 或 `eventId`。
- 实现 pending 请求本地持久化，用于 App 退后台、进程重启后的恢复。
- 支持二进制音频帧，降低 base64 体积开销。
- 支持 AI 回复 token 用量、模型信息、耗时统计。
- 支持客户端本地消息队列，弱网时自动重发。
- 支持证书绑定或更强的双向认证方案。
- 支持 OpenTelemetry 或业务埋点上报连接质量。
