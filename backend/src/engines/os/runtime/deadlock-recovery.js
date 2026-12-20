const RETRYABLE_DATABASE_CODES = new Set(["40001", "40P01", "55P03", "57P01"]);
const RETRYABLE_NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE"]);

export function isRetryable(error) {
  const code = error?.code;
  return (
    RETRYABLE_DATABASE_CODES.has(code) ||
    RETRYABLE_NETWORK_CODES.has(code) ||
    (typeof code === "string" && code.startsWith("08"))
  );
}

export function isBrokenConnection(error) {
  const code = error?.code;
  return (
    RETRYABLE_NETWORK_CODES.has(code) ||
    code === "57P01" ||
    (typeof code === "string" && code.startsWith("08"))
  );
}

export function waitBeforeRetry(attempt) {
  const delayMs = 20 * 2 ** (attempt - 1) + Math.floor(Math.random() * 20);
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}
