import { isBrokenConnection } from "./deadlock-recovery.js";

export async function rollbackTransaction(client, transactionStarted) {
  if (!client || !transactionStarted) return null;
  try {
    await client.query("ROLLBACK");
    return null;
  } catch (error) {
    // A failed rollback means this connection must be destroyed rather than returned to the pool.
    return error;
  }
}

export function releaseDatabaseClient(client, originalError, rollbackError) {
  if (!client) return;
  if (rollbackError) {
    client.release(rollbackError);
  } else if (originalError && isBrokenConnection(originalError)) {
    client.release(originalError);
  } else {
    client.release();
  }
}
