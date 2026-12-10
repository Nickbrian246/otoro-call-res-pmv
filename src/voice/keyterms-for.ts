/** ¿Se le pasan al reconocimiento de voz los términos del menú a esta llamada? */
export function keytermsFor(from: string, env = process.env): boolean {
  if (env.TELNYX_STT_KEYTERMS === 'true') return true;
  const caller = from.replace(/[^\d+]/g, '');
  return (
    !!caller &&
    (env.TELNYX_STT_KEYTERMS_CALLERS ?? '')
      .split(',')
      .map((n) => n.replace(/[^\d+]/g, ''))
      .includes(caller)
  );
}
