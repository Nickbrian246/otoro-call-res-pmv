/** ¿Es un número de prueba cuyos pedidos no deben llegar a cocina? (ORDER_TEST_CALLERS, separados por comas). */
export function isTestOrderCaller(
  phone: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const caller = (phone ?? '').replace(/[^\d+]/g, '');
  if (!caller) return false;
  return (env.ORDER_TEST_CALLERS ?? '')
    .split(',')
    .map((n) => n.replace(/[^\d+]/g, ''))
    .filter(Boolean)
    .includes(caller);
}
