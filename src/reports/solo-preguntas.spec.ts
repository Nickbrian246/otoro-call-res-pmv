jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
}));
import { Logger } from '@nestjs/common';
import { OrderEvents } from '../orders/order-events';
import type { CallLog } from './call-log.entity';
import type { CallbackMark } from './callback-mark.entity';
import { MissedCallsService } from './missed-calls.service';
import { ReportsService } from './reports.service';

/**
 * Hoover, 27 dic.: un cliente preguntó el horario a las 4:33 y colgó; volvió a marcar a las 4:38 y la regla de
 * "volvió a marcar" lo mandó directo al gerente aunque la IA no falló. Una llamada de solo preguntas no deja marca
 * (sigue saliendo en Missed Orders de la tableta).
 */
function world() {
  const logs = new Map<string, CallLog>();
  let nextId = 1;
  const calls = {
    upsert: (row: Partial<CallLog>) => {
      logs.set(row.callId!, { id: nextId++, ...row } as CallLog);
      return Promise.resolve();
    },
    findOne: ({ where }: { where: { callId: string } }) =>
      Promise.resolve(logs.get(where.callId) ?? null),
    update: (id: number, data: Partial<CallLog>) => {
      for (const l of logs.values()) if (l.id === id) Object.assign(l, data);
      return Promise.resolve();
    },
  };
  const orders = { findOne: () => Promise.resolve(null) };
  const marks = new Map<string, CallbackMark>();
  const k = (w: { locationId: number; phone: string }) =>
    `${w.locationId}|${w.phone}`;
  const marksRepo = {
    upsert: (m: CallbackMark) => (marks.set(k(m), m), Promise.resolve()),
    findOne: ({ where }: { where: { locationId: number; phone: string } }) =>
      Promise.resolve(marks.get(k(where)) ?? null),
    delete: (w: { locationId: number; phone: string }) => (
      marks.delete(k(w)),
      Promise.resolve()
    ),
  };
  const events = new OrderEvents();
  const emitted: string[] = [];
  events.emit = (e: { type: string }) => emitted.push(e.type);
  const missed = new MissedCallsService(
    calls as never,
    events,
    { get: () => undefined } as never,
    marksRepo as never,
  );
  const reports = new ReportsService(calls as never, orders as never, missed);
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  let n = 0;
  async function call(phone: string, questionsOnly: boolean) {
    const id = `c${++n}`;
    const route = await missed.consumeCallback(1, phone);
    if (route === 'manager') reports.callDirectToManager(id);
    reports.callStarted(id, 1, phone);
    await flush();
    missed.noteLine(
      id,
      'customer',
      questionsOnly ? 'What time do you close?' : 'Can I get a combo?',
    );
    if (questionsOnly) reports.callQuestionsOnly(id);
    reports.callEnded(id);
    await flush();
    return route ?? 'ai';
  }
  return { call, marks, emitted };
}

describe('Volvió a marcar: las llamadas de solo preguntas no cuentan', () => {
  const PHONE = '+12055552222';
  let now = new Date('2026-12-27T22:33:00Z').getTime();
  beforeEach(() => {
    now = new Date('2026-12-27T22:33:00Z').getTime();
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'], now });
  });
  afterEach(() => jest.useRealTimers());

  it('preguntó el horario y colgó: sin marca, la siguiente llamada entra a la IA; sí sale en la tableta', async () => {
    const logged: string[] = [];
    const spy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((m: unknown) => void logged.push(String(m)));
    const w = world();
    expect(await w.call(PHONE, true)).toBe('ai');
    expect(w.marks.size).toBe(0);
    expect(w.emitted).toContain('missed.call');
    expect(
      logged.some((l) =>
        l.includes('llamada de solo preguntas: no cuenta para volvió a marcar'),
      ),
    ).toBe(true);
    now += 5 * 60_000;
    jest.setSystemTime(now);
    expect(await w.call(PHONE, false)).toBe('ai'); // 4:38: a la IA, no al gerente
    spy.mockRestore();
  });

  it('una llamada con platillo sin pedido sí deja marca: la siguiente va al gerente', async () => {
    const w = world();
    expect(await w.call(PHONE, false)).toBe('ai');
    expect([...w.marks.values()].map((m) => m.reason)).toEqual(['ia']);
    now += 5 * 60_000;
    jest.setSystemTime(now);
    expect(await w.call(PHONE, false)).toBe('manager');
  });
});
