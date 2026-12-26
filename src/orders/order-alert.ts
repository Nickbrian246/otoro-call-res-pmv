/** Aviso en la tableta para un cliente con el primer aviso (lista "warning"). En inglés, como el resto de la tableta. */
export function orderAlertFor(list: string | undefined): string | null {
  return list === 'warning' ? NO_SHOW_WARNING_ALERT : null;
}
export const NO_SHOW_WARNING_ALERT =
  "This customer didn't pick up their last order. If this order is also marked as not picked up, phone orders will no longer be taken from this number: they'll be sent to order in person at the restaurant.";

/** Cómo se ve el aviso en la tableta sin actualizar la app: texto normal, en mayúsculas y entre guiones. */
export const NO_SHOW_WARNING_TABLET =
  "----- (CUSTOMER DIDN'T PICK UP THEIR LAST ORDER. IF THIS ONE IS NOT PICKED UP EITHER, NO MORE PHONE ORDERS: THEY'LL BE SENT TO ORDER IN PERSON.) -----";

/**
 * El pedido como lo recibe la tableta. La app de hoy no conoce "alert", así que el aviso va debajo del nombre
 * del cliente, con un renglón en blanco (Nick, 26 dic.: sin rojo, para no tener que actualizar las tabletas).
 * No toca la base ni el ticket impreso.
 */
export function forTablet<
  T extends { customerName: string; alert?: string | null },
>(order: T): T {
  if (!order.alert) return order;
  return {
    ...order,
    customerName: `${order.customerName}\n\n${NO_SHOW_WARNING_TABLET}`,
  };
}
