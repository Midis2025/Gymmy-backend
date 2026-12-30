import mongoose, { type ClientSession } from 'mongoose';

/**
 * Checks whether the current Mongoose connection targets a MongoDB replica set,
 * which is required for multi-document ACID transactions.
 */
export async function supportsTransactions(): Promise<boolean> {
  try {
    const adminDb = mongoose.connection.db?.admin();
    if (!adminDb) return false;
    const info = await adminDb.command({ hello: 1 });
    return typeof info?.setName === 'string' && info.setName.length > 0;
  } catch {
    return false;
  }
}

/**
 * Executes a callback inside a MongoDB multi-document transaction when supported
 * by the connected topology, or invokes `work(undefined)` on standalone instances.
 */
export async function runInMongoTransaction<T>(
  work: (session: ClientSession | undefined) => Promise<T>,
): Promise<T> {
  if (!(await supportsTransactions())) {
    return work(undefined);
  }

  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
