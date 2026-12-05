import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { formatMenuForPrompt, MenuService } from '../menu/menu.service';
import { OrderDraft } from '../orders/order-draft';
import { OrdersService } from '../orders/orders.service';
import { CallContext, Conversation } from './conversation';
import { buildSystemPrompt } from './prompt';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly openai: OpenAI;
  private readonly model: string;
  private readonly restaurantName: string;

  constructor(
    config: ConfigService,
    private readonly menu: MenuService,
    private readonly orders: OrdersService,
  ) {
    const apiKey = config.get<string>('openai.apiKey');
    if (!apiKey) {
      this.logger.warn(
        'OPENAI_API_KEY no está configurada: las llamadas responderán con un mensaje de error.',
      );
    }
    this.openai = new OpenAI({ apiKey: apiKey || 'missing', maxRetries: 1 });
    this.model = config.getOrThrow<string>('openai.model');
    this.restaurantName = config.getOrThrow<string>('restaurantName');
  }

  /** Saludo inicial. Lo pronuncia Twilio (welcomeGreeting) y se siembra en el historial. */
  get greeting(): string {
    return `${this.restaurantName}, what can I get you?`;
  }

  async startConversation(call: CallContext): Promise<Conversation> {
    const items = await this.menu.getActiveItems();
    return new Conversation(
      this.openai,
      this.model,
      buildSystemPrompt(this.restaurantName, formatMenuForPrompt(items)),
      new OrderDraft(items),
      this.orders,
      call,
      this.greeting,
    );
  }
}
