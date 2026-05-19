import EventSource from 'react-native-sse';

export type ProbeScenario =
  | 'success'
  | 'bad-signature'
  | 'token-expired'
  | 'business-error'
  | 'disconnect-before-end'
  | 'no-events';

export type ProbeLog = {
  at: string;
  type: string;
  payload?: unknown;
};

export type ProbeResult = {
  scenario: ProbeScenario;
  hasReceivedEnd: boolean;
  logs: ProbeLog[];
};

type ProbeOptions = {
  url: string;
  scenario: ProbeScenario;
  timeoutMs?: number;
  connectionTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  onLog?: (log: ProbeLog) => void;
};

type ProbeEventName = 'start' | 'update' | 'end' | 'error' | 'exception';

export function runReactNativeSSEProbe(options: ProbeOptions): {
  cancel: () => void;
  result: Promise<ProbeResult>;
} {
  const logs: ProbeLog[] = [];
  let hasReceivedEnd = false;
  let hasOpened = false;
  let closedByClient = false;
  let finished = false;
  let connectionTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let finish!: (result: ProbeResult) => void;

  const result = new Promise<ProbeResult>(resolve => {
    finish = resolve;
  });

  const log = (type: string, payload?: unknown) => {
    const entry = { at: new Date().toISOString(), type, payload };
    logs.push(entry);
    options.onLog?.(entry);
  };

  const complete = () => {
    if (finished) {
      return;
    }
    clearAllTimers();
    finished = true;
    finish({
      scenario: options.scenario,
      hasReceivedEnd,
      logs: [...logs],
    });
  };

  const es = new EventSource<ProbeEventName>(options.url, {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
      'X-Mock-Scenario': options.scenario,
    },
    body: JSON.stringify({
      scenario: options.scenario,
      message: 'hello',
    }),
    timeout: options.timeoutMs ?? 30000,
    pollingInterval: 0,
  });

  const failWithTimeout = (
    type: 'connection-timeout' | 'idle-timeout' | 'total-timeout',
  ) => {
    if (finished || closedByClient || hasReceivedEnd) {
      return;
    }

    log(type, {
      hasOpened,
      hasReceivedEnd,
      connectionTimeoutMs: options.connectionTimeoutMs ?? 10000,
      idleTimeoutMs: options.idleTimeoutMs ?? 30000,
      totalTimeoutMs: options.totalTimeoutMs ?? 120000,
    });
    closedByClient = true;
    es.close();
    complete();
  };

  const resetIdleTimer = () => {
    clearTimer(idleTimer);
    idleTimer = setTimeout(() => {
      failWithTimeout('idle-timeout');
    }, options.idleTimeoutMs ?? 30000);
  };

  const handleSSEEvent = (event: any) => {
    resetIdleTimer();

    const payload = parsePayload(event.data);
    log(`event:${event.type}`, payload);

    if (event.type === 'end') {
      hasReceivedEnd = true;
      es.close();
      complete();
    }
  };

  const handleError = (event: any) => {
    const normalized = normalizeEvent(event);

    if (isHttpError(event)) {
      if (event.xhrState !== XMLHttpRequest.DONE) {
        log('http-error:intermediate', normalized);
        return;
      }

      log('http-error:done', {
        ...normalized,
        parsedMessage: parsePayload(event.message),
      });
      es.close();
      complete();
      return;
    }

    if (typeof event?.data !== 'undefined') {
      handleSSEEvent(event);
      return;
    }

    log('transport-error', normalized);
    complete();
  };

  es.addEventListener('open', (event: any) => {
    hasOpened = true;
    clearTimer(connectionTimer);
    resetIdleTimer();
    log('open', event);
  });
  es.addEventListener('start', handleSSEEvent);
  es.addEventListener('update', handleSSEEvent);
  es.addEventListener('end', handleSSEEvent);
  es.addEventListener('error', handleError);
  es.addEventListener('exception', (event: any) => {
    log('exception', normalizeEvent(event));
    complete();
  });
  es.addEventListener('close', (event: any) => {
    log('close', {
      closedByClient,
      hasReceivedEnd,
      event: normalizeEvent(event),
    });
    complete();
  });

  connectionTimer = setTimeout(() => {
    failWithTimeout('connection-timeout');
  }, options.connectionTimeoutMs ?? 10000);

  totalTimer = setTimeout(() => {
    failWithTimeout('total-timeout');
  }, options.totalTimeoutMs ?? 120000);

  return {
    cancel() {
      closedByClient = true;
      log('cancel');
      es.close();
      complete();
    },
    result,
  };

  function clearAllTimers() {
    clearTimer(connectionTimer);
    clearTimer(idleTimer);
    clearTimer(totalTimer);
  }
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null) {
  if (timer) {
    clearTimeout(timer);
  }
}

function parsePayload(data: unknown) {
  if (typeof data !== 'string') {
    return data;
  }

  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

function normalizeEvent(event: any) {
  if (!event) {
    return event;
  }

  return {
    type: event.type,
    message: event.message,
    data: event.data,
    status: event.status,
    statusCode: event.statusCode,
    xhrStatus: event.xhrStatus,
    xhrState: event.xhrState,
  };
}

function isHttpError(event: any) {
  return typeof event?.xhrStatus === 'number' && event.xhrStatus > 0;
}
