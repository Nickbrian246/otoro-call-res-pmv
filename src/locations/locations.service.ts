import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { normalizePhone } from '../managers/phone';
import { Location } from './location.entity';
import {
  parseTicketSettings,
  TicketSettingsError,
  type TicketSettings,
} from '../orders/ticket-settings';
import { parseHours } from './hours';
import { parseOutages } from '../menu/sold-out';

export interface LocationInput {
  name?: unknown;
  phoneNumbers?: unknown;
  externalRef?: unknown;
  active?: unknown;
  /** Configuración del ticket (ver orders/ticket-settings.ts); null = la de siempre. */
  ticket?: unknown;
  /** Reglas del negocio para la IA (texto); "" o null = sin reglas. */
  houseRules?: unknown;
  /** Horario (ver hours.ts); null = sin horario. */
  hours?: unknown;
  /** Dirección de la sucursal (texto); "" o null = sin dirección. */
  address?: unknown;
  /** Cómo nombran los clientes los platillos (texto, inglés); "" o null = sin alias. */
  nameHints?: unknown;
  /** Palabras para el reconocimiento de voz (lista de textos, o un texto con una por línea); [] o null = ninguna. */
  speechTerms?: unknown;
  /** Tiempo para recoger que dice la IA ("20 to 25 minutes"); "" o null = el de siempre. */
  pickupWait?: unknown;
  /** Descuentos de la sucursal (texto libre); "" o null = ninguno. */
  discounts?: unknown;
  /** Ingredientes agotados: [{ ingredient, kind: "base"|"side", until (ISO), note? }]; [] o null = ninguno. Reemplaza la lista. */
  ingredientOutages?: unknown;
}

/** Largo máximo de los alias (el prompt no debe crecer sin control). */
export const MAX_NAME_HINTS = 3000;
/** Tope de palabras para el reconocimiento de voz: con demasiadas "oye" platillos que nadie dijo. */
export const MAX_SPEECH_TERMS = 60;

/** Largo máximo de las reglas del negocio (el prompt no debe crecer sin control). */
export const MAX_HOUSE_RULES = 4000;

/** Sucursales. Si no hay ninguna, crea la primera con RESTAURANT_NAME para que todo funcione desde el inicio. */
@Injectable()
export class LocationsService {
  private readonly defaultName: string;

  constructor(
    @InjectRepository(Location) private readonly repo: Repository<Location>,
    config: ConfigService,
  ) {
    this.defaultName = config.get<string>('restaurantName') ?? 'Otoro Hibachi';
  }

  list(): Promise<Location[]> {
    return this.repo.find({ order: { id: 'ASC' } });
  }

  async get(id: number): Promise<Location> {
    const loc = Number.isInteger(id) ? await this.repo.findOneBy({ id }) : null;
    if (!loc) throw new NotFoundException('Sucursal no encontrada.');
    return loc;
  }

  /** locationId obligatorio en los endpoints de admin (número entero de una sucursal existente). */
  async require(raw: unknown): Promise<Location> {
    const id = typeof raw === 'string' ? Number(raw) : raw;
    if (!Number.isInteger(id)) {
      throw new BadRequestException('locationId es obligatorio.');
    }
    return this.get(id as number);
  }

  /** La sucursal de una llamada: la que tiene el número marcado; si ninguna, la principal. */
  async forCalledNumber(to: string): Promise<Location> {
    let number = '';
    try {
      number = normalizePhone(to);
    } catch {
      /* número raro: va a la principal */
    }
    if (number) {
      const found = await this.repo
        .createQueryBuilder('l')
        .where(':n = ANY(l.phone_numbers)', { n: number })
        .andWhere('l.active = true')
        .orderBy('l.id', 'ASC')
        .getOne();
      if (found) return found;
    }
    return this.main();
  }

  /** La sucursal principal (la primera). La crea si la base está vacía. */
  async main(): Promise<Location> {
    const first = await this.repo.findOne({ where: {}, order: { id: 'ASC' } });
    if (first) return first;
    return this.repo.save(this.repo.create({ name: this.defaultName }));
  }

  async create(input: LocationInput): Promise<Location> {
    return this.save(
      this.repo.create({
        name: parseName(input.name),
        phoneNumbers: parsePhones(input.phoneNumbers ?? []),
        externalRef: parseRef(input.externalRef),
        active: input.active === undefined ? true : parseBool(input.active),
      }),
    );
  }

  async update(id: number, input: LocationInput): Promise<Location> {
    const loc = await this.get(id);
    if (input.name !== undefined) loc.name = parseName(input.name);
    if (input.phoneNumbers !== undefined)
      loc.phoneNumbers = parsePhones(input.phoneNumbers);
    if (input.externalRef !== undefined)
      loc.externalRef = parseRef(input.externalRef);
    if (input.active !== undefined) loc.active = parseBool(input.active);
    if (input.ticket !== undefined) loc.ticket = parseTicket(input.ticket);
    if (input.houseRules !== undefined)
      loc.houseRules = parseHouseRules(input.houseRules);
    if (input.hours !== undefined) loc.hours = parseHours(input.hours);
    if (input.address !== undefined) loc.address = parseAddress(input.address);
    if (input.nameHints !== undefined)
      loc.nameHints = parseNameHints(input.nameHints);
    if (input.speechTerms !== undefined)
      loc.speechTerms = parseSpeechTerms(input.speechTerms);
    if (input.pickupWait !== undefined)
      loc.pickupWait = parsePickupWait(input.pickupWait);
    if (input.discounts !== undefined)
      loc.discounts = parseDiscounts(input.discounts);
    if (input.ingredientOutages !== undefined)
      loc.ingredientOutages = parseOutages(input.ingredientOutages);
    return this.save(loc);
  }

  private async save(loc: Location): Promise<Location> {
    for (const n of loc.phoneNumbers) {
      const other = await this.repo
        .createQueryBuilder('l')
        .where(':n = ANY(l.phone_numbers)', { n })
        .andWhere('l.id <> :id', { id: loc.id ?? 0 })
        .getOne();
      if (other) {
        throw new ConflictException(`El número ${n} ya es de ${other.name}.`);
      }
    }
    try {
      return await this.repo.save(loc);
    } catch (e) {
      if (
        (e as { driverError?: { code?: string } }).driverError?.code === '23505'
      ) {
        throw new ConflictException(
          'Esa sucursal de Staff Manager ya está ligada.',
        );
      }
      throw e;
    }
  }
}

function parseName(v: unknown): string {
  const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 120) {
    throw new BadRequestException('name es obligatorio (máx. 120 caracteres).');
  }
  return name;
}

function parsePhones(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 10) {
    throw new BadRequestException('phoneNumbers debe ser una lista (máx. 10).');
  }
  return [...new Set(v.map((p) => normalizePhone(p)))];
}

function parseRef(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' && typeof v !== 'number') {
    throw new BadRequestException('externalRef debe ser texto.');
  }
  return String(v).trim().slice(0, 100) || null;
}

/** Reglas del negocio: texto de hasta MAX_HOUSE_RULES caracteres; vacío = null. */
function parseHouseRules(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('houseRules must be text.');
  }
  // Sin caracteres de control (salvo saltos de línea y tabs).
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (text.length > MAX_HOUSE_RULES) {
    throw new BadRequestException(
      `The business rules are too long (${text.length} characters, max ${MAX_HOUSE_RULES}).`,
    );
  }
  return text || null;
}

/** Valida la configuración del ticket; los errores son 400 con mensaje para el usuario. */
export function parseTicket(v: unknown): TicketSettings | null {
  try {
    return parseTicketSettings(v);
  } catch (e) {
    if (e instanceof TicketSettingsError) {
      throw new BadRequestException(e.message);
    }
    throw e;
  }
}

function parseBool(v: unknown): boolean {
  if (typeof v !== 'boolean') {
    throw new BadRequestException('active debe ser true o false.');
  }
  return v;
}

/** Dirección: texto de una línea, hasta 200 caracteres; vacío = null. */
function parseAddress(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('address must be text.');
  }
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 200) || null;
}

/** Alias: texto libre de hasta MAX_NAME_HINTS caracteres; vacío = null. */
function parseNameHints(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('nameHints must be text.');
  }
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (text.length > MAX_NAME_HINTS) {
    throw new BadRequestException(
      `nameHints is too long (max ${MAX_NAME_HINTS} characters).`,
    );
  }
  return text || null;
}

/** Palabras para el reconocimiento de voz: lista o texto (una por línea o separadas por coma), 2–40 letras cada una. */
function parseSpeechTerms(value: unknown): string[] | null {
  if (value === null) return null;
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,]/)
      : null;
  if (!raw || raw.some((t) => typeof t !== 'string')) {
    throw new BadRequestException('speechTerms must be a list of words.');
  }
  const terms = [
    ...new Set(
      (raw as string[])
        .map((t) => t.replace(/\s+/g, ' ').trim())
        .filter((t) => t.length >= 2 && t.length <= 40),
    ),
  ];
  if (terms.length > MAX_SPEECH_TERMS) {
    throw new BadRequestException(
      `Too many speech terms (max ${MAX_SPEECH_TERMS}).`,
    );
  }
  return terms.length ? terms : null;
}

/** Tiempo para recoger: texto corto en inglés ("20 to 25 minutes"); vacío = null. */
/** Largo máximo del texto de descuentos (va al prompt). */
export const MAX_DISCOUNTS = 500;

function parseDiscounts(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string')
    throw new BadRequestException('discounts must be text.');
  const t = value.trim();
  if (t.length > MAX_DISCOUNTS)
    throw new BadRequestException(
      `discounts is too long (max ${MAX_DISCOUNTS} characters).`,
    );
  return t || null;
}

function parsePickupWait(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('pickupWait must be text.');
  }
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > 60) {
    throw new BadRequestException(
      'pickupWait is too long (max 60 characters).',
    );
  }
  return text || null;
}
