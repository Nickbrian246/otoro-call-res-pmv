import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { formatMenuForPrompt, MenuService } from '../menu/menu.service';
import { spokenRestaurantName, greetingName } from './restaurant-name';
import { OrderDraft } from '../orders/order-draft';
import { CustomersService } from '../customers/customers.service';
import { OrdersService } from '../orders/orders.service';
import type { Location } from '../locations/location.entity';
import { CallContext, Conversation } from './conversation';
import { buildSystemPrompt } from './prompt';

/** Palabras del menú que el teléfono suele confundir ("crab rangoon" → "crappling room"). */
export const MENU_KEYTERMS = [
  'Crab Rangoon',
  'Gyoza',
  'Edamame',
  'Calamari',
  'Shrimp Tempura',
  'Soft Shell Crab',
  'Fire Cracker Shrimp',
  'Teriyaki',
  'Sriracha',
  'Sweet Chili',
  'Hibachi',
  'Bento',
  'Filet Mignon',
  'Mahi Mahi',
  'Scallops',
  'Sesame',
  'yum yum',
  'medium rare',
  'medium well',
  'well done',
  'combo',
  'dinner',
  'noodles',
  'fried rice',
  'steamed rice',
];

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly openai: OpenAI;
  private readonly model: string;
  /** Marca que va antes del nombre de la sucursal: "Otoro Hibachi, Hoover". */
  private readonly brand: string;
  /** Tiempo estimado para recoger ("15 to 20 minutes"); vacío si no se da. */
  private readonly pickupWait: string;

  constructor(
    config: ConfigService,
    private readonly menu: MenuService,
    private readonly orders: OrdersService,
    private readonly customers: CustomersService,
  ) {
    const apiKey = config.get<string>('openai.apiKey');
    if (!apiKey) {
      this.logger.warn(
        'OPENAI_API_KEY no está configurada: las llamadas responderán con un mensaje de error.',
      );
    }
    this.openai = new OpenAI({ apiKey: apiKey || 'missing', maxRetries: 1 });
    this.model = config.getOrThrow<string>('openai.model');
    this.brand = config.get<string>('restaurantBrand') ?? 'Otoro Hibachi';
    this.pickupWait = config.get<string>('callPickupWait') ?? '';
  }

  /** Saludo inicial de la sucursal. Se dice al contestar la llamada y se siembra en el historial. */
  /** Nombre de la sucursal como lo dice la IA ("Otoro Hibachi Hoover"). */
  spokenName(location: Pick<Location, 'name'>): string {
    return spokenRestaurantName(this.brand, location.name);
  }

  greeting(location: Pick<Location, 'name'>): string {
    return `${greetingName(this.brand, location.name)}. What can I get you?`;
  }

  /**
   * Términos para el reconocimiento de voz (Deepgram keyterms): solo lo difícil de oír por teléfono.
   * Pocos y relevantes (~40): con demasiados, el reconocimiento "oye" platillos que nadie dijo.
   */
  async menuKeyterms(locationId: number): Promise<string[]> {
    const items = await this.menu.getActiveItems(locationId);
    const clean = (s: string) =>
      s
        .replace(/[^\p{L}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const rolls = items
      .filter((i) => i.categoryName === 'sushi')
      .map((i) => clean(i.displayName));
    return [...new Set([...MENU_KEYTERMS, ...rolls])]
      .filter((n) => n.length >= 3 && n.length <= 40)
      .slice(0, 50);
  }

  async startConversation(
    call: Omit<CallContext, 'locationId'>,
    location: Location,
  ): Promise<Conversation> {
    const { items, categories } = await this.menu.getActiveMenu(location.id);
    // Si la base falla, la llamada sigue sin el perfil del cliente.
    const caller =
      call.caller !== undefined
        ? call.caller
        : await this.customers
            .profile(call.customerPhone, location.id)
            .catch((error) => {
              this.logger.error(
                `Perfil de ${call.customerPhone}: ${(error as Error).message}`,
              );
              return null;
            });
    return new Conversation(
      this.openai,
      this.model,
      buildSystemPrompt(
        spokenRestaurantName(this.brand, location.name),
        formatMenuForPrompt(items, categories),
        this.pickupWait,
        location.houseRules ?? '',
        location.address ?? '',
      ),
      new OrderDraft(items),
      this.orders,
      {
        ...call,
        caller,
        locationId: location.id,
        hours: location.hours,
        pickupWait: this.pickupWait.trim() || '10 to 15 minutes',
      },
      this.greeting(location),
    );
  }
}
