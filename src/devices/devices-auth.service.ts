import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  createHash,
  randomBytes,
  randomInt,
  scrypt,
  timingSafeEqual,
} from 'crypto';
import { IsNull, LessThan, Repository } from 'typeorm';
import { LocationsService } from '../locations/locations.service';
import { OrderEvents } from '../orders/order-events';
import { DevicePairing, DeviceSession, DeviceUser } from './device.entities';

const scryptAsync = (password: string, salt: Buffer, keylen: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keylen, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const PAIR_TTL_MS = 10 * 60_000;
/** Sin 0/O/1/I/L para que se pueda teclear sin confundirse. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LAST_SEEN_EVERY_MS = 60_000;

/** Intentos fallidos por clave (IP o usuario): 10 en 15 minutos. */
class Attempts {
  private readonly map = new Map<string, { n: number; until: number }>();
  check(key: string) {
    const a = this.map.get(key);
    if (a && a.until > Date.now() && a.n >= 10) {
      throw new HttpException(
        'Demasiados intentos. Espera unos minutos.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
  fail(key: string) {
    const a = this.map.get(key);
    const live = a && a.until > Date.now();
    this.map.set(key, {
      n: live ? a.n + 1 : 1,
      until: live ? a.until : Date.now() + 15 * 60_000,
    });
  }
  clear(key: string) {
    this.map.delete(key);
  }
}

export interface DeviceView {
  id: number;
  locationId: number;
  name: string;
  createdVia: string;
  createdBy: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
}

const view = (d: DeviceSession): DeviceView => ({
  id: d.id,
  locationId: d.locationId,
  name: d.name,
  createdVia: d.createdVia,
  createdBy: d.createdBy,
  createdAt: d.createdAt,
  lastSeenAt: d.lastSeenAt,
  revokedAt: d.revokedAt,
});

/**
 * Cómo entra la tableta: (1) muestra un QR, el jefe lo escanea en Staff Manager y la aprueba;
 * o (2) usuario y contraseña creados por el jefe. En ambos casos recibe un token propio (Bearer),
 * que se puede revocar sin afectar a las demás tabletas.
 */
@Injectable()
export class DevicesAuthService {
  private readonly attempts = new Attempts();
  private readonly lastSeen = new Map<number, number>();

  constructor(
    @InjectRepository(DeviceSession)
    private readonly sessions: Repository<DeviceSession>,
    @InjectRepository(DevicePairing)
    private readonly pairings: Repository<DevicePairing>,
    @InjectRepository(DeviceUser)
    private readonly users: Repository<DeviceUser>,
    private readonly locations: LocationsService,
    private readonly events: OrderEvents,
  ) {}

  // ───────── QR ─────────

  /** La tableta pide un código. El QR lleva `qr` (texto); el código se puede teclear también. */
  async startPairing(rawName: unknown, ip: string) {
    this.attempts.check(`pair:${ip}`);
    this.attempts.fail(`pair:${ip}`); // cuenta cada código pedido: máx. 10 por IP cada 15 min
    await this.pairings.delete({ expiresAt: LessThan(new Date()) });
    const code = Array.from(
      { length: 8 },
      () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
    ).join('');
    const pollToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + PAIR_TTL_MS);
    await this.pairings.save(
      this.pairings.create({
        code,
        pollTokenHash: sha256(pollToken),
        name: parseDeviceName(rawName),
        expiresAt,
      }),
    );
    return {
      code,
      display: `${code.slice(0, 4)}-${code.slice(4)}`,
      qr: `otoro-call:pair:${code}`,
      pollToken,
      expiresAt,
    };
  }

  /**
   * El jefe aprueba desde Staff Manager (admin) y elige la sucursal de la tableta.
   * Acepta el texto del QR o el código tecleado.
   */
  async approvePairing(
    rawCode: unknown,
    rawLocationId: unknown,
    approvedBy: unknown,
    rawName?: unknown,
  ) {
    const location = await this.locations.require(rawLocationId);
    const code = (typeof rawCode === 'string' ? rawCode : '')
      .replace(/^otoro-call:pair:/, '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    const p = code ? await this.pairings.findOneBy({ code }) : null;
    if (!p || p.expiresAt < new Date() || p.consumedAt) {
      throw new NotFoundException('Código vencido o inexistente.');
    }
    if (!p.approvedAt) {
      // El jefe le puede poner nombre al aprobar ("Caja", "Cocina"): hay locales con dos tabletas.
      if (typeof rawName === 'string' && rawName.trim()) {
        p.name = parseDeviceName(rawName);
      }
      p.locationId = location.id;
      p.approvedAt = new Date();
      p.approvedBy = (typeof approvedBy === 'string' ? approvedBy : '').slice(
        0,
        120,
      );
      await this.pairings.save(p);
    }
    return { ok: true, name: p.name, locationId: p.locationId };
  }

  /** La tableta pregunta cada 2–3 s. Al aprobarse recibe su token una sola vez. */
  async pollPairing(rawPollToken: unknown) {
    const pollToken = typeof rawPollToken === 'string' ? rawPollToken : '';
    const p = pollToken
      ? await this.pairings.findOneBy({ pollTokenHash: sha256(pollToken) })
      : null;
    if (!p || p.consumedAt) return { status: 'expired' as const };
    if (!p.approvedAt) {
      return p.expiresAt < new Date()
        ? { status: 'expired' as const }
        : { status: 'pending' as const };
    }
    // Lo marca como usado antes de crear la sesión: dos consultas al mismo tiempo no sacan dos tokens.
    const claimed = await this.pairings.update(
      { id: p.id, consumedAt: IsNull() },
      { consumedAt: new Date() },
    );
    if (!claimed.affected) return { status: 'expired' as const };
    const { token, device } = await this.createSession(
      p.name,
      p.locationId ?? (await this.locations.main()).id,
      'qr',
      p.approvedBy,
    );
    return { status: 'approved' as const, token, device };
  }

  // ───────── Usuario y contraseña ─────────

  async login(username: unknown, password: unknown, name: unknown, ip: string) {
    const user = parseUsername(username);
    this.attempts.check(`ip:${ip}`);
    this.attempts.check(`user:${user}`);
    const found = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.username = :user', { user })
      .getOne();
    const ok =
      !!found &&
      found.active &&
      typeof password === 'string' &&
      (await verifyPassword(password, found.passwordHash));
    if (!ok) {
      this.attempts.fail(`ip:${ip}`);
      this.attempts.fail(`user:${user}`);
      throw new UnauthorizedException('Usuario o contraseña incorrectos.');
    }
    this.attempts.clear(`user:${user}`);
    return this.createSession(
      parseDeviceName(name),
      found.locationId,
      'login',
      user,
    );
  }

  listUsers(locationId?: number) {
    return this.users.find({
      where: locationId ? { locationId } : {},
      order: { username: 'ASC' },
    });
  }

  async createUser(
    username: unknown,
    password: unknown,
    rawLocationId: unknown,
  ) {
    const location = await this.locations.require(rawLocationId);
    const user = this.users.create({
      locationId: location.id,
      username: parseUsername(username),
      passwordHash: await hashPassword(parsePassword(password)),
    });
    try {
      const saved = await this.users.save(user);
      return userView(saved);
    } catch (e) {
      if (
        (e as { driverError?: { code?: string } }).driverError?.code === '23505'
      ) {
        throw new ConflictException('Ese usuario ya existe.');
      }
      throw e;
    }
  }

  /** { password?, active? }. Desactivar un usuario no cierra las tabletas que ya entraron: revócalas aparte. */
  async updateUser(
    id: number,
    input: { password?: unknown; active?: unknown },
  ) {
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException('Usuario no encontrado.');
    const patch: Partial<DeviceUser> = {};
    if (input.password !== undefined) {
      patch.passwordHash = await hashPassword(parsePassword(input.password));
    }
    if (input.active !== undefined) {
      if (typeof input.active !== 'boolean') {
        throw new BadRequestException('active debe ser true o false.');
      }
      patch.active = input.active;
    }
    if (Object.keys(patch).length) await this.users.update(id, patch);
    return userView(await this.users.findOneByOrFail({ id }));
  }

  // ───────── Sesiones ─────────

  /** Valida el token Bearer de una tableta. null si no sirve. */
  async authenticate(token: string | undefined): Promise<DeviceSession | null> {
    if (!token) return null;
    const session = await this.sessions.findOneBy({
      tokenHash: sha256(token),
      revokedAt: IsNull(),
    });
    if (!session) return null;
    const last = this.lastSeen.get(session.id) ?? 0;
    if (Date.now() - last > LAST_SEEN_EVERY_MS) {
      this.lastSeen.set(session.id, Date.now());
      await this.sessions.update(session.id, { lastSeenAt: new Date() });
    }
    return session;
  }

  async listSessions(locationId?: number): Promise<DeviceView[]> {
    return (
      await this.sessions.find({
        where: locationId ? { locationId } : {},
        order: { createdAt: 'DESC' },
      })
    ).map(view);
  }

  /** Cambia el nombre con que se ve la tableta en Staff Manager ("Caja", "Cocina"). */
  async rename(id: number, rawName: unknown): Promise<DeviceView> {
    const s = await this.sessions.findOneBy({ id });
    if (!s) throw new NotFoundException('Tableta no encontrada.');
    if (typeof rawName !== 'string' || !rawName.trim()) {
      throw new BadRequestException('name es obligatorio.');
    }
    s.name = parseDeviceName(rawName);
    return view(await this.sessions.save(s));
  }

  async revoke(id: number): Promise<DeviceView> {
    const s = await this.sessions.findOneBy({ id });
    if (!s) throw new NotFoundException('Tableta no encontrada.');
    if (!s.revokedAt) {
      s.revokedAt = new Date();
      await this.sessions.save(s);
    }
    this.events.emit({ type: 'device.revoked', deviceId: s.id });
    return view(s);
  }

  private async createSession(
    name: string,
    locationId: number,
    via: 'qr' | 'login',
    by: string,
  ): Promise<{ token: string; device: DeviceView }> {
    const token = randomBytes(32).toString('base64url');
    const saved = await this.sessions.save(
      this.sessions.create({
        name,
        locationId,
        tokenHash: sha256(token),
        createdVia: via,
        createdBy: by,
        lastSeenAt: new Date(),
      }),
    );
    return { token, device: view(saved) };
  }
}

function parseDeviceName(value: unknown): string {
  const name =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return name.slice(0, 100) || 'Tableta';
}

function parseUsername(value: unknown): string {
  const user = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[a-z0-9._-]{3,60}$/.test(user)) {
    throw new BadRequestException(
      'username: 3 a 60 letras, números, punto, guion o guion bajo.',
    );
  }
  return user;
}

function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new BadRequestException('password: mínimo 8 caracteres.');
  }
  return value;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(
    password,
    Buffer.from(saltHex, 'hex'),
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}

const userView = (u: DeviceUser) => ({
  id: u.id,
  locationId: u.locationId,
  username: u.username,
  active: u.active,
  createdAt: u.createdAt,
});
