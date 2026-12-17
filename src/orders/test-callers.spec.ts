import { isTestOrderCaller } from './test-callers';

describe('isTestOrderCaller', () => {
  const env = { ORDER_TEST_CALLERS: '+52 993 188 4465, +18432671713' };
  it('reconoce los números de prueba', () => {
    expect(isTestOrderCaller('+529931884465', env)).toBe(true);
    expect(isTestOrderCaller('+18432671713', env)).toBe(true);
  });
  it('los demás pedidos sí van a cocina', () => {
    expect(isTestOrderCaller('+12055550100', env)).toBe(false);
    expect(isTestOrderCaller('', env)).toBe(false);
    expect(isTestOrderCaller('+529931884465', {})).toBe(false);
  });
});
