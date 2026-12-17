import { audioSummary } from './call-sessions.service';

describe('audioSummary (calidad de audio al colgar)', () => {
  const stats = (inPk: string, skip = '10') => ({
    inbound: {
      packet_count: inPk,
      skip_packet_count: skip,
      mos: '4.50',
      jitter_max_variance: '0.00',
    },
    outbound: { packet_count: '300', skip_packet_count: '0' },
  });

  it('llegó audio del cliente pero ninguna transcripción: sin voz', () => {
    const r = audioSummary(stats('1643'), { total: 0, finals: 0 }, true);
    expect(r.noVoice).toBe(true);
    expect(r.line).toContain('cliente 1643 paquetes (0.6 % perdidos)');
  });

  it('con transcripciones no se marca', () => {
    expect(
      audioSummary(stats('1643'), { total: 8, finals: 4 }, true).noVoice,
    ).toBe(false);
  });

  it('llamada corta (pocos paquetes) no se marca', () => {
    expect(
      audioSummary(stats('300'), { total: 0, finals: 0 }, true).noVoice,
    ).toBe(false);
  });

  it('si nunca se transcribió (fuera de horario, directo al gerente) no se marca', () => {
    expect(
      audioSummary(stats('1643'), { total: 0, finals: 0 }, false).noVoice,
    ).toBe(false);
  });

  it('sin estadísticas no truena', () => {
    const r = audioSummary(undefined, { total: 0, finals: 0 }, true);
    expect(r.noVoice).toBe(false);
    expect(r.line).toContain('cliente ? paquetes');
  });
});
