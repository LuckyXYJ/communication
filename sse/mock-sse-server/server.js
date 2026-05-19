import express from 'express';

const app = express();
const port = Number(process.env.PORT || 3001);

app.use(express.json());

app.post('/ai/chat', async (req, res) => {
  const scenario = req.header('x-mock-scenario') || req.body?.scenario || 'success';

  if (scenario === 'bad-signature') {
    return res.status(401).json({
      code: 'BAD_SIGNATURE',
      message: 'Signature verification failed',
    });
  }

  if (scenario === 'token-expired') {
    return res.status(401).json({
      code: 'TOKEN_EXPIRED',
      message: 'Token expired',
    });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  if (scenario === 'no-events') {
    return;
  }

  sendEvent(res, 'start', {
    conversationId: 'conv_mock_001',
    messageId: 'msg_mock_001',
  });

  await sleep(500);
  sendEvent(res, 'update', { delta: 'Hello' });

  await sleep(500);
  sendEvent(res, 'update', { delta: ', this is a streamed reply.' });

  await sleep(500);

  if (scenario === 'disconnect-before-end') {
    return res.destroy();
  }

  if (scenario === 'business-error') {
    sendEvent(res, 'error', {
      code: 'MODEL_BUSY',
      message: 'Model is busy, please retry later',
    });
  }

  sendEvent(res, 'end', {
    reason: 'stop',
  });
  res.end();
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Mock SSE server listening on http://0.0.0.0:${port}`);
  console.log('Use your computer LAN IP from a real device, not localhost.');
});

function sendEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
