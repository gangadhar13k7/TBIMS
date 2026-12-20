export function getLockTimeoutMs() {
  return Number(process.env.RESERVATION_LOCK_TIMEOUT_MS || 1500);
}

export function validateLockTimeoutMs(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 60000) {
    throw new TypeError("lockTimeoutMs must be an integer from 50 to 60000");
  }
}

export async function configureLockTimeout(client, timeoutMs) {
  validateLockTimeoutMs(timeoutMs);
  await client.query("SELECT set_config('lock_timeout', $1, true)", [`${timeoutMs}ms`]);
}

export function isLockTimeout(error) {
  return error?.code === "55P03" || error?.code === "LOCK_TIMEOUT";
}
