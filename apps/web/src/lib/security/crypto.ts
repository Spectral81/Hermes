import { createHash, timingSafeEqual } from 'node:crypto';

/** Comparación en tiempo constante (evita ataques de temporización sobre claves). */
export function safeEqual(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}
