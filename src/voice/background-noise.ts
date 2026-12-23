import type { CallLanguage } from '../ai/conversation';

/**
 * Ruido de fondo (tele, gente ajena a la llamada): etiqueta cada frase del cliente sin costo (capa 1) y cuenta
 * las que no le hablan al restaurante. Con 2 seguidas, la IA pide una sola vez que se acerque al teléfono.
 * Investigación de Nick (CloudWatch 11–23 dic, 446 llamadas): el "none" del clasificador no sirve solo como
 * señal de ruido; lo que de verdad cuesta pedidos es la tele o gente ajena (22 dic, Hoover 5:08 y 5:11 pm).
 */
export type TurnLabel =
  'pedido' | 'persona' | 'control' | 'nombre' | 'corta' | 'pregunta' | 'ajena';

/** Palabras de comida que cuentan aunque el menú de la sucursal no las traiga en el nombre. */
const FOOD_WORDS = [
  'hibachi',
  'chicken',
  'steak',
  'shrimp',
  'salmon',
  'filet',
  'scallops?',
  'lobster',
  'tofu',
  'veggies?',
  'vegetables?',
  'rice',
  'noodles?',
  'lo mein',
  'yakisoba',
  'bowls?',
  'combos?',
  'plates?',
  'dinners?',
  'specials?',
  'bento',
  'rolls?',
  'sushi',
  'sides?',
  'wings?',
  'soup',
  'salad',
  'gyoza',
  'dumplings?',
  'egg rolls?',
  'spring rolls?',
  'drinks?',
  'sodas?',
  'cokes?',
  'sprite',
  'tea',
  'water',
  'sauces?',
  'yum yum',
  'teriyaki',
  'medium',
  'well done',
  'fried',
  'orders?',
  'pollo',
  'camar[oó]n',
  'carne',
  'arroz',
  'combinaci[oó]n',
  'plato',
  'platillos?',
  'allerg(?:ic|y|ies)',
  'pick ?up',
  'to go',
  'al[eé]rgic[oa]',
];
/** Palabras del nombre de un platillo que no dicen nada (no cuentan como pedido). */
const STOP = new Set([
  'the',
  'and',
  'with',
  'for',
  'of',
  'a',
  'an',
  'or',
  'to',
  'in',
  'on',
  'my',
  'your',
  'our',
  'house',
  'new',
  'small',
  'large',
  'regular',
  'extra',
  'style',
  'special',
  'all',
  'one',
  'two',
  'three',
  'kid',
  'kids',
]);
const NUMBERS =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a couple|un|una|dos|tres|cuatro|cinco|\\d+)';
/** Pedirlo con palabras: "can I get…", "I'd like…", "and then…". */
const ORDER_PHRASE =
  /\b(?:can|could|may) (?:i|we) (?:get|have|do|order)\b|\blet me (?:get|have|do|order)\b|\bi'?d like\b|\bi (?:want|wanna|need|gotta get)\b|\bi'?ll (?:have|take|do|get)\b|\bgive me\b|\band then\b|\balso\b|\bquiero\b|\bme (?:da|das|pone|trae)\b/i;
/** Un número cuenta si va con un platillo o con un verbo de pedir ("take four off and do three"); "ate the other seven" no. */
const NUMBER_VERB = new RegExp(
  `\\b(?:take|do|make|add|get|want|need|order|have|put|off)\\b[^.?!]{0,30}\\b${NUMBERS}\\b|\\b${NUMBERS}\\b[^.?!]{0,20}\\b(?:of (?:those|them|these|that)|off|more)\\b`,
  'i',
);
const PERSON =
  /\b(?:manager|representative|person|human|somebody|someone|operator|customer service|agent|owner|transfer|front desk|team member|gerente|encargad[oa])\b/i;
/** Cierres y confirmaciones (reinician el conteo). */
const CLOSER =
  /\b(?:that'?s (?:all|it|correct|right)|that'?ll be (?:it|all)|that should be (?:it|all)|sounds (?:good|right|great)|i think that'?s (?:it|all)|read (?:it |that |them )?back|read back|repeat|say that (?:again|one more time)|one more time|tell me what you (?:have|got)|what you (?:have|got) so far|now tell me what you got|confirm|es todo|eso es todo|est[aá] bien|correcto|good ?bye|bye|thank you for your time)\b/i;
/** Pausas del que está decidiendo ("hold on", "let me see"): no reinician, pero tampoco son ajenas. */
const HOLDING =
  /\b(?:hold on|one (?:second|sec|moment|minute)|give me a (?:second|sec|minute)|let me (?:see|think|check|look)|call you back|un momento|espere?)\b/i;
const SHORT_LEAD =
  /^(?:yes|yeah|yep|yup|no|nope|okay|ok|alright|all right|sure|hello|hi|thanks|thank you|wait|hold on|sorry|s[ií]|bueno|gracias|perd[oó]n)\b/i;
const QUESTION =
  /\?|\b(?:open|hours|close|closing|christmas|where|address|directions|deliver|delivery|discount)\b/i;
const ASKS_NAME = /\bname\b|\bnombre\b/i;
/** Nombre deletreado: "Craig, c r a i g". */
const SPELLED = /\b[a-z]\b(?:[\s,.-]+\b[a-z]\b){2,}/i;

export const wordCount = (text: string): number =>
  text
    .trim()
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex con las palabras de comida y las de los nombres del menú de la sucursal. */
export function menuWordsRegex(menuNames: string[] = []): RegExp {
  const words = new Set<string>(FOOD_WORDS);
  for (const name of menuNames)
    for (const w of name.toLowerCase().split(/[^\p{L}']+/u))
      if (w.length >= 3 && !STOP.has(w)) words.add(escape(w));
  return new RegExp(`\\b(?:${[...words].join('|')})\\b`, 'i');
}

const DEFAULT_MENU = menuWordsRegex();

/** Etiqueta de una frase del cliente (capa 1, sin red). */
export function labelTurn(
  text: string,
  lastAssistantLine = '',
  menu: RegExp = DEFAULT_MENU,
): TurnLabel {
  const t = text.trim();
  const words = wordCount(t);
  if (PERSON.test(t)) return 'persona';
  if (ASKS_NAME.test(lastAssistantLine) && (words <= 6 || SPELLED.test(t)))
    return 'nombre';
  if (SPELLED.test(t)) return 'nombre';
  if (menu.test(t) || ORDER_PHRASE.test(t) || NUMBER_VERB.test(t))
    return 'pedido';
  if (CLOSER.test(t) || HOLDING.test(t) || (words <= 6 && SHORT_LEAD.test(t)))
    return 'control';
  if (words <= 4) return 'corta';
  if (QUESTION.test(t)) return 'pregunta';
  return 'ajena';
}

/** ¿Este 'control' es un cierre o confirmación (reinicia el conteo)? Un "yes"/"okay" suelto no. */
export function isCloser(text: string): boolean {
  return CLOSER.test(text);
}

/** Frases para retomar después del aviso ("oh my bad", "are you ready?", "hello?"). */
const RESUME =
  /\b(?:my bad|sorry|i'?m sorry|okay|ok|alright|i'?m (?:just )?ready|are you ready|ready to take|where were we|hello|go ahead|i'?m here|i'?m back|hold on|perd[oó]n|disculpe?|listo|bueno|ya)\b/i;
export function isResume(text: string): boolean {
  return RESUME.test(text);
}

/** ¿Nombra un platillo? ("take my order" no cuenta: la palabra "order" sola no es un platillo). */
export function mentionsDish(
  text: string,
  menu: RegExp = DEFAULT_MENU,
): boolean {
  return menu.test(text.replace(/\borders?\b/gi, ''));
}

/** "Hello?" o "are you there?" (para contestar "Yes, I'm here!" antes). */
export function asksIfThere(text: string): boolean {
  return /\b(?:hello|are you (?:there|still there)|can you hear me|bueno|me escucha|est[aá] ah[ií])\b/i.test(
    text,
  );
}

export type ResumeChoice = 'readback' | 'restart' | 'dishes' | 'unclear';
/** Qué escogió el cliente entre las dos opciones (repetir lo que hay / empezar de nuevo). */
export function resumeChoice(text: string, label: TurnLabel): ResumeChoice {
  if (
    /\b(?:start (?:it )?over|from the (?:start|beginning|top)|start again|again from|new order|scratch|the second|second one|empezar|desde el principio|de nuevo|otra vez|la segunda)\b/i.test(
      text,
    )
  )
    return 'restart';
  if (
    /\b(?:read|repeat|go over|what you (?:have|got)|tell me|the first|first one|repetir|rep[ií]tame|lo que tiene|la primera)\b/i.test(
      text,
    )
  )
    return 'readback';
  if (label === 'pedido') return 'dishes';
  return 'unclear';
}

/** Frases fijas (no las dice el modelo grande). */
export const NOISE_WARNING: Record<CallLanguage, string> = {
  en: "Sorry, I'm having a little trouble hearing you. It sounds like there's some background noise. Could you move a little closer to the phone so I can take your order?",
  es: 'Disculpe, me cuesta un poco escucharle, parece que hay ruido de fondo. ¿Podría acercarse un poco más al teléfono para tomar su pedido?',
};
export const RESUME_EMPTY: Record<CallLanguage, string> = {
  en: 'No problem! What can I get started for you?',
  es: '¡No hay problema! ¿Qué le puedo preparar?',
};
export const RESUME_OPTIONS: Record<CallLanguage, string> = {
  en: "No worries! I may have missed some things with the noise. I can read back what I have so you can tell me what's right, or you can tell me your dishes again from the start. Which would you prefer?",
  es: '¡No se preocupe! Con el ruido pude haber entendido mal algo. Puedo repetirle lo que tengo para que me diga qué está bien, o puede decirme sus platillos otra vez desde el principio. ¿Qué prefiere?',
};
export const RESUME_RESTART: Record<CallLanguage, string> = {
  en: "Sure! Go ahead, I'm listening.",
  es: '¡Claro! Adelante, le escucho.',
};
export const HERE: Record<CallLanguage, string> = {
  en: "Yes, I'm here!",
  es: 'Sí, aquí estoy.',
};

/** Frases ajenas de 5 palabras o más: las que cuentan. */
export const NOISE_MIN_WORDS = 5;
/** Con estas seguidas se pide acercarse al teléfono. */
export const NOISE_TRIGGER = 2;

/**
 * Contador por llamada. Cuentan las 'ajena' (o 'fondo' del clasificador) de 5+ palabras; reinician solo
 * 'pedido', 'persona' y los cierres. "Yeah" suelto, 'corta', 'nombre' y 'pregunta' no reinician (la tele
 * intercala "Yeah").
 */
export class NoiseDetector {
  private run = 0;
  /** Ya se dijo el aviso en esta llamada (una sola vez). */
  warned = false;

  /** Observa una frase; true si con ella toca el aviso. */
  observe(text: string, label: TurnLabel): boolean {
    if (
      label === 'pedido' ||
      label === 'persona' ||
      (label === 'control' && isCloser(text))
    ) {
      this.run = 0;
      return false;
    }
    if (label === 'ajena' && wordCount(text) >= NOISE_MIN_WORDS) this.run++;
    return this.due;
  }

  /** El clasificador chico dijo 'fondo' de una frase que la capa 1 no contó como ajena. */
  observeFondo(text: string, label: TurnLabel): boolean {
    if (label === 'ajena' || label === 'pedido' || label === 'persona')
      return this.due;
    if (label === 'control' && isCloser(text)) return this.due;
    if (wordCount(text) >= NOISE_MIN_WORDS) this.run++;
    return this.due;
  }

  get due(): boolean {
    return !this.warned && this.run >= NOISE_TRIGGER;
  }

  reset(): void {
    this.run = 0;
  }
}
