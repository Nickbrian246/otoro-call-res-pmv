import { keytermsFor } from './keyterms-for';

describe('keytermsFor', () => {
  it('solo para los números de prueba', () => {
    const env = { TELNYX_STT_KEYTERMS_CALLERS: '+52 993 188 4465' };
    expect(keytermsFor('+529931884465', env)).toBe(true);
    expect(keytermsFor('+12055550100', env)).toBe(false);
    expect(keytermsFor('', env)).toBe(false);
  });
  it('para todos con TELNYX_STT_KEYTERMS=true', () => {
    expect(keytermsFor('+12055550100', { TELNYX_STT_KEYTERMS: 'true' })).toBe(
      true,
    );
  });
  it('apagado por defecto', () => {
    expect(keytermsFor('+529931884465', {})).toBe(false);
  });
});
