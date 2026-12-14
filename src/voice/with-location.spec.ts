import { withLocation } from './call-sessions.service';

describe('withLocation', () => {
  it('pone la sucursal dentro del prefijo de la llamada', () => {
    expect(withLocation('[v3:abc] cliente: hola', 'Leeds')).toBe(
      '[Leeds · v3:abc] cliente: hola',
    );
  });

  it('sin sucursal o sin prefijo, la línea queda igual', () => {
    expect(withLocation('[v3:abc] cliente: hola')).toBe(
      '[v3:abc] cliente: hola',
    );
    expect(withLocation('algo sin prefijo', 'Hoover')).toBe('algo sin prefijo');
  });
});
