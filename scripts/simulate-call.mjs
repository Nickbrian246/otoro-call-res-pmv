// Chatea por texto con la misma IA de las llamadas (sin Telnyx ni teléfono).
// Uso: npm run simulate   (con el servidor corriendo y OPENAI_API_KEY configurada)
import readline from 'node:readline';
import WebSocket from 'ws';

const url = process.argv[2] ?? 'ws://localhost:3000/dev/chat';
const ws = new WebSocket(url);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.pause();

let pending = 0; // respuestas que aún esperamos
let stdinClosed = false;

rl.on('line', (line) => {
  if (!line.trim()) return rl.prompt();
  pending++;
  ws.send(JSON.stringify({ type: 'prompt', voicePrompt: line, lang: 'en-US', last: true }));
  process.stdout.write('IA: ');
});
rl.on('close', () => {
  stdinClosed = true;
  if (pending === 0) ws.close();
});

ws.on('open', () => {
  ws.send(
    JSON.stringify({
      type: 'setup',
      from: '+5215500000000',
    }),
  );
  console.log(`Conectado a ${url}. Escribe como si hablaras por teléfono (Ctrl+C para colgar).`);
  rl.setPrompt('\nTú: ');
  rl.prompt();
});

ws.on('message', (raw) => {
  const message = JSON.parse(raw.toString());
  if (message.type === 'text') {
    process.stdout.write(message.token);
    if (message.last) {
      pending--;
      if (stdinClosed && pending <= 0) return ws.close();
      rl.prompt();
    }
  } else if (message.type === 'language') {
    process.stdout.write(`[idioma → ${message.language}] `);
  } else if (message.type === 'transfer') {
    console.log('\n[La IA transfirió la llamada a un gerente]');
    process.exit(0);
  } else if (message.type === 'end') {
    console.log('\n[La IA colgó la llamada]');
    process.exit(0);
  }
});

ws.on('close', () => process.exit(0));
ws.on('error', (error) => {
  console.error(`No se pudo conectar: ${error.message}`);
  process.exit(1);
});
