/**
 * Eval del clasificador chico (capa 2) para el ruido de fondo. Llama a la API de OpenAI: NO corre en CI.
 *   OPENAI_API_KEY=… npx ts-node --transpile-only src/voice/background-noise.eval.ts
 * Meta: MUST_TRIGGER → 'fondo' en ≥ 80 % de las frases; MUST_NOT_TRIGGER → nunca 'fondo'; HARD_FONDO → 'fondo'.
 */
import OpenAI from 'openai';
import { Conversation } from '../ai/conversation';
import {
  HARD_FONDO,
  MUST_NOT_TRIGGER,
  MUST_TRIGGER,
} from './background-noise.cases';

async function main() {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  // Solo se usa classifyTurn: el resto del constructor no importa aquí.
  const conv = new Conversation(
    openai,
    'unused',
    '',
    {} as never,
    {} as never,
    {} as never,
    'Otoro, what can I get you?',
  );
  const classify = (t: string) =>
    conv.classifyTurn(t, new AbortController().signal);
  const trig = MUST_TRIGGER.flatMap((c) => c.turns).filter(
    (t) => t.split(/\s+/).length >= 5,
  );
  let fondo = 0;
  for (const t of trig) {
    const k = await classify(t);
    if (k === 'fondo') fondo++;
    console.log(`${k === 'fondo' ? 'OK ' : '-- '} ${k.padEnd(8)} ${t}`);
  }
  const falsos: string[] = [];
  for (const t of MUST_NOT_TRIGGER.flatMap((c) => c.turns)) {
    const k = await classify(t);
    if (k === 'fondo') falsos.push(t);
  }
  const hard: string[] = [];
  for (const t of HARD_FONDO) if ((await classify(t)) !== 'fondo') hard.push(t);
  const pct = Math.round((fondo / trig.length) * 100);
  console.log(
    `\nMUST_TRIGGER → fondo: ${fondo}/${trig.length} (${pct} %, meta ≥ 80 %)`,
  );
  console.log(
    `MUST_NOT_TRIGGER → fondo (falsos positivos, meta 0): ${falsos.length}`,
    falsos,
  );
  console.log(`HARD_FONDO no atrapados: ${hard.length}`, hard);
  process.exitCode =
    pct >= 80 && falsos.length === 0 && hard.length === 0 ? 0 : 1;
}
void main();
