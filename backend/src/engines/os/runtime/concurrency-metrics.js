const SAMPLE_LIMIT = 1000;

const state = {
  requests: 0,
  failedRequests: 0,
  retries: 0,
  deadlocks: 0,
  lockTimeouts: 0,
  errorsByCode: Object.create(null),
  requestLatencyMs: [],
  lockWaitMs: [],
  lockHoldMs: [],
};

function recordSample(samples, value) {
  samples.push(Number(value.toFixed(3)));
  if (samples.length > SAMPLE_LIMIT) samples.shift();
}

function summarize(samples) {
  if (samples.length === 0) return { samples: 0, averageMs: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((total, value) => total + value, 0);
  return {
    samples: samples.length,
    averageMs: Number((sum / samples.length).toFixed(3)),
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    maxMs: sorted[sorted.length - 1],
  };
}

export const concurrencyMetrics = {
  requestStarted() {
    state.requests += 1;
  },
  requestFinished(durationMs) {
    recordSample(state.requestLatencyMs, durationMs);
  },
  requestFailed(code) {
    state.failedRequests += 1;
    const name = code || "UNKNOWN";
    state.errorsByCode[name] = (state.errorsByCode[name] || 0) + 1;
  },
  concurrencyError(code, willRetry) {
    if (willRetry) state.retries += 1;
    if (code === "40P01") state.deadlocks += 1;
    if (code === "55P03" || code === "57014") state.lockTimeouts += 1;
  },
  lockWait(durationMs) {
    recordSample(state.lockWaitMs, durationMs);
  },
  lockHold(durationMs) {
    recordSample(state.lockHoldMs, durationMs);
  },
  snapshot() {
    return {
      requests: state.requests,
      failedRequests: state.failedRequests,
      retries: state.retries,
      deadlocks: state.deadlocks,
      lockTimeouts: state.lockTimeouts,
      errorsByCode: { ...state.errorsByCode },
      requestLatency: summarize(state.requestLatencyMs),
      lockWait: summarize(state.lockWaitMs),
      lockHold: summarize(state.lockHoldMs),
    };
  },
  reset() {
    state.requests = 0;
    state.failedRequests = 0;
    state.retries = 0;
    state.deadlocks = 0;
    state.lockTimeouts = 0;
    state.errorsByCode = Object.create(null);
    state.requestLatencyMs = [];
    state.lockWaitMs = [];
    state.lockHoldMs = [];
  },
};

export default concurrencyMetrics;
