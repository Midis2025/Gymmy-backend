import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

export const ARGON2ID_CONFIG = {
  type: argon2.argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
} as const;

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(randomBytes(32).toString('hex'), ARGON2ID_CONFIG);
  }
  return dummyHashPromise;
}

export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2ID_CONFIG);
}

export async function verifyPassword(passwordHash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(passwordHash, plaintext);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(plaintext: string): Promise<void> {
  try {
    const dummyHash = await getDummyHash();
    await argon2.verify(dummyHash, plaintext);
  } catch {
    // Ignore dummy verification errors
  }
}
