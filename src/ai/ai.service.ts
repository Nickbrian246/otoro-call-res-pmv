import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { formatMenuForPrompt, MenuService } from '../menu/menu.service';
import { spokenRestaurantName, greetingName } from './restaurant-name';
import { OrderDraft } from '../orders/order-draft';
import { applyOutages } from '../menu/sold-out';
import { tzOf } from '../locations/hours';
import { CustomersService } from '../customers/customers.service';
import { OrdersService } from '../orders/orders.service';
import type { Location } from '../locations/location.entity';
import { CallContext, Conversation } from './conversation';

/** Tope de palabras para Deepgram (nova-3 acepta hasta 100). */
export const MAX_KEYTERMS = 100;
import { buildSystemPrompt } from './prompt';

/** Palabras del menú que el teléfono suele confundir ("crab rangoon" → "crappling room"). */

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

  /** Tiempo para recoger de la sucursal (Staff Manager); si no tiene, el de CALL_PICKUP_WAIT. */
  pickupWaitFor(location: Pick<Location, 'pickupWait'>): string {
    return (location.pickupWait ?? '').trim() || this.pickupWait.trim();
  }

  greeting(location: Pick<Location, 'name'>): string {
    // Con "!" la voz HD dice el nombre con más fuerza y firmeza (esa voz no acepta SSML de volumen).
    return `${greetingName(this.brand, location.name)}! What can I get you?`;
  }

  /**
   * Términos para el reconocimiento de voz (Deepgram keyterms): solo lo difícil de oír por teléfono.
   * Pocos y relevantes (~40): con demasiados, el reconocimiento "oye" platillos que nadie dijo.
   */
  async menuKeyterms(
    location: Pick<Location, 'id' | 'speechTerms'>,
  ): Promise<string[]> {
    const items = await this.menu.getActiveItems(location.id);
    const clean = (s: string) =>
      s
        .replace(/[^\p{L}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const rolls = items
      .filter((i) => i.categoryName === 'sushi')
      .map((i) => clean(i.displayName));
    // Las palabras difíciles las pone cada restaurante en Staff Manager; los rolls salen solos del menú.
    return (
      [...new Set([...(location.speechTerms ?? []), ...rolls])]
        .filter((n) => n.length >= 3 && n.length <= 40)
        // Deepgram (nova-3) acepta hasta 100: con 50 solo cabían ~10 rolls tras las palabras del
        // restaurante y "Spider Roll" se oía "spine roll" (prueba del 16 dic).
        .slice(0, MAX_KEYTERMS)
    );
  }

  async startConversation(
    call: Omit<CallContext, 'locationId'>,
    location: Location,
  ): Promise<Conversation> {
    const menu = await this.menu.getActiveMenu(location.id);
    const categories = menu.categories;
    // Ingredientes agotados (Staff Manager): base agota platillos, verdura va sin ella. Se fija al empezar la llamada.
    const items = applyOutages(menu.items, location.ingredientOutages);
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
    const conversation = new Conversation(
      this.openai,
      this.model,
      buildSystemPrompt(
        spokenRestaurantName(this.brand, location.name),
        formatMenuForPrompt(items, categories, tzOf(location.hours)),
        this.pickupWaitFor(location),
        location.houseRules ?? '',
        location.address ?? '',
        location.nameHints ?? '',
        location.discounts ?? '',
      ),
      new OrderDraft(items),
      this.orders,
      {
        ...call,
        caller,
        locationId: location.id,
        locationName: location.name,
        hours: location.hours,
        pickupWait: this.pickupWaitFor(location) || '10 to 15 minutes',
      },
      this.greeting(location),
    );
    conversation.menuNames = items.map((i) => i.displayName);
    return conversation;
  }
}
