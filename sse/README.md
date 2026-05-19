# react-native-sse Verification Harness

This workspace contains a small mock server and React Native probe code for checking whether `react-native-sse` can handle this AI chat transport requirement.

## What It Verifies

- `POST` requests with custom headers and JSON body.
- Normal SSE flow: `start -> update -> end`.
- Business `event: error` handling.
- Connection close before `end`.
- Non-SSE JSON responses for signature and token failures.

## Run the Mock Server

```sh
cd mock-sse-server
npm install
npm start
```

The server listens on `http://0.0.0.0:3001`.

When testing on a real phone, use your computer LAN IP instead of `127.0.0.1`, for example:

```text
http://192.168.1.20:3001/ai/chat
```

## Add the Probe to a React Native App

Install the dependency in your RN app:

```sh
npm install react-native-sse
```

Copy these files into the RN project:

```text
src/sse/ReactNativeSSEProbe.ts
src/screens/SSEProbeScreen.tsx
```

Render `SSEProbeScreen` from your app entry or navigation stack.

## Expected Result

For `success`, logs should include:

```text
event:start
event:update
event:update
event:end
result ... "hasReceivedEnd":true
```

For `disconnect-before-end`, logs should finish without `event:end`, and `hasReceivedEnd` should be `false`.

For `bad-signature` and `token-expired`, check whether the library exposes the JSON response body in `exception`, `error`, or `close`. If it does not expose `code/message`, this library is not enough for precise token/signature error handling without changing the server contract or replacing the transport layer.
