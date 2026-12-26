/** Aviso en la tableta para un cliente con el primer aviso (lista "warning"). En inglés, como el resto de la tableta. */
export function orderAlertFor(list: string | undefined): string | null {
  return list === 'warning' ? NO_SHOW_WARNING_ALERT : null;
}
export const NO_SHOW_WARNING_ALERT =
  "This customer didn't pick up their last order. If this order is also marked as not picked up, phone orders will no longer be taken from this number: they'll be sent to order in person at the restaurant.";
