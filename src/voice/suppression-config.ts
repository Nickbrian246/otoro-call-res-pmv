/** NOISE_SUPPRESSION_CONFIG: JSON con los ajustes del motor. Vacío o inválido: sin ajustes (los de Telnyx). */
export function parseSuppressionConfig(
  raw: string | undefined,
): Record<string, unknown> | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
