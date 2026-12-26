import type { CustomerList } from './customer.entity';
import type { PhoneOrderStatus } from '../orders/phone-order.entity';

/** Pedidos recogidos a tiempo (sin faltas) para entrar solo a la whitelist. */
export const WHITELIST_AFTER_PICKUPS = 3;

export interface ListState {
  list: CustomerList;
  listManual: boolean;
  pickedUpCount: number;
  noShowCount: number;
}

/**
 * Reglas automáticas al cerrar un pedido:
 * - No lo recogió → warning (primer aviso); si ya tenía el aviso → blacklist (Nick, 26 dic.: dos intentos).
 * - Lo recogió teniendo el aviso → se le quita el aviso.
 * - Lo recogió y ya lleva WHITELIST_AFTER_PICKUPS sin faltar nunca → whitelist.
 * Si una persona puso o quitó al cliente de una lista a mano, las reglas ya no lo mueven.
 */
export function nextList(
  state: ListState,
  status: PhoneOrderStatus,
): { list: CustomerList; reason: string; resetNoShows?: boolean } | null {
  if (state.listManual) return null;
  if (status === 'no_show' && state.list === 'warning') {
    return { list: 'blacklist', reason: 'No recogió dos pedidos' };
  }
  if (status === 'no_show' && state.list !== 'blacklist') {
    return { list: 'warning', reason: 'No recogió un pedido (primer aviso)' };
  }
  if (status === 'picked_up' && state.list === 'warning') {
    // El contador de no recogidos vuelve a cero: no se queda con el aviso para siempre (Nick, 26 dic.).
    return {
      list: 'none',
      reason: 'Recogió su pedido después del aviso',
      resetNoShows: true,
    };
  }
  if (
    status === 'picked_up' &&
    state.list === 'none' &&
    state.noShowCount === 0 &&
    state.pickedUpCount >= WHITELIST_AFTER_PICKUPS
  ) {
    return {
      list: 'whitelist',
      reason: `Puntual: ${state.pickedUpCount} pedidos recogidos`,
    };
  }
  return null;
}
