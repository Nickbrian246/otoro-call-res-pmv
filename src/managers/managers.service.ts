import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, QueryFailedError, Repository } from 'typeorm';
import { ManagerContact } from './manager-contact.entity';
import { normalizePhone } from './phone';

export interface ManagerInput {
  name?: unknown;
  phone?: unknown;
  /** Sucursal; null u omitido = gerente de todas. */
  locationId?: unknown;
  active?: unknown;
  priority?: unknown;
}

@Injectable()
export class ManagersService {
  constructor(
    @InjectRepository(ManagerContact)
    private readonly managers: Repository<ManagerContact>,
  ) {}

  list(): Promise<ManagerContact[]> {
    return this.managers.find({ order: { priority: 'ASC', id: 'ASC' } });
  }

  /** Gerente al que se transfiere: el activo de menor prioridad de la sucursal (o uno de todas). */
  async transferTarget(locationId: number): Promise<ManagerContact | null> {
    return this.managers.findOne({
      where: [
        { active: true, locationId },
        { active: true, locationId: IsNull() },
      ],
      order: { priority: 'ASC', id: 'ASC' },
    });
  }

  async create(input: ManagerInput): Promise<ManagerContact> {
    const manager = this.managers.create({
      name: this.parseName(input.name),
      phone: normalizePhone(input.phone),
      locationId: parseLocationId(input.locationId),
      active: input.active === undefined ? true : this.parseBool(input.active),
      priority:
        input.priority === undefined ? 0 : this.parsePriority(input.priority),
    });
    return this.save(manager);
  }

  async update(id: number, input: ManagerInput): Promise<ManagerContact> {
    const manager = await this.get(id);
    if (input.name !== undefined) manager.name = this.parseName(input.name);
    if (input.phone !== undefined) manager.phone = normalizePhone(input.phone);
    if (input.locationId !== undefined)
      manager.locationId = parseLocationId(input.locationId);
    if (input.active !== undefined)
      manager.active = this.parseBool(input.active);
    if (input.priority !== undefined) {
      manager.priority = this.parsePriority(input.priority);
    }
    return this.save(manager);
  }

  async remove(id: number): Promise<void> {
    const result = await this.managers.delete(id);
    if (!result.affected) throw new NotFoundException('Gerente no encontrado.');
  }

  private async get(id: number): Promise<ManagerContact> {
    const manager = await this.managers.findOneBy({ id });
    if (!manager) throw new NotFoundException('Gerente no encontrado.');
    return manager;
  }

  private async save(manager: ManagerContact): Promise<ManagerContact> {
    try {
      return await this.managers.save(manager);
    } catch (error) {
      // 23505 = unique_violation en Postgres
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string })?.code === '23505'
      ) {
        throw new ConflictException('Ese teléfono ya está registrado.');
      }
      throw error;
    }
  }

  private parseName(value: unknown): string {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 100) {
      throw new BadRequestException(
        'name es obligatorio (máx. 100 caracteres).',
      );
    }
    return name;
  }

  private parseBool(value: unknown): boolean {
    if (typeof value !== 'boolean') {
      throw new BadRequestException('active debe ser true o false.');
    }
    return value;
  }

  private parsePriority(value: unknown): number {
    if (
      !Number.isInteger(value) ||
      (value as number) < 0 ||
      (value as number) > 1000
    ) {
      throw new BadRequestException(
        'priority debe ser un entero entre 0 y 1000.',
      );
    }
    return value as number;
  }
}

function parseLocationId(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new BadRequestException(
      'locationId debe ser el id de una sucursal o null.',
    );
  }
  return value as number;
}
