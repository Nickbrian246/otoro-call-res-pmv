/** "[v3:abc] cliente: hola" → "[Leeds · v3:abc] cliente: hola" (sin sucursal o sin "[", igual). */
export function withLocation(message: string, location?: string): string {
  return location && message.startsWith('[')
    ? `[${location} · ${message.slice(1)}`
    : message;
}
