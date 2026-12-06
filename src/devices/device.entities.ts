import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Sesión de una tableta/teléfono del restaurante. Del token solo se guarda su SHA-256.
 * Se crea al vincular por QR (lo aprueba el jefe desde Staff Manager) o al iniciar sesión con usuario y contraseña.
 */
@Entity('device_sessions')
export class DeviceSession {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal de la tableta: solo ve y recibe los pedidos y tickets de esa sucursal. */
  @Column({ name: 'location_id', type: 'int' })
  locationId: number;

  @Column({ length: 100 })
  name: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash: string;

  /** qr | login */
  @Column({ name: 'created_via', type: 'varchar', length: 16 })
  createdVia: 'qr' | 'login';

  /** Quién lo aprobó (QR) o el usuario con que entró (login). */
  @Column({ name: 'created_by', length: 120, default: '' })
  createdBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}

/** Código QR que muestra la tableta mientras espera que el jefe la apruebe. Dura 10 minutos. */
@Entity('device_pairings')
export class DevicePairing {
  @PrimaryGeneratedColumn()
  id: number;

  @Index({ unique: true })
  @Column({ length: 16 })
  code: string;

  @Column({ name: 'poll_token_hash', length: 64 })
  pollTokenHash: string;

  @Column({ length: 100 })
  name: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  /** La elige el jefe al aprobar el QR. */
  @Column({ name: 'location_id', type: 'int', nullable: true })
  locationId: number | null;

  @Column({ name: 'approved_by', length: 120, default: '' })
  approvedBy: string;

  /** La tableta ya recogió su token (un código solo sirve una vez). */
  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** Usuario para entrar a la tableta con usuario y contraseña (lo crea el jefe desde Staff Manager). */
@Entity('device_users')
export class DeviceUser {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal a la que entra la tableta con este usuario. */
  @Column({ name: 'location_id', type: 'int' })
  locationId: number;

  @Index({ unique: true })
  @Column({ length: 60 })
  username: string;

  /** scrypt: "salt:hash" en hex. */
  @Column({ name: 'password_hash', length: 200, select: false })
  passwordHash: string;

  @Column({ default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
