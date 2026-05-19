import type { SignInput, Signer } from './types';

export type PayloadHasher = (payload: unknown) => string | Promise<string>;

export type HmacSigner = (canonicalPayload: string) => string | Promise<string>;

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

export async function createCanonicalPayload(
  input: SignInput,
  hashPayload: PayloadHasher,
): Promise<string> {
  const payloadHash = await hashPayload(input.payload);

  return [
    input.type,
    input.requestId ?? '',
    String(input.timestamp),
    input.nonce,
    payloadHash,
  ].join('\n');
}

export function createMessageSigner(hashPayload: PayloadHasher, signHmac: HmacSigner): Signer {
  return async (input) => {
    const canonicalPayload = await createCanonicalPayload(input, hashPayload);
    return signHmac(canonicalPayload);
  };
}
