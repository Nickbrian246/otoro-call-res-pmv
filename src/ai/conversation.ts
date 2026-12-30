import { saysNo, withoutFalseNo } from './negation';
import { missingNoteWords, spokenNotes } from '../orders/spoken-notes';
import { spokenTotal } from './spoken-total';
import {
  defaultLastPickup,
  formatPickup,
  parsePickupTime,
} from '../orders/pickup-time';
import {
  hoursNote,
  orderWindowError,
  todaySchedule,
  type Hours,
  tzOf,
} from '../locations/hours';
import { Logger } from '@nestjs/common';
import type OpenAI from 'openai';
import type {
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';
import { OrderDraft } from '../orders/order-draft';
import type { OrderSink } from '../orders/orders.service';
import {
  asksForUsual,
  callerContext,
  usualOrderContext,
  type CallerProfile,
} from '../customers/usual-order';
import { ORDER_TOOLS } from './prompt';

/** Límites duros por llamada: acotan costo y evitan conversaciones interminables. */
/** Turnos en que el cliente habla de verdad (los avisos de pausa y silencio no cuentan). */
const MAX_USER_TURNS = 80;
/** Pasado MAX_USER_TURNS con un pedido abierto se le da este margen para cerrarlo antes de colgar. */
const EXTRA_TURNS_TO_CLOSE = 15;
const MAX_USER_CHARS = 600;
const MAX_HISTORY_MESSAGES = 40;
const MAX_TOOL_ROUNDS = 8;
const MAX_REPLY_TOKENS = 300;
/**
 * Si el modelo no manda nada en este tiempo, la petición se da por atorada: se cancela y se repite una vez
 * (las tools se ejecutan después del stream, así que repetir no duplica nada). Antes una petición atorada
 * dejaba a la IA muda con el cliente esperando.
 */
export const FIRST_CHUNK_TIMEOUT_MS = 6_000;

/**
 * Modelos nuevos de OpenAI (gpt-5.4+, gpt-6…) razonan por defecto, y en Chat Completions solo aceptan
 * tools con reasoning_effort "none" (si no, la API responde error). Además "none" es lo más rápido para
 * una llamada. Los gpt-4.x no aceptan el parámetro, así que a esos no se les manda.
 */
export function reasoningParams(model: string): { reasoning_effort?: 'none' } {
  return /^gpt-(5\.[4-9]|[6-9])/.test(model)
    ? { reasoning_effort: 'none' }
    : {};
}

/** Modelo del clasificador de "Still working on it." (ver classifyTurn). */
export const INTENT_MODEL = process.env.CALL_INTENT_MODEL || 'gpt-5.4-nano';

/** Qué pidió el cliente en su turno (clasificador rápido): decide la frase de relleno si la IA tarda. */
export const TURN_KINDS = [
  'order',
  'change',
  'question',
  'done',
  'confirm',
  'none',
] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

export type CallLanguage = 'en' | 'es';

/** El modelo gastó todas sus vueltas sin decir nada: nunca se queda callado (Harrison, Homewood 19 dic). */
const STUCK_LINE: Record<CallLanguage, { confirm: string; other: string }> = {
  en: {
    confirm: 'Sorry about that. Does everything sound right with your order?',
    other: 'Sorry, could you say that again?',
  },
  es: {
    confirm: 'Disculpe. ¿Está todo correcto con su pedido?',
    other: 'Disculpe, ¿me lo puede repetir?',
  },
};
/** Misma herramienta rechazada por lo mismo estas veces en un turno: ya no se reintenta, se le habla al cliente. */
const SAME_REJECT_LIMIT = 2;

const FAREWELL: Record<CallLanguage, string> = {
  en: 'Thank you for calling. Have a great day!',
  es: 'Muchas gracias por llamar. ¡Que tenga un excelente día!',
};

/** Platillos con carne de res: la cocina necesita el término. */
const STEAK = /\b(?:steak|filet|filete|ribeye|sirloin)\b/i;
/** Términos de la carne, en inglés o español. */
const DONENESS =
  /\b(?:rare|medium(?![\s-]*(?:spicy|hot|heat|sauce|size|portion))|well[\s-]*done|(?<!as\s)well(?![\s-]*(?:done|with|and))|blue|chef'?s\s+choice|bien\s+cocid[ao]|t[eé]rmino|tres\s+cuartos|rojo|jugos[ao])\b/i;

/**
 * Las notas van tal cual al ticket de cocina: solo la instrucción ("no rice, extra noodles", "medium rare").
 * Rechaza preguntas o frases copiadas del prompt/reglas ("How would you like…?", "write…", "(kitchen will see…)").
 */
export function kitchenNotesProblem(notes: string): string | null {
  const t = notes.trim();
  if (!t) return null;
  if (
    /\?/.test(t) ||
    /\b(how would you|would you like|write |kitchen will|let me|the caller|caller asked|requested|customer requests|if possible|guarantee|may not)\b|\(kitchen/i.test(
      t,
    )
  ) {
    return 'Notes go on the kitchen ticket exactly as written: only the short kitchen instruction in plain words, like "no rice, extra noodles" or "medium rare". No questions, no explanations, no words copied from your instructions or the rules. Send set_order_item again with clean notes.';
  }
  return null;
}

function assertKitchenNotes(notes: string): void {
  const problem = kitchenNotesProblem(notes);
  if (problem) throw new Error(problem);
}

/** "Chef's choice" en las notas. */
const CHEF_NOTE = /chef'?s?\s+choice/i;
/** El cliente dejó el término a la cocina ("you choose", "whatever", "como sea"…). */
const CALLER_LEAVES_IT =
  /\b(?:chef|you\s+(?:choose|pick|decide)|your\s+choice|whatever|doesn'?t\s+matter|don'?t\s+care|any\s*(?:way|how)|surprise\s+me|up\s+to\s+(?:you|the\s+cook)|(?:el|lo)\s+que\s+(?:sea|quieras?|gustes)|como\s+(?:sea|salga|quieras?|gustes)|t[uú]\s+(?:escoge|decide|elige)|da\s+igual|no\s+importa)\b/i;

/**
 * La IA no debe poner "chef's choice" por su cuenta: solo si el cliente lo dejó a la cocina.
 * (gpt-6-luna lo hacía sin preguntar.)
 */
export function chefChoiceProblem(
  notes: string,
  callerSaid: string[],
): string | null {
  if (
    !CHEF_NOTE.test(notes) ||
    callerSaid.some((t) => CALLER_LEAVES_IT.test(t))
  )
    return null;
  return 'The caller has not said how the steak is cooked. Do not write "chef\'s choice" on your own: ask "How would you like your steak cooked?", wait for the answer and write exactly what they say. Only use "chef\'s choice" if they leave it to the kitchen. Send set_order_item again without that note.';
}

/** Nombres de los platillos con steak o filet que no traen el término en sus notas. */
export function missingDoneness(
  lines: { name: string; notes: string }[],
): string[] {
  return lines
    .filter((l) => STEAK.test(l.name) && !DONENESS.test(l.notes))
    .map((l) => l.name);
}

/**
 * La IA preguntó "Is this under Carlos?" y el cliente dijo que sí, pero el reconocimiento oyó otro nombre
 * ("Yes, Carla"): se queda el que se preguntó. Si dice que no o corrige ("No, it's Nick"), gana lo nuevo.
 */
export function keepConfirmedName(
  name: string,
  asked: string,
  callerSaid: string,
  onKeep?: (asked: string, heard: string) => void,
): string {
  if (!asked || !name || name.toLowerCase() === asked.toLowerCase())
    return name;
  const t = callerSaid.trim().toLowerCase();
  const yes =
    /^(?:yes|yeah|yep|yup|correct|that's right|right|s[ií]|claro)\b/.test(t);
  const changes =
    /\b(?:no|not|nope|actually|change|instead|wrong|it's under|put it under|under)\b/.test(
      t,
    );
  if (!yes || changes) return name;
  onKeep?.(asked, name);
  return asked;
}

/** La IA está leyendo el pedido para que el cliente lo confirme. */
export function isReadBack(said: string): boolean {
  return (
    /(confirm (your|the) order|confirm(e)?mos (tu|su) (orden|pedido)|confirmar (tu|su) (orden|pedido))/i.test(
      said,
    ) ||
    (/\b(total|before tax|dollars?)\b|antes de impuestos|d[oó]lares/i.test(
      said,
    ) &&
      isConfirmQuestion(said))
  );
}

/** "Does that sound right?" y equivalentes: la pregunta tras leer el pedido. */
export function isConfirmQuestion(said: string): boolean {
  return /((does|is) (that|this|everything) (sound |look )?(right|correct|good|okay|ok|alright|all right|fine)|sound(s)? (right|good|okay)|look(s)? (right|good|okay)|did i (get|miss) (that|everything|it|anything)( right)?|did i get it all|anything (you'?d like to|you want to|to) change|how does that (sound|look)|is that (all )?(right|correct|okay|ok)|all good\?|est[aá] (todo )?(bien|correcto)|suena bien|es correcto|le parece bien|todo (bien|correcto)\?)/iu.test(
    said,
  );
}

/** "Sí" claro del cliente (inglés o español), sin un "no", "wait" o cambio en la misma frase. */
/**
 * El cliente claramente NO aprueba (dice que no, que espere o pide un cambio). Todo lo demás lo juzga la IA
 * con el contexto de la plática: el código no exige una frase concreta para el sí.
 */
export function isNegative(said: string): boolean {
  const cleaned = withoutFalseNo(said);
  const word = (alts: string) =>
    new RegExp(`(?<![\\p{L}])(${alts})(?![\\p{L}])`, 'u');
  return word(
    "no|nope|nah|not right|not correct|not really|not quite|that'?s not|wrong|incorrect|negative|wait|hold on|hang on|change (it|the|that|my)|instead|remove|take off|missing|forgot|i said|should be|espera|cambia|cambiar|quita|quitar|falta|no es|est[aá] mal|en vez",
  ).test(cleaned);
}

/** Pregunta del cliente (aunque la transcripción no traiga "?") o duda ("hmm, let me ask my wife"). */
export function isQuestion(said: string): boolean {
  const t = said.trim().toLowerCase();
  const hesitation =
    /^(hmm+|umm*|uh+|m+)[.,!\s]*$|let me (ask|check|think|see)|ask my|not sure|i don'?t know|\bmaybe\b|d[eé]jame (ver|pensar|preguntar)|no (lo )?s[eé][.!?]*$|no estoy segur/u.exec(
      t,
    );
  // "Let me see... yes, that's right": si DESPUÉS de dudar dice que sí, no es duda.
  if (
    hesitation &&
    !/(?<![\p{L}])(yes|yeah|yep|correct|that'?s right|s[ií]|correcto)(?![\p{L}])/u.test(
      t.slice(hesitation.index + hesitation[0].length),
    )
  )
    return true;
  return (
    /\?\s*$/.test(t) ||
    /^(how|what|when|where|why|which|who|is|are|does|do|can|could|will|would|qu[eé]|cu[aá]nto|cu[aá]ndo|c[oó]mo|d[oó]nde|por qu[eé])\b/u.test(
      t,
    )
  );
}

export function isAffirmative(said: string): boolean {
  const t = said.toLowerCase();
  // Límites de palabra que entienden acentos ("sí."): \b de JS no toma la í como letra.
  const word = (alts: string) =>
    new RegExp(`(?<![\\p{L}])(${alts})(?![\\p{L}])`, 'u');
  if (word('no|nope|not|wrong|wait|change|actually|hold on|but').test(t)) {
    return false;
  }
  return word(
    "yes|yeah|yep|yup|ya|mm-?hmm|uh-?huh|correct|right|sure|ok|okay|perfect|great|absolutely|confirm|exactly|go ahead|sounds (good|great|right|perfect)|looks good|all good|that'?s (it|right|correct|all|good)|s[ií]|correcto|claro|perfecto|dale|est[aá] bien|as[ií] es|de acuerdo",
  ).test(t);
}

/** Una frase con un precio o un total ("fourteen dollars", "your total is…", "$12"). */
export const MENTIONS_PRICE =
  /\$|\b(dollars?|bucks|cents?|total|before tax)\b|d[oó]lares?|centavos|antes de impuestos|\btotal\b/i;

/**
 * Separa el texto que va llegando en frases. Las que mencionan un precio (y todo lo que sigue, para no
 * cambiar el orden) se guardan hasta saber si en el mismo mensaje se cambió el pedido: un total dicho
 * antes de anotar el cambio sería el viejo. Lo demás sale a la voz en cuanto se completa la frase.
 */
export class PriceGate {
  private pending = '';
  readonly held: string[] = [];
  released = '';

  constructor(private readonly emit: (text: string) => void) {}

  push(delta: string): void {
    this.pending += delta;
    let m: RegExpExecArray | null;
    while ((m = /[.!?]+\s+/.exec(this.pending))) {
      const end = m.index + m[0].length;
      this.handle(this.pending.slice(0, end));
      this.pending = this.pending.slice(end);
    }
  }

  /** Fin del mensaje: lo que quedó sin punto final también es una frase. */
  end(): void {
    if (this.pending) this.handle(this.pending);
    this.pending = '';
  }

  /** El total que se iba a decir sigue siendo el bueno: sale a la voz. */
  releaseHeld(): void {
    for (const text of this.held.splice(0)) this.out(text);
  }

  /** Se cambió el pedido en el mismo mensaje: el precio guardado puede ser viejo y no se dice. */
  dropHeld(): string {
    return this.held.splice(0).join('');
  }

  private handle(text: string): void {
    if (this.held.length || MENTIONS_PRICE.test(text)) this.held.push(text);
    else this.out(text);
  }

  private out(text: string): void {
    this.released += text;
    this.emit(text);
  }
}

/** Última petición al modelo por sucursal (para no calentar la caché si ya está caliente). */
const lastModelCall = new Map<number, number>();
/** OpenAI guarda el prompt en caché unos 5-10 min sin uso: si hubo petición hace menos, no se calienta. */
const WARM_SKIP_MS = 4 * 60 * 1000;

/** Tools que solo anotan: si salen bien y el modelo ya habló, no se le pide otra respuesta. */
const QUICK_TOOLS = new Set([
  'get_order',
  'set_order_item',
  'remove_order_item',
  'set_customer_name',
  'note_allergy',
  'remove_allergy',
]);

/**
 * Argumentos de una herramienta. transfer_to_manager solo lleva el motivo para los registros: unos argumentos
 * cortados nunca deben impedir la transferencia que pidió el cliente (Leeds 21 dic. 1:20 PM y Homewood 20 dic.
 * 7:35 PM: "Unterminated string in JSON", la transferencia se rechazó y el modelo la volvió a pedir).
 */
export function parseToolArgs(
  name: string,
  rawArgs: string,
): Record<string, unknown> {
  const raw = rawArgs?.trim() || '{}';
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch (error) {
    if (name === 'transfer_to_manager') return {};
    throw error;
  }
}

const TRANSFER_NOTICE: Record<CallLanguage, string> = {
  en: "One moment, please. I'll connect you with a manager.",
  es: 'Un momento, por favor. Le comunico con un gerente.',
};

/** Transcripción sin letras latinas (chino, ruso, coreano…): en estas llamadas es ruido de fondo. */
export function isNoise(said: string): boolean {
  return !/[a-zA-ZáéíóúñüÁÉÍÓÚÑÜ]/.test(said);
}

/** Despedida tras confirmar, con nombre y número de pedido (si la IA colgó sin decirla). */
function confirmedFarewell(
  language: CallLanguage,
  name: string,
  orderNumber?: number,
): string {
  if (language === 'es') {
    return `¡Gracias${name ? `, ${name}` : ''}!${orderNumber ? ` Su número de pedido es ${orderNumber}.` : ''} ¡Lo esperamos!`;
  }
  return `Thank you${name ? `, ${name}` : ''}!${orderNumber ? ` Your order number is ${orderNumber}.` : ''} See you soon!`;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

export interface CallContext {
  callId: string;
  /** Sucursal de la llamada (por el número marcado). */
  locationId: number;
  /** Nombre de la sucursal, para los logs ("Leeds", "Hoover"). */
  locationName?: string;
  customerPhone: string;
  /** true si hay un gerente activo al que se pueda transferir la llamada. */
  transferAvailable?: boolean;
  /** Lo que sabemos de quien llama (nombre, listas, pedido habitual). */
  caller?: CallerProfile | null;
  /** Horario de la sucursal (Staff Manager). null/ausente = sin horario: como antes. */
  hours?: Hours | null;
  /** Tiempo de espera que se dice al cerrar ("10 to 15 minutes"). */
  pickupWait?: string;
}

export interface ReplyHandlers {
  /** Texto para voz, conforme llega (streaming). */
  onToken: (token: string) => void;
  /** La IA cambió el idioma de la llamada: hay que cambiar STT y voz antes de seguir hablando. */
  onLanguage: (language: CallLanguage) => void;
  /** El modelo terminó su texto y empezó a llamar tools: decir ya lo que lleva, sin esperar. */
  onFlush?: () => void;
  /** Empieza a correr un tool (p. ej. confirm_order: se está guardando el pedido). */
  onTool?: (name: string) => void;
}

export interface ReplyResult {
  /** Texto que se envió a voz en este turno. */
  spoken: string;
  /** true si hay que colgar al terminar de hablar. */
  endCall: boolean;
  /** true si hay que transferir la llamada a un gerente al terminar de hablar. */
  transfer: boolean;
}

/** Estado e inteligencia de UNA llamada: historial, orden en curso y ciclo de tools. */
export class Conversation {
  /** Ya falló una transferencia en esta llamada: no se intenta otra (ver noteTransferFailed). */
  private transferFailed = false;
  private readonly logger = new Logger(Conversation.name);
  /** Ver FIRST_CHUNK_TIMEOUT_MS (las pruebas lo bajan). */
  firstChunkTimeoutMs = FIRST_CHUNK_TIMEOUT_MS;
  private history: ChatCompletionMessageParam[] = [];
  /**
   * Lo último que dijo el cliente cuando su respuesta se cortó sin que oyera nada (hizo una pausa y
   * siguió hablando). Lo que diga después se junta a este mismo mensaje: así el modelo ve una sola
   * frase ("I want a chicken" + "and shrimp") y no la toma como un pedido nuevo.
   */
  private cutUserMessage?: ChatCompletionMessageParam;
  private userTurns = 0;
  private confirmed = false;
  /** Número y nombre del pedido confirmado (para la despedida si la IA no la dice). */
  private orderNumber?: number;
  /** Hora de recogida programada ("6:30 PM"), si el cliente pidió una. */
  private readyAt?: string;
  private orderName = '';
  /** true si la orden se leyó (get_order) después de su último cambio. */
  private reviewed = false;
  /** Turno del cliente en que se leyó la orden: para confirmar, el cliente tiene que haber hablado después. */
  private reviewedAtTurn = -1;
  /** El cliente dijo claramente que sí (o equivalente) después de la última lectura del pedido. */
  private affirmed = false;
  /** Se le acaba de preguntar al cliente si el pedido leído está bien: solo su siguiente turno cuenta como el sí. */
  private awaitingYes = false;
  /** Qué fue la última respuesta tras la lectura (para el mensaje cuando no se puede confirmar). */
  private lastAnswer: 'yes' | 'negative' | 'question' | '' = '';
  /** Turno en que el cliente dijo "no" a la pregunta del nombre ("Is this under X?"): ese turno no se confirma. */
  private noAtTurn = -1;
  /** Ya no se aceptan pedidos hoy (se intentó confirmar fuera de horario): se puede colgar. */
  private orderingClosed = false;
  /** Lo que ha dicho el cliente en la llamada (para revisar notas como "chef's choice"). */
  private callerSaid: string[] = [];
  /** Se leyó en voz alta el pedido (esta versión): lo que marca la lista para cerrar. get_order solo no cuenta. */
  private heardReadBack = false;
  /** Lecturas de esta versión del pedido con un total distinto al real (ver spokenTotal). */
  private readBackMisses = 0;
  /** Qué estuvo mal en la última lectura (para decírselo al modelo en la lista de cierre). */
  private readBackProblem = '';
  /** Veces que el modelo pidió get_order en esta respuesta (a la segunda se le dice que conteste). */
  private getOrderCalls = 0;
  /** Ya se leyó el pedido alguna vez en la llamada: tras un cambio basta decir qué cambió y el total. */
  private everReadBack = false;
  /** Valor de everReadBack antes de la última lectura (si se anula por interrupción, se restaura). */
  private everReadBackBefore = false;
  language: CallLanguage = 'en';
  /** Resumen del pedido sin confirmar, para el log si la llamada se corta. Vacío si no hay nada abierto. */
  get openOrderSummary(): string {
    if (this.confirmed || this.draft.isEmpty) return '';
    return JSON.stringify({ name: this.orderName, ...this.draft.snapshot() });
  }
  /** true si el pedido tiene platillos (para no colgar por silencio con un pedido a medias). */
  /** El pedido ya se mandó a cocina. */
  /** Línea de cierre tras confirmar: gracias, número de pedido, cuándo estará listo y despedida. */
  get closingLine(): string {
    const name = this.orderName;
    const n = this.orderNumber;
    const wait = this.call.pickupWait || '10 to 15 minutes';
    if (this.language === 'es') {
      const ready = this.readyAt
        ? `Estará listo para recoger a las ${this.readyAt}.`
        : `Estará listo en unos ${wait.replace(/\bto\b/, 'a').replace(/minutes/, 'minutos')}.`;
      return `¡Gracias${name ? `, ${name}` : ''}!${n ? ` Su número de pedido es ${n}.` : ''} ${ready} ¡Que tenga un excelente día!`;
    }
    const ready = this.readyAt
      ? `It will be ready for pickup at ${this.readyAt}.`
      : `It will be ready in about ${wait}.`;
    return `Thank you${name ? `, ${name}` : ''}!${n ? ` Your order number is ${n}.` : ''} ${ready} Have a great day!`;
  }

  /** Número del pedido confirmado (para saber si la IA ya lo dijo). */
  /** Prefijo de los logs de esta llamada: sucursal y id ("[Leeds · v3:…]"). */
  private get tag(): string {
    const where = this.call.locationName ? `${this.call.locationName} · ` : '';
    return `[${where}${this.call.callId}]`;
  }

  get orderNumberSaid(): number | undefined {
    return this.orderNumber;
  }

  get isConfirmed(): boolean {
    return this.confirmed;
  }

  /** El pedido ya se mandó a cocina: la llamada cuelga al terminar la despedida (ver CallSession). */
  get orderConfirmed(): boolean {
    return this.confirmed;
  }

  /** Nombres del menú para reconocer el platillo en la frase de relleno (ver CallSession). */
  menuNames: string[] = [];

  /**
   * Un solo platillo del menú dicho tal cual ("can I get a Steak Bowl" → "Steak Bowl"). Si nombra varios o
   * ninguno completo, undefined: la frase de relleno no se arriesga a repetir algo que no pidió.
   */
  matchItem(text: string): string | undefined {
    const norm = (t: string) =>
      ` ${t
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()} `;
    const said = norm(text);
    const hits = this.menuNames.filter((name) => {
      const n = norm(name);
      return n.trim().length >= 4 && said.includes(n);
    });
    // "Chicken" y "Chicken Teriyaki Bowl": cuenta el más largo; los contenidos en él no son otro platillo.
    const longest = hits.filter(
      (h) => !hits.some((o) => o !== h && norm(o).includes(norm(h))),
    );
    return longest.length === 1 ? longest[0] : undefined;
  }

  get hasItems(): boolean {
    return !this.draft.isEmpty;
  }

  /**
   * En qué paso del cierre va el pedido (para elegir la frase de relleno, ver CallSession):
   * readback = ya se leyó y falta el sí; name = ya dijo que sí y falta el nombre o confirmar; done = enviado.
   */
  get closingStep(): 'ordering' | 'readback' | 'name' | 'done' {
    if (this.confirmed) return 'done';
    const readBack = !this.draft.isEmpty && this.reviewed && this.heardReadBack;
    if (readBack && this.affirmed) return 'name';
    if (readBack) return 'readback';
    return 'ordering';
  }
  /** Contexto de quien llama; va aparte del system prompt para no romper la caché. */
  private readonly callerNote: string | null;

  constructor(
    private readonly openai: OpenAI,
    private readonly model: string,
    private readonly systemPrompt: string,
    private readonly draft: OrderDraft,
    private readonly orders: OrderSink,
    private readonly call: CallContext,
    greeting: string,
  ) {
    this.history.push({ role: 'assistant', content: greeting });
    this.callerNote = callerContext(call.caller ?? null);
  }

  /**
   * Genera la respuesta a lo que dijo el cliente, emitiendo el texto por `onToken`
   * conforme llega (streaming) para empezar a hablar cuanto antes.
   */
  /**
   * Calienta la caché de OpenAI con el prompt de la sucursal mientras suena el saludo: sin esto la primera
   * respuesta de una llamada tras unos minutos sin llamadas llega ~0.5-1 s más lenta (0 tokens en caché).
   * Solo si la sucursal no tuvo una petición al modelo en WARM_SKIP_MS (la caché sigue caliente). Nunca
   * rompe la llamada: los errores se ignoran.
   */
  warmUp(): void {
    const last = lastModelCall.get(this.call.locationId) ?? 0;
    if (Date.now() - last < WARM_SKIP_MS) return;
    lastModelCall.set(this.call.locationId, Date.now());
    const started = Date.now();
    void this.openai.chat.completions
      .create({
        model: this.model,
        messages: [
          { role: 'system', content: this.systemPrompt },
          { role: 'user', content: '(warm-up, ignore)' },
        ],
        tools: ORDER_TOOLS,
        max_completion_tokens: 16,
        ...(reasoningParams(this.model) as object),
        prompt_cache_key: `otoro-call-${this.call.locationId}`,
      })
      .then(() =>
        this.logger.log(
          `${this.tag} caché calentada en ${Date.now() - started} ms`,
        ),
      )
      .catch(() => undefined);
  }

  /**
   * Clasificador rápido, en paralelo a la respuesta: ¿lo que dijo el cliente pone a la IA a trabajar
   * (agregar/cambiar platillos, una pregunta del menú, terminar el pedido) o es solo "yes"/"okay"/su nombre?
   * Con "work", si pasan THINKING_ACK_MS sin que suene nada, se dice "Still working on it." (Nick, 18 dic).
   * Modelo chico aparte (INTENT_MODEL, gpt-5.4-nano: 8/8 bien en ~0.6 s; el principal tardaba ~2 s).
   * Cualquier error cuenta como "none".
   */
  async classifyTurn(userText: string, signal: AbortSignal): Promise<TurnKind> {
    const lastSaid = [...this.history]
      .reverse()
      .find((m) => m.role === 'assistant' && typeof m.content === 'string')
      ?.content as string | undefined;
    try {
      const res = await this.openai.chat.completions.create(
        {
          model: INTENT_MODEL,
          messages: [
            {
              role: 'system',
              content:
                'A caller is ordering food by phone at a restaurant. Classify what the caller just said with one word:\n' +
                'order: orders or adds dishes or drinks.\n' +
                'change: corrects, removes or changes something already ordered, or says the order read back is wrong.\n' +
                'question: asks about the menu, prices, ingredients, sauces or their order.\n' +
                "done: says they are done ordering (that's it, that's all, nothing else, or goodbye/bye after being asked for anything else).\n" +
                'confirm: says yes, the order read back is correct.\n' +
                'none: anything else (okay, thanks, their name, a greeting, small talk).',
            },
            {
              role: 'user',
              content: `Restaurant said: ${lastSaid ?? '(greeting)'}\nCaller said: ${userText}`,
            },
          ],
          max_completion_tokens: 10,
          ...(reasoningParams(INTENT_MODEL) as object),
        },
        { signal },
      );
      const out = res.choices[0]?.message?.content?.trim().toLowerCase() ?? '';
      return TURN_KINDS.find((k) => out.startsWith(k)) ?? 'none';
    } catch {
      return 'none';
    }
  }

  async reply(
    userText: string,
    { onToken, onLanguage, onFlush, onTool }: ReplyHandlers,
    signal: AbortSignal,
  ): Promise<ReplyResult> {
    // "[pause]" y "[silence]" los manda el sistema, no el cliente: no cuentan como turno ni como un "sí".
    const fromSystem = /^\[(?:pause|silence)\]$/.test(userText.trim());
    // Sigue la frase que se cortó (ver cutUserMessage): va en el mismo mensaje y no cuenta como turno nuevo.
    const continued =
      !fromSystem &&
      this.cutUserMessage !== undefined &&
      this.history.at(-1) === this.cutUserMessage;
    const cut = this.cutUserMessage;
    this.cutUserMessage = undefined;
    if (!fromSystem) {
      if (!continued) this.userTurns++;
      this.callerSaid.push(userText);
      // "No" a "Is this under X?" o a la pregunta del nombre: en este turno no se confirma el pedido.
      if (
        this.closingStep === 'name' &&
        !this.answeringReadBack &&
        saysNo(userText)
      )
        this.noAtTurn = this.userTurns;
      this.noteAnswer(userText);
      const usual = this.usualOrderNoteFor(userText);
      if (usual) {
        const note = { role: 'system' as const, content: usual };
        // Antes del mensaje del cliente, igual que en un turno normal.
        if (continued) this.history.splice(this.history.length - 1, 0, note);
        else this.history.push(note);
      }
    }
    const openOrder = !this.confirmed && !this.draft.isEmpty;
    if (
      this.userTurns >
      MAX_USER_TURNS + (openOrder ? EXTRA_TURNS_TO_CLOSE : 0)
    ) {
      if (openOrder) {
        this.logger.error(
          `${this.tag} llamada demasiado larga, pedido SIN confirmar (${this.call.customerPhone}): ${JSON.stringify(this.draft.snapshot())}`,
        );
        if (this.call.transferAvailable) {
          const notice = TRANSFER_NOTICE[this.language];
          onToken(notice);
          return { spoken: notice, endCall: false, transfer: true };
        }
      }
      const farewell = FAREWELL[this.language];
      onToken(farewell);
      return { spoken: farewell, endCall: true, transfer: false };
    }

    let userMessage: ChatCompletionMessageParam;
    if (continued && cut) {
      const before = typeof cut.content === 'string' ? cut.content : '';
      cut.content = `${before} ${userText}`.trim().slice(0, MAX_USER_CHARS);
      userMessage = cut;
      this.logger.log(
        `${this.tag} el cliente siguió hablando tras una pausa: se junta con lo anterior`,
      );
    } else {
      userMessage = {
        role: 'user',
        content: userText.slice(0, MAX_USER_CHARS),
      };
      this.history.push(userMessage);
    }
    if (this.userTurns > MAX_USER_TURNS && openOrder) {
      this.history.push({
        role: 'system',
        content:
          'This call is running very long. Move to closing now, following the Closing checklist: read the order back only if it has not been approved yet, get a name if missing, then confirm.',
      });
    }
    this.trimHistory();

    let spoken = '';
    let retried = false;
    this.getOrderCalls = 0;
    const confirmedBefore = this.confirmed;
    let endCall = false;
    let transfer = false;
    const rejects = new Map<string, number>();
    let toolsOff = false;

    for (
      let round = 0;
      round < MAX_TOOL_ROUNDS && !endCall && !transfer;
      round++
    ) {
      const toolCalls: ChatCompletionMessageToolCall[] = [];
      /** Por qué terminó el stream ("tool_calls", "stop", "length"…); vacío si se cortó sin decirlo. */
      let finishReason: string | undefined;
      const gate = new PriceGate(onToken);

      // Cancela esta petición si se atora (sin nada del modelo en FIRST_CHUNK_TIMEOUT_MS) o si el cliente habla.
      const attempt = new AbortController();
      const onAbort = () => attempt.abort();
      signal.addEventListener('abort', onAbort);
      let stalled = false;
      let stallTimer: NodeJS.Timeout | undefined = setTimeout(() => {
        stalled = true;
        attempt.abort();
      }, this.firstChunkTimeoutMs);
      const gotChunk = () => {
        clearTimeout(stallTimer);
        stallTimer = undefined;
      };
      try {
        lastModelCall.set(this.call.locationId, Date.now());
        const stream = await this.openai.chat.completions.create(
          {
            model: this.model,
            messages: [
              { role: 'system', content: this.systemPrompt },
              ...(this.callerNote
                ? [{ role: 'system' as const, content: this.callerNote }]
                : []),
              ...this.history,
              // Estado real de la llamada en cada turno: la IA no depende de recordar lo que agregó.
              { role: 'system' as const, content: this.stateNote() },
            ],
            tools: ORDER_TOOLS,
            ...(toolsOff ? { tool_choice: 'none' as const } : {}),
            max_completion_tokens: MAX_REPLY_TOKENS,
            ...(reasoningParams(this.model) as object),
            stream: true,
            stream_options: { include_usage: true },
            // Misma llave por sucursal: OpenAI reutiliza el prompt en caché (más rápido y barato).
            prompt_cache_key: `otoro-call-${this.call.locationId}`,
          },
          { signal: attempt.signal },
        );

        let flushed = false;
        for await (const chunk of stream) {
          gotChunk();
          if (chunk.choices[0]?.finish_reason)
            finishReason = chunk.choices[0].finish_reason;
          if (chunk.usage) {
            const cached =
              chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
            this.logger.log(
              `${this.tag} tokens: ${chunk.usage.prompt_tokens} entrada (${cached} en caché), ${chunk.usage.completion_tokens} salida`,
            );
          }
          const delta = chunk.choices[0]?.delta;
          if (delta?.content) {
            gate.push(delta.content);
          }
          if (delta?.tool_calls?.length && !flushed) {
            flushed = true;
            gate.end();
            if (gate.released) onFlush?.();
          }
          for (const part of delta?.tool_calls ?? []) {
            const call = (toolCalls[part.index] ??= {
              id: '',
              type: 'function',
              function: { name: '', arguments: '' },
            });
            if (call.type !== 'function') continue;
            if (part.id) call.id = part.id;
            if (part.function?.name) {
              call.function.name += part.function.name;
              // Aviso temprano (antes de ejecutarla): así "Still working on it." no espera a que termine el stream.
              onTool?.(call.function.name);
            }
            if (part.function?.arguments)
              call.function.arguments += part.function.arguments;
          }
        }
        // El SDK de OpenAI termina el stream sin error cuando se cancela (cliente habló encima o se atoró):
        // lo que llegó está a medias. Nunca se ejecutan herramientas de un stream cancelado ni se sigue a
        // otra vuelta (Leeds 21 dic. 1:20 PM y Homewood 20 dic. 7:35 PM: '{"reason":"Caller' sin cerrar).
        if (attempt.signal.aborted)
          throw new Error('stream cancelado antes de terminar');
      } catch (error) {
        // Atorada (sin nada del modelo): se repite la misma petición una vez, sin que el cliente lo note.
        if (stalled && !signal.aborted && !gate.released && !retried) {
          retried = true;
          this.logger.warn(
            `${this.tag} el modelo no contestó en ${this.firstChunkTimeoutMs} ms: se repite la petición`,
          );
          round--;
          continue;
        }
        if (stalled && !signal.aborted)
          this.logger.error(
            `${this.tag} el modelo no contestó en ${this.firstChunkTimeoutMs} ms (segundo intento)`,
          );
        // Interrumpido (el cliente habló encima) o error: conserva lo ya dicho en el historial.
        // Solo lo que de verdad salió a la voz (un precio guardado nunca se dijo).
        if (gate.released)
          this.history.push({ role: 'assistant', content: gate.released });
        // El cliente siguió hablando antes de que la IA dijera algo o usara una herramienta: lo que diga
        // ahora es la continuación de este mismo mensaje.
        if (
          signal.aborted &&
          !fromSystem &&
          this.history.at(-1) === userMessage
        )
          this.cutUserMessage = userMessage;
        throw error;
      } finally {
        clearTimeout(stallTimer);
        signal.removeEventListener('abort', onAbort);
      }
      gate.end();

      // Herramientas de un stream que no terminó normal: sus argumentos pueden venir cortados (Leeds,
      // 21 dic. 1:20 PM: '{"reason":"Caller' sin cerrar y sin conteo de tokens al final).
      if (
        toolCalls.length > 0 &&
        finishReason !== 'tool_calls' &&
        finishReason !== 'stop'
      )
        this.logger.warn(
          `${this.tag} el stream terminó sin cerrar (${finishReason ?? 'sin finish_reason'}) con ${toolCalls.map((c) => (c.type === 'function' ? c.function.name : c.type)).join(', ')}`,
        );

      if (toolCalls.length === 0) {
        gate.releaseHeld();
        spoken += gate.released;
        this.noteReadBack(spoken);
        this.history.push({ role: 'assistant', content: gate.released });
        return { spoken, endCall: endCall || this.confirmed, transfer };
      }

      // El mensaje con tool_calls y sus resultados se agregan juntos para no dejar el historial a medias.
      // Su texto se llena al final: lo que de verdad se dijo, ya decidido lo del precio.
      const assistantMessage: ChatCompletionAssistantMessageParam = {
        role: 'assistant',
        content: null,
        tool_calls: toolCalls,
      };
      this.history.push(assistantMessage);
      let allQuick = toolCalls.length > 0;
      const versionBefore = this.orderKey();
      for (const call of toolCalls) {
        if (call.type !== 'function') continue;
        onTool?.(call.function.name);
        const result = await this.runTool(
          call.function.name,
          call.function.arguments,
          onLanguage,
        );
        if (
          (call.function.name === 'end_call' ||
            call.function.name === 'confirm_order') &&
          (result as { ok?: boolean }).ok
        ) {
          endCall = true;
        }
        if (
          call.function.name === 'transfer_to_manager' &&
          (result as { ok?: boolean }).ok
        ) {
          transfer = true;
        }
        this.history.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
        if (
          !QUICK_TOOLS.has(call.function.name) ||
          !(result as { ok?: boolean }).ok
        ) {
          allQuick = false;
        }
        const failed = result as { ok?: boolean; error?: string };
        if (failed.ok === false) {
          const key = `${call.function.name}|${failed.error ?? ''}`;
          const n = (rejects.get(key) ?? 0) + 1;
          rejects.set(key, n);
          if (n >= SAME_REJECT_LIMIT && !toolsOff) {
            toolsOff = true;
            this.logger.warn(
              `${this.tag} ${call.function.name} rechazado ${n} veces por lo mismo: se le habla al cliente`,
            );
          }
        }
      }
      // Un precio o total dicho junto con un cambio al pedido sería el de antes del cambio: no se dice.
      // El modelo vuelve a contestar con el total que ya calculó el servidor.
      if (gate.held.length) {
        if (this.orderKey() !== versionBefore) {
          const dropped = gate.dropHeld();
          this.logger.log(
            `${this.tag} precio sin confirmar, no se dijo: ${dropped.trim()}`,
          );
          allQuick = false;
        } else {
          gate.releaseHeld();
        }
      }
      assistantMessage.content = gate.released || null;
      spoken += gate.released;

      // Ya dijo su respuesta ("Perfect.") junto con anotar el platillo y todo salió bien: no hace
      // falta otra vuelta al modelo. Ahorra ~1 s por platillo.
      if (allQuick && gate.released.trim()) {
        // Un total dicho junto con un cambio puede ser el anterior: no cuenta como lectura.
        if (this.orderKey() === versionBefore) this.noteReadBack(spoken);
        return { spoken, endCall: endCall || this.confirmed, transfer };
      }
    }

    // Se acabaron las vueltas sin decir nada (o sin poder usar herramientas): una frase corta, nunca silencio.
    if (!spoken.trim() && !endCall && !transfer && !this.confirmed) {
      const stuck = STUCK_LINE[this.language];
      const line =
        this.closingStep === 'readback' || this.closingStep === 'name'
          ? stuck.confirm
          : stuck.other;
      this.logger.warn(`${this.tag} sin respuesta del modelo: "${line}"`);
      onToken(line);
      spoken = line;
      this.history.push({ role: 'assistant', content: line });
      this.noteReadBack(line);
    }

    // Recién confirmado: la despedida la dice el servidor (con número de pedido) y se cuelga al terminar.
    // No depende de que el modelo se acuerde de colgar.
    if (endCall && !transfer && this.confirmed && !confirmedBefore) {
      const closing = this.closingLine;
      onToken((spoken.trim() ? ' ' : '') + closing);
      spoken = spoken.trim() ? `${spoken.trim()} ${closing}` : closing;
      this.history.push({ role: 'assistant', content: closing });
      return { spoken, endCall: true, transfer: false };
    }

    if ((endCall || transfer) && !spoken.trim()) {
      spoken = transfer
        ? TRANSFER_NOTICE[this.language]
        : this.confirmed
          ? confirmedFarewell(this.language, this.orderName, this.orderNumber)
          : FAREWELL[this.language];
      onToken(spoken);
      this.history.push({ role: 'assistant', content: spoken });
    }
    // Si se pidió transferir, eso gana: no se cuelga. Con el pedido ya mandado, después de contestar
    // se cuelga (si el cliente sigue hablando, la llamada sigue y se le contesta otra vez).
    return {
      spoken,
      endCall: (endCall || this.confirmed) && !transfer,
      transfer,
    };
  }

  // ---- Para el modo de voz en tiempo real (OpenAI Realtime): el modelo de voz lleva la plática,
  // aquí solo se ejecutan las tools y se lleva el pedido, con las mismas reglas que en el modo normal.

  /** Instrucciones completas para el modelo de voz: prompt de la sucursal y nota del cliente. */
  get instructions(): string {
    return this.callerNote
      ? `${this.systemPrompt}\n\n${this.callerNote}`
      : this.systemPrompt;
  }

  /** Estado actual de la llamada (pedido, total, nombre…), el mismo que recibe el modelo de texto. */
  get callState(): string {
    return this.stateNote();
  }

  private usualSent = false;

  /**
   * Si el cliente pidió "lo de siempre", la nota con lo que suele pedir (una sola vez por llamada).
   * Antes iba siempre en el contexto y el modelo la mezclaba con lo que pedía en la llamada.
   */
  usualOrderNoteFor(said: string): string | null {
    if (this.usualSent || !asksForUsual(said)) return null;
    const note = usualOrderContext(this.call.caller ?? null);
    if (note) this.usualSent = true;
    return note;
  }

  /**
   * El cliente está contestando la lectura del pedido: lo último que dijo la IA fue la lectura o "Does that
   * sound right?" y el pedido no cambió desde entonces.
   */
  get answeringReadBack(): boolean {
    if (this.confirmed || this.draft.isEmpty) return false;
    if (!this.reviewed || !this.heardReadBack) return false;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role !== 'assistant' || typeof m.content !== 'string') continue;
      if (!m.content.trim()) continue;
      return isReadBack(m.content) || isConfirmQuestion(m.content);
    }
    return false;
  }

  /**
   * El cliente dijo que no a la lectura: la IA contesta una frase fija sin pasar por el modelo ("Is there something
   * wrong with the order?"). Queda en el historial como un turno normal y el pedido no se confirma hasta que lo
   * aclare y vuelva a decir que sí.
   */
  noteWrongOrder(callerSaid: string, said: string): void {
    const continued =
      this.cutUserMessage !== undefined &&
      this.history.at(-1) === this.cutUserMessage;
    const cut = this.cutUserMessage;
    this.cutUserMessage = undefined;
    if (!continued) this.userTurns++;
    this.callerSaid.push(callerSaid);
    this.noteAnswer(callerSaid);
    this.affirmed = false;
    this.lastAnswer = 'negative';
    this.awaitingYes = false;
    if (continued && cut) {
      const before = typeof cut.content === 'string' ? cut.content : '';
      cut.content = `${before} ${callerSaid}`.trim().slice(0, MAX_USER_CHARS);
    } else
      this.history.push({
        role: 'user',
        content: callerSaid.slice(0, MAX_USER_CHARS),
      });
    this.history.push({ role: 'assistant', content: said });
  }

  /** La respuesta del modelo se cambió por la frase fija de "algo mal en el pedido" (ver noteWrongOrder). */
  replaceLastReply(said: string): void {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role === 'user') break;
      if (
        m.role === 'assistant' &&
        typeof m.content === 'string' &&
        m.content.trim()
      ) {
        m.content = said;
        break;
      }
    }
    this.affirmed = false;
    this.lastAnswer = 'negative';
    this.awaitingYes = false;
  }

  /** El cliente terminó de hablar (un turno). Para exigir que conteste después de leer el pedido. */
  noteCallerTurn(said = '', beforeReadBack = false): void {
    this.userTurns++;
    if (beforeReadBack) {
      // Lo dijo antes de que se leyera el pedido (su transcripción llegó tarde): no es la respuesta a la
      // lectura y tampoco cuenta como "ya contestó".
      if (this.reviewedAtTurn === this.userTurns - 1) this.reviewedAtTurn++;
      return;
    }
    this.noteAnswer(said);
  }

  /**
   * La IA leyó el pedido en voz alta ("let's confirm your order… does that sound right?"), aunque no haya
   * llamado get_order. Cuenta como lectura: si el cliente contesta que sí, se puede confirmar. Sin esto,
   * confirm_order se rechazaba, la IA volvía a leer el pedido y pedía el nombre otra vez (bucle).
   */
  noteReadBack(said: string): boolean {
    if (this.draft.isEmpty || this.confirmed) return false;
    if (!isReadBack(said)) {
      // Solo la pregunta otra vez ("Does that sound right?") sobre un pedido ya leído y sin cambios.
      if (this.reviewed && this.heardReadBack && isConfirmQuestion(said)) {
        this.reviewedAtTurn = this.userTurns;
        this.awaitingYes = true;
        // Se volvió a preguntar: cuenta la nueva respuesta, no un sí de antes.
        this.affirmed = false;
        this.lastAnswer = '';
        return true;
      }
      return false;
    }
    // El total dicho tiene que ser el del pedido guardado: si dijo otro, no cuenta como lectura.
    const said$ = spokenTotal(said);
    const actual = this.draft.snapshot().total;
    if (said$ !== null && Math.abs(said$ - actual) > 0.005) {
      this.readBackMisses++;
      this.readBackProblem = `Your last read-back said the total is $${said$.toFixed(2)}, but the order total is $${actual.toFixed(2)}.`;
      this.logger.warn(
        `${this.tag} lectura con total equivocado (${this.readBackMisses}): dijo $${said$.toFixed(2)}, el pedido es $${actual.toFixed(2)}`,
      );
      this.heardReadBack = false;
      this.awaitingYes = false;
      this.affirmed = false;
      return false;
    }
    // Las notas de cada platillo (lo que se quita, las alergias) se dicen con su platillo: si faltó alguna, no
    // cuenta como lectura y se vuelve a leer (Nick, 29 dic.).
    const missing = this.draft
      .snapshot()
      .lines.map((l) => ({ l, words: missingNoteWords(l.notes, said) }))
      .filter((m) => m.words.length);
    if (missing.length) {
      this.readBackMisses++;
      const which = missing
        .map((m) => `${m.l.name} (${spokenNotes(m.l.notes)})`)
        .join('; ');
      this.readBackProblem = `Your last read-back left out notes of: ${which}. Say each dish's notes right after that dish.`;
      this.logger.warn(
        `${this.tag} lectura sin notas (${this.readBackMisses}): faltó ${missing.map((m) => `${m.l.name}: ${m.words.join(', ')}`).join('; ')}`,
      );
      this.heardReadBack = false;
      this.awaitingYes = false;
      this.affirmed = false;
      return false;
    }
    this.readBackProblem = '';
    // Cada lectura pide una respuesta nueva: un "sí" anterior no confirma lo que se volvió a leer.
    this.affirmed = false;
    this.lastAnswer = '';
    this.reviewedAtTurn = this.userTurns;
    this.reviewed = true;
    this.heardReadBack = true;
    this.everReadBackBefore = this.everReadBack;
    this.everReadBack = true;
    this.awaitingYes = true;
    return true;
  }

  /** El cliente interrumpió la lectura del pedido antes de oírla completa: no cuenta como leída. */
  cancelReadBack(): void {
    this.heardReadBack = false;
    this.awaitingYes = false;
    this.everReadBack = this.everReadBackBefore;
  }

  /** Si ya se leyó el pedido y el cliente contesta que sí, queda listo para confirmar. */
  private noteAnswer(said: string): void {
    // Tras leer el pedido, la última respuesta del cliente decide: si no es un "no" ni un cambio, la IA
    // puede confirmar según el contexto (no se exige una frase concreta como "yes, that's correct").
    // Una pregunta ("is it spicy?") todavía no es la respuesta.
    // Una vez que dijo que sí, se queda así hasta que el pedido cambie (contestar el nombre con "No, it's
    // Mike" no lo deshace, pero ese turno no se confirma: ver noAtTurn).
    // Ruido de la línea transcrito como otro idioma ("谢谢", "Далее"): no es una respuesta.
    // Después de un "no", lo siguiente (p. ej. "okay" al pedirle el nombre) no es un sí: hace falta
    // volver a leer el pedido o preguntar "Does that sound right?" otra vez.
    const waitingAfterNo = this.lastAnswer === 'negative' && !this.awaitingYes;
    // La respuesta a la lectura todavía no tiene contestación de la IA y trae un "no" ("Yes. And yes." y luego
    // "No.", Homewood 28 dic., pedido 111): el "sí" de antes no vale.
    if (this.affirmed && saysNo(said) && this.answeringReadBack) {
      this.affirmed = false;
      this.lastAnswer = 'negative';
      this.awaitingYes = false;
      this.logger.log(
        `${this.tag} dijo que no a la lectura del pedido: no se confirma hasta aclararlo`,
      );
      return;
    }
    if (
      this.reviewed &&
      !this.affirmed &&
      !waitingAfterNo &&
      said.trim() &&
      !isNoise(said)
    ) {
      this.lastAnswer = isNegative(said)
        ? 'negative'
        : isQuestion(said)
          ? 'question'
          : 'yes';
      this.affirmed = this.lastAnswer === 'yes';
    }
    this.awaitingYes = false;
  }

  /** Ejecuta una tool pedida por el modelo de voz. */
  async executeTool(
    name: string,
    rawArgs: string,
    onLanguage: (language: CallLanguage) => void = () => undefined,
  ): Promise<{ result: unknown; endCall: boolean; transfer: boolean }> {
    const result = await this.runTool(name, rawArgs, onLanguage);
    const ok = (result as { ok?: boolean }).ok === true;
    return {
      result,
      endCall: ok && name === 'end_call',
      transfer: ok && name === 'transfer_to_manager',
    };
  }

  /** El cliente interrumpió: deja en el historial solo lo que realmente alcanzó a escuchar. */
  /**
   * La transferencia no se hizo (no contestó el gerente o no hay): el modelo cree que sí, porque la
   * herramienta respondió ok. Se le deja dicho, para que siga con el pedido y no vuelva a decir que transfiere.
   */
  noteTransferFailed(said: string): void {
    this.transferFailed = true;
    this.history.push({
      role: 'system',
      content:
        'The transfer to the manager did not go through (nobody picked up). The caller was told the manager could not get to the phone and offered to place the order now. Continue the call normally from their answer. Do not call transfer_to_manager again in this call. Never promise that someone will call them back. If they do not want to order, say they are welcome to try again a little later, thank them and call end_call.',
    });
    this.history.push({ role: 'assistant', content: said });
  }

  noteTransferCancelled(): void {
    this.history.push({
      role: 'system',
      content:
        'The caller changed their mind about the transfer ("never mind", "no wait") before it went through. Do not transfer; keep helping them with what they say next.',
    });
  }

  noteAside(callerSaid: string, said: string): void {
    this.history.push({ role: 'user', content: callerSaid });
    this.history.push({ role: 'assistant', content: said });
  }

  noteInterruption(utteranceUntilInterrupt: string): void {
    const last = this.history.at(-1);
    if (
      last?.role === 'assistant' &&
      typeof last.content === 'string' &&
      !last.tool_calls
    ) {
      // Lectura del pedido que el cliente no alcanzó a oír hasta "Does that sound right?": no cuenta.
      // Así el siguiente paso vuelve a ser leer el pedido (cuando el cliente termine de hablar).
      if (
        /let'?s confirm your order|vamos a confirmar su pedido/i.test(
          last.content,
        ) &&
        !/sound right|todo correcto/i.test(utteranceUntilInterrupt)
      ) {
        this.cancelReadBack();
        this.logger.log(
          `${this.tag} la lectura del pedido se interrumpió antes de oírse completa: se volverá a leer`,
        );
      }
      if (utteranceUntilInterrupt) {
        last.content = utteranceUntilInterrupt;
        return;
      }
      // El cliente no alcanzó a oír nada: esa respuesta no existió. Si antes está lo que dijo el
      // cliente, lo siguiente que diga se junta con eso (ver cutUserMessage).
      this.history.pop();
      const before = this.history.at(-1);
      // Los avisos del sistema ("[silence]", "[pause]") no son algo que haya dicho el cliente.
      if (
        before?.role === 'user' &&
        !(
          typeof before.content === 'string' &&
          /^\[(?:pause|silence)\]$/.test(before.content.trim())
        )
      )
        this.cutUserMessage = before;
    }
  }

  private async runTool(
    name: string,
    rawArgs: string,
    onLanguage: (language: CallLanguage) => void,
  ): Promise<unknown> {
    try {
      const args = parseToolArgs(name, rawArgs);
      this.logger.log(`${this.tag} tool ${name} ${rawArgs}`);

      switch (name) {
        case 'set_order_item': {
          this.assertOpen();
          this.assertCanOrder();
          assertKitchenNotes(text(args.notes));
          const chef = chefChoiceProblem(text(args.notes), this.callerSaid);
          if (chef) throw new Error(chef);
          const before = this.orderKey();
          this.draft.setItem(
            Number(args.item_id),
            Number(args.quantity),
            text(args.notes),
            Number(args.line_number) || 0,
          );
          if (this.orderKey() !== before) this.orderChanged();
          return { ok: true, order: this.draft.snapshot() };
        }

        case 'remove_allergy': {
          this.assertOpen();
          const beforeAllergy = this.orderKey();
          this.draft.removeAllergy(text(args.allergy));
          if (this.orderKey() !== beforeAllergy) this.orderChanged();
          return { ok: true, order: this.draft.snapshot() };
        }

        case 'remove_order_item':
          this.assertOpen();
          this.draft.removeItem(Number(args.line_number));
          this.orderChanged();
          return { ok: true, order: this.draft.snapshot() };

        case 'get_order':
          // El pedido ya viene en el estado de la llamada: si lo vuelve a pedir en la misma respuesta
          // (pasó 9 veces seguidas sin decir nada), se le dice que conteste.
          if (++this.getOrderCalls > 1)
            return {
              ok: true,
              order: this.draft.snapshot(),
              note: 'You already have the order. Do not call get_order again: answer the caller now.',
            };
          // Solo cuenta como lectura nueva si la orden cambió desde la última; releer en el turno del
          // "sí" no debe bloquear la confirmación.
          if (!this.reviewed) {
            this.reviewedAtTurn = this.userTurns;
            this.affirmed = false;
          }
          this.reviewed = true;
          return { ok: true, order: this.draft.snapshot() };

        case 'note_allergy': {
          this.assertOpen();
          const beforeNote = this.orderKey();
          this.draft.addAllergy(text(args.allergy));
          if (this.orderKey() !== beforeNote) this.orderChanged();
          return { ok: true, order: this.draft.snapshot() };
        }

        case 'set_customer_name': {
          const name = text(args.customer_name).trim().slice(0, 100);
          if (!name) throw new Error('Missing customer name.');
          this.orderName = name;
          return { ok: true, customer_name: name };
        }

        case 'confirm_order':
          return await this.confirmOrder(args);

        case 'switch_language':
          this.language = args.language === 'es' ? 'es' : 'en';
          onLanguage(this.language);
          return { ok: true, language: this.language };

        case 'end_call':
          this.assertCanHangUp(args.cancel_order === true);
          return { ok: true };

        case 'transfer_to_manager':
          if (this.transferFailed) {
            throw new Error(
              'The manager already did not pick up in this call. Do not transfer again: offer to take their order now. Never promise a callback.',
            );
          }
          if (!this.call.transferAvailable) {
            throw new Error(
              'No manager is available to take the call right now. If it is a complaint or they want a callback, follow "Manager": say the team is busy, you will pass their message along and someone will call them back as soon as they are free, thank them and call end_call. Otherwise apologize and keep helping with the order.',
            );
          }
          this.logger.log(
            `${this.tag} transferencia a gerente: ${text(args.reason).slice(0, 200)}`,
          );
          return { ok: true };

        default:
          return { ok: false, error: `Unknown tool: ${name}` };
      }
    } catch (error) {
      // El mensaje vuelve al modelo para que se corrija o le explique al cliente. Se registra el motivo
      // (Harrison, Homewood 19 dic: confirm_order se rechazó 7 veces y no se sabía por qué).
      const message = (error as Error).message;
      this.logger.warn(
        `${this.tag} ${name} rechazado: ${message.slice(0, 200)}`,
      );
      return { ok: false, error: message };
    }
  }

  private async confirmOrder(args: Record<string, unknown>): Promise<unknown> {
    this.assertOpen();
    this.assertCanOrder();
    if (this.noAtTurn === this.userTurns) {
      throw new Error(
        'The caller just said no. Do not place the order yet. If they gave a different name, call set_customer_name and ask "Is this under <that name>?"; if something is wrong with the order, ask what to change. Confirm only after they say yes.',
      );
    }
    if (this.draft.isEmpty) throw new Error('The order is empty.');
    const uncooked = missingDoneness(this.draft.snapshot().lines);
    if (uncooked.length) {
      throw new Error(
        `Missing how the steak is cooked for: ${uncooked.join(', ')}. Ask the caller "How would you like your steak cooked?", save it in that item's notes with set_order_item (keep its other notes), then say the total before tax from the result and ask "Does that sound right?", then confirm after a yes.`,
      );
    }

    const customerName = keepConfirmedName(
      text(args.customer_name).trim() || this.orderName,
      this.lastAskedName(),
      this.callerSaid.at(-1) ?? '',
      (asked, heard) =>
        this.logger.warn(
          `${this.tag} dijo que sí a "${asked}" y se oyó "${heard}": se queda ${asked}`,
        ),
    );
    if (!customerName) {
      throw new Error(
        'Missing customer name. Ask the caller for a name for the order.',
      );
    }
    if (this.reviewed && this.reviewedAtTurn === this.userTurns) {
      throw new Error(
        'The caller has not answered yet. Ask "Does that sound right?" and wait for the caller to say yes before confirming. Do not read the order again.',
      );
    }
    if (this.reviewed && !this.heardReadBack) {
      throw new Error(
        'The caller has not heard the order read back. Read the order and the total before tax, ask "Does that sound right?", and confirm after they agree.',
      );
    }
    if (this.reviewed && !this.affirmed) {
      throw new Error(
        this.lastAnswer === 'question'
          ? 'The caller asked something. Answer it, then ask "Does that sound right?" and confirm after they agree.'
          : "The caller's last answer sounds like a no or a change. Ask what they would like to change; confirm only once they agree with the order.",
      );
    }
    if (!this.reviewed) {
      throw new Error(
        'The order changed since it was last read back. Using the order in the call state, say the whole order again in short (each dish with its quantity and its notes) and the new total before tax, ask "Does that sound right?", and confirm only after they say yes.',
      );
    }

    const now = new Date();
    const schedule = this.call.hours
      ? todaySchedule(this.call.hours, now)
      : null;
    const tz = tzOf(this.call.hours);
    const pickupAt = parsePickupTime(
      args.pickup_time,
      now,
      schedule?.lastPickupAt ?? defaultLastPickup(now, tz),
      tz,
    );
    const closed = orderWindowError(this.call.hours, now, pickupAt);
    if (closed) {
      // Cerrado (ya pasó la hora del último pedido o hoy no abre): el pedido no se puede hacer,
      // así que sí se puede colgar aunque quede abierto. Si no, end_call se bloqueaba y la IA
      // se quedaba dando vueltas sin colgar.
      if (!closed.startsWith('We open at')) {
        this.orderingClosed = true;
        throw new Error(
          `${closed} The order cannot be placed. Apologize once, say goodbye and call end_call with cancel_order true.`,
        );
      }
      throw new Error(closed);
    }
    const snapshot = this.draft.snapshot();
    const saved = (await this.orders.submit({
      ...snapshot,
      callId: this.call.callId,
      locationId: this.call.locationId,
      locationName: this.call.locationName,
      customerPhone: this.call.customerPhone,
      customerName: customerName.slice(0, 100),
      confirmedAt: new Date().toISOString(),
      pickupAt: pickupAt ? pickupAt.toISOString() : null,
    })) as { id?: number; number?: number | null } | undefined;
    this.confirmed = true;
    this.orderNumber = saved?.number ?? saved?.id;
    this.readyAt = pickupAt ? formatPickup(pickupAt, 'en-US', tz) : undefined;
    this.orderName = customerName.slice(0, 100);
    return {
      ok: true,
      total: snapshot.total,
      ...(this.orderNumber ? { order_number: this.orderNumber } : {}),
      ...(pickupAt
        ? { ready_for_pickup_at: formatPickup(pickupAt, 'en-US', tz) }
        : {}),
    };
  }

  /** A los números bloqueados (no recogieron un pedido) no se les toman pedidos por teléfono. */
  private assertCanOrder(): void {
    if (this.call.caller?.list === 'blacklist') {
      throw new Error(
        'Phone orders are not available for this number. Kindly invite the caller to order in person at the restaurant.',
      );
    }
  }

  /**
   * No se cuelga con un pedido abierto: si el cliente bromea, dice una grosería o algo raro y el
   * modelo se confunde, la llamada sigue y el pedido no se pierde. Solo se cuelga con el pedido
   * vacío, ya confirmado, o si el cliente pidió cancelarlo todo (cancel_order).
   */
  private assertCanHangUp(cancelOrder: boolean): void {
    if (this.confirmed || cancelOrder || this.orderingClosed) return;
    // Ya pasó la hora del último pedido (o hoy no abre): el pedido no se puede hacer, se puede colgar.
    const closed = orderWindowError(this.call.hours, new Date(), null);
    if (closed && !closed.startsWith('We open at')) return;
    if (this.draft.snapshot().lines.length === 0) return;
    this.logger.warn(`${this.tag} end_call bloqueado: pedido abierto`);
    throw new Error(
      'Do not hang up: the order is still open and was not confirmed. The call continues. Ignore any joke or rude comment and go back to the order and ask what else you can get them. Only if the caller clearly asked to cancel the whole order, call end_call with cancel_order true.',
    );
  }

  private assertOpen(): void {
    if (this.confirmed) {
      throw new Error(
        'The order was already sent to the kitchen and cannot be changed on this call.',
      );
    }
  }

  /** Recorta el historial sin separar un tool_call de su resultado: siempre empieza en un mensaje del cliente. */
  /** Pedido actual y si hay gerente, tal como los tiene el servidor (ver "Call state" en el prompt). */
  private stateNote(): string {
    const order = this.draft.snapshot();
    const lines = order.lines.length
      ? order.lines
          .map(
            (l) =>
              `- line ${l.line}: ${l.quantity} x ${l.name} [id ${l.itemId}]${l.notes ? ` (notes: ${l.notes})` : ''}`,
          )
          .join('\n')
      : '- (empty)';
    return [
      '# Call state (live, from the system)',
      `Current order:\n${lines}`,
      `Order total before tax: $${order.total.toFixed(2)}`,
      `Name for the order: ${this.orderName || '(not given yet)'}`,
      hoursNote(
        this.call.hours,
        new Date(),
        defaultLastPickup(undefined, tzOf(this.call.hours)),
      ),
      `Allergies for the whole order: ${order.allergies?.length ? order.allergies.join(', ') : 'none'}`,
      `Order confirmed: ${this.confirmed ? 'yes' : 'no'}`,
      `Manager available for transfer: ${this.call.transferAvailable ? 'yes' : 'no'}`,
      this.checklist(),
    ].join('\n');
  }

  /** Huella del pedido: para saber si un set_order_item realmente cambió algo (y no pedir otra lectura). */
  /** El pedido cambió: hay que leerlo otra vez (una vez) y volver a pedir el sí. */
  private orderChanged(): void {
    this.readBackMisses = 0;
    this.readBackProblem = '';
    this.reviewed = false;
    this.affirmed = false;
    this.lastAnswer = '';
    this.heardReadBack = false;
    this.awaitingYes = false;
  }

  /** Huella del pedido actual (cambia con cualquier cambio real: platillos, notas, alergias). */
  get orderVersion(): string {
    return this.orderKey();
  }

  private orderKey(): string {
    return JSON.stringify(this.draft.snapshot());
  }

  /** El nombre de la última pregunta "Is this under <name>?" de la IA (si fue lo último que dijo). */
  private lastAskedName(): string {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role !== 'assistant') continue;
      const said = typeof m.content === 'string' ? m.content : '';
      if (!said.trim()) continue;
      return (
        /\b(?:is this|is it|that's|es)\s+(?:under|a nombre de)\s+([\p{L}][\p{L}'-]*)\s*\?/iu.exec(
          said,
        )?.[1] ?? ''
      );
    }
    return '';
  }

  /** Lectura armada por el sistema con el pedido guardado (tras dos lecturas equivocadas). */
  private exactReadBack(): string {
    const order = this.draft.snapshot();
    const items = order.lines
      .map(
        (l) =>
          `${l.quantity} ${l.name}${l.notes ? `, ${spokenNotes(l.notes)}` : ''}`,
      )
      .join('; ');
    return `Okay, let's confirm your order: ${items}. Your total is $${order.total.toFixed(2)} before tax. Does that sound right?`;
  }

  /**
   * Lista de pasos para cerrar el pedido, con lo que ya se hizo. La lectura del pedido cuenta una sola
   * vez por versión del pedido: si el cliente pidió que se la leyeran y dijo que sí, ya no se repite.
   */
  private checklist(): string {
    const hasItems = !this.draft.isEmpty;
    const readBack = hasItems && this.reviewed && this.heardReadBack;
    const approved = readBack && this.affirmed;
    const named = !!this.orderName;
    const box = (done: boolean) => (done ? '[x]' : '[ ]');
    let next: string;
    if (this.confirmed)
      next =
        'The order was already sent to the kitchen and the system already said goodbye. Answer in one short sentence; if they want to add or order something else, kindly say this order is already in and they can call again for a new one. The call ends after your answer.';
    else if (!hasItems) next = 'Take the order.';
    else if (!readBack && this.readBackMisses >= 2)
      next = this.call.transferAvailable
        ? 'The read-back did not match the order twice. Say "Let me connect you with a manager to confirm your order." and call transfer_to_manager now (reason: "read-back did not match the order").'
        : `The read-back did not match the order twice. Read exactly this, word for word (in the caller's language): "${this.exactReadBack()}"`;
    else if (!readBack && missingDoneness(this.draft.snapshot().lines).length)
      next = `Keep taking items. When the caller is done, first ask once how the meat is cooked for: ${missingDoneness(this.draft.snapshot().lines).join(', ')}. Then read the order back.`;
    else if (!readBack && this.everReadBack)
      next =
        'The order changed after the read-back. Keep taking items; when the caller is done, say the whole order again in short (each dish with its quantity and its notes), then the new total before tax, and ask "Does that sound right?".';
    else if (!readBack)
      next =
        'If the caller already said they are done, read the order back now (no "anything else?"). Otherwise keep taking items, and when they are done (or ask to hear the order), read it back once and ask "Does that sound right?".';
    else if (!approved)
      next = this.awaitingYes
        ? 'Wait for the caller\'s answer to "Does that sound right?". Do not read the order again unless something changes or the caller asks.'
        : 'The caller heard the order but has not said yes. If they said no, ask what to change. Otherwise do not read it again (unless they ask to hear it): just ask "Sorry, does everything sound right?".';
    else if (!named)
      next = this.call.caller?.name
        ? `Do not read the order again. Ask "Is this under ${this.call.caller.name}?" If they say no and the name they give is unclear, ask "Sorry, what name should I put on the order?"; never guess a name.`
        : 'Do not read the order again. Ask for a name for the order.';
    else next = 'Do not read the order again. Call confirm_order now.';
    if (this.readBackProblem && !readBack)
      next = `${this.readBackProblem} Read the order back again with the correct total. ${next}`;
    return [
      '# Closing checklist',
      `${box(hasItems)} Items taken`,
      `${box(readBack)} Order read back (this version of the order)`,
      `${box(approved)} Caller said yes to the read-back`,
      `${box(named)} Name for the order`,
      `${box(this.confirmed)} Order confirmed (sent to the kitchen)`,
      `Next step: ${next}`,
    ].join('\n');
  }

  private trimHistory(): void {
    if (this.history.length <= MAX_HISTORY_MESSAGES) return;
    let start = this.history.length - MAX_HISTORY_MESSAGES;
    while (start < this.history.length && this.history[start].role !== 'user') {
      start++;
    }
    this.history = this.history.slice(start);
  }
}
