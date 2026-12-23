jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
}));
import type { Repository } from 'typeorm';
import { OrderEvents } from '../orders/order-events';
import type { CallLog } from './call-log.entity';
import {
  MissedCallsService,
  TRANSFER_UNANSWERED_HEADLINE,
} from './missed-calls.service';

function setup() {
  const updates: unknown[] = [];
  const repo = {
    update: (id: unknown, data: unknown) => (
      updates.push([id, data]),
      Promise.resolve()
    ),
  } as unknown as Repository<CallLog>;
  const events = new OrderEvents();
  const emitted: unknown[] = [];
  events.subscribe((e) => emitted.push(e));
  const marks = new Map<string, unknown>();
  const marksRepo = {
    upsert: (m: { locationId: number; phone: string }) => (
      marks.set(`${m.locationId}|${m.phone}`, m),
      Promise.resolve()
    ),
    findOne: ({ where }: { where: { locationId: number; phone: string } }) =>
      Promise.resolve(marks.get(`${where.locationId}|${where.phone}`) ?? null),
    delete: (w: { locationId: number; phone: string }) => (
      marks.delete(`${w.locationId}|${w.phone}`),
      Promise.resolve()
    ),
  };
  const service = new MissedCallsService(
    repo,
    events,
    { get: () => undefined } as never,
    marksRepo as never,
  );
  return { service, updates, emitted };
}

const log = {
  id: 7,
  locationId: 1,
  callerPhone: '+12055551111',
  startedAt: new Date(),
  durationSec: 40,
} as CallLog;

describe('MissedCallsService', () => {
  it('junta la conversación sin los avisos de silencio', () => {
    const { service } = setup();
    service.noteLine('c1', 'ai', 'Otoro, what can I get you?');
    service.noteLine('c1', 'customer', '[silence]');
    service.noteLine('c1', 'customer', 'two chicken combos');
    expect(service.take('c1')).toEqual([
      { who: 'ai', text: 'Otoro, what can I get you?' },
      { who: 'customer', text: 'two chicken combos' },
    ]);
    expect(service.take('c1')).toEqual([]);
  });

  it('si el cliente no dijo nada, no se guarda', async () => {
    const { service, updates, emitted } = setup();
    await service.saveMissed(log, [{ who: 'ai', text: 'Hello?' }]);
    expect(updates).toEqual([]);
    expect(emitted).toEqual([]);
  });

  it('guarda la llamada y avisa a las tabletas', async () => {
    const { service, updates, emitted } = setup();
    const transcript = [{ who: 'customer' as const, text: 'two combos' }];
    await service.saveMissed(log, transcript);
    expect(updates).toEqual([[7, { transcript, summary: null }]]);
    expect(emitted).toMatchObject([
      {
        type: 'missed.call',
        call: {
          id: 7,
          callerPhone: '+12055551111',
          transcript,
          headline: null,
        },
      },
    ]);
  });

  it('si esperó al gerente y nadie contestó, sale con el aviso arriba (23 dic.)', async () => {
    const { service, updates, emitted } = setup();
    const transcript = [{ who: 'customer' as const, text: 'Manager please.' }];
    await service.saveMissed(log, transcript, { transferUnanswered: true });
    expect(updates).toEqual([
      [
        7,
        {
          transcript,
          summary: `${TRANSFER_UNANSWERED_HEADLINE}\n${'-'.repeat(47)}`,
        },
      ],
    ]);
    expect(emitted).toMatchObject([
      { call: { headline: TRANSFER_UNANSWERED_HEADLINE } },
    ]);
  });
});

describe('consumeCallback (volvió a marcar)', () => {
  it('tras una llamada sin pedido con plática, el mismo número entra directo al gerente una sola vez', async () => {
    const { service } = setup();
    await service.saveMissed({ ...log, endedAt: new Date() }, [
      { who: 'customer', text: 'Chicken and shrimp combo.' },
    ]);
    await expect(service.consumeCallback(1, '+12055551111')).resolves.toBe(
      'manager',
    );
    await expect(
      service.consumeCallback(1, '+12055551111'),
    ).resolves.toBeNull();
  });
});
