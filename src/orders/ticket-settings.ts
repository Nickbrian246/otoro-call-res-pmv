/**
 * Cómo se ve el ticket de cocina de una sucursal. Se edita desde Staff Manager (PATCH /admin/locations/:id con
 * { ticket }) y se guarda en locations.ticket. Campos en vez de una plantilla libre: así nunca se rompe el ticket.
 */
export interface TicketSettings {
  /** Renglones debajo del nombre del restaurante (dirección, teléfono…), centrados. */
  header: string[];
  /** Renglones al final (p. ej. "Thank you!"), centrados. */
  footer: string[];
  showPhone: boolean;
  showPrices: boolean;
  showNotes: boolean;
  /** Caracteres por renglón; null = el del servidor (PRINT_TICKET_WIDTH). */
  width: number | null;
  language: 'en' | 'es';
}

export const DEFAULT_TICKET_SETTINGS: TicketSettings = {
  header: [],
  footer: [],
  showPhone: true,
  showPrices: true,
  showNotes: true,
  width: null,
  language: 'en',
};

export const TICKET_LIMITS = {
  lines: 4,
  lineLength: 48,
  minWidth: 24,
  maxWidth: 64,
} as const;

/** Error de validación con mensaje para el usuario (el servicio lo convierte en 400). */
export class TicketSettingsError extends Error {}

/** Lo guardado (puede faltar o venir incompleto) con los valores por defecto. */
export function resolveTicketSettings(
  stored: Partial<TicketSettings> | null | undefined,
): TicketSettings {
  return { ...DEFAULT_TICKET_SETTINGS, ...(stored ?? {}) };
}

/** Valida lo que manda Staff Manager. null/{} = volver a los valores por defecto. */
export function parseTicketSettings(input: unknown): TicketSettings | null {
  if (input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TicketSettingsError('ticket debe ser un objeto.');
  }
  const v = input as Record<string, unknown>;
  const out: TicketSettings = { ...DEFAULT_TICKET_SETTINGS };
  if (v.header !== undefined) out.header = lines(v.header, 'header');
  if (v.footer !== undefined) out.footer = lines(v.footer, 'footer');
  for (const key of ['showPhone', 'showPrices', 'showNotes'] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] !== 'boolean') {
      throw new TicketSettingsError(`${key} debe ser true o false.`);
    }
    out[key] = v[key];
  }
  if (v.width !== undefined && v.width !== null && v.width !== '') {
    const w = Number(v.width);
    if (
      !Number.isInteger(w) ||
      w < TICKET_LIMITS.minWidth ||
      w > TICKET_LIMITS.maxWidth
    ) {
      throw new TicketSettingsError(
        `width debe ser un número entre ${TICKET_LIMITS.minWidth} y ${TICKET_LIMITS.maxWidth}.`,
      );
    }
    out.width = w;
  }
  if (v.language !== undefined) {
    if (v.language !== 'en' && v.language !== 'es') {
      throw new TicketSettingsError('language debe ser "en" o "es".');
    }
    out.language = v.language;
  }
  return out;
}

function lines(v: unknown, name: string): string[] {
  const list =
    typeof v === 'string' ? v.split('\n') : Array.isArray(v) ? v : null;
  if (!list) throw new TicketSettingsError(`${name} debe ser texto.`);
  const clean = list
    .map((l) => (typeof l === 'string' ? cleanLine(l) : ''))
    .filter(Boolean);
  if (clean.length > TICKET_LIMITS.lines) {
    throw new TicketSettingsError(
      `${name}: máximo ${TICKET_LIMITS.lines} renglones.`,
    );
  }
  if (clean.some((l) => l.length > TICKET_LIMITS.lineLength)) {
    throw new TicketSettingsError(
      `${name}: máximo ${TICKET_LIMITS.lineLength} caracteres por renglón.`,
    );
  }
  return clean;
}

/** Un renglón sin caracteres de control (nada de lo escrito llega como comando a la impresora). */
function cleanLine(text: string): string {
  return [...text.replace(/\s+/g, ' ')]
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim();
}
