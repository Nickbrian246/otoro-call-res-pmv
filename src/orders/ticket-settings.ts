/**
 * Cómo se ve el ticket de cocina de una sucursal. Se edita desde Staff Manager (PATCH /admin/locations/:id con
 * { ticket }) y se guarda en locations.ticket. Campos en vez de una plantilla libre: así nunca se rompe el ticket.
 */
/** Dato que puede mostrar un campo del ticket. "text" = texto fijo que escribe el gerente. */
export const TICKET_FIELD_SOURCES = [
  'order',
  'name',
  'phone',
  'time',
  'pickup',
  'items',
  'total',
  'text',
] as const;
export type TicketFieldSource = (typeof TICKET_FIELD_SOURCES)[number];

/** Un renglón del bloque de datos del pedido: "<label>: <valor>" (sin etiqueta, solo el valor). */
export interface TicketField {
  label: string;
  source: TicketFieldSource;
  /** Solo para source "text". */
  text?: string;
}

export interface TicketSettings {
  /** Nombre arriba de todo; null = marca + sucursal ("Otoro Hibachi Hoover"). */
  name: string | null;
  /** Título debajo del encabezado; null = el de siempre ("PHONE ORDER - PICKUP"). */
  title: string | null;
  /** Bloque de datos del pedido, en orden; null = el de siempre (pedido, nombre, teléfono, hora). */
  fields: TicketField[] | null;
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
  name: null,
  title: null,
  fields: null,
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
  fields: 12,
  labelLength: 24,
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
  if (v.name !== undefined && v.name !== null) {
    if (typeof v.name !== 'string') {
      throw new TicketSettingsError('name debe ser texto.');
    }
    const name = cleanLine(v.name);
    if (name.length > TICKET_LIMITS.lineLength) {
      throw new TicketSettingsError(
        `name: máximo ${TICKET_LIMITS.lineLength} caracteres.`,
      );
    }
    out.name = name || null;
  }
  if (v.title !== undefined && v.title !== null) {
    if (typeof v.title !== 'string') {
      throw new TicketSettingsError('title debe ser texto.');
    }
    const title = cleanLine(v.title);
    if (title.length > TICKET_LIMITS.lineLength) {
      throw new TicketSettingsError(
        `title: máximo ${TICKET_LIMITS.lineLength} caracteres.`,
      );
    }
    out.title = title || null;
  }
  if (v.fields !== undefined && v.fields !== null) {
    out.fields = fields(v.fields);
  }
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

function fields(v: unknown): TicketField[] {
  if (!Array.isArray(v)) {
    throw new TicketSettingsError('fields debe ser una lista.');
  }
  if (v.length > TICKET_LIMITS.fields) {
    throw new TicketSettingsError(
      `fields: máximo ${TICKET_LIMITS.fields} campos.`,
    );
  }
  return v.map((raw, i) => {
    const f = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
      string,
      unknown
    >;
    const source = f.source as TicketFieldSource;
    if (!TICKET_FIELD_SOURCES.includes(source)) {
      throw new TicketSettingsError(
        `fields[${i}].source debe ser uno de: ${TICKET_FIELD_SOURCES.join(', ')}.`,
      );
    }
    const label = typeof f.label === 'string' ? cleanLine(f.label) : '';
    if (label.length > TICKET_LIMITS.labelLength) {
      throw new TicketSettingsError(
        `fields[${i}].label: máximo ${TICKET_LIMITS.labelLength} caracteres.`,
      );
    }
    if (source !== 'text') return { label, source };
    const text = typeof f.text === 'string' ? cleanLine(f.text) : '';
    if (!text || text.length > TICKET_LIMITS.lineLength) {
      throw new TicketSettingsError(
        `fields[${i}].text: obligatorio, máximo ${TICKET_LIMITS.lineLength} caracteres.`,
      );
    }
    return { label, source, text };
  });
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
