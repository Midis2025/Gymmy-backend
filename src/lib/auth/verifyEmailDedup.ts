const verificationAttemptCache = new Map<string, Promise<{ verified: true; message: string }>>();

export function getOrCreateVerificationAttempt(
  token: string,
  loader: () => Promise<{ verified: true; message: string }>,
): Promise<{ verified: true; message: string }> {
  const existing = verificationAttemptCache.get(token);
  if (existing) {
    return existing;
  }
  const created = loader();
  verificationAttemptCache.set(token, created);
  return created;
}

export function resetVerificationAttemptCacheForTests(): void {
  verificationAttemptCache.clear();
}
