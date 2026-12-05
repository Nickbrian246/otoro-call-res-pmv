export const encodeClientState = (value: object): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

export function decodeClientState<T>(value: unknown): T | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    return JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as T;
  } catch {
    return undefined;
  }
}
