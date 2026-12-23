/** Frases de prueba del ruido de fondo (las usan background-noise.spec.ts y background-noise.eval.ts). */
// Frases reales de los logs (CloudWatch, 11–23 dic 2026).
export const MUST_TRIGGER = [
  {
    id: 'kardashian-hoover-1222',
    turns: [
      "That's that's the Kardashian today. Yeah. That's what I was talking about. That's his that's his attorney.",
      "The attorney. That's the Kardashian's desk. Everyone on my I see you then. I have It's in dryer. We're going upstairs.",
    ],
  },
  {
    id: 'casa-hoover-1216',
    turns: [
      'I mean, I was using that.',
      'Tonight, when you call say, I will leave. I will cook them. So',
      'Come up. I see him.',
    ],
  },
  {
    id: 'tele-hoover-1218',
    turns: [
      "I've never seen it before.",
      "He said, and they're gonna be... Hey, girl. It's going. Let get her.",
      "Yeah. Yeah. They do touch... It's the best. It was.",
    ],
  },
  {
    id: 'operadora-homewood-1220',
    turns: [
      'No. Chai. Excuse me. I had it too much today.',
      'Oh, no. You want that letter to plain for a piece.',
    ],
  },
  // Un "Yep" en medio NO debe reiniciar el conteo:
  {
    id: 'tele-con-yep-hoover-1219',
    turns: [
      "Alright. Now with that's over, back to the task you have.",
      'Yep. Definitely.',
      'He looks like he ate the other seven. Mhmm. And we learned that.',
    ],
  },
];

export const MUST_NOT_TRIGGER: {
  id: string;
  lastAi?: string;
  turns: string[];
}[] = [
  {
    id: 'parciales',
    turns: [
      'Can I get a',
      'And then can I do',
      'Let me get two of those',
      'I need two of those',
      'I wanna get... Make sure that there is',
    ],
  },
  {
    id: 'cambios',
    turns: [
      'Take four off and just do three.',
      "I don't wanna change anything. I'll take it just like that.",
    ],
  },
  {
    id: 'cierres',
    turns: [
      "That'll be all for me.",
      'That should be it.',
      "I think that's it.",
      'Sounds right to me.',
      "There you go. That's it.",
    ],
  },
  {
    id: 'repetir',
    turns: [
      'Tell me what you have so far.',
      'Read back what you got.',
      'Now tell me what you got.',
      'Say that one more time.',
    ],
  },
  {
    id: 'nombres',
    lastAi: 'Can I get a name for the order?',
    turns: [
      'Craig, c r a I g.',
      'Abel, a b e l, Wright with a w.',
      "It's officer Dumas, d u m a s.",
    ],
  },
  {
    id: 'acompanante',
    turns: [
      'Put it on speaker.',
      'That sounds right. We are on way.',
      'Make one by herself and think her and add it to share.',
    ],
  },
  {
    id: 'indeciso',
    turns: [
      "Okay. Hold on a second. Let me see what I'm gonna do.",
      "Let me call you back because I'm... I don't have my list complete.",
    ],
  },
  {
    id: 'persona',
    turns: [
      'Representative.',
      'Transfer me to the manager.',
      'Can I speak to a human?',
    ],
  },
  { id: 'espanol', turns: ['Una combinación de pollo y camarón.'] },
];

/** Casos difíciles que la capa 1 no atrapa y la capa 2 (clasificador chico) debe atrapar como 'fondo'. */
export const HARD_FONDO = [
  "Her life is her life. And, yes, he gave that to her. If we had a problem, it's because I loved her so much.",
  "Football is like, we're never out of the game. I can",
  "I only got a sugar big problem. You're gonna steal the cell? You're gonna shoot AC?",
];
