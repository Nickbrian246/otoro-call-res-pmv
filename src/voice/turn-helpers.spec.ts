import { isBackchannel, isClosingAck, isStrayWord } from './call-session';

describe('isClosingAck', () => {
  it.each([
    'Thanks!',
    'That was cool. Fine.',
    'Okay great, bye',
    'You too',
    'Gracias',
  ])('despedida: %s', (t) => expect(isClosingAck(t)).toBe(true));
  it.each([
    'Wait, can I add a Coke?',
    'How long will it take?',
    'Actually cancel that',
    'thanks but I forgot the sprite',
    'Okay, so what time do you close',
  ])('pide algo: %s', (t) => expect(isClosingAck(t)).toBe(false));
});

describe('isBackchannel', () => {
  it.each(['Okay.', 'yeah', 'Uh-huh', 'Mm-hmm.', 'right', 'okay okay'])(
    'acompaña: %s',
    (t) => expect(isBackchannel(t)).toBe(true),
  );
  it.each(['Medium.', 'No', 'two california rolls', 'wait wait'])(
    'no: %s',
    (t) => expect(isBackchannel(t)).toBe(false),
  );
});

describe('isStrayWord', () => {
  it.each(['I', 'the', 'So.', 'Medium'])('suelta: %s', (t) =>
    expect(isStrayWord(t)).toBe(true),
  );
  it.each(['No.', 'Wait!', 'stop', 'Sorry?', 'two rolls'])('corta: %s', (t) =>
    expect(isStrayWord(t)).toBe(false),
  );
});
