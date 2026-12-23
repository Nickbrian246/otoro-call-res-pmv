import { Logger } from '@nestjs/common';
import { recordingActive, recordingSeconds } from './call-recording';

// El servicio importa módulos ESM (Nest config, OpenAI, TypeORM) que Jest no carga: se simulan.
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('../locations/locations.service', () => ({
  LocationsService: class {},
}));
jest.mock('../managers/managers.service', () => ({
  ManagersService: class {},
}));
jest.mock('../telnyx/telnyx.client', () => ({ TelnyxClient: class {} }));
jest.mock('./realtime/realtime.gateway', () => ({ RealtimeGateway: class {} }));
jest.mock('../reports/reports.service', () => ({ ReportsService: class {} }));
jest.mock('../reports/missed-calls.service', () => ({
  MissedCallsService: class {},
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { CallSessionsService } =
  require('./call-sessions.service') as typeof import('./call-sessions.service');
/* eslint-enable @typescript-eslint/no-require-imports */

describe('recordingActive (CALL_RECORDING_UNTIL)', () => {
  const now = Date.parse('2026-12-18T20:00:00Z'); // 2:00 p.m. en Chicago

  it('con fecha vigente graba', () => {
    expect(recordingActive('2026-12-19T00:00:00-06:00', now)).toBe(true);
    expect(recordingActive('2026-12-19T06:00:00Z', now)).toBe(true);
  });

  it.each([
    ['vacía', ''],
    ['solo espacios', '   '],
    ['sin definir', undefined],
    ['inválida', 'mañana'],
    ['fecha imposible', '2026-13-45T00:00:00-06:00'],
    ['sin zona horaria', '2026-12-19T00:00:00'],
    ['solo fecha', '2026-12-19'],
    ['vencida', '2026-12-18T00:00:00-06:00'],
    ['justo en el límite', '2026-12-18T20:00:00Z'],
  ])('%s: no graba', (_name, value) => {
    expect(recordingActive(value, now)).toBe(false);
  });
});

describe('recordingSeconds', () => {
  it('calcula la duración y tolera datos faltantes', () => {
    expect(
      recordingSeconds('2026-12-18T20:00:00.000Z', '2026-12-18T20:01:05.400Z'),
    ).toBe(65);
    expect(recordingSeconds(undefined, '2026-12-18T20:01:05Z')).toBeUndefined();
    expect(
      recordingSeconds('2026-12-18T20:02:00Z', '2026-12-18T20:01:00Z'),
    ).toBeUndefined();
  });
});

describe('CallSessionsService: grabación temporal', () => {
  const ID = 'v3:prueba';
  const LOCATION = { id: 5, name: 'Tuscaloosa', hours: null };
  let logs: string[];

  beforeEach(() => {
    logs = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((m) => {
      logs.push(String(m));
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((m) => {
      logs.push(`WARN ${String(m)}`);
    });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(until: string, notice = '', startFails = false) {
    const telnyx = {
      answer: jest.fn().mockResolvedValue(undefined),
      speak: jest.fn().mockResolvedValue(undefined),
      startTranscription: jest.fn().mockResolvedValue(undefined),
      stopTranscription: jest.fn().mockResolvedValue(undefined),
      transfer: jest.fn().mockResolvedValue(undefined),
      hangup: jest.fn().mockResolvedValue(undefined),
      startRecording: startFails
        ? jest
            .fn()
            .mockRejectedValue(new Error('Telnyx record_start → HTTP 422'))
        : jest.fn().mockResolvedValue(undefined),
      stopRecording: jest.fn().mockResolvedValue(undefined),
    };
    const values: Record<string, unknown> = {
      callRecording: { until, notice },
      classicTestCallers: [],
      'voice.en': { ttsVoice: 'v', ttsLanguage: 'en-US', sttLanguage: 'en' },
      'voice.es': { ttsVoice: 'v', ttsLanguage: 'es-MX', sttLanguage: 'es' },
      'telnyx.sttEngine': 'Deepgram',
      'telnyx.sttModel': 'deepgram/nova-3',
    };
    const config = {
      get: (k: string) => values[k],
      getOrThrow: (k: string) => values[k],
    };
    const ai = {
      greeting: () => 'Otoro Hibachi, Tuscaloosa. What can I get you?',
      spokenName: () => 'Otoro Hibachi',
      startConversation: () =>
        Promise.resolve({
          reply: () =>
            Promise.resolve({ spoken: '', endCall: false, transfer: false }),
        }),
      menuKeyterms: () => Promise.resolve([]),
    };
    const service = new CallSessionsService(
      telnyx as never,
      ai as never,
      { transferTarget: () => Promise.resolve(null) } as never,
      config as never,
      {
        forCalledNumber: () => Promise.resolve(LOCATION),
        main: () => Promise.resolve(LOCATION),
      } as never,
      { enabled: false, end: () => undefined } as never,
      {
        callStarted: () => undefined,
        callEnded: () => undefined,
        callCost: () => undefined,
        callTransferred: () => undefined,
        callDirectToManager: () => undefined,
      } as never,
      {
        consumeCallback: () => Promise.resolve(null),
        noteLine: () => undefined,
      } as never,
      { available: false, end: () => undefined } as never,
    );
    const send = (event_type: string, extra: object = {}) =>
      service.handle({
        data: {
          id: `${event_type}-${Math.random()}`,
          event_type,
          payload: {
            call_control_id: ID,
            direction: 'incoming',
            from: '+15551234567',
            to: '+12059814750',
            ...extra,
          },
        },
      });
    return { service, telnyx, send };
  }

  const FUTURE = new Date(Date.now() + 3_600_000).toISOString();

  it('con fecha vigente: graba al contestar, sin esperar, y el saludo sale igual', async () => {
    const { telnyx, send, service } = setup(FUTURE);
    await send('call.initiated');
    await send('call.answered');
    await new Promise((r) => setTimeout(r, 20));
    expect(telnyx.startRecording).toHaveBeenCalledWith(ID);
    expect(telnyx.speak).toHaveBeenCalled();
    service.onApplicationShutdown();
  });

  it.each([
    ['vacía', ''],
    ['inválida', 'no-es-fecha'],
    ['vencida', '2020-01-01T00:00:00-06:00'],
  ])('con fecha %s: no graba', async (_n, until) => {
    const { telnyx, send, service } = setup(until);
    await send('call.initiated');
    await send('call.answered');
    await new Promise((r) => setTimeout(r, 20));
    expect(telnyx.startRecording).not.toHaveBeenCalled();
    expect(telnyx.speak).toHaveBeenCalled();
    service.onApplicationShutdown();
  });

  it('si record_start falla: solo un warning y la llamada sigue normal', async () => {
    const { telnyx, send, service } = setup(FUTURE, '', true);
    await send('call.initiated');
    await send('call.answered');
    await new Promise((r) => setTimeout(r, 20));
    expect(telnyx.startRecording).toHaveBeenCalled();
    expect(telnyx.speak).toHaveBeenCalled();
    expect(
      logs.some(
        (l) =>
          l.startsWith('WARN') && l.includes('no se pudo iniciar la grabación'),
      ),
    ).toBe(true);
    service.onApplicationShutdown();
  });

  it('con aviso (CALL_RECORDING_NOTICE): se dice antes del saludo; sin grabación, no', async () => {
    const notice = 'This call may be recorded.';
    const on = setup(FUTURE, notice);
    await on.send('call.initiated');
    await on.send('call.answered');
    await new Promise((r) => setTimeout(r, 20));
    expect((on.telnyx.speak.mock.calls[0] as unknown[])[1]).toMatch(
      /^This call may be recorded\. Otoro Hibachi/,
    );
    on.service.onApplicationShutdown();

    const off = setup('', notice);
    await off.send('call.initiated');
    await off.send('call.answered');
    await new Promise((r) => setTimeout(r, 20));
    expect((off.telnyx.speak.mock.calls[0] as unknown[])[1]).not.toContain(
      'recorded',
    );
    off.service.onApplicationShutdown();
  });

  it('call.recording.saved: registra recording_id, sucursal y duración, nunca la URL', async () => {
    const { send, service } = setup(FUTURE);
    await send('call.initiated');
    await send('call.recording.saved', {
      recording_id: 'rec-123',
      recording_started_at: '2026-12-18T20:00:00Z',
      recording_ended_at: '2026-12-18T20:00:42Z',
      channels: 'dual',
      recording_urls: { mp3: 'https://secreto.example/rec.mp3' },
      public_recording_urls: { mp3: 'https://publico.example/rec.mp3' },
    });
    const line = logs.find((l) => l.includes('grabación guardada'));
    expect(line).toContain('recording_id=rec-123');
    expect(line).toContain('sucursal=Tuscaloosa');
    expect(line).toContain('duración=42 s');
    expect(logs.join('\n')).not.toContain('example');
    service.onApplicationShutdown();
  });

  it('call.recording.error: warning con el motivo', async () => {
    const { send, service } = setup(FUTURE);
    await send('call.initiated');
    await send('call.recording.error', { reason: 'storage failure' });
    expect(
      logs.some(
        (l) =>
          l.startsWith('WARN') &&
          l.includes('error de grabación: storage failure'),
      ),
    ).toBe(true);
    service.onApplicationShutdown();
  });
});
