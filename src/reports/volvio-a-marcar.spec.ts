jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/typeorm', () => ({
  InjectRepository: () => () => undefined,
}));
import { OrderEvents } from '../orders/order-events';
import type { CallLog } from './call-log.entity';
import type { CallbackMark } from './callback-mark.entity';
import { MissedCallsService } from './missed-calls.service';
import { ReportsService } from './reports.service';

/**
 * Regla de "volvió a marcar" (Nick, 23 dic.): se alternan IA y gerente, nunca dos veces seguidas al gerente.
 * Recorre el camino real: entra la llamada (consumeCallback) → callStarted → plática → callEnded.
 */
type Outcome = 'ia' | 'unanswered' | 'order' | 'transferred';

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
  const ordered = new Set<string>();
  const orders = {
    findOne: ({ where }: { where: { callId: string } }) =>
      Promise.resolve(ordered.has(where.callId) ? { id: 99 } : null),
  };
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
  const missed = new MissedCallsService(
    calls as never,
    new OrderEvents(),
    { get: () => undefined } as never,
    marksRepo as never,
  );
  const reports = new ReportsService(calls as never, orders as never, missed);
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  let n = 0;
  /** Una llamada completa; regresa a dónde entró ("manager" = directo al gerente). */
  async function call(
    phone: string,
    outcome: Outcome,
    locationId = 1,
  ): Promise<'manager' | 'ai'> {
    const id = `c${++n}`;
    const route = await missed.consumeCallback(locationId, phone);
    if (route === 'manager') reports.callDirectToManager(id);
    reports.callStarted(id, locationId, phone);
    await flush();
    missed.noteLine(id, 'customer', 'Hi, can I get a combo?');
    if (outcome === 'unanswered') reports.callTransferUnanswered(id);
    if (outcome === 'transferred') reports.callTransferred(id);
    if (outcome === 'order') ordered.add(id);
    reports.callEnded(id);
    await flush();
    return route === 'manager' ? 'manager' : 'ai';
  }
  /** Llamada que empieza ahora y termina después (para llamadas encimadas). */
  function start(phone: string, locationId = 1) {
    const id = `c${++n}`;
    reports.callStarted(id, locationId, phone);
    return {
      end: async (outcome: Outcome) => {
        await flush();
        missed.noteLine(id, 'customer', 'Two combos please.');
        if (outcome === 'order') ordered.add(id);
        reports.callEnded(id);
        await flush();
      },
    };
  }
  return { call, start, marks, missed };
}

const PHONE = '+12055551111';
const MIN = 60_000;

describe('Volvió a marcar: alterna IA y gerente', () => {
  let now = new Date('2026-12-23T18:00:00Z').getTime();
  beforeEach(() => {
    now = new Date('2026-12-23T18:00:00Z').getTime();
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'], now });
  });
  afterEach(() => jest.useRealTimers());
  const later = (min: number) => {
    now += min * MIN;
    jest.setSystemTime(now);
  };

  it('1. falla con la IA → a los 5 min, gerente → vuelve → IA', async () => {
    const w = world();
    expect(await w.call(PHONE, 'ia')).toBe('ai');
    later(5);
    // Directo al gerente y no contesta (como el 22 dic. en Hoover).
    expect(await w.call(PHONE, 'unanswered')).toBe('manager');
    later(2);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
    // Volvió a fallar con la IA: marca nueva, la siguiente va al gerente otra vez.
    later(3);
    expect(await w.call(PHONE, 'ia')).toBe('manager');
  });

  it('2. el gerente no contesta (pidió persona en la IA) → vuelve → IA', async () => {
    const w = world();
    expect(await w.call(PHONE, 'unanswered')).toBe('ai');
    later(2);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
    expect(w.marks.get(`1|${PHONE}`)?.reason).toBe('ia');
  });

  it('3. falla con la IA → directo al gerente, no contesta → vuelve → IA (no gerente)', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    later(1);
    expect(await w.call(PHONE, 'unanswered')).toBe('manager');
    later(1);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('3b. la llamada directa al gerente nunca deja una marca que mande otra vez al gerente', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    later(1);
    // Directa al gerente que termina sin pedido sin que se sepa si el gerente contestó: no deja marca "ia".
    expect(await w.call(PHONE, 'ia')).toBe('manager');
    later(1);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('4. falla con la IA → vuelve a los 16 min → IA', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    later(16);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('la ventana cuenta desde que empezó la llamada que dejó la marca', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    later(14);
    expect(await w.call(PHONE, 'order')).toBe('manager');
  });

  it('5. un pedido confirmado borra la marca', async () => {
    const w = world();
    // Llamada B (entró antes) sigue en curso mientras la A falla con la IA y deja marca.
    const b = w.start(PHONE);
    await w.call(PHONE, 'ia');
    expect(w.marks.get(`1|${PHONE}`)?.reason).toBe('ia');
    // B confirma un pedido: borra la marca.
    await b.end('order');
    expect(w.marks.size).toBe(0);
    later(1);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('5b. pedido directo: la marca de antes queda borrada', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    // El pedido llega en la misma ventana desde la IA de otra forma: clearMark.
    await w.missed.clearMark(1, PHONE);
    later(1);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('6. misma persona en dos sucursales: marcas separadas', async () => {
    const w = world();
    await w.call(PHONE, 'ia', 1);
    later(1);
    expect(await w.call(PHONE, 'ia', 2)).toBe('ai');
    later(1);
    expect(await w.call(PHONE, 'ia', 1)).toBe('manager');
    later(1);
    expect(await w.call(PHONE, 'ia', 2)).toBe('manager');
  });

  it('7. números de prueba: igual que hoy, nunca dejan marca ni van directo al gerente', async () => {
    const before = process.env.ORDER_TEST_CALLERS;
    process.env.ORDER_TEST_CALLERS = PHONE;
    try {
      const w = world();
      expect(await w.call(PHONE, 'ia')).toBe('ai');
      later(1);
      expect(await w.call(PHONE, 'ia')).toBe('ai');
      expect(w.marks.size).toBe(0);
    } finally {
      process.env.ORDER_TEST_CALLERS = before;
    }
  });

  it('transferida con el gerente (contestó): no deja marca', async () => {
    const w = world();
    await w.call(PHONE, 'transferred');
    later(1);
    expect(await w.call(PHONE, 'ia')).toBe('ai');
  });

  it('sobrevive un reinicio: la marca está en la base, no solo en memoria', async () => {
    const w = world();
    await w.call(PHONE, 'ia');
    // Servicio nuevo con la misma base (caché vacía).
    const fresh = new MissedCallsService(
      {} as never,
      new OrderEvents(),
      { get: () => undefined } as never,
      {
        findOne: () => Promise.resolve(w.marks.get(`1|${PHONE}`) ?? null),
        delete: () => Promise.resolve(),
      } as never,
    );
    later(3);
    await expect(fresh.consumeCallback(1, PHONE)).resolves.toBe('manager');
  });
});
