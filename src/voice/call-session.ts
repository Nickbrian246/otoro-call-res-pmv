import type {
  CallContext,
  CallLanguage,
  ReplyHandlers,
  ReplyResult,
  TurnKind,
} from '../ai/conversation';
import type { VoiceLanguageConfig } from '../config/env';
import type { CallCommands } from '../telnyx/call-commands';
import { encodeClientState } from '../telnyx/client-state';
import { SentenceChunker } from './sentence-chunker';

const APOLOGY: Record<CallLanguage, string> = {
  en: 'Sorry, I had a technical problem. Could you say that again, please?',
  es: 'Disculpe, tuve un problema técnico. ¿Me puede repetir lo que dijo, por favor?',
};

/** Silencio del cliente antes de hacerle una pregunta (no se le pregunta encima). */
export const QUESTION_WAIT_MS = 1_500;

/** Una frase que le pregunta algo al cliente (no cuenta "anything else?", que es para seguir pidiendo). */
export function isQuestion(sentence: string): boolean {
  return /[?¿]/.test(sentence) && !asksAnythingElse(sentence);
}

/** Silencio que se espera antes de "Anything else?" mientras el cliente va pidiendo. */
export const ORDERING_SILENCE_MS = 6_000;

/** "Mm-hm." / "Ajá.": la IA solo indica que sigue escuchando. */
export function isListeningAck(spoken: string): boolean {
  return /^\s*(?:mm-?hm+|uh-?huh|aj[aá]|uj[uú])[.!]?\s*$/i.test(spoken);
}

/** Lo que dijo la IA es la pregunta corta de seguir pidiendo ("Perfect, anything else?"). */
export function asksAnythingElse(spoken: string): boolean {
  return /anything else|what else|go ahead|algo m[aá]s/i.test(spoken);
}

/** Tope para esperar el resultado de la detección de contestadora tras contestar el gerente. */
const AMD_WAIT_MS = 6_000;

/**
 * El gerente no contestó (o no hay a quién transferir): solo se disculpa, dice que el gerente no pudo atender (no "ocupado"
 * ni "no disponible", decisión de Nick 23 dic.; texto del 27 dic.) y ofrece tomar el pedido. Sin prometer que le llamen (decisión de Nick, 23 dic.: el cliente ya viene molesto).
 * Si cuelga sin pedido, queda en Missed Orders con el aviso TRANSFER_UNANSWERED_HEADLINE.
 */
export const TRANSFER_FAILED: Record<CallLanguage, string> = {
  en: "It looks like our manager couldn't get to the phone in time, but I'd be happy to take your order if you'd like.",
  es: 'Parece que nuestro gerente no alcanzó a contestar a tiempo, pero con gusto le tomo su pedido si gusta.',
};

/**
 * El cliente se arrepiente de la transferencia ya pedida ("never mind", "no wait"). Es lo único que se escucha
 * mientras se transfiere (decisión de Nick, 22 dic, tras Leeds 21 dic. 1:20 PM).
 */
export function cancelsTransfer(text: string): boolean {
  return /\b(?:never ?mind|no,? wait|wait,? no|cancel (?:it|that|the transfer)|don'?t transfer|i'?ll (?:just )?order|no,? espere?|mejor no|olv[ií]d[ae]lo|cancel[ae]l?o?)\b/i.test(
    text,
  );
}

/** Espera tras la despedida antes de colgar (si el cliente habla, no se cuelga). */
const HANGUP_GRACE_MS = 2_000;

/** Despedida cuando nadie habla y el pedido sigue vacío. */
const NO_ANSWER_FAREWELL: Record<CallLanguage, string> = {
  en: "I can't hear anyone on the line. Please call us back anytime. Goodbye!",
  es: 'No escucho a nadie en la línea. Llámenos de nuevo cuando guste. ¡Hasta luego!',
};

/** Tras dos "Are you still there?" sin respuesta, si hay gerente, se le pasa la llamada en vez de colgar. */
const NO_ANSWER_TRANSFER: Record<CallLanguage, string> = {
  en: "It seems we're having trouble hearing each other. I'm transferring you to a manager now, one moment please.",
  es: 'Parece que no nos estamos escuchando bien. Le comunico con un gerente, un momento por favor.',
};

/** Lo que la sesión necesita de la conversación con la IA (ver ai/conversation.ts). */
export interface ConversationLike {
  language: CallLanguage;
  /** true si el pedido ya tiene platillos. */
  readonly hasItems?: boolean;
  /** El pedido ya se confirmó (se mandó a cocina): al terminar la despedida se cuelga sí o sí. */
  readonly orderConfirmed?: boolean;
  /** Pedido sin confirmar, para el log si la llamada se corta. */
  readonly openOrderSummary?: string;
  /** El cliente interrumpió: deja en el historial solo lo que alcanzó a oír. */
  noteInterruption?(heard: string): void;
  /** La transferencia al gerente no se pudo: queda en el historial lo que se le dijo al cliente. */
  noteTransferFailed?(said: string): void;
  /** El cliente se arrepintió de la transferencia antes de que se mandara. */
  noteTransferCancelled?(): void;
  /** "Hello?" del cliente contestado con una frase fija: queda en el historial para que la IA no lo repita. */
  noteAside?(callerSaid: string, said: string): void;
  /** Calienta la caché del modelo mientras suena el saludo (la primera respuesta sale más rápido). */
  warmUp?(): void;
  /** Paso del cierre del pedido (Conversation.closingStep): decide la frase de relleno al confirmar. */
  readonly closingStep?: 'ordering' | 'readback' | 'name' | 'done';
  /** Nombre del platillo si lo que dijo el cliente lo nombra tal cual (uno solo); si no, undefined. */
  matchItem?(text: string): string | undefined;
  /** Prueba (CallSessionDeps.experiment): ¿le habla a otra persona y no a la IA? (modelo chico). */
  isAside?(text: string, signal: AbortSignal): Promise<boolean>;
  /** ¿Lo que dijo el cliente pone a trabajar a la IA (pedido o pregunta)? Para "Still working on it.". */
  classifyTurn?(userText: string, signal: AbortSignal): Promise<TurnKind>;
  reply(
    userText: string,
    handlers: ReplyHandlers,
    signal: AbortSignal,
  ): Promise<ReplyResult>;
}

export interface CallSessionDeps {
  commands: CallCommands;
  /** La sucursal ya la eligió quien crea la sesión (por el número marcado). */
  startConversation: (
    call: Omit<CallContext, 'locationId'>,
  ) => Promise<ConversationLike>;
  greeting: string;
  /** Motor de supresión de ruido para el audio del cliente (Krisp…); sin valor, no se activa. */
  noiseSuppression?: string;
  /** Ajustes del motor (NOISE_SUPPRESSION_CONFIG, JSON): p. ej. {"family":"quail","enhancement_level":0.5}. */
  noiseSuppressionConfig?: Record<string, unknown>;
  /** Esta llamada se está grabando: se detiene la grabación antes de transferir al gerente. */
  recording?: boolean;
  /** Detección de contestadora al transferir al gerente; sin valor = no se pide. */
  transferAmd?: 'detect' | 'premium';
  voice: Record<CallLanguage, VoiceLanguageConfig>;
  stt: {
    engine: string;
    model: string;
    utteranceEndMs?: number;
    /** Palabras a reconocer mejor (nombres del menú). */
    keyterms?: () => Promise<string[]>;
  };
  /**
   * Espera (ms) sin que llegue nada del cliente antes de contestar. Deepgram parte una frase en
   * varios "finales" ("Can I get," … "a steak and shrimp"): se juntan hasta que de verdad se calle.
   */
  replyDelayMs?: number;
  /** Colgar no antes de la hora estimada en que termina la despedida (producción: true). */
  guardSpeechEnd?: boolean;
  /** Ver THINKING_ACK_MS (las pruebas lo prenden). */
  thinkingAckMs?: number;
  /** Espera tras la frase fija de "frase suelta" antes de preguntar si quiere ordenar (LOOSE_CHECK_MS). */
  looseCheckMs?: number;
  /** Silencio del cliente (ms) tras el que la IA hace una última pregunta ("Anything else?"). 0 = nunca. */
  silenceMs?: number;
  /** Espera (ms) tras la despedida antes de colgar; si el cliente habla, no se cuelga. */
  hangupGraceMs?: number;
  /** Pausa corta (ms) tras un "Perfect." antes de preguntar "Anything else?". 0 = nunca. */
  pauseMs?: number;
  /** Teléfono del gerente al que se transfiere, o null si no hay ninguno activo. */
  transferTarget: () => Promise<string | null>;
  /** El gerente no contestó: la llamada, si termina sin pedido, sale en Missed Orders con aviso. */
  onTransferUnanswered?: () => void;
  /** Volvió a marcar tras una llamada sin pedido: se le dice CALLBACK_GREETING y se transfiere al gerente. */
  directToManager?: boolean;
  /**
   * Prueba por sucursal (CALL_EXPERIMENT_LOCATIONS, hoy solo Tuscaloosa, 28 dic.): apertura "Yes! Go ahead." /
   * "Yes I'm ready!", se ignora lo que el cliente le dice a otra persona, 12 s tras "one second", el modelo
   * arranca durante la espera y el relleno solo si el modelo tarda (ver EXPERIMENT_*).
   */
  experiment?: boolean;
  log: (message: string) => void;
  error: (message: string) => void;
}

export interface CallInfo {
  callControlId: string;
  /** Teléfono del cliente. */
  from: string;
  /** Nuestro número de Telnyx. */
  to: string;
}

/** Estado que viaja en client_state de la pierna del gerente para reconocerla en sus webhooks. */
export interface TransferLegState {
  transferOf: string;
  /**
   * Número de intento de transferencia de esta llamada. Un webhook de una pierna vieja (otro intento) no
   * cuenta para el intento actual: Leeds, 21 dic. 1:20 PM, la pierna cancelada de un intento anterior se
   * tomó como "el gerente no contestó" y se le dijo al cliente que le regresábamos la llamada.
   */
  attempt?: number;
}

/**
 * Una llamada atendida por la IA con Telnyx Call Control:
 * Telnyx transcribe al cliente (call.transcription) y nosotros respondemos con comandos speak.
 * Todo el menú, la orden y la IA viven aquí; Telnyx solo pone la voz y el oído.
 */
/** Lo que recibe la IA cuando el cliente se queda callado (ver "Silence" en ai/prompt.ts). */
export const SILENCE_MARK = '[silence]';

/** Lo que oye quien vuelve a marcar tras una llamada sin pedido, antes de pasar con el gerente. */
export const CALLBACK_GREETING =
  'Transferring you to the manager, thank you for calling back.';
/** Lo que recibe la IA tras una pausa corta después de confirmar un platillo sin preguntar nada. */
export const PAUSE_MARK = '[pause]';

/** Acuse corto (hasta 10 palabras) que no es pregunta: "Perfect, two California Rolls.". */
/** Respuesta corta (hasta 4 palabras) que no es pregunta: "Perfect.", "Sure thing!", "Perfecto.". */
export function isShortAck(spoken: string): boolean {
  const t = spoken.trim();
  return !!t && !/[?¿]/.test(t) && t.split(/\s+/).length <= 10;
}

/** Muletillas de cuando alguien piensa en voz alta. */
const FILLER =
  /^(?:u+h+|u+m+|h?m+|e+h+|a+h+|e+r+|e+m+|e+|a+|o+h+|que|este|like)$/i;
export function isFiller(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[^a-záéíóúñ\s]/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length > 0 && words.every((w) => FILLER.test(w));
}

/** Frases con las que el cliente solo revisa si hay alguien ("Hello?", "Can you hear me?", "¿Bueno?"). */
const HELLO_PHRASES = [
  'hello',
  'helo',
  'hi',
  'hey',
  'are you still there',
  'are you there',
  'you there',
  'anybody there',
  'anyone there',
  'is anybody there',
  'is anyone there',
  'can you hear me',
  'could you hear me',
  'do you hear me',
  "who's this",
  'whos this',
  'who is this',
  'hola',
  'bueno',
  'oiga',
  'me escucha',
  'me oye',
  'hay alguien',
];
const HELLO_LEAD = new Set([
  'yes',
  'yeah',
  'yep',
  'si',
  'sí',
  'uh',
  'um',
  'oh',
]);

/**
 * El cliente solo dijo "Hello?" / "Are you there?" / "Can you hear me?" (o varias seguidas, o con un
 * "yes" delante). "Hello, can I get a steak bowl" NO: eso es un pedido y va a la IA como siempre.
 */
export function isHello(text: string): boolean {
  let t = text
    .toLowerCase()
    .replace(/[¿¡?!.,;:"]/g, ' ')
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return false;
  const words = t.split(' ');
  while (words.length && HELLO_LEAD.has(words[0])) words.shift();
  t = words.join(' ');
  let matched = false;
  for (;;) {
    const hit = HELLO_PHRASES.find((p) => t === p || t.startsWith(`${p} `));
    if (!hit) break;
    matched = true;
    t = t.slice(hit.length).trim();
    if (!t) break;
  }
  return matched && !t;
}

/**
 * Apertura sin pedido: "Can I place an order?", "I have an order for pickup", "To go order.", "Can you take my
 * order?", "Takeout." Solo palabras de apertura, nada del menú. La contesta la "IA chica" (frase fija, sin el
 * modelo grande): en las llamadas del 18 dic cada apertura disparaba al modelo, el cliente la repetía encima y
 * llegaban ráfagas de "What can I get started for you?" hasta que pedía un humano (Nick, 18 dic).
 */
const OPENER_WORDS = new Set(
  (
    'yes yeah yep hi hello hey um uh oh ok okay so well good evening afternoon morning there ' +
    "can could may i we you i'd id i'm im we'd i'll would like to want wanna need needs gonna going " +
    'trying calling just quick quickly place make do put in get have got start take a an the my me ' +
    "for this is it's its order orders ordering pickup pick up go togo to-go takeout take-out out " +
    'carry carryout carry-out phone please ' +
    // español
    'si sí hola buenas tardes noches dias días quiero quisiera puedo podría hacer un una pedido orden ' +
    'ordenar para llevar recoger levantar'
  ).split(' '),
);
const OPENER_KEY =
  /\b(order|orders|ordering|pickup|pick up|to go|togo|to-go|takeout|take out|take-out|carry ?out|carry-out|pedido|orden|ordenar|para llevar)\b/;
const NOT_OPENER_QUESTION =
  /^(do|does|are|is|what|how|when|where|why|which|y'?all|you all)\b/;
export function isOpener(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[¿¡?!.,;:"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || !OPENER_KEY.test(t)) return false;
  const words = t.split(' ');
  while (
    words.length &&
    /^(yes|yeah|hi|hello|hey|um|uh|oh|ok|okay|so|well|si|sí|hola)$/.test(
      words[0],
    )
  )
    words.shift();
  if (NOT_OPENER_QUESTION.test(words.join(' '))) return false;
  return (
    words.length > 0 &&
    words.length <= 14 &&
    words.every((w) => OPENER_WORDS.has(w))
  );
}
/** Lo que contesta la IA chica a la apertura: corto, una sola vez, y se le deja pedir. */
export const OPENER_GO_AHEAD: Record<CallLanguage, string> = {
  en: 'Sure, go ahead.',
  es: 'Claro, adelante.',
};
/**
 * Prueba (Tuscaloosa, 28 dic.): apertura sin comas (la pausa de la coma hace creer al cliente que la IA ya
 * terminó, empieza a pedir y se enciman: ráfagas). La segunda vez que pregunta si puede pedir: "Yes I'm ready!"
 * (Leeds, 28 dic. 12:09: a la segunda apertura la IA se quedó callada 6 s y el cliente colgó).
 */
export const EXPERIMENT_OPENER: Record<CallLanguage, [string, string]> = {
  en: ['Yes! Go ahead.', "Yes I'm ready!"],
  es: ['¡Claro que sí!', '¡Sí estoy lista!'],
};
/** Prueba: tras "one second" / "hold on" se le dan 12 s antes de volver a preguntar (Leeds, 28 dic. 12:09). */
export const HOLD_ON_WAIT_MS = 12_000;
export function isHoldOn(text: string): boolean {
  return /\b(one sec(ond)?|hold on|give me a (sec(ond)?|minute|moment)|just a (sec(ond)?|minute|moment)|wait a (sec(ond)?|minute)|un (segundo|segundito|momento|momentito)|esp[eé]r(e|a)me)\b/i.test(
    text,
  );
}
/** Prueba: espera antes de contestar (antes 800 ms) y relleno solo si el modelo tarda más que esto. */
export const EXPERIMENT_REPLY_DELAY_MS = 400;
export const EXPERIMENT_THINKING_ACK_MS = 1_500;
/**
 * Pregunta sobre el menú, no pedido: "Does it come with noodles?", "Is the salmon fresh?", "What comes with the
 * combo?". "Can I get…?" sí es pedido (prueba del 19 dic: el relleno dijo "Noodles, writing that down.").
 */
export function isMenuQuestion(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/^(?:and|so|oh|okay|ok|um|uh|yeah|yes|also|hi|hello)[,.\s]+/g, '');
  return (
    /^(?:do|does|did|is|are|was|were|what|which|how|when|where|why|who|y'?all)\b/.test(
      t,
    ) ||
    /\b(?:come with|comes with|came with|have any|is there|are there|how much|what kind|what's in)\b/.test(
      t,
    )
  );
}
/** Tope de espera por voz continua (audio): ruido constante o línea mala no pueden dejar muda a la IA.
 * 4 s (antes 12): prueba del 19 dic 03:05 con mala señal, esperó 8.3 s para contestar. */
export const VOICE_HOLD_MAX_MS = 4_000;
/**
 * Red de seguridad con Deepgram: si el audio dice "está hablando" pero en este tiempo no llegó ninguna palabra
 * (ni parcial), ese sonido deja de detener respuestas. Leeds, 27 dic. 4:28 PM: un pitido de 1,950 Hz se tomó
 * como voz y la pregunta del nombre salió 10 s tarde; el cliente colgó.
 */
export const VOICE_NO_WORDS_MAX_MS = 5_000;
/**
 * La respuesta ya está lista pero su primera frase sigue detenida (esperando silencio o a que se calle el
 * cliente): a los 2 s suena una frase de relleno para que no haya silencio muerto (Leeds, 27 dic.).
 */
export const HELD_REPLY_FILLER_MS = 2_000;
/** Relleno neutro para una respuesta detenida que no es del cierre del pedido. */
export const HELD_LINE: Record<CallLanguage, string> = {
  en: 'One moment, please.',
  es: 'Un momento, por favor.',
};
/** Preguntas: la frase de relleno solo si el modelo tarda más de esto (las preguntas salen rápido). */
export const QUESTION_ACK_MS = 1_200;
/** La misma pregunta dentro de este tiempo no se repite entera: se pide que lo repita (SAY_AGAIN). */
export const REPEAT_QUESTION_MS = 8_000;
/**
 * Antes de "Sorry, could you repeat that?" el cliente debe llevar esto callado: si sigue hablando se le deja
 * terminar (cada palabra reinicia la espera, y si habla de nuevo la respuesta se cancela y se vuelve a pensar).
 */
export const REPEAT_QUESTION_QUIET_MS = 1_000;
export const SAY_AGAIN: Record<CallLanguage, string> = {
  en: 'Sorry, could you repeat that?',
  es: 'Perdón, ¿me lo puede repetir?',
};
const QUESTION_STOPWORDS = new Set(
  'did you mean was that the and for would like can get any are was were sorry just okay this that what which one'.split(
    ' ',
  ),
);
export function sameQuestion(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const words = (t: string) =>
    new Set(
      t
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !QUESTION_STOPWORDS.has(w)),
    );
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / new Set([...x, ...y]).size >= 0.6;
}
/** Lo que sigue a la apertura dentro de este tiempo y es solo cortesía ("Please.", "Thank you.") no se contesta. */
export const OPENER_TAIL_MS = 6_000;
export function isOpenerTail(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[^\p{L}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(please|thank you|thanks|thank you so much|okay|ok|yes|yeah|yep|sure|alright|all right|great|cool|por favor|gracias|s[ií]|bueno)( please| thanks| thank you)?$/u.test(
    t,
  );
}
/**
 * Antes de contestar la apertura, el cliente debe llevar esto callado ("Yes, I wanna order… the chicken…"). La
 * transcripción del que sigue hablando llega ~1 s tarde: con 0.9 s el "Sure, go ahead." le caía encima a quien
 * siguió pidiendo sin pausa (prueba del 19 dic, 00:33). Si habla en ese tiempo, la IA chica no entra.
 */
export const OPENER_QUIET_MS = 2_000;
/**
 * Saludo: lo que entra mientras suena (y poco después) de 1-2 palabras sin ser apertura ni "Hello?" es casi
 * siempre ruido de fondo mal transcrito ("We", "I'm…", "It's virus.", "Texas State."): no se contesta
 * (auditoría del 18 dic: la IA le contestaba al ruido y el cliente ya no entendía nada).
 */
export const GREETING_TAIL_MS = 2_500;
export function isGreetingNoise(text: string): boolean {
  const t = text.trim();
  if (!t || isHello(t) || isOpener(t)) return false;
  return t.split(/\s+/).length <= 2;
}

/** Última pregunta de lo que dijo la IA ("…anything else?"), para repetirla tras un "Hello?". */
export function lastQuestionOf(spoken: string): string | undefined {
  const parts = spoken.match(/[^.!?¿]*\?/g);
  const q = parts?.at(-1)?.trim();
  return q || undefined;
}

/** Contestación fija a "Hello?" (sin esperar al modelo). */
const HELLO_BACK: Record<CallLanguage, string> = {
  en: "Yes, I'm here!",
  es: 'Sí, aquí estoy.',
};
const HELLO_GO_AHEAD: Record<CallLanguage, string> = {
  en: 'Go ahead.',
  es: 'Adelante.',
};
/** "Hello?" antes de que la IA haya contestado algo (justo después del saludo). */
const HELLO_START: Record<CallLanguage, string> = {
  en: 'Hi! What can I get started for you?',
  es: '¡Hola! ¿Qué le puedo preparar?',
};
/** Si lo nuestro terminó de sonar hace menos de esto, el "Hello?" se cruzó con nuestra voz: no se repite. */
export const HELLO_GRACE_MS = 1_500;
/**
 * "Hi." suelto: se espera esto antes de contestar con la frase fija. Si el cliente sigue hablando ("Hi. Can I
 * get…"), no se contesta el saludo y se le deja pedir (prueba del 18 dic: la frase fija le pisaba el pedido).
 */
export const HELLO_WAIT_MS = 1_200;
/** Dos "Hello?" seguidos dentro de este tiempo se contestan una sola vez. */
export const HELLO_REPEAT_MS = 5_000;

/** Frase que se quedó a medias: termina en coma, "and", "with", "can I get", una muletilla, etc. */
/**
 * Una sola palabra suelta mientras la IA habla ("I", "the", "so"): casi siempre un pedazo mal oído o ruido.
 * No corta la lectura (prueba del 17 dic: un "I" la hizo repetir). "No", "wait", "stop" sí cortan.
 */
export function isStrayWord(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\s'-]/gu, '')
    .trim();
  if (!t || t.split(/\s+/).length !== 1) return false;
  return !/^(no|nope|nah|wait|stop|hold|hey|sorry|what|huh|excuse|cancel|espere|alto|perd[oó]n)$/u.test(
    t,
  );
}

/** "Okay", "yeah", "uh-huh", "mm-hm", "right": acompañar mientras el otro habla (1-2 palabras). */
export function isBackchannel(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\s-]/gu, '')
    .trim();
  if (!t || t.split(/\s+/).length > 2) return false;
  return /^(ok(ay)?|yeah|yep|yup|yes|uh[- ]?huh|mm[- ]?hm+|m+hm+|mhm|right|sure|alright|all right|got it|cool|ok ok|okay okay|yeah yeah|aj[aá]|s[ií]|claro|ok s[ií])$/u.test(
    t,
  );
}

/** Tras la despedida, lo más que el cliente hablando (parciales) puede aplazar el colgar. */
export const HANGUP_MAX_POSTPONE_MS = 8_000;

/**
 * Respuesta corta a la despedida ("Thanks!", "Cool.", "You too, bye", "Okay great"): no pide nada.
 * Hasta 5 palabras, sin pregunta y sin pedir algo ("wait", "add", "can I"...).
 */
export function isClosingAck(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || /\?/.test(t)) return false;
  if (t.split(/\s+/).length > 5) return false;
  if (
    /\b(wait|hold on|add|change|cancel|actually|can i|could i|how|what|when|where|why|forgot|no[, ]+i|espere|agregue|cambie|cancel)/.test(
      t,
    )
  )
    return false;
  return /\b(thanks?|thank you|thx|cool|great|awesome|perfect|ok(ay)?|alright|all right|fine|good|bye|goodbye|you too|same to you|appreciate|sounds good|nice|gracias|igualmente|adi[oó]s|bueno|perfecto|ok)\b/.test(
    t,
  );
}

export function looksUnfinished(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  // Un "No." solo es una respuesta completa, no un "no vegetables…" a medias: contestaba 4 s tarde
  // (Homewood, 19 dic, 3:41 pm: tras cada "No." la IA tardó 5-6 s y el cliente canceló).
  if (
    /^(?:no|nope|nah|no no|oh no|no sir|no ma'?am|no thanks?|no thank you)$/.test(
      t
        .replace(/[.?!,]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
  )
    return false;
  if (/[,\-–—]$/.test(t)) return true;
  const last = t
    .replace(/[.?!]+$/, '')
    .split(/\s+/)
    .slice(-3)
    .join(' ');
  return /(?:^|\s)(?:and|with|or|a|an|the|some|of|no|extra|to|for|also|plus|maybe|can i get|can i have|i want|i need|i'?d like|i would like|give me|let me get|let me have|y|con|sin|de|un|una|que|uh|um|eh)$/.test(
    last,
  );
}

/**
 * Si no le mandamos audio al cliente por ~30 s, su compañía telefónica corta la llamada (pasó en Leeds:
 * siempre a los 30 s de la última frase de la IA, mientras el cliente dictaba un pedido largo).
 * Si el cliente sigue hablando y la IA lleva KEEPALIVE_MS sin sonar, se dice un "Mm-hm." corto (no va al
 * modelo); si nadie habla, KEEPALIVE_IDLE_MS es el tope de seguridad. Antes eran 10 s y salía en casi
 * cada llamada, justo antes de la respuesta: sonaba fuera de lugar (17 dic). 18 s sigue antes de los 30.
 */
export const KEEPALIVE_MS = 18_000;
export const KEEPALIVE_IDLE_MS = 22_000;
const KEEPALIVE_LINE: Record<CallLanguage, string> = {
  en: 'Mm-hm.',
  es: 'Ajá.',
};
/**
 * "Sigo en eso" mientras el modelo piensa (ver THINKING_ACK_MS). No es "Mm-hm." (invita a seguir hablando)
 * ni "Got it." / "Okay." (el cliente contestaba "Okay" y cortaba la lectura del pedido, prueba del 16 dic).
 * Nick pidió esta frase el 17 dic tras silencios largos en llamadas reales.
 */
export const THINKING_LINE: Record<CallLanguage, string> = {
  en: 'Still working on it.',
  es: 'Sigo trabajando en eso.',
};
/** Tras confirmar el pedido falta un paso (el nombre o guardarlo): nunca suena a despedida (Nick, 18 dic). */
export const CONFIRM_LINES = {
  name: {
    en: 'Great, just one more thing.',
    es: 'Muy bien, solo una cosa más.',
  },
  placing: {
    en: 'Great, placing your order now.',
    es: 'Muy bien, ya estoy registrando su pedido.',
  },
} as const;

/**
 * Si la IA sigue sin contestar, tras 3-4 s de silencio suena otra frase distinta (cambia para que el cliente
 * sienta que avanza), hasta FILLER_MAX en total por turno (Nick, 18 dic).
 */
export const FILLER_ROTATION: Record<CallLanguage, string[]> = {
  en: [
    "I'm still on it, one moment please.",
    'Almost there, thanks for your patience.',
    'Just a few more seconds.',
    'Thanks for waiting, nearly done.',
    'Hang tight, almost ready.',
  ],
  es: [
    'Sigo en eso, un momento por favor.',
    'Ya casi, gracias por su paciencia.',
    'Unos segunditos más.',
    'Gracias por esperar, ya casi termino.',
    'Un momentito más, ya casi está.',
  ],
};
/** Frase suelta al inicio (posible ruido de fondo): frase fija y, sin nada del pedido en un rato, una pregunta. */
export const LOOSE_GO_AHEAD: Record<CallLanguage, string> = {
  en: "Sure, go ahead. I'm here to take your order whenever you're ready.",
  es: 'Claro, adelante. Aquí estoy para tomar su pedido cuando esté listo.',
};
export const LOOSE_CHECK: Record<CallLanguage, string> = {
  en: "Sorry, are you trying to place an order? I don't think I'm catching you.",
  es: 'Disculpe, ¿está intentando hacer un pedido? Creo que no le estoy escuchando bien.',
};
export const LOOSE_CHECK_MS = 6_000;
const LOOSE_FOOD =
  /\b(?:hibachi|chicken|steak|shrimp|salmon|filet|fillet|scallops?|lobster|tofu|veggies?|vegetables?|rice|noodles?|lo mein|bowls?|combos?|plates?|dinners?|specials?|bento|rolls?|sushi|sides?|wings?|soup|salad|gyoza|dumplings?|drinks?|sodas?|coke|sprite|tea|water|juice|sauces?|yum ?yum|teriyaki|fries|orders?|menu|pick ?up|pollo|camar[oó]n|carne|arroz|pedido|ordenar)\b/i;
const LOOSE_NOT =
  /\?|\b(?:what|where|when|how|why|which|who|do you|are you|is it|can i|could i|may i|i want|i wanna|i need|i'?d like|i'?ll have|give me|let me get|manager|person|human|representative|someone|somebody|operator|hours|open|close|bye|goodbye|never ?mind|cancel|transfer|adi[oó]s|qu[eé]|d[oó]nde|cu[aá]ndo|c[oó]mo|quiero|necesito)\b|\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|un|una|dos|tres)\b/i;
const LOOSE_GREETING =
  /^(?:(?:hi|hello|hey|yes|yeah|yep|ok|okay|hola|s[ií]|bueno|good (?:morning|afternoon|evening)|how are you(?: doing)?|thanks?|thank you)[\s,.!]*)+$/i;
/** Frase suelta: corta, sin platillo, sin pregunta, sin pedir, sin números y que no es un saludo. */
export function isLoosePhrase(text: string): boolean {
  const t = text.trim();
  const words = t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (!words || words > 6) return false;
  if (LOOSE_GREETING.test(t) || LOOSE_FOOD.test(t) || LOOSE_NOT.test(t))
    return false;
  return true;
}

/** Pedir permiso para pedir ("Can I place an order for pickup?"): no trae platillo, nada que anotar todavía. */
const ORDER_REQUEST =
  /\b(?:can|could|may)\s+i\s+(?:place|make|put in|do|get|start)\s+(?:an?|my)\s+(?:pick ?up\s+|to-?go\s+|carry ?out\s+)?order\b|\b(?:i'?d like|i want|i wanna|i would like|i need)\s+to\s+(?:place\s+)?(?:an?\s+)?order\b|\bi wanna order\b|\bi want to order\b|\b(?:can|could|may) i order\b|\bpuedo (?:hacer|ordenar|pedir)\b|\bquiero (?:ordenar|hacer un pedido)\b/i;
const ORDER_REQUEST_FILL =
  /\b(?:please|for pick ?up|for carry ?out|to go|pick ?up|yes|yeah|hi|hello|hey|ok|okay|um|uh|real quick|por favor|para llevar|hola|s[ií])\b/gi;
export function isOrderRequestOnly(text: string): boolean {
  if (!ORDER_REQUEST.test(text)) return false;
  const rest = text
    .replace(ORDER_REQUEST, ' ')
    .replace(ORDER_REQUEST_FILL, ' ')
    .replace(/[^\p{L}\p{N}' ]/gu, ' ')
    .trim();
  return rest.split(/\s+/).filter(Boolean).length <= 2;
}
/** "Perfect, anything else?": el acuse sobra si ya sonó el relleno; queda la pregunta (con mayúscula). */
export const LEAD_ACK_ANYTHING =
  /^(?:perfect|great|wonderful|of course|absolutely|got it|okay|ok|sure|alright|perfecto|muy bien|claro)[,!.]?\s+(?=\S)/i;
/** Acuse o disculpa suelta al inicio de una respuesta: sobra si ya sonó una frase de relleno. */
export const LEAD_ACK =
  /^(sorry about that|sorry|my apologies|got it|of course|okay|ok|sure|no problem|perfect|alright|all right|great|absolutely|entendido|claro|perfecto|disculpe)[.!,]?$/i;
/**
 * Primera frase de cada turno según el tipo: va rotando durante la llamada para no repetir la misma
 * turno tras turno (Nick, 18 dic). La primera de cada lista es la de siempre.
 */
export const FIRST_LINES: Record<
  'order' | 'change' | 'question' | 'done',
  Record<CallLanguage, string[]>
> = {
  order: {
    en: [
      'Writing that down.',
      'Got it, adding that now.',
      'Okay, putting that in.',
    ],
    es: [
      'Lo estoy anotando.',
      'Entendido, ya lo agrego.',
      'Muy bien, lo apunto.',
    ],
  },
  change: {
    en: [
      'Got it, let me fix that for you.',
      'Sure, let me update that.',
      'No problem, fixing that now.',
    ],
    es: [
      'Entendido, déjeme corregirlo.',
      'Claro, lo actualizo.',
      'Sin problema, ya lo corrijo.',
    ],
  },
  question: {
    en: [
      'Let me check that for you.',
      'Good question, one moment.',
      'Let me look that up.',
    ],
    es: ['Déjeme revisarlo.', 'Buena pregunta, un momento.', 'Déjeme ver.'],
  },
  done: {
    en: [
      'Alright, just a second.',
      'Okay, one moment.',
      'Sure, just a second.',
    ],
    es: [
      'Muy bien, un segundito.',
      'Muy bien, un momento.',
      'Claro, un segundito.',
    ],
  },
};
/**
 * Cliente que habla y habla en pedazos (cada pedazo encima o justo después de nuestra respuesta): dos veces
 * seguidas y se entra en "modo escucha" un rato. La IA no contesta cada pedazo: espera BUSY_QUIET_MS de
 * silencio, junta todo y da una sola respuesta. Suena una vez "Okay, one moment." (Nick, 18 dic: ráfagas).
 */
export const BUSY_STREAK = 2;
export const BUSY_QUIET_MS = 1_500;
export const BUSY_FOR_MS = 15_000;
const BUSY_LINE: Record<CallLanguage, string> = {
  en: 'Okay, one moment.',
  es: 'Muy bien, un momento.',
};
const normSentence = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
const splitSentences = (t: string) =>
  t.split(/(?<=[.!?])\s+/).filter((x) => x.trim());
/** "¿Algo más?" dicho con otras palabras cuando la IA iba a repetirlo tal cual. */
const ANYTHING_ELSE_AGAIN: Record<CallLanguage, string> = {
  en: 'Would you like anything else?',
  es: '¿Desea algo más?',
};
/** La misma frase corta que se acaba de decir no se repite dentro de este tiempo. */
export const NO_REPEAT_MS = 12_000;
/** Si el cliente habló hace menos de esto, está hablando: la frase de relleno espera (Nick, 18 dic). */
export const CALLER_TALKING_MS = 1_000;
/**
 * Lo que tarda Telnyx en empezar a sonar una frase corta de relleno desde que se manda (~0.8 s medido el 18
 * dic). Los tiempos de abajo ya lo descuentan, para que el cliente la OIGA a la hora pedida.
 */
export const TELNYX_SPEAK_LAG_MS = 800;
/**
 * El relleno se cancela si la IA grande contesta antes de que empiece a sonar, pero solo dentro de este tiempo
 * desde que se mandó: más tarde podría estar empezando a sonar y se cortaría a media palabra.
 */
// Desactivado (0): el aviso de Telnyx de que ya empezó a sonar llega tarde, así que la cancelación cortaba el
// relleno a media palabra y su fin de voz extra hacía colgar antes de terminar la despedida (prueba del 19 dic,
// 01:35). Ahora un relleno ya mandado siempre termina y la respuesta va después, en cola: nunca se enciman ni
// se cortan. (Si la respuesta llega antes de mandarlo, el relleno no se manda.)
export const FILLER_CANCEL_WINDOW_MS = 0;
/** Lo que tarda en decirse una palabra (voz de Telnyx, ~2.6 palabras/s): para estimar cuándo termina una frase. */
export const MS_PER_SPOKEN_WORD = 380;
/** Silencio entre una frase de relleno y la siguiente: se oye a los 2.5 s (Nick, 18 dic). */
export const FILLER_GAP_MIN_MS = 2_500 - TELNYX_SPEAK_LAG_MS;
export const FILLER_GAP_MAX_MS = 2_500 - TELNYX_SPEAK_LAG_MS;
// Relleno en bucle cada 2.5 s hasta que conteste el modelo grande (Nick, 19 dic); el tope es solo de seguridad
// (~30 s), por si el modelo nunca contesta.
export const FILLER_MAX = 12;
/** Si el cliente sigue hablando mientras la IA piensa, se junta todo y se vuelve a pensar, hasta estas veces. */
export const BURST_MAX_RESTARTS = 2;
/** "great", "okay", "thanks" dichos encima del total no son un sí (prueba del 18 dic). */
export function isWeakAck(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\s-]/gu, '')
    .trim();
  return /^(great|okay|ok|thanks|thank you|alright|all right|cool|got it|mm-?hm|uh-?huh|nice|awesome|perfect)( thanks| thank you)?$/u.test(
    t,
  );
}
/** Solo reafirma un sí ("It is.", "Yep.", "Yes, that's right."), sin nada nuevo. */
export function isReaffirm(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:(?:yes|yeah|yep|yup|yes ma'am|yes sir|it is|it sure is|that's right|that is right|that's it|correct|right|sure|okay|ok|uh huh|mm hm|s[ií]|así es|correcto)(?: |$))+$/u.test(
    t + ' ',
  );
}
const SOUND_RIGHT_AGAIN: Record<CallLanguage, string> = {
  en: 'Sorry, does everything sound right?',
  es: 'Perdón, ¿está todo correcto?',
};

/** La IA está pidiendo el nombre del pedido (respaldo de Conversation.closingStep): cualquier variante. */
export const ASKS_NAME =
  /\b(?:is (?:this|it|that|the order|this order|your order) (?:under|for)|under (?:the )?name|(?:a |the )?name (?:for|on|to put on) (?:the|your|this) order|what name|what'?s the name|a nombre de|qu[eé] nombre|nombre)\b/i;

/** "Are you still there?" mientras la IA sigue trabajando: amable, sin cortar la respuesta que viene. */
/**
 * "Hello?" mientras la IA sigue trabajando. Con pedido en curso dice que lo está preparando; sin pedido, solo que
 * sigue ahí (Nick, 23 dic: con el pedido vacío "getting that ready" no tenía sentido, Hoover 11:02).
 */
export const STILL_HERE_LINE: Record<CallLanguage, string> = {
  en: "Yes, I'm still here! Just one moment, I'm getting that ready for you.",
  es: 'Sí, aquí sigo. Un momento, ya casi lo tengo.',
};
export const STILL_HERE_EMPTY_LINE: Record<CallLanguage, string> = {
  en: "Yes, I'm here! One second.",
  es: 'Sí, aquí estoy. Un segundo.',
};

/**
 * Si el modelo tarda en contestar (p. ej. al agregar varios platillos, ~4.5 s), a los THINKING_ACK_MS se
 * dice "Still working on it." para que el cliente no se quede en silencio. Una vez por turno; 0 lo apaga.
 * Esa frase no se interrumpe y lo que diga el cliente mientras tanto no corta la respuesta que viene:
 * "okay"/"Hello?" se ignoran y lo demás se atiende cuando la respuesta ya salió (ver holdingReply).
 */
/** Herramientas con las que sí se dice "Still working on it." si tardan: agregar, quitar o guardar el pedido. */
export const FILLER_TOOLS = new Set([
  'set_order_item',
  'remove_order_item',
  'confirm_order',
]);

// La primera frase de relleno se OYE a los 2 s (Nick, 18 dic): 1.2 s del modelo menos lo que tarda Telnyx en
// empezar a sonarla (TELNYX_SPEAK_LAG_MS). Antes se mandaba a 1.2 s y se oía a ~2.5 s.
export const THINKING_ACK_MS = (() => {
  const def = 1200 - TELNYX_SPEAK_LAG_MS;
  const n = Number(process.env.CALL_THINKING_ACK_MS ?? def);
  return Number.isFinite(n) && n >= 0 ? n : def;
})();

/**
 * A veces el reconocimiento manda un parcial ("One shrimp bowl.") y nunca su final: sin esto la IA se queda
 * callada esperando. Si pasa este tiempo sin otro evento del cliente, el último parcial se toma como final.
 */
export const PARTIAL_STALE_MS = 2_000;

/** Espera antes de contestar una frase que quedó a medias (ver looksUnfinished). */
/** Frase a medias: se le da este tiempo para terminar de pedir (Nick, 18 dic: "que me dé tiempo de pedir"). */
export const UNFINISHED_WAIT_MS = 4000;

/** Primera frase de la lectura del pedido (ver prompt: "Okay, let's confirm your order:"). */
export function isReadbackStart(text: string): boolean {
  return /let'?s confirm your order|vamos a confirmar su pedido/i.test(text);
}

export class CallSession {
  private conversation?: ConversationLike;
  private language: CallLanguage = 'en';
  /** Cola: los eventos se procesan en orden para que el historial nunca se mezcle. */
  private queue: Promise<void> = Promise.resolve();
  private current?: AbortController;
  /** Frases enviadas a Telnyx que aún no terminan de decirse, y las que el cliente sí alcanzó a oír. */
  private speaking: { text: string; filler: boolean; keep?: boolean }[] = [];
  private spokenHeard: string[] = [];
  /** Lo último que dijo la IA y si ya cedió la palabra en este turno (ver GO_AHEAD). */
  private lastSpoken = '';
  /** Frase fija a un "Hi." esperando HELLO_WAIT_MS por si el cliente sigue hablando. */
  private helloWait?: ReturnType<typeof setTimeout>;
  /** Cuándo se contestó el último "Hello?" con la frase fija. */
  private lastHelloAt = 0;
  /** La respuesta en curso es a un aviso del sistema ("[silence]"/"[pause]"), no a algo que dijo el cliente. */
  private currentIsMark = false;
  /** Última vez que el cliente dijo algo (también a medias). */
  private lastVoiceAt = 0;
  /** Frases de relleno del turno en curso (se reinician cuando suena la respuesta de verdad). */
  private fillerCount = 0;
  private lastFillerAt = 0;
  /** Cuándo terminó de sonar la última frase de relleno, y cuánto esperar para la siguiente. */
  private lastFillerEndAt = 0;
  private fillerGapMs = FILLER_GAP_MIN_MS;
  /** Veces que se volvió a pensar porque el cliente siguió hablando (ráfagas). */
  private burstRestarts = 0;
  /** Modo escucha (cliente hablador): pedazos seguidos y hasta cuándo dura. */
  private rapidStreak = 0;
  /** Respuesta (por su hora de inicio) en la que ya se contó que el cliente habló encima. */
  private rapidCountedFor = 0;
  private busyUntil = 0;
  private busyAnnounced = false;
  private lastSpokenAt = 0;
  /** Cuántas veces salió la primera frase de cada tipo (para rotarlas). */
  private firstLineUses: Record<string, number> = {};
  /** Cuándo dijo el cliente un "okay"/"great" encima de nuestra voz. */
  private overlapAckAt = 0;
  /** Medición de latencia: cuándo llegó la última frase final del cliente y cuándo se le contestó. */
  private lastHeardAt = 0;
  private replyStartedAt = 0;
  private firstAudioAt = 0;
  /** El cliente cortó a la IA: antes de contestarle se corrige el historial con lo que sí oyó. */
  private interrupted = false;
  /** Comandos speak enviados cuyo call.speak.ended aún no llega. */
  private pendingSpeech = 0;
  /** El siguiente speak debe cortar lo que se esté diciendo (el cliente habló encima). */
  private interruptNext = false;
  /**
   * Ya sonó "Still working on it." y la respuesta todavía no sale: nada de lo que diga el cliente la corta.
   * Lo que diga (que no sea "okay"/"Hello?") se guarda y se atiende después.
   */
  private holdingReply = false;
  /** Frase suelta al inicio: ya se contestó, temporizador de la pregunta "are you trying to order?". */
  private looseAnswered = false;
  private looseTimer?: ReturnType<typeof setTimeout>;
  /** Ya hubo un turno de verdad del cliente (después ya no aplica lo de la frase suelta). */
  private firstTurnSeen = false;
  /** Lo que el clasificador chico dijo del turno en curso (para la frase de "still here"). */
  private turnKind?: TurnKind;
  /** Ya se contestó "Yes, I'm still here!" en este turno (una vez por turno). */
  private stillHereFor?: AbortController;
  private heldTranscripts: string[] = [];
  /**
   * La IA está leyendo el pedido ("Okay, let's confirm your order: … Does that sound right?"). Nick (17 dic):
   * la lectura no se interrumpe; se dice completa y lo que diga el cliente se atiende al terminar
   * (si dice que no es correcto se corrige; si es correcto se sigue con el nombre).
   */
  private readingBack = false;
  private heldDuringReadback: string[] = [];
  private readbackGuard?: ReturnType<typeof setTimeout>;
  private after?: 'hangup' | 'transfer';
  private afterTimer?: NodeJS.Timeout;
  private transferring = false;
  /** Intento de transferencia en curso (ver TransferLegState.attempt). */
  private transferAttempt = 0;
  /**
   * El modelo ya llamó transfer_to_manager (aviso temprano de la herramienta) y todavía no se manda el comando:
   * desde aquí no se escucha al cliente salvo "never mind"/"no wait" (cancelsTransfer).
   */
  private transferPending = false;
  /** Contestaron la transferencia y se espera el resultado de la detección de contestadora. */
  private amdWait?: ReturnType<typeof setTimeout>;
  /** Lo que dijo el cliente mientras transferPending; vuelve a contar si al final no se transfiere. */
  private transferIgnored: string[] = [];
  /** El cliente canceló la transferencia: una respuesta vieja que traía transferir ya no se ejecuta. */
  private transferCancelled = false;
  /** Veces que se agendó colgar tras una despedida (ver onTranscript). */
  private goodbyes = 0;
  /** Cuándo se agendó colgar o transferir (ver HANGUP_MAX_POSTPONE_MS). */
  private afterSince = 0;
  private ended = false;
  private silenceTimer?: NodeJS.Timeout;
  /** Avisos de silencio seguidos sin que el cliente hable (se dejan de mandar a los 2). */
  private silencePrompts = 0;
  /** Hay gerente para transferir (se revisa al contestar). */
  private canTransfer = false;
  /** La última respuesta fue solo un "Perfect." / "Of course.": entonces se espera la pausa corta. */
  private shortAck = false;
  /** Lo que el cliente lleva dicho y aún no se contesta (ver replyDelayMs). */
  private heard: string[] = [];
  private replyTimer?: NodeJS.Timeout;
  /** Cuándo terminó de sonar lo último que dijimos (0 = todavía nada) y el vigilante de KEEPALIVE_MS. */
  private lastAudioAt = 0;
  private keepAliveTimer?: NodeJS.Timeout;
  /** Último parcial sin final y su temporizador (ver PARTIAL_STALE_MS). */
  private partialTimer?: NodeJS.Timeout;
  private stalePartial = '';
  /** Parcial que ya se tomó como final: si después llega su final, no se repite. */
  private promotedPartial = '';
  /** Suena el saludo (hasta su fin de voz) y, tras él, GREETING_TAIL_MS: lo corto de ahí es ruido. */
  private greetingPlaying = false;
  private greetingTailUntil = 0;
  /** La frase que el cliente está diciendo empezó (su primer parcial) mientras sonaba el saludo. */
  private utteranceOpen = false;
  private utteranceFromGreeting = false;
  /** La IA chica ya contestó una apertura ("Sure, go ahead."): las siguientes no se contestan. */
  private openerAnswered = false;
  /** Apertura que no se contestó porque el cliente siguió hablando: va al principio del siguiente turno. */
  private openerCarry = '';
  /** Detección de voz por audio (vad.ts): el cliente está vocalizando ahora (aunque Deepgram no lo transcriba). */
  private callerTalking = false;
  private talkingSince = 0;
  /** Prueba: ya se contestó la segunda apertura ("Yes I'm ready!"). */
  private openerAnsweredAgain = false;
  /** Prueba: dijo "one second" / "hold on": hasta aquí no se le vuelve a preguntar por silencio. */
  private holdOnUntil = 0;
  /** Prueba: la respuesta arrancó durante la espera; hasta aquí no suena nada (por si sigue hablando). */
  private earlyUntil = 0;
  /** Última transcripción del cliente con texto (parcial o final): para la red de seguridad (VOICE_NO_WORDS_MAX_MS). */
  private lastTranscriptAt = 0;
  /** Tramo de "habla" (por su talkingSince) ya anotado como sonido sin palabras. */
  private noWordsLoggedFor = 0;
  /** La primera frase de la respuesta está detenida esperando (desde cuándo, y por qué), para el relleno y el log. */
  private heldSince = 0;
  private holdReason = '';
  /** Cuándo entregó el modelo la primera frase completa del turno (log de latencia). */
  private firstSentenceAt = 0;
  /** En este turno ya sonó el relleno de respuesta detenida. */
  private heldFillerPlayed = false;
  /** Para el reporte de "volvió a marcar": hubo algún platillo o algún turno de pedido/cambio/confirmación. */
  private orderActivity = false;

  constructor(
    readonly call: CallInfo,
    private readonly deps: CallSessionDeps,
  ) {}

  private get id() {
    return this.call.callControlId;
  }

  /** call.answered: arranca la conversación, saluda y empieza a escuchar. */
  onAnswered(): void {
    this.enqueue(async () => {
      const transferAvailable = (await this.deps.transferTarget()) !== null;
      this.canTransfer = transferAvailable;
      this.conversation = await this.deps.startConversation({
        callId: this.id,
        customerPhone: this.call.from,
        transferAvailable,
      });
      this.conversation.warmUp?.();
      // Ruido de fondo del cliente (auditoría del 18 dic): se limpia antes de que llegue a Deepgram. Si falla, la
      // llamada sigue igual.
      const engine = this.deps.noiseSuppression;
      if (engine && this.deps.commands.startSuppression)
        void this.deps.commands
          .startSuppression(this.id, engine, this.deps.noiseSuppressionConfig)
          .then(() =>
            this.deps.log(
              `[${this.id}] supresión de ruido activada (${engine}${this.deps.noiseSuppressionConfig ? ` ${JSON.stringify(this.deps.noiseSuppressionConfig)}` : ''})`,
            ),
          )
          .catch((e: Error) =>
            this.deps.error(
              `[${this.id}] supresión de ruido no se activó: ${e.message}`,
            ),
          );
      if (this.deps.directToManager && transferAvailable) {
        // Si el gerente no contesta, onTransferFailed se disculpa y la IA sigue con la llamada.
        await this.speak(CALLBACK_GREETING);
        this.scheduleAfter('transfer', CALLBACK_GREETING);
        return;
      }
      this.greetingPlaying = true;
      await this.speak(this.deps.greeting);
      await this.startListening();
      this.startKeepAlive();
    });
  }

  /**
   * Audio del cliente (vad.ts): true mientras vocaliza (llega cada ~200 ms), false cuando se calla. Mientras
   * habla, nada contesta: ni la apertura, ni el relleno, ni la respuesta (Nick, 19 dic: "mientras siga
   * recibiendo audio de mi voz, no debería detonar una respuesta").
   */
  onCallerVoice(talking: boolean): void {
    if (this.ended) return;
    const now = Date.now();
    this.lastVoiceAt = now;
    if (talking) {
      clearTimeout(this.silenceTimer);
      if (!this.callerTalking) {
        this.callerTalking = true;
        this.talkingSince = now;
      }
      return;
    }
    if (!this.callerTalking) return;
    this.callerTalking = false;
    if (this.heard.length) this.scheduleReply();
    // Se calló y no hay nada pendiente: vuelve a contar el silencio (la voz lo había detenido), para que la IA
    // pregunte si sigue ahí en vez de quedarse muda.
    else if (!this.current && this.pendingSpeech === 0 && !this.after)
      this.armSilence();
  }

  /**
   * ¿Hay que esperar porque el cliente está vocalizando? No mientras suena nuestra voz (en altavoz su teléfono
   * la regresa como eco y parecería que habla), y con tope (ruido continuo no puede dejar muda a la IA).
   */
  private voiceHolding(): boolean {
    return (
      this.callerTalking &&
      this.pendingSpeech === 0 &&
      Date.now() - this.talkingSince < VOICE_HOLD_MAX_MS &&
      !this.soundWithoutWords()
    );
  }

  /**
   * Red de seguridad (Deepgram): el audio dice que habla desde hace más de VOICE_NO_WORDS_MAX_MS y en ese tiempo
   * no llegó ninguna palabra. Es ruido (un pitido, una TV, la línea): no detiene respuestas. Se mide desde lo
   * último que pasó (empezó el tramo o llegó una palabra), así un "Yeah" dentro del ruido no lo deja vigente.
   */
  private soundWithoutWords(): boolean {
    if (!this.callerTalking) return false;
    const since = Math.max(this.talkingSince, this.lastTranscriptAt);
    const ms = Date.now() - since;
    if (ms <= VOICE_NO_WORDS_MAX_MS) return false;
    if (this.noWordsLoggedFor !== this.talkingSince) {
      this.noWordsLoggedFor = this.talkingSince;
      this.deps.log(
        `[${this.id}] ${Math.round((Date.now() - this.talkingSince) / 1000)} s de sonido sin palabras de Deepgram: no se toma como voz`,
      );
    }
    return true;
  }

  /** Última vez que el cliente "sonó": con sonido sin palabras, solo cuentan sus palabras (y el inicio del tramo). */
  private lastCallerSoundAt(): number {
    if (this.soundWithoutWords())
      return Math.max(this.lastTranscriptAt, this.talkingSince);
    return this.lastVoiceAt;
  }

  private async untilCallerQuiet(signal?: AbortSignal): Promise<void> {
    while (this.voiceHolding() && !this.ended && !signal?.aborted)
      await new Promise((r) => setTimeout(r, 100));
  }

  /** call.transcription: el cliente terminó de decir algo. */
  onTranscript(text: string, isFinal: boolean, asideChecked = false): void {
    const said = text.trim();
    if (said) this.lastTranscriptAt = Date.now();
    if (!said || this.ended || this.transferring) return;
    // Transferencia pedida: no se escucha nada (ni se corta la respuesta, ni se junta, ni se vuelve a pensar)
    // salvo que se arrepienta. En Leeds (21 dic. 1:20 PM) un "Transfer me." repetido canceló la respuesta,
    // se volvió a pensar, el modelo transfirió dos veces y la segunda canceló la primera.
    if (this.transferPending || this.after === 'transfer') {
      if (!isFinal) return;
      if (cancelsTransfer(said)) {
        this.cancelTransfer(said);
        return;
      }
      this.transferIgnored.push(said);
      this.deps.log(`[${this.id}] cliente (esperando transferencia): ${said}`);
      return;
    }
    // Siguió hablando después del "Hi.": no se contesta el saludo, se le deja pedir.
    if (this.helloWait && !isHello(said) && !isFiller(said)) {
      clearTimeout(this.helloWait);
      this.helloWait = undefined;
      this.lastHelloAt = 0;
      this.deps.log(
        `[${this.id}] siguió hablando tras el saludo: no se contesta el "Hi"`,
      );
    }
    // Pedido confirmado: ya no se atiende nada. Se dice la despedida completa ("…ready in about 10 to
    // 15 minutes. Have a great day!") y se cuelga; si el cliente necesita algo más, vuelve a llamar.
    // (Decisión de Nick, 17 dic: la IA seguía contestando y la llamada no colgaba.)
    if (this.conversation?.orderConfirmed) {
      if (isFinal)
        this.deps.log(
          `[${this.id}] cliente (pedido confirmado, no se contesta): ${said}`,
        );
      return;
    }
    // "uh", "um", "eh": está pensando. Cuenta como que sigue hablando (aplaza la respuesta y el
    // silencio), pero no se le manda a la IA ni corta lo que esté diciendo.
    if (isFiller(said)) {
      clearTimeout(this.silenceTimer);
      if (this.heard.length) this.scheduleReply();
      return;
    }
    // Ruido de fondo durante el saludo ("We", "It's virus."): ni corta ni se contesta. Deepgram entrega el final
    // hasta 1-2 s después de que acaba el saludo, así que también cuenta la frase que EMPEZÓ mientras sonaba.
    if (!this.utteranceOpen) {
      this.utteranceOpen = true;
      this.utteranceFromGreeting = this.greetingPlaying;
    }
    const fromGreeting =
      this.greetingPlaying ||
      (this.utteranceFromGreeting && Date.now() < this.greetingTailUntil);
    if (isFinal) this.utteranceOpen = false;
    if (fromGreeting && !this.heard.length && isGreetingNoise(said)) {
      if (isFinal)
        this.deps.log(
          `[${this.id}] cliente (ruido durante el saludo, se ignora): ${said}`,
        );
      return;
    }
    // El cliente está hablando: se reinicia la espera de silencio.
    clearTimeout(this.silenceTimer);
    this.silencePrompts = 0;
    this.lastVoiceAt = Date.now();
    clearTimeout(this.partialTimer);
    if (isFinal) {
      this.stalePartial = '';
      // El final de un parcial que ya se tomó como final: no se repite (si trae algo más, va solo lo nuevo).
      const promoted = this.promotedPartial;
      this.promotedPartial = '';
      if (promoted) {
        const norm = (t: string) =>
          t
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s]/gu, '')
            .replace(/\s+/g, ' ')
            .trim();
        const a = norm(promoted);
        const b = norm(said);
        if (b === a || a.startsWith(b)) return;
        if (b.startsWith(a)) {
          const rest = said
            .split(/\s+/)
            .slice(a.split(' ').length)
            .join(' ')
            .trim();
          if (!rest) return;
          return this.onTranscript(rest, true);
        }
      }
    } else {
      this.stalePartial = said;
      this.partialTimer = setTimeout(() => {
        const text = this.stalePartial;
        if (!text || this.ended) return;
        this.stalePartial = '';
        this.deps.log(
          `[${this.id}] parcial sin final tras ${PARTIAL_STALE_MS} ms: se toma como final`,
        );
        this.onTranscript(text, true);
        this.promotedPartial = text;
      }, PARTIAL_STALE_MS);
    }
    if (this.readingBack) {
      if (!isFinal) return; // no se corta la lectura del pedido
      // "okay"/"uh-huh" a media lectura es acompañar; en la última frase ("Does that sound right?") un
      // "yes" puede ser la respuesta (el fin de voz llega tarde): esa se guarda.
      if (
        isHello(said) ||
        (this.pendingSpeech > 1 && (isBackchannel(said) || isStrayWord(said)))
      ) {
        this.deps.log(
          `[${this.id}] cliente (durante la lectura del pedido, se ignora): ${said}`,
        );
        return;
      }
      this.deps.log(
        `[${this.id}] cliente (durante la lectura del pedido, se atiende al terminar): ${said}`,
      );
      this.heldDuringReadback.push(said);
      return;
    }
    // Prueba: ¿le habla a otra persona y no a la IA? Solo para un pedazo que llega encima de una respuesta en
    // camino o pegado a lo anterior (Hoover, 28 dic. 12:15: "Don't you hush so I can talk", "Sir, do you need
    // some help?" se juntaron con "Ginger dressing" y la IA no contestó en 15 s). Si es para otra persona se
    // ignora: ni corta la respuesta ni se junta. Lo que nombra algo del menú nunca se ignora.
    if (
      isFinal &&
      !asideChecked &&
      this.deps.experiment &&
      this.conversation?.isAside &&
      (this.current ||
        this.pendingSpeech > 0 ||
        this.heard.length > 0 ||
        Date.now() < this.busyUntil) &&
      !isHello(said) &&
      !isBackchannel(said) &&
      !isHoldOn(said) &&
      !this.conversation?.matchItem?.(said)
    ) {
      const check = new AbortController();
      const timer = setTimeout(() => check.abort(), 1_500);
      void this.conversation
        .isAside(said, check.signal)
        .catch(() => false)
        .then((aside) => {
          clearTimeout(timer);
          if (this.ended) return;
          if (aside) {
            this.deps.log(
              `[${this.id}] cliente (le habla a otra persona, se ignora): ${said}`,
            );
            return;
          }
          this.onTranscript(said, true, true);
        });
      return;
    }
    if (isFinal && this.deps.experiment && isHoldOn(said)) {
      this.holdOnUntil = Date.now() + HOLD_ON_WAIT_MS;
      this.deps.log(
        `[${this.id}] pidió un momento: ${HOLD_ON_WAIT_MS / 1000} s antes de volver a preguntar`,
      );
    }
    // Red de seguridad: candado puesto sin ninguna respuesta en camino que lo vaya a quitar.
    if (this.holdingReply && !this.current)
      this.releaseHeld('sin respuesta en camino');
    if (this.holdingReply) {
      // El cliente empezó a hablar mientras suena la frase de relleno: lo que venga después la corta (stop
      // "all") y no suena otra mientras habla (Nick, 18 dic: "se debe cancelar si el usuario está hablando").
      if (!isFinal) {
        if (
          this.pendingSpeech > 0 &&
          this.speaking[0]?.filler &&
          said.split(/\s+/).length >= 2
        )
          this.interruptNext = true;
        return;
      }
      if (isHello(said) && this.stillHere(said)) return;
      if (isHello(said) || isBackchannel(said) || isStrayWord(said)) {
        this.deps.log(
          `[${this.id}] cliente (mientras sigue trabajando, se ignora): ${said}`,
        );
        return;
      }
      // Ya dijo que sí al nombre y solo lo reafirma ("Yes." … "It is."): no se cancela el guardado del pedido
      // (llamada de Nancy, Hoover 18 dic: se volvió a pensar, la IA repitió la pregunta y quedaron 44 s callados).
      if (ASKS_NAME.test(this.lastSpoken) && isReaffirm(said)) {
        this.deps.log(
          `[${this.id}] cliente (reafirma el nombre, no se vuelve a pensar): ${said}`,
        );
        return;
      }
      // Ráfaga: la respuesta todavía no suena y el cliente dijo algo más. Se cancela y se vuelve a pensar
      // con todo junto (una sola respuesta coherente); las frases de relleno siguen mientras tanto.
      if (
        this.current &&
        !this.firstAudioAt &&
        this.burstRestarts < BURST_MAX_RESTARTS
      ) {
        this.burstRestarts++;
        this.deps.log(
          `[${this.id}] cliente (mientras sigue trabajando, se junta y se vuelve a pensar): ${said}`,
        );
        const held = this.heldTranscripts.splice(0);
        this.holdingReply = false;
        this.current.abort();
        this.heard.push(...held, said);
        this.lastHeardAt = Date.now();
        this.scheduleReply();
        return;
      }
      this.deps.log(
        `[${this.id}] cliente (mientras sigue trabajando, se atiende después): ${said}`,
      );
      this.heldTranscripts.push(said);
      return;
    }
    if (!isFinal) {
      // Habló después de la despedida: no se cuelga mientras termina de hablar.
      // Con tope: ruido o una plática de fondo (una TV, otra persona) no debe tener la línea abierta
      // para siempre (prueba del 17 dic: no colgó mientras alguien hablaba cerca del teléfono).
      if (
        this.after === 'hangup' &&
        this.pendingSpeech === 0 &&
        Date.now() - this.afterSince < HANGUP_MAX_POSTPONE_MS
      ) {
        this.afterGrace(); // vuelve a contar; si sigue hablando, la frase final lo cancela
      }
      // Sigue hablando: se aplaza la respuesta a lo que ya dijo.
      if (this.heard.length) this.scheduleReply();
      // Parcial: el cliente empezó a hablar mientras la IA contesta. Se deja de generar y de encolar
      // frases ya; la respuesta nueva (con la frase final) corta lo que se esté diciendo.
      // Si la IA ya está hablando, tres palabras o más (para no cortar por un "mm", ruido o eco).
      // Si todavía no sale audio, basta una palabra: el cliente no había terminado y se le deja
      // hablar; la respuesta se arma de nuevo con todo lo que dijo.
      const words = said.split(/\s+/).length;
      // Un "Hello?" suelto no cancela lo que ya viene en camino (ver onHello).
      if (
        !isHello(said) &&
        (this.pendingSpeech > 0 ? words >= 3 : this.current && words >= 1)
      ) {
        if (this.pendingSpeech > 0) this.interruptNext = true;
        this.interrupted = this.pendingSpeech > 0;
        this.current?.abort();
        // Siguió pidiendo encima del "Anything else?": se le deja hablar sin decir nada (Nick, 18 dic: el
        // "Oh, sorry. Go ahead." sobraba y hacía que el cliente repitiera lo que ya había pedido).
      }
      return;
    }
    // "Hello?" / "Can you hear me?" solo: se contesta al instante con una frase fija (ver onHello).
    if (isHello(said)) return this.onHello(said);
    // La IA está hablando y el cliente dice solo "okay", "yeah", "uh-huh": es acompañar, no pedir la
    // palabra. No corta la lectura del pedido (en las pruebas del 16 dic cada "Okay." la cortaba y se
    // volvía a leer). Solo con más de una frase por decir: en la última ("Does that sound right?") un
    // "yes" puede ser la respuesta y el evento de fin de voz llega tarde.
    if (this.pendingSpeech > 1 && (isBackchannel(said) || isStrayWord(said))) {
      if (isWeakAck(said)) this.overlapAckAt = Date.now();
      this.deps.log(
        `[${this.id}] cliente (mientras habla la IA, no corta): ${said}`,
      );
      return;
    }
    if (this.pendingSpeech > 0 && isWeakAck(said))
      this.overlapAckAt = Date.now();
    // "Great"/"okay" a la pregunta del total, cuando ya lo había dicho encima de nuestra voz: contestaba
    // otra cosa, no es un sí. Se pregunta de nuevo cortito, sin el modelo (prueba del 18 dic).
    if (
      !this.current &&
      this.pendingSpeech === 0 &&
      !this.heard.length &&
      isWeakAck(said) &&
      Date.now() - this.overlapAckAt < 8_000 &&
      /sound right|todo correcto/i.test(this.lastSpoken)
    ) {
      this.overlapAckAt = 0;
      const line = SOUND_RIGHT_AGAIN[this.language];
      this.deps.log(
        `[${this.id}] cliente (encima del total, no es un sí): ${said}`,
      );
      this.enqueue(async () => {
        if (this.ended || this.after || this.transferring) return;
        this.deps.log(`[${this.id}] asistente: ${line} (frase fija)`);
        this.conversation?.noteAside?.(said, line);
        this.lastSpoken = line;
        await this.speak(line);
      });
      return;
    }
    // Fix 1: "okay"/"yeah" solo justo después de "Anything else?": va a seguir pidiendo. No se contesta
    // (la IA repetía "Anything else?" y las respuestas se desfasaban, prueba del 18 dic). Si se queda
    // callado, el silencio vuelve a preguntar.
    // También mientras todavía suena el "Anything else?" (prueba del 18 dic: el "okay" llegó encima).
    if (
      !this.current &&
      this.pendingSpeech <= 1 &&
      !this.heard.length &&
      !this.after &&
      isBackchannel(said) &&
      asksAnythingElse(this.lastSpoken)
    ) {
      this.deps.log(
        `[${this.id}] cliente (tras "Anything else?", se espera a que siga): ${said}`,
      );
      this.lastHeardAt = Date.now();
      if (this.pendingSpeech === 0) this.armSilence();
      return;
    }
    // Ya se despidió: un "thanks", "cool", "bye" no reabre la llamada (en la prueba del 16 dic la IA
    // contestaba "Glad to hear it!" a cada uno y nunca colgaba). Tras dos despedidas se cuelga igual.
    if (this.after === 'hangup' && (isClosingAck(said) || this.goodbyes >= 2)) {
      this.deps.log(
        `[${this.id}] cliente (después de la despedida, se cuelga igual): ${said}`,
      );
      if (
        this.pendingSpeech === 0 &&
        Date.now() - this.afterSince < HANGUP_MAX_POSTPONE_MS
      )
        this.afterGrace();
      return;
    }
    // Si el cliente habla mientras la IA responde o cuelga, se cancela eso y se le atiende.
    clearTimeout(this.afterTimer);
    this.after = undefined;
    const now = Date.now();
    // Encima de verdad: mientras la IA piensa o habla (contestar justo después es un turno normal).
    // El saludo no cuenta: hablar encima del saludo es normal.
    // Prueba: la respuesta arrancó antes de tiempo y todavía no suena: seguir hablando no es "encima".
    const early =
      !!this.deps.experiment &&
      now < this.earlyUntil &&
      this.pendingSpeech === 0 &&
      !this.firstAudioAt;
    if (early && this.current)
      this.deps.log(
        `[${this.id}] siguió hablando en la espera: se tira la respuesta adelantada y se junta`,
      );
    const onTop =
      !early &&
      this.replyStartedAt > 0 &&
      (!!this.current || this.pendingSpeech > 0);
    // Una vez por respuesta: varios pedazos encima de la misma respuesta (contestar sobre el final de una
    // pregunta) no cuentan doble (llamada del 18 dic, 5:11: entró al modo escucha con un solo turno).
    if (!onTop) this.rapidStreak = 0;
    else if (this.rapidCountedFor !== this.replyStartedAt) {
      this.rapidCountedFor = this.replyStartedAt;
      this.rapidStreak++;
    }
    if (this.rapidStreak >= BUSY_STREAK && now >= this.busyUntil) {
      this.busyUntil = now + BUSY_FOR_MS;
      this.busyAnnounced = false;
      this.deps.log(
        `[${this.id}] modo escucha: el cliente sigue hablando en pedazos, se junta todo antes de contestar`,
      );
    }
    if (!early && (this.current || this.pendingSpeech > 0)) {
      this.interruptNext = true;
      this.interrupted = true;
    }
    this.current?.abort();
    this.heard.push(said);
    this.lastHeardAt = now;
    this.scheduleReply();
  }

  /** Contesta cuando el cliente lleva replyDelayMs sin decir nada (cada palabra reinicia la espera). */
  private scheduleReply(): void {
    clearTimeout(this.replyTimer);
    // Transferencia ya pedida o en curso: lo que se haya guardado mientras la IA trabajaba ("Transfer me."
    // repetido en modo escucha) no se le manda al modelo. En Leeds (21 dic. 1:20 PM) eso pidió otra
    // respuesta, el modelo volvió a transferir y la segunda transferencia canceló la primera.
    if (this.after === 'transfer' || this.transferring) {
      if (this.heard.length)
        this.deps.log(
          `[${this.id}] cliente (esperando transferencia, no se contesta): ${this.heard.join(' ')}`,
        );
      this.heard = [];
      return;
    }
    const base = this.deps.replyDelayMs ?? 0;
    // Frase a medias ("Can I get", "and", "with…"): el cliente casi seguro sigue hablando. Se le da
    // UNFINISHED_WAIT_MS antes de contestar para no hablarle encima; una frase completa se contesta ya.
    const pending = this.heard.join(' ');
    const busy = Date.now() < this.busyUntil;
    const ms = looksUnfinished(pending)
      ? Math.max(base, UNFINISHED_WAIT_MS)
      : busy
        ? Math.max(base, BUSY_QUIET_MS)
        : base;
    // Modo escucha: una sola vez "Okay, one moment." para que sepa que se le oye mientras termina.
    // Frase a medias: todavía está pidiendo, no se le dice nada (Nick, 18 dic).
    if (
      busy &&
      !looksUnfinished(pending) &&
      !this.busyAnnounced &&
      // Si ya sonó una frase de relleno hace poco, no se encima otra.
      Date.now() - this.lastFillerAt > 3_000 &&
      (!this.current || this.current.signal.aborted) &&
      this.pendingSpeech === 0 &&
      !this.after
    ) {
      this.busyAnnounced = true;
      const line = BUSY_LINE[this.language];
      this.deps.log(`[${this.id}] asistente: ${line} (modo escucha)`);
      void this.speak(line, { backchannel: true, filler: true }).catch(
        () => undefined,
      );
    }
    const fire = () => {
      // Sigue vocalizando (audio): se espera a que se calle antes de contestar.
      if (this.voiceHolding()) {
        this.replyTimer = setTimeout(fire, 150);
        return;
      }
      const text = this.heard.join(' ').replace(/\s+/g, ' ').trim();
      this.heard = [];
      if (
        text &&
        !this.ended &&
        !this.transferring &&
        this.after !== 'transfer'
      )
        this.enqueue(() => this.respond(text));
    };
    // Prueba: el modelo arranca ya (no al terminar la espera); lo que conteste no suena antes de que pase la
    // espera. Si el cliente sigue hablando en ese rato, la respuesta se tira y se vuelve a pensar con todo
    // junto, sin contar como "habló encima" (ver earlyUntil).
    if (this.deps.experiment && ms > 0 && ms === base) {
      this.earlyUntil = Date.now() + ms;
      fire();
      return;
    }
    if (ms > 0) this.replyTimer = setTimeout(fire, ms);
    else fire();
  }

  /** Cuándo se mandó cada speak que todavía no termina de sonar (para medir la demora de Telnyx). */
  private speakSentAt: number[] = [];
  /** Cuándo debería terminar de sonar lo último que se mandó (estimado): colgar nunca antes de esto. */
  private estSpeechEndAt = 0;
  private speakStartedAt = 0;

  /** call.speak.started: cuánto tardó Telnyx en empezar a sonar la frase desde que se mandó. */
  onSpeakStarted(): void {
    this.speakStartedAt = Date.now();
    const sent = this.speakSentAt[0];
    if (sent)
      this.deps.log(
        `[${this.id}] voz: empezó a sonar ${this.speakStartedAt - sent} ms después de mandarla`,
      );
  }

  /** call.speak.ended */
  onSpeakEnded(): void {
    if (this.greetingPlaying && this.pendingSpeech <= 1) {
      this.greetingPlaying = false;
      this.greetingTailUntil = Date.now() + GREETING_TAIL_MS;
    }
    const sent = this.speakSentAt.shift();
    if (sent && this.speakStartedAt >= sent)
      this.deps.log(
        `[${this.id}] voz: sonó ${Date.now() - this.speakStartedAt} ms`,
      );
    this.pendingSpeech = Math.max(0, this.pendingSpeech - 1);
    this.lastAudioAt = Date.now();
    // Relleno ("Mm-hm.", el "Got it." mientras piensa el modelo): no va al historial ni reinicia el silencio.
    const item = this.speaking.shift();
    const filler =
      !!item && (item.filler || item.text === KEEPALIVE_LINE[this.language]);
    if (item?.filler) this.lastFillerEndAt = Date.now();
    const done = item?.text;
    if (done && !filler) this.spokenHeard.push(done);
    if (this.readingBack && this.pendingSpeech === 0) this.endReadback();
    if (this.pendingSpeech === 0 && this.after) this.afterGrace();
    // El "Mm-hm." de relleno no reinicia la espera de silencio (si no, nunca se colgaría a una línea muda).
    else if (this.pendingSpeech === 0 && !filler) this.armSilence();
  }

  /** Terminó de sonar la lectura del pedido: lo que dijo el cliente mientras tanto se atiende ahora. */
  private endReadback(): void {
    this.readingBack = false;
    clearTimeout(this.readbackGuard);
    const held = this.heldDuringReadback.splice(0);
    if (!held.length || this.ended) return;
    clearTimeout(this.silenceTimer);
    this.heard.push(...held);
    this.lastHeardAt = Date.now();
    this.scheduleReply();
  }

  /**
   * Cuando la IA termina de hablar empieza a contar el silencio del cliente. Si pasa el tiempo sin
   * que diga nada, la IA hace una pregunta corta ("Anything else?"); nunca toma el silencio como un sí.
   */
  private armSilence(): void {
    clearTimeout(this.silenceTimer);
    // Si la IA acaba de preguntar algo, se espera el silencio largo; si solo dijo "Perfect.", la
    // pausa corta para que el cliente agregue o cambie algo antes de "Anything else?".
    // "Mm-hm." mientras dicta su pedido no es una pausa corta: se le deja seguir pensando.
    const listening = isListeningAck(this.lastSpoken);
    const short = this.shortAck && !listening;
    let ms = short ? (this.deps.pauseMs ?? 0) : (this.deps.silenceMs ?? 0);
    // Pidiendo (ya hay platillos y la IA dijo "anything else?" o "Mm-hm."): más tiempo antes de
    // volver a preguntar, para no apurar a quien dicta un pedido grande.
    if (
      ms &&
      this.conversation?.hasItems &&
      (listening || asksAnythingElse(this.lastSpoken))
    )
      ms = Math.max(ms, ORDERING_SILENCE_MS);
    if (!ms || this.ended || this.transferring || this.after || this.current)
      return;
    // Prueba: pidió un momento ("one second"): se le dan HOLD_ON_WAIT_MS antes de volver a preguntar.
    if (this.deps.experiment && this.holdOnUntil > Date.now())
      ms = Math.max(ms, this.holdOnUntil - Date.now());
    if (this.silencePrompts >= 2) {
      // Ya se preguntó dos veces. Se espera un poco más y se cuelga para no dejar la línea ocupada:
      // con el pedido vacío a los ~8 s, con platillos sin confirmar a los ~18 s (queda en el log). Siempre
      // menos de KEEPALIVE_IDLE_MS: la despedida suena antes de que la compañía corte la línea muda.
      if (short || this.conversation?.hasItems === undefined) return;
      const withItems = this.conversation.hasItems;
      if (this.canTransfer) {
        // No se escuchan bien: en vez de colgar, se pasa al gerente (a los ~8 s, con o sin platillos).
        this.silenceTimer = setTimeout(() => {
          if (this.ended || this.transferring || this.after || this.current)
            return;
          if (this.pendingSpeech > 0) return;
          const open = this.conversation?.openOrderSummary;
          this.deps.log(
            `[${this.id}] sin respuesta tras dos avisos: se transfiere al gerente${open ? ` (pedido sin confirmar: ${open})` : ''}`,
          );
          this.enqueue(async () => {
            const line = NO_ANSWER_TRANSFER[this.language];
            await this.speak(line);
            this.scheduleAfter('transfer', line);
          });
        }, ms * 2);
        return;
      }
      this.silenceTimer = setTimeout(
        () => {
          if (this.ended || this.transferring || this.after || this.current)
            return;
          if (this.pendingSpeech > 0) return;
          const open = this.conversation?.openOrderSummary;
          if (open)
            this.deps.error(
              `[${this.id}] sin respuesta, pedido SIN confirmar: ${open}`,
            );
          else
            this.deps.log(
              `[${this.id}] sin respuesta y pedido vacío: se cuelga`,
            );
          this.enqueue(async () => {
            const farewell = NO_ANSWER_FAREWELL[this.language];
            await this.speak(farewell);
            this.scheduleAfter('hangup', farewell);
          });
        },
        ms * (withItems ? 3 : 2),
      );
      return;
    }
    this.silenceTimer = setTimeout(() => {
      if (this.ended || this.transferring || this.after || this.current) return;
      if (this.pendingSpeech > 0) return;
      this.silencePrompts++;
      this.enqueue(() => this.respond(short ? PAUSE_MARK : SILENCE_MARK));
    }, ms);
  }

  /**
   * El cliente dijo solo "Hello?" / "Are you there?" / "Can you hear me?". Casi siempre es que no oyó
   * nada nuestro en un rato. Se contesta al instante con una frase fija, sin el modelo, y SIN cancelar
   * lo que ya viene. Para no ser redundantes, NO se contesta cuando:
   * - ya hay una respuesta en camino (se está generando o sonando): la va a oír enseguida;
   * - lo nuestro terminó de sonar hace menos de HELLO_GRACE_MS: el "Hello?" se cruzó con nuestra voz;
   * - todavía le debemos respuesta a algo que dijo antes (se le contesta eso);
   * - ya se contestó otro "Hello?" hace menos de HELLO_REPEAT_MS ("Hello? Hello?");
   * - estamos colgando o transfiriendo.
   * Una respuesta a "[silence]" ("Are you still there?") sí se cancela: el cliente ya habló.
   */
  private onHello(said: string): void {
    this.lastHeardAt = Date.now();
    const skip = (why: string) =>
      this.deps.log(`[${this.id}] cliente: ${said} (no se repite: ${why})`);
    if (this.after) return skip('ya nos estamos despidiendo');
    if (this.heard.length) {
      this.scheduleReply();
      return skip('ya viene la respuesta a lo anterior');
    }
    if (this.current && !this.currentIsMark) {
      if (this.stillHere(said)) return;
      return skip('ya se le está contestando');
    }
    if (this.pendingSpeech > 0) return skip('está sonando nuestra voz');
    const now = Date.now();
    if (this.lastAudioAt && now - this.lastAudioAt < HELLO_GRACE_MS)
      return skip('acaba de oírnos');
    if (now - this.lastHelloAt < HELLO_REPEAT_MS)
      return skip('ya se le contestó');
    if (this.current) this.current.abort(); // la respuesta a "[silence]"
    this.lastHelloAt = now;
    const lang = this.language;
    const line = this.lastSpoken
      ? `${HELLO_BACK[lang]} ${lastQuestionOf(this.lastSpoken) ?? HELLO_GO_AHEAD[lang]}`
      : HELLO_START[lang];
    this.deps.log(`[${this.id}] cliente: ${said}`);
    clearTimeout(this.helloWait);
    this.helloWait = setTimeout(() => {
      this.helloWait = undefined;
      // En la espera llegó algo más (o ya hay respuesta en camino): el saludo no se contesta.
      if (this.heard.length || this.current || this.pendingSpeech > 0) return;
      this.enqueue(async () => {
        if (this.ended || this.after || this.transferring) return;
        this.deps.log(`[${this.id}] asistente: ${line} (frase fija)`);
        this.conversation?.noteAside?.(said, line);
        this.lastSpoken = line;
        this.shortAck = false;
        await this.speak(line);
      });
    }, HELLO_WAIT_MS);
  }

  /**
   * call.bridged mientras transferimos. Telnyx lo manda en cuanto empieza a timbrar (medios tempranos),
   * NO cuando el gerente contesta: solo se anota; la sesión sigue viva por si no contesta.
   */
  onBridged(): void {
    if (!this.transferring || this.ended) return;
    this.deps.log(`[${this.id}] timbrando al gerente`);
  }

  /** call.answered de la pierna del gerente: ahora sí contestó. La llamada ya es suya. */
  onTransferAnswered(attempt?: number): void {
    if (!this.transferring || this.ended) return;
    if (this.staleLeg(attempt, 'contestó')) return;
    if (this.deps.transferAmd) {
      // Contestó alguien o algo: se espera a saber si es persona o contestadora. Si el resultado no llega,
      // se da por persona.
      if (this.amdWait) return;
      this.deps.log(
        `[${this.id}] contestaron la transferencia: revisando si es persona o contestadora`,
      );
      this.amdWait = setTimeout(() => {
        this.amdWait = undefined;
        if (!this.transferring || this.ended) return;
        this.deps.log(
          `[${this.id}] sin resultado de contestadora: se da por contestada`,
        );
        this.finishTransfer();
      }, AMD_WAIT_MS);
      return;
    }
    this.finishTransfer();
  }

  private finishTransfer(): void {
    clearTimeout(this.amdWait);
    this.amdWait = undefined;
    this.deps.log(`[${this.id}] transferida al gerente (contestó)`);
    this.dispose();
  }

  /**
   * Resultado de la detección de contestadora en la pierna del gerente. true = era contestadora: hay que
   * colgar esa pierna (lo hace el servicio) y la IA retoma la llamada con el cliente.
   */
  onTransferMachineResult(result: string, attempt?: number): boolean {
    if (!this.transferring || this.ended) return false;
    if (this.staleLeg(attempt, `detección: ${result}`)) return false;
    clearTimeout(this.amdWait);
    this.amdWait = undefined;
    if (result !== 'machine') {
      this.deps.log(`[${this.id}] la transferencia la contestó: ${result}`);
      this.finishTransfer();
      return false;
    }
    this.onTransferFailed('contestó una contestadora', attempt);
    return true;
  }

  /**
   * La pierna del gerente colgó sin contestar (timeout, ocupado, rechazo, contestadora) o no hay gerente: se le
   * dice que el gerente no alcanzó a contestar, se ofrece tomar el pedido y se vuelve a escuchar.
   */
  onTransferFailed(reason = 'no contestó', attempt?: number): void {
    if (!this.transferring || this.ended) return;
    if (this.staleLeg(attempt, reason)) return;
    this.transferring = false;
    this.deps.log(
      `[${this.id}] el gerente ${reason}: se ofrece tomar el pedido`,
    );
    this.transferPending = false;
    this.transferIgnored = [];
    this.deps.onTransferUnanswered?.();
    // Falló: se vuelve a escuchar normal (decisión de Nick, 22 dic). Se ofrece tomar el pedido o que le llamen.
    this.enqueue(async () => {
      this.interruptNext = true;
      const line = TRANSFER_FAILED[this.language];
      this.conversation?.noteTransferFailed?.(line);
      this.deps.log(`[${this.id}] asistente: ${line}`);
      await this.startListening().catch((error: Error) =>
        this.deps.error(
          `[${this.id}] no se pudo volver a escuchar: ${error.message}`,
        ),
      );
      this.lastSpoken = line;
      await this.speak(line);
    });
  }

  /** Webhook de la pierna de un intento de transferencia anterior: se registra y no cambia nada. */
  private staleLeg(attempt: number | undefined, what: string): boolean {
    if (attempt === undefined || attempt === this.transferAttempt) return false;
    this.deps.log(
      `[${this.id}] pierna del gerente de un intento anterior (${attempt}, el actual es ${this.transferAttempt}) ${what}: se ignora`,
    );
    return true;
  }

  /** call.hangup en nuestra pierna. */
  dispose(): void {
    clearTimeout(this.amdWait);
    clearTimeout(this.helloWait);
    clearTimeout(this.looseTimer);
    this.ended = true;
    clearTimeout(this.silenceTimer);
    clearTimeout(this.replyTimer);
    clearTimeout(this.afterTimer);
    clearTimeout(this.readbackGuard);
    clearTimeout(this.partialTimer);
    clearInterval(this.keepAliveTimer);
    this.current?.abort();
  }

  /** Revisa cada segundo que la línea no se quede sin audio nuestro (ver KEEPALIVE_MS). */
  private startKeepAlive(): void {
    clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = setInterval(() => this.keepAlive(), 1_000);
    this.keepAliveTimer.unref?.();
  }

  private keepAlive(): void {
    if (this.ended) return clearInterval(this.keepAliveTimer);
    // Ya viene una respuesta (el modelo está contestando o está por contestar): un "Mm-hm." justo antes
    // suena fuera de lugar ("Mm-hm. Perfect, anything else?"). Nick, 17 dic: confundía a la gente.
    if (
      this.transferring ||
      this.after ||
      this.pendingSpeech > 0 ||
      !this.lastAudioAt ||
      this.current ||
      this.heard.length > 0
    )
      return;
    const now = Date.now();
    const quiet = now - this.lastAudioAt;
    const talking =
      this.lastVoiceAt > this.lastAudioAt &&
      now - this.lastVoiceAt < KEEPALIVE_MS;
    if (!(talking ? quiet >= KEEPALIVE_MS : quiet >= KEEPALIVE_IDLE_MS)) return;
    const line = KEEPALIVE_LINE[this.language];
    this.deps.log(
      `[${this.id}] ${Math.round(quiet / 1000)} s sin audio nuestro${talking ? ' (el cliente sigue hablando)' : ''}: "${line}" para que no se corte la llamada`,
    );
    this.lastAudioAt = now; // no se repite hasta que vuelva a pasar el tiempo
    void this.speak(line, { backchannel: true, filler: true }).catch(
      () => undefined,
    );
  }

  /** Espera hasta que el cliente lleve [ms] sin hablar (vuelve a contar si habla mientras). */
  private async quietFor(ms: number): Promise<void> {
    for (;;) {
      // Sonido sin palabras (red de seguridad): los eventos del audio ya no reinician la espera.
      const left = this.lastCallerSoundAt() + ms - Date.now();
      if (left <= 0 || this.ended) return;
      await new Promise((r) => setTimeout(r, Math.min(left, 500)));
    }
  }

  get isEnded() {
    return this.ended;
  }

  private async respond(text: string): Promise<void> {
    if (!this.conversation || this.ended) return;
    this.deps.log(`[${this.id}] cliente: ${text}`);
    if (this.interrupted) {
      // Lo que la IA no alcanzó a decir no debe quedar en el historial como si se hubiera dicho.
      this.conversation.noteInterruption?.(this.spokenHeard.join(' '));
      this.interrupted = false;
    }
    this.spokenHeard = [];
    if (this.openerCarry) {
      text = `${this.openerCarry} ${text}`;
      this.openerCarry = '';
    }
    if (this.isLooseOpening(text)) return this.answerLoose(text);
    if (this.looseTimer) {
      // Ya habló de verdad (pedido, pregunta, nombre…): no hace falta preguntarle si quiere ordenar.
      clearTimeout(this.looseTimer);
      this.looseTimer = undefined;
    }
    this.firstTurnSeen = true;
    if (this.isOpenerTurn(text)) return this.answerOpener(text);
    // Cola de la apertura ya contestada ("…for pickup." → "Sure, go ahead." → "Please."): no se le contesta
    // otra vez (prueba del 19 dic, 00:03: el "Please." fue al modelo y sonó un segundo "What can I get…").
    if (
      this.openerAnswered &&
      !this.conversation.hasItems &&
      Date.now() - this.lastSpokenAt < OPENER_TAIL_MS &&
      isOpenerTail(text)
    ) {
      this.deps.log(
        `[${this.id}] cliente (cola de la apertura, no se contesta): ${text}`,
      );
      this.armSilence();
      return;
    }
    const controller = (this.current = new AbortController());
    this.turnKind = undefined;
    this.currentIsMark = text === SILENCE_MARK || text === PAUSE_MARK;
    this.replyStartedAt = Date.now();
    this.firstAudioAt = 0;
    this.firstSentenceAt = 0;
    this.heldSince = 0;
    this.holdReason = '';
    this.heldFillerPlayed = false;
    const ackMs = this.deps.thinkingAckMs ?? THINKING_ACK_MS;
    // Turno del cliente que no pasa por el clasificador: no se sabe si fue solo pregunta.
    if (!this.currentIsMark && !(ackMs > 0 && this.conversation.classifyTurn))
      this.orderActivity = true;
    // "Still working on it." cuando la IA agrega o guarda el pedido (Nick, 18 dic: "al guardar y al agregar"),
    // si lleva más de ackMs desde que el cliente terminó sin que suene nada. En preguntas normales no.
    // El contador arranca aquí: el nombre de la herramienta llega tarde (al final de lo que piensa el modelo),
    // así que si ya pasaron los ackMs cuando llega, la frase suena de inmediato.
    let thinking: ReturnType<typeof setTimeout> | undefined;
    let orderTool = false;
    let due = false;
    let acked = false;
    // Si el modelo ya mandó su respuesta ("Perfect, anything else?"), la frase sobra aunque la herramienta
    // llegue en el mismo momento (prueba del 18 dic: sonó después de la respuesta).
    let gotText = false;
    let kind: TurnKind = 'order';
    // Platillo del menú dicho tal cual (sin esperar al clasificador): la frase de relleno lo repite.
    // Una pregunta ("Does it come with noodles?") no se repite como pedido ("Noodles, writing that down.").
    const heardItem =
      this.currentIsMark || isMenuQuestion(text)
        ? undefined
        : this.conversation.matchItem?.(text);
    // Preguntando el nombre: "No, it's not" no es una corrección del pedido. Ahí solo suena la de confirmar.
    // Paso del cierre ANTES de que el modelo procese este turno (si no, un "yes" ya lo movería de paso).
    const step = this.conversation.closingStep;
    const askingName = step === 'name' || ASKS_NAME.test(this.lastSpoken);
    const lineFor = (): string => {
      // Ya se está guardando el pedido, o el cliente contesta la pregunta del nombre: va a cocina.
      if (askingName && kind !== 'change')
        return CONFIRM_LINES.placing[this.language];
      // Dijo que sí a la lectura: falta el nombre (nunca suena a despedida).
      if (kind === 'confirm') return CONFIRM_LINES.name[this.language];
      const k = kind === 'none' ? 'order' : kind;
      // El relleno nunca repite el platillo: decía uno solo de varios ("Hibachi Salmon, writing that down."
      // tras "steak special and salmon special") y el cliente creyó que faltaba el otro y lo volvió a pedir
      // (Homewood, 19 dic, 3:41 pm: quedaron dos steaks y canceló). La IA grande dice "Anything else?".
      const list = FIRST_LINES[k][this.language];
      const used = this.firstLineUses[k] ?? 0;
      return list[used % list.length];
    };
    let wantAck = false;
    const ack = () => {
      if (acked || gotText || this.stillHereFor === controller) return;
      // Ya sonó relleno en este turno (la respuesta se volvió a pensar): sigue la rotación a su tiempo.
      if (this.fillerCount > 0) {
        acked = true;
        return;
      }
      const line = lineFor();
      if (this.thinkingAck(controller, line)) {
        acked = true;
        wantAck = false;
        const k = kind === 'none' ? 'order' : kind;
        if (k !== 'confirm')
          this.firstLineUses[k] = (this.firstLineUses[k] ?? 0) + 1;
      } else wantAck = true; // el cliente está hablando: se intenta de nuevo cuando se calle
    };
    // Respuesta lista pero detenida (silencio antes de pregunta, voz del cliente): a los HELD_REPLY_FILLER_MS
    // una frase de relleno. La IA grande manda: si su frase sale antes, esto ya no suena (Leeds, 27 dic.).
    const heldLine = (): string => {
      if (askingName) return CONFIRM_LINES.placing[this.language];
      if (kind === 'confirm') return CONFIRM_LINES.name[this.language];
      return HELD_LINE[this.language];
    };
    const heldFiller = (): boolean => {
      if (
        !gotText ||
        this.firstAudioAt ||
        !this.heldSince ||
        this.heldFillerPlayed ||
        this.current !== controller ||
        Date.now() - this.heldSince < HELD_REPLY_FILLER_MS
      )
        return false;
      // Ya sonó otro relleno en este turno: se respeta la pausa entre rellenos.
      if (
        this.fillerCount > 0 &&
        Date.now() - Math.max(this.lastFillerAt, this.lastFillerEndAt) <
          this.fillerGapMs
      )
        return true;
      const line = heldLine();
      const waited = Date.now() - this.heldSince;
      if (this.thinkingAck(controller, line)) {
        this.heldFillerPlayed = true;
        this.deps.log(
          `[${this.id}] respuesta lista pero detenida hace ${waited} ms (${this.holdReason || 'esperando'}): relleno "${line}"`,
        );
      }
      return true;
    };
    // Mientras no suene la respuesta, tras 3-4 s de silencio otra frase distinta (hasta FILLER_MAX).
    const keepFilling = setInterval(() => {
      if (heldFiller()) return;
      if (!acked) {
        if (wantAck) ack();
        return;
      }
      if (
        gotText ||
        this.firstAudioAt ||
        this.pendingSpeech > 0 ||
        this.fillerCount >= FILLER_MAX ||
        this.current !== controller ||
        Date.now() - Math.max(this.lastFillerAt, this.lastFillerEndAt) <
          this.fillerGapMs
      )
        return;
      const rot = FILLER_ROTATION[this.language];
      this.thinkingAck(controller, rot[(this.fillerCount - 1) % rot.length]);
    }, 500);
    // Ya se sabe que pidió algo del menú: no se espera al clasificador (~0.7 s) para la frase de relleno.
    if (heardItem) orderTool = true;
    if (ackMs > 0)
      thinking = setTimeout(() => {
        due = true;
        if (orderTool) ack();
      }, ackMs);
    const onTool = (name: string) => {
      if (name === 'transfer_to_manager' && !this.transferPending) {
        this.transferPending = true;
        this.transferCancelled = false;
        this.transferIgnored = [];
        this.deps.log(
          `[${this.id}] el modelo pidió transferir: ya no se escucha salvo "never mind"`,
        );
      }
      if (!FILLER_TOOLS.has(name)) return;
      orderTool = true;
      if (due) ack();
    };
    // El aviso de la herramienta llega al final (junto con la respuesta): un clasificador rápido en paralelo
    // dice antes si el cliente pidió algo o preguntó algo (pruebas del 18 dic: 6-13 s de silencio sin frase).
    if (ackMs > 0 && !this.currentIsMark && this.conversation.classifyTurn) {
      const t0 = Date.now();
      void this.conversation
        .classifyTurn(text, controller.signal)
        .then((k) => {
          if (this.current === controller) this.turnKind = k;
          // Para "volvió a marcar": solo preguntas (question/none) no cuenta como intento de pedido.
          if (k !== 'question' && k !== 'none') this.orderActivity = true;
          this.deps.log(
            `[${this.id}] clasificador: ${k} en ${Date.now() - t0} ms`,
          );
          if (k === 'none') return;
          if (askingName && k !== 'confirm') return;
          // "Can I place an order?" sin platillo: todavía no hay nada que anotar, sin "Writing that down" (23 dic.).
          if (k === 'order' && isOrderRequestOnly(text)) return;
          kind = k;
          // Pregunta: el modelo contesta rápido y sin herramientas. "Let me check that for you." solo si de
          // verdad tarda (QUESTION_ACK_MS); si no, sonaba pegada a la respuesta (prueba del 19 dic, 00:18).
          if (k === 'question') {
            const left = QUESTION_ACK_MS - (Date.now() - this.replyStartedAt);
            setTimeout(
              () => {
                if (this.current === controller && !gotText) {
                  due = true;
                  onTool('set_order_item');
                }
              },
              Math.max(0, left),
            );
            return;
          }
          onTool('set_order_item');
        })
        .catch(() => {
          // Sin clasificación no se sabe si fue solo pregunta: cuenta como intento de pedido.
          this.orderActivity = true;
        });
    }
    const sentences: string[] = [];
    const chunker = new SentenceChunker((sentence) => {
      if (!this.firstSentenceAt) this.firstSentenceAt = Date.now();
      sentences.push(sentence);
    });
    let queuedFirst = true;
    let sent = Promise.resolve();
    let firstSentence = true;
    const prevSpoken = this.lastSpoken;
    let shortened = '';
    // Los turnos de silencio ("Are you still there?") sí se repiten a propósito.
    const isMark = this.currentIsMark;
    const drain = () => {
      while (sentences.length) {
        const sentence = sentences.shift()!;
        // Ya sonó una frase de relleno ("Got it, let me fix that for you."): si la respuesta empieza con otro
        // acuse o disculpa suelta ("Sorry about that.", "Got it."), se salta para no sonar encimado (Nick, 18 dic).
        // La respuesta es otra vez la misma pregunta corta de "¿algo más?" que se acaba de decir: se dice con
        // otras palabras en vez de repetirla. Nunca se queda callada (llamada del 18 dic, 5:32: se saltó el
        // "Anything else?" y quedaron 18 s de silencio).
        let line = sentence;
        if (
          firstSentence &&
          !this.currentIsMark &&
          Date.now() - this.lastSpokenAt < NO_REPEAT_MS &&
          splitSentences(prevSpoken).length === 1 &&
          normSentence(prevSpoken) === normSentence(sentence) &&
          asksAnythingElse(sentence)
        ) {
          line = ANYTHING_ELSE_AGAIN[this.language];
          this.deps.log(
            `[${this.id}] en vez de repetir "${sentence.trim()}": "${line}"`,
          );
        }
        if (firstSentence) {
          firstSentence = false;
          // Ya sonó el relleno ("Steak Bowl, writing that down."): "Perfect, anything else?" se queda en
          // "Anything else?" para no sonar a dos respuestas seguidas (prueba del 19 dic, 00:03).
          if (
            this.fillerCount > 0 &&
            (asksAnythingElse(line) || this.deps.experiment) &&
            LEAD_ACK_ANYTHING.test(line.trim())
          ) {
            const rest = line.trim().replace(LEAD_ACK_ANYTHING, '');
            line = rest.charAt(0).toUpperCase() + rest.slice(1);
          }
          if (this.fillerCount > 0 && LEAD_ACK.test(line.trim())) {
            this.deps.log(
              `[${this.id}] se salta "${line.trim()}" (ya sonó la frase de relleno)`,
            );
            continue;
          }
        }
        const first = queuedFirst;
        queuedFirst = false;
        sent = sent.then(async () => {
          // La primera frase entra a la espera: desde aquí cuenta para el relleno de respuesta detenida.
          const held = first && !this.firstAudioAt;
          // Prueba: respuesta adelantada; no suena antes de que pase la espera normal.
          if (first && this.earlyUntil > Date.now())
            await new Promise((r) =>
              setTimeout(r, this.earlyUntil - Date.now()),
            );
          if (controller.signal.aborted) return undefined;
          const t0 = Date.now();
          if (held) this.heldSince = t0;
          // Una pregunta no se le hace al cliente mientras habla: se espera a que lleve
          // QUESTION_WAIT_MS callado. Si vuelve a hablar, la respuesta se cancela (ver onTranscript).
          if (isQuestion(line)) await this.quietFor(QUESTION_WAIT_MS);
          const tq = Date.now();
          await this.untilCallerQuiet(controller.signal);
          if (held) {
            this.heldSince = 0;
            const tv = Date.now();
            this.holdReason =
              tv - t0 > 50 && this.soundWithoutWords()
                ? 'red de seguridad'
                : tq - t0 > 50
                  ? 'silencio antes de pregunta'
                  : tv - tq > 50
                    ? 'voz del cliente'
                    : 'ninguno';
          }
          if (controller.signal.aborted) return undefined;
          // Ya sonó el relleno de respuesta detenida ("Great, just one more thing."): se salta un acuse suelto
          // ("Great!") y el acuse del principio de la frase, igual que con los otros rellenos.
          if (first && this.heldFillerPlayed) {
            if (LEAD_ACK.test(line.trim())) {
              this.deps.log(
                `[${this.id}] se salta "${line.trim()}" (ya sonó la frase de relleno)`,
              );
              return undefined;
            }
            if (LEAD_ACK_ANYTHING.test(line.trim())) {
              const rest = line.trim().replace(LEAD_ACK_ANYTHING, '');
              line = rest.charAt(0).toUpperCase() + rest.slice(1);
            }
          }
          // La misma pregunta que se acaba de hacer ("Did you mean the Shrimp Bowl or the Steak Bowl?" →
          // "Was that the Shrimp Bowl or the Steak Bowl?" 3 s después): en vez de repetirla entera, se espera
          // 1 s de silencio y se pide que lo repita corto (Nick, 19 dic, prueba de las 00:18).
          if (
            !isMark &&
            isQuestion(line) &&
            // Solo preguntas de opción ("¿el Shrimp Bowl o el Steak Bowl?"). Una pregunta del pedido (término,
            // nombre) se dice tal cual: "Sorry, could you repeat that?" ahí costó dos pedidos (Hoover, 19 dic,
            // 2:10 y 4:45 pm: el cliente ya lo había dicho y colgó).
            /\bor\b|\bo\b/i.test(line) &&
            Date.now() - this.lastSpokenAt < REPEAT_QUESTION_MS &&
            sameQuestion(lastQuestionOf(prevSpoken), line)
          ) {
            await this.quietFor(REPEAT_QUESTION_QUIET_MS);
            if (controller.signal.aborted) return undefined;
            const short = SAY_AGAIN[this.language];
            this.deps.log(
              `[${this.id}] misma pregunta tan pronto ("${line.trim()}"): "${short}"`,
            );
            shortened = short;
            return this.speak(short);
          }
          return this.speak(line);
        });
      }
    };
    try {
      const result = await this.conversation.reply(
        text,
        {
          onToken: (token) => {
            if (token.trim()) gotText = true;
            chunker.push(token);
            drain();
          },
          onFlush: () => {
            chunker.end();
            drain();
          },
          onTool: (name) => {
            // Herramienta de verdad del modelo (el clasificador también llama a onTool, eso no cuenta).
            if (name === 'set_order_item') this.orderActivity = true;
            onTool(name);
          },
          onLanguage: (language) => {
            // Lo que ya se dijo va en el idioma anterior; lo que sigue, en el nuevo.
            chunker.end();
            drain();
            sent = sent.then(() => this.switchLanguage(language));
          },
        },
        controller.signal,
      );
      chunker.end();
      drain();
      await sent;
      // El cliente habló cuando la respuesta ya estaba lista pero antes de que sonara: no la oyó (o solo
      // una parte). Se anota como interrumpida para que el historial quede con lo que de verdad oyó.
      if (controller.signal.aborted) this.interrupted = true;
      this.deps.log(
        `[${this.id}] asistente: ${shortened ? `${shortened} (en vez de: ${result.spoken})` : result.spoken}${controller.signal.aborted ? ' [cortada: el cliente habló antes de oírla]' : ''}`,
      );
      // Si se dijo "Sorry, could you repeat that?" en lugar de la pregunta repetida, eso es lo que oyó.
      this.lastSpoken = shortened || result.spoken;
      // Solo si de verdad se oyó (una respuesta cortada no cuenta para "no repetir").
      if (!controller.signal.aborted) this.lastSpokenAt = Date.now();
      this.shortAck = isShortAck(result.spoken);
      // Ya se está transfiriendo (esta respuesta venía en camino cuando empezó la transferencia): no se
      // agenda otra transferencia ni se cuelga. Una segunda transferencia cancela la primera pierna
      // ("originator_cancel") y el cliente se queda sin gerente (Leeds, 21 dic. 1:20 PM).
      if (this.transferring || this.after === 'transfer') {
        if (result.transfer || result.endCall)
          this.deps.log(
            `[${this.id}] ya se está transfiriendo: no se repite la transferencia`,
          );
      } else if (result.transfer && this.transferCancelled) {
        this.deps.log(
          `[${this.id}] el cliente canceló la transferencia: no se transfiere`,
        );
      } else if (result.transfer) {
        this.transferIgnored = [];
        this.scheduleAfter('transfer', result.spoken);
      } else if (result.endCall) this.scheduleAfter('hangup', result.spoken);
    } catch (error) {
      if (controller.signal.aborted) {
        // El cliente habló encima: no es un error. Aunque todavía no sonara nada, el historial debe
        // quedar con lo que de verdad oyó (y lo que siga diciendo se junta con lo anterior).
        this.interrupted = true;
        return;
      }
      this.deps.error(`[${this.id}] ${(error as Error).message}`);
      await this.speak(APOLOGY[this.language]).catch(() => undefined);
    } finally {
      clearTimeout(thinking);
      clearInterval(keepFilling);
      if (this.current === controller && this.holdingReply) {
        this.holdingReply = false;
        const held = this.heldTranscripts.splice(0);
        if (held.length && !this.ended) {
          this.heard.push(...held);
          this.lastHeardAt = Date.now();
          this.scheduleReply();
        }
      }
      if (this.current === controller) {
        this.current = undefined;
        this.currentIsMark = false;
        // Se pidió transferir pero al final no se transfirió (rechazada, sin gerente, respuesta cortada): se
        // vuelve a escuchar normal y lo que dijo mientras tanto sí cuenta.
        if (
          this.transferPending &&
          this.after !== 'transfer' &&
          !this.transferring
        )
          this.endTransferPending('no se transfirió');
      }
    }
  }

  /** Fin de la espera de transferencia sin transferir: lo ignorado vuelve a contar y se contesta. */
  private endTransferPending(why: string): void {
    this.transferPending = false;
    const ignored = this.transferIgnored.splice(0);
    if (!ignored.length || this.ended) return;
    this.deps.log(
      `[${this.id}] se vuelve a escuchar (${why}): ${ignored.join(' ')}`,
    );
    this.heard.push(...ignored);
    this.lastHeardAt = Date.now();
    this.scheduleReply();
  }

  /** "Never mind" / "no wait" antes de mandar el comando: no se transfiere y se sigue la llamada normal. */
  private cancelTransfer(said: string): void {
    this.deps.log(`[${this.id}] cliente canceló la transferencia: ${said}`);
    this.transferCancelled = true;
    this.transferPending = false;
    this.transferIgnored = [];
    if (this.after === 'transfer') {
      this.after = undefined;
      clearTimeout(this.afterTimer);
    }
    this.current?.abort();
    this.conversation?.noteTransferCancelled?.();
    this.heard.push(said);
    this.lastHeardAt = Date.now();
    this.scheduleReply();
  }

  /**
   * IA chica: apertura sin pedido ("Can I place an order for pickup?"). La primera se contesta con una frase
   * fija corta cuando el cliente se calla; las siguientes no se contestan (se le deja pedir). El modelo grande
   * no se llama hasta que pide algo del menú o pregunta algo. true si ya se atendió el turno.
   */
  /**
   * Frase suelta al empezar (antes de pedir nada) que no pide, no pregunta y no nombra un platillo: puede ser
   * alguien de fondo ("I don't know", Homewood 23 dic. 6:21 pm). No va al modelo grande (no inventa
   * sugerencias): una frase fija neutra y, si en LOOSE_CHECK_MS no dice nada del pedido, una sola pregunta de
   * si quiere ordenar. Las frases sueltas en ese rato no se contestan (no ráfagas). Nick, 23 dic.
   */
  private isLooseOpening(text: string): boolean {
    const conv = this.conversation;
    // Solo con la conversación real (sabe si hay pedido); el pedido tiene que estar vacío.
    if (!conv || conv.hasItems !== false || this.after || this.transferring)
      return false;
    if (conv.closingStep && conv.closingStep !== 'ordering') return false;
    if (this.firstTurnSeen && !this.looseTimer) return false;
    if (text === SILENCE_MARK || text === PAUSE_MARK) return false;
    if (isOpener(text) || isMenuQuestion(text) || conv.matchItem?.(text))
      return false;
    return isLoosePhrase(text);
  }

  private async answerLoose(text: string): Promise<void> {
    if (this.looseAnswered) {
      this.deps.log(
        `[${this.id}] cliente (frase suelta, posible ruido de fondo; no se contesta): ${text}`,
      );
      return;
    }
    this.looseAnswered = true;
    this.openerAnswered = true;
    const line = LOOSE_GO_AHEAD[this.language];
    this.deps.log(
      `[${this.id}] frase suelta al inicio (posible ruido de fondo): "${text}"`,
    );
    this.deps.log(`[${this.id}] asistente: ${line} (frase fija)`);
    this.conversation?.noteAside?.(text, line);
    this.lastSpoken = line;
    this.lastSpokenAt = Date.now();
    await this.speak(line);
    const wait =
      Math.max(0, this.estSpeechEndAt - Date.now()) +
      (this.deps.looseCheckMs ?? LOOSE_CHECK_MS);
    this.looseTimer = setTimeout(() => {
      this.looseTimer = undefined;
      this.firstTurnSeen = true;
      if (
        this.ended ||
        this.after ||
        this.transferring ||
        this.current ||
        this.conversation?.hasItems
      )
        return;
      const ask = LOOSE_CHECK[this.language];
      this.deps.log(
        `[${this.id}] tras la frase suelta no dijo nada del pedido: "${ask}"`,
      );
      this.conversation?.noteAside?.('', ask);
      this.lastSpoken = ask;
      this.lastSpokenAt = Date.now();
      void this.speak(ask).then(() => this.armSilence());
    }, wait);
  }

  private isOpenerTurn(text: string): boolean {
    const conv = this.conversation;
    return (
      !!conv &&
      text !== SILENCE_MARK &&
      text !== PAUSE_MARK &&
      !conv.hasItems &&
      (!conv.closingStep || conv.closingStep === 'ordering') &&
      !this.after &&
      isOpener(text)
    );
  }

  private async answerOpener(text: string): Promise<void> {
    const conv = this.conversation!;
    // "Can I place an order?": quería pedir (no es una llamada de solo preguntas).
    this.orderActivity = true;
    if (this.openerAnswered) {
      // Prueba: la segunda vez que pregunta si puede pedir se le contesta "Yes I'm ready!" (una sola vez).
      if (this.deps.experiment && !this.openerAnsweredAgain) {
        this.openerAnsweredAgain = true;
        const again = EXPERIMENT_OPENER[this.language][1];
        this.deps.log(
          `[${this.id}] asistente: ${again} (IA chica, otra apertura)`,
        );
        conv.noteAside?.(text, again);
        this.lastSpoken = again;
        this.lastSpokenAt = Date.now();
        await this.speak(again);
        this.armSilence();
        return;
      }
      this.deps.log(
        `[${this.id}] cliente (otra apertura, no se contesta: se le deja pedir): ${text}`,
      );
      this.armSilence();
      return;
    }
    const controller = (this.current = new AbortController());
    this.turnKind = undefined;
    try {
      while (!controller.signal.aborted && !this.ended) {
        const left = this.lastCallerSoundAt() + OPENER_QUIET_MS - Date.now();
        if (left <= 0 && !this.voiceHolding()) break;
        await new Promise((r) => setTimeout(r, Math.min(left, 200)));
      }
      if (controller.signal.aborted || this.ended) {
        // Siguió hablando ("I wanna order… the chicken and steak"): la apertura va junto con lo que siga.
        this.deps.log(
          `[${this.id}] siguió hablando tras la apertura: se junta con lo que sigue`,
        );
        this.openerCarry = text;
        return;
      }
      this.openerAnswered = true;
      const line = this.deps.experiment
        ? EXPERIMENT_OPENER[this.language][0]
        : OPENER_GO_AHEAD[this.language];
      this.deps.log(`[${this.id}] asistente: ${line} (IA chica, apertura)`);
      conv.noteAside?.(text, line);
      this.lastSpoken = line;
      this.lastSpokenAt = Date.now();
      await this.speak(line);
      return;
    } finally {
      if (this.current === controller) {
        this.current = undefined;
        this.releaseHeld('terminó la apertura');
      }
    }
  }

  /**
   * Suelta lo que se guardó "para atender después" cuando ya no hay respuesta en camino que lo atienda
   * (Hoover, 19 dic, 4:45 pm: un "Hello?" durante la apertura dejó el candado puesto y el cliente pidió
   * 100 s sin respuesta).
   */
  private releaseHeld(why: string): void {
    if (!this.holdingReply) return;
    this.holdingReply = false;
    this.stillHereFor = undefined;
    const held = this.heldTranscripts.splice(0);
    if (!held.length || this.ended) return;
    this.deps.log(
      `[${this.id}] se suelta lo guardado (${why}): ${held.join(' ')}`,
    );
    this.heard.push(...held);
    this.lastHeardAt = Date.now();
    this.scheduleReply();
  }

  /** El modelo sigue pensando y no ha sonado nada: "Got it." (ver THINKING_ACK_MS). */
  /**
   * "Are you still there?" mientras la IA sigue trabajando y no está sonando nada: "Yes, I'm still here! Just
   * one moment…" sin cortar la respuesta que viene (Nick, 18 dic). Una vez por turno. true si la dijo.
   */
  private stillHere(said: string): boolean {
    const controller = this.current;
    if (
      !controller ||
      this.currentIsMark ||
      controller.signal.aborted ||
      this.firstAudioAt ||
      this.pendingSpeech > 0 ||
      this.stillHereFor === controller ||
      this.after ||
      this.transferring
    )
      return false;
    this.stillHereFor = controller;
    // Hay pedido (o lo que está contestando es un pedido): "getting that ready"; si no, solo "One second".
    const orderInFlight =
      this.conversation?.hasItems ||
      this.turnKind === 'order' ||
      this.turnKind === 'change';
    const line = orderInFlight
      ? STILL_HERE_LINE[this.language]
      : STILL_HERE_EMPTY_LINE[this.language];
    this.deps.log(`[${this.id}] cliente (mientras sigue trabajando): ${said}`);
    this.deps.log(`[${this.id}] asistente: ${line} (frase fija)`);
    if (!this.holdingReply) {
      this.holdingReply = true;
      this.heldTranscripts = [];
    }
    this.lastAudioAt = Date.now();
    void this.speak(line, {
      backchannel: true,
      filler: true,
      keep: true,
    }).catch(() => undefined);
    return true;
  }

  private thinkingAck(
    controller: AbortController,
    line = THINKING_LINE[this.language],
  ): boolean {
    if (
      this.ended ||
      this.after ||
      this.transferring ||
      controller.signal.aborted ||
      this.current !== controller ||
      this.firstAudioAt ||
      this.pendingSpeech > 0 ||
      Date.now() < this.earlyUntil
    )
      return false;
    // El cliente está hablando: no se le habla encima (Nick, 18 dic).
    if (Date.now() - this.lastCallerSoundAt() < CALLER_TALKING_MS) return false;
    if (this.voiceHolding()) return false;
    this.deps.log(
      `[${this.id}] el modelo lleva ${Date.now() - this.replyStartedAt} ms: "${line}" mientras contesta`,
    );
    this.holdingReply = true;
    this.heldTranscripts = [];
    this.lastAudioAt = Date.now();
    this.fillerCount++;
    this.lastFillerAt = Date.now();
    this.fillerGapMs =
      FILLER_GAP_MIN_MS +
      Math.random() * (FILLER_GAP_MAX_MS - FILLER_GAP_MIN_MS);
    void this.speak(line, { backchannel: true, filler: true }).catch(
      () => undefined,
    );
    return true;
  }

  private async speak(
    text: string,
    /** keep: relleno que nunca se cancela aunque llegue la respuesta (termina y la respuesta sigue después). */
    opts: { backchannel?: boolean; filler?: boolean; keep?: boolean } = {},
  ): Promise<void> {
    if (this.ended) return;
    if (!opts.backchannel && !this.firstAudioAt && this.replyStartedAt) {
      this.firstAudioAt = Date.now();
      this.fillerCount = 0;
      this.burstRestarts = 0;
      // Si el cliente siguió hablando y se juntó con lo anterior, lastHeardAt queda después del inicio:
      // no hay espera negativa.
      const heard = this.lastHeardAt
        ? Math.max(0, this.replyStartedAt - this.lastHeardAt)
        : 0;
      // modelo = hasta la primera frase completa; retenida = desde esa frase hasta mandar la voz (Leeds, 27 dic.:
      // "modelo 10744 ms" eran ~1 s del modelo y ~10 s esperando que se callara un pitido).
      const ready = this.firstSentenceAt || this.firstAudioAt;
      const held = Math.max(0, this.firstAudioAt - ready);
      this.deps.log(
        `[${this.id}] latencia: espera ${heard} ms + modelo ${Math.max(0, ready - this.replyStartedAt)} ms + retenida ${held} ms (${held > 50 ? this.holdReason || 'ninguno' : 'ninguno'}) hasta mandar la voz`,
      );
    }
    if (!opts.backchannel && !opts.filler && isReadbackStart(text)) {
      this.readingBack = true;
      this.heldDuringReadback = [];
      // Tope por si nunca llega el fin de voz de Telnyx: a los 30 s se vuelve a escuchar normal.
      clearTimeout(this.readbackGuard);
      this.readbackGuard = setTimeout(() => {
        if (this.readingBack) this.endReadback();
      }, 30_000);
    }
    const voice = this.deps.voice[this.language];
    // La IA grande va a hablar y la frase de relleno se mandó pero todavía no empieza a sonar: se cancela el
    // relleno (la grande tiene prioridad). Si el relleno ya está sonando, termina y la grande sigue después
    // (Telnyx las encola): nunca suenan encimadas ni se cortan (Nick, 19 dic).
    const fillerWaiting =
      !opts.backchannel &&
      !opts.filler &&
      this.speaking.length === 1 &&
      this.speaking[0].filler &&
      !this.speaking[0].keep &&
      this.speakStartedAt < (this.speakSentAt[0] ?? 0) &&
      Date.now() - (this.speakSentAt[0] ?? 0) < FILLER_CANCEL_WINDOW_MS;
    if (fillerWaiting)
      this.deps.log(
        `[${this.id}] relleno cancelado ("${this.speaking[0].text}"): contesta la IA grande`,
      );
    // Un "Mm-hm." de relleno no corta nada ni gasta el corte pendiente de la respuesta que viene.
    const stop =
      !opts.backchannel && (this.interruptNext || fillerWaiting)
        ? 'all'
        : undefined;
    if (!opts.backchannel) this.interruptNext = false;
    // Con stop=all Telnyx descarta la cola: solo queda pendiente este speak.
    this.pendingSpeech = stop ? 1 : this.pendingSpeech + 1;
    const entry = { text, filler: !!opts.filler, keep: !!opts.keep };
    {
      const now = Date.now();
      const words = text.trim().split(/\s+/).length;
      this.estSpeechEndAt =
        (stop
          ? now + TELNYX_SPEAK_LAG_MS
          : Math.max(this.estSpeechEndAt, now + TELNYX_SPEAK_LAG_MS)) +
        words * MS_PER_SPOKEN_WORD;
    }
    this.speaking = stop ? [entry] : [...this.speaking, entry];
    this.speakSentAt = stop ? [Date.now()] : [...this.speakSentAt, Date.now()];
    try {
      await this.deps.commands.speak(this.id, text, {
        voice: voice.ttsVoice,
        language: voice.ttsLanguage,
        stop,
      });
    } catch (error) {
      this.speakSentAt.pop();
      this.pendingSpeech = Math.max(0, this.pendingSpeech - 1);
      // Si la voz falla, la lectura no puede dejar al cliente sin que se le atienda.
      if (this.readingBack && this.pendingSpeech === 0) this.endReadback();
      throw error;
    }
  }

  /**
   * "Solo preguntas": nunca se agregó un platillo ni hubo un turno de pedido, cambio o confirmación. Una llamada
   * así no cuenta para "volvió a marcar" (Hoover, 27 dic.: preguntó el horario, volvió a marcar y la regla lo
   * mandó directo al gerente).
   */
  get questionsOnly(): boolean {
    return !this.orderActivity && !this.conversation?.hasItems;
  }

  /** Se le pidió a Telnyx transcribir al cliente en algún momento (para detectar llamadas sin voz). */
  private everListened = false;
  get listened(): boolean {
    return this.everListened;
  }

  private async startListening(): Promise<void> {
    if (this.ended) return;
    this.everListened = true;
    await this.deps.commands.startTranscription(this.id, {
      engine: this.deps.stt.engine,
      // Flux solo entiende inglés: en español se usa nova-3.
      model:
        this.language === 'es' && this.deps.stt.model.includes('flux')
          ? 'deepgram/nova-3'
          : this.deps.stt.model,
      utteranceEndMs: this.deps.stt.utteranceEndMs,
      interimResults: true,
      keyterms: await this.deps.stt.keyterms?.().catch(() => []),
      language: this.deps.voice[this.language].sttLanguage,
    });
  }

  private async switchLanguage(language: CallLanguage): Promise<void> {
    if (language === this.language) return;
    this.language = language;
    this.deps.log(`[${this.id}] idioma → ${language}`);
    // El reconocimiento de voz se reinicia con el idioma nuevo.
    await this.deps.commands.stopTranscription(this.id).catch(() => undefined);
    await this.startListening();
  }

  /** Cuelga o transfiere cuando termine de decirse lo pendiente (con tope por si no llega el evento). */
  private scheduleAfter(action: 'hangup' | 'transfer', spoken: string): void {
    // Una transferencia ya pedida o en curso no se pide otra vez.
    if (
      action === 'transfer' &&
      (this.transferring || this.after === 'transfer')
    ) {
      this.deps.log(`[${this.id}] transferencia ya pedida: no se agenda otra`);
      return;
    }
    this.after = action;
    this.afterSince = Date.now();
    if (action === 'hangup') this.goodbyes++;
    // Al transferir no queda nada pendiente por contestar: ni texto ya oído ni una respuesta agendada.
    if (action === 'transfer') {
      clearTimeout(this.replyTimer);
      this.heard = [];
    }
    if (this.pendingSpeech === 0) return this.afterGrace();
    const ms = Math.min(15_000, 2_000 + spoken.length * 75);
    this.afterTimer = setTimeout(() => this.runAfter(), ms);
  }

  /**
   * Terminó de hablar. Para colgar se esperan unos segundos: si el cliente dice algo después de la
   * despedida, la llamada sigue y se le contesta.
   */
  private afterGrace(): void {
    clearTimeout(this.afterTimer);
    // Con el pedido confirmado no hay espera: terminó la despedida, se cuelga.
    const grace = this.conversation?.orderConfirmed
      ? 0
      : (this.deps.hangupGraceMs ?? HANGUP_GRACE_MS);
    // Colgar: nunca antes de que termine de sonar la despedida, aunque el conteo de fines de voz se adelante
    // (prueba del 19 dic, 01:35: colgó a media frase).
    const wait =
      this.after === 'hangup' && this.deps.guardSpeechEnd
        ? Math.max(grace, this.estSpeechEndAt - Date.now())
        : grace;
    if (wait <= 0) return this.runAfter();
    this.afterTimer = setTimeout(() => this.runAfter(), wait);
  }

  private runAfter(): void {
    const action = this.after;
    this.after = undefined;
    clearTimeout(this.afterTimer);
    if (!action || this.ended) return;
    if (action === 'transfer') {
      if (this.transferring) return;
      // Desde aquí la llamada ya es del gerente: se marca enseguida (antes de buscar el número y mandar el
      // comando) para que lo que diga el cliente mientras tanto ("Hello?") no le pida otra respuesta al
      // modelo, que volvía a pedir la transferencia y cancelaba la primera (Leeds, 21 dic. 1:20 PM).
      this.transferring = true;
      this.current?.abort();
      clearTimeout(this.replyTimer);
      this.heard = [];
    }
    this.enqueue(async () => {
      if (action === 'hangup') {
        await this.deps.commands.hangup(this.id);
        return;
      }
      if (this.ended) return;
      const attempt = ++this.transferAttempt;
      const target = await this.deps.transferTarget();
      if (!target) return this.onTransferFailed('no está configurado', attempt);
      this.deps.log(
        `[${this.id}] transfiriendo a ${target}${attempt > 1 ? ` (intento ${attempt})` : ''}`,
      );
      // La grabación sigue durante la transferencia (decisión de Nick, 23 dic.): se oye si el gerente
      // contesta y qué se habla. Se detiene sola al colgar.
      await this.deps.commands
        .stopTranscription(this.id)
        .catch(() => undefined);
      try {
        await this.deps.commands.transfer(this.id, {
          to: target,
          from: this.call.to,
          timeoutSecs: 30,
          targetLegClientState: encodeClientState({
            transferOf: this.id,
            attempt,
          } satisfies TransferLegState),
          ...(this.deps.transferAmd
            ? { answeringMachineDetection: this.deps.transferAmd }
            : {}),
        });
      } catch (error) {
        this.deps.error(`[${this.id}] ${(error as Error).message}`);
        this.onTransferFailed('no se pudo marcar', attempt);
      }
    });
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => {
      this.deps.error(`[${this.id}] ${(error as Error).message}`);
    });
  }

  /** Para pruebas: espera a que se procese todo lo encolado. */
  idle(): Promise<void> {
    return this.queue;
  }
}
