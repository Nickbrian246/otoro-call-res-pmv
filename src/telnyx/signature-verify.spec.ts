import { generateKeyPairSync, sign } from 'crypto';
import { telnyxPublicKey, verifyTelnyxSignature } from './signature-verify';

function setup() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  // Telnyx entrega la llave pública como los 32 bytes crudos en base64.
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const key = telnyxPublicKey(raw.toString('base64'));
  const now = Date.now();
  const timestamp = String(Math.floor(now / 1000));
  const body = Buffer.from('{"data":{"event_type":"call.initiated"}}');
  const signature = sign(
    null,
    Buffer.from(`${timestamp}|${body.toString()}`),
    privateKey,
  ).toString('base64');
  return { key, now, timestamp, body, signature };
}

describe('verifyTelnyxSignature', () => {
  it('acepta una firma válida', () => {
    const { key, body, signature, timestamp, now } = setup();
    expect(verifyTelnyxSignature(key, body, signature, timestamp, now)).toBe(
      true,
    );
  });

  it('rechaza cuerpo alterado, firma ausente o timestamp viejo', () => {
    const { key, body, signature, timestamp, now } = setup();
    const altered = Buffer.from(body.toString() + ' ');
    expect(verifyTelnyxSignature(key, altered, signature, timestamp, now)).toBe(
      false,
    );
    expect(verifyTelnyxSignature(key, body, undefined, timestamp, now)).toBe(
      false,
    );
    expect(
      verifyTelnyxSignature(key, body, signature, timestamp, now + 600_000),
    ).toBe(false);
  });

  it('rechaza una llave que no mide 32 bytes', () => {
    expect(() => telnyxPublicKey('abc')).toThrow(/32 bytes/);
  });
});
