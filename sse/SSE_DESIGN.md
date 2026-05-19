# SSE 模块设计

## 目标

该模块用于 React Native AI 聊天场景：客户端发送 `POST` 请求，服务端通过 SSE 分段返回大模型回复。流式请求期间 UI 冻结输入框；当收到 `end`、发生错误、超时或用户取消时，恢复输入框。

## 分层设计

不要在页面里直接调用 `react-native-sse`，建议分三层：

```text
Chat UI
  -> AIChatService
  -> SSEClient / Transport
  -> react-native-sse
```

`SSEClient` 负责连接生命周期、事件分发、HTTP 错误归一化、超时、取消和清理。`AIChatService` 负责把协议事件转换成聊天业务行为，例如创建 assistant 消息、追加增量文本、展示业务错误。UI 只负责展示状态和触发 `send/cancel`。

## 事件模型

服务端定义的主要事件：

```text
start   回复开始
update  分段内容
end     回复结束
error   业务错误事件，不等于连接失败
```

收到 `start`、`update`、`error` 或心跳类事件时，应重置空闲超时计时器。收到 `end` 时，标记流完成，清理计时器，关闭连接，并恢复输入框。

## HTTP JSON 错误处理

签名异常、token 过期等场景，服务端可能不返回 SSE，而是返回普通 HTTP JSON。`react-native-sse` 会把这类响应派发成 `error` 事件，关键信息在：

```ts
event.message   // HTTP response body
event.xhrStatus // HTTP status
event.xhrState  // XMLHttpRequest readyState
```

只在 `xhrState === XMLHttpRequest.DONE` 时处理 HTTP JSON 错误，因为更早的 `error` 可能只是中间态。处理时解析 `event.message`，根据 `TOKEN_EXPIRED`、`BAD_SIGNATURE` 等业务码走普通接口错误流程。

注意区分两类 `error`：

```text
event.data 存在      -> 服务端 SSE 业务 error
xhrStatus 存在       -> HTTP JSON 错误
```

## 超时策略

建议使用三类超时：

```ts
connectionTimeoutMs = 10000;
idleTimeoutMs = 30000;
totalTimeoutMs = 120000;
```

- 连接超时：请求发出后一直没有 `open`。
- 空闲超时：连接已建立，但长时间没有任何 SSE 事件。
- 总超时：整个回答的最长允许时间。

任一超时触发后，都应关闭连接、标记失败、清理所有计时器，并恢复输入框。

## 取消与清理

对外暴露任务对象：

```ts
type StreamTask = {
  cancel: () => void;
};
```

用户手动停止生成、页面卸载、切换会话时，都应调用 `cancel()`。取消操作需要关闭 EventSource、清理计时器，并避免把这次关闭误判成网络失败。

## UI 状态规则

输入框禁用条件：

```ts
inputDisabled = state === 'connecting' || state === 'streaming';
```

以下情况必须恢复输入框：

- 收到 `end`
- HTTP JSON 错误
- 连接或传输错误
- 连接超时、空闲超时、总超时
- 用户取消
- 页面卸载清理

## 重试策略

AI 聊天流不建议默认自动重试。因为这是 `POST` 流式请求，重试可能导致服务端重复创建回答，或者出现重复文本、签名时间戳过期、token 变化等问题。只有在服务端明确支持幂等键和断点续传时，才考虑自动恢复。

## 验证场景

当前验证代码覆盖以下场景：

```text
success                 start -> update -> end
bad-signature           HTTP JSON 错误
token-expired           HTTP JSON 错误
business-error          SSE event:error
disconnect-before-end   未收到 end 前连接断开
no-events               连接建立但无事件，触发空闲超时
```

使用 `mock-sse-server/` 启动 mock 服务，并在 RN 页面 `src/screens/SSEProbeScreen.tsx` 中验证这些场景。验证通过后，再把探测逻辑沉淀成正式的 `SSEClient` 和 `AIChatService`。
