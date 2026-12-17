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

describe('keytermsFor por sucursal', () => {
  const env = { TELNYX_STT_KEYTERMS_LOCATIONS: '1, 3' };
  it('a todas las llamadas de las sucursales listadas', () => {
    expect(keytermsFor('+12055550100', env, 1)).toBe(true);
    expect(keytermsFor('+12055550100', env, 3)).toBe(true);
  });
  it('no a otras sucursales ni sin sucursal', () => {
    expect(keytermsFor('+12055550100', env, 2)).toBe(false);
    expect(keytermsFor('+12055550100', env, 11)).toBe(false);
    expect(keytermsFor('+12055550100', env)).toBe(false);
  });
});
