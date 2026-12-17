# 05 · Voz

El núcleo de Zecond es contarle por audio cómo te sentiste. Hay dos sentidos:
**escuchar** (voz → texto) y **hablar** (texto → voz). Los dos usan la
**Web Speech API** del navegador, así que no hay costos ni servidores extra.

Código: [client/src/lib/speech.ts](../client/src/lib/speech.ts) y la pantalla
[client/src/pages/Talk.tsx](../client/src/pages/Talk.tsx).

> Claude recibe y devuelve **texto**. La conversión de voz la hace el
> navegador, antes y después.

## Escuchar: `SpeechRecognition`

```ts
const rec = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
rec.lang = navigator.language || "es-AR";
rec.continuous = true;      // no cortar en la primera pausa
rec.interimResults = true;  // ir mostrando lo que entiende mientras hablás
rec.onresult = (e) => { /* reconstruir el texto completo de la sesión */ };
rec.onend = () => { /* enviar lo dictado a Claude */ };
rec.start();
```

El flujo en la pantalla Hablar:

1. Tocás el orbe → empieza a escuchar (el orbe cambia de estado).
2. Mientras hablás, ves la transcripción en vivo.
3. Tocás de nuevo → se detiene, y al terminar (`onend`) el texto se envía solo.
4. **¿Te arrepentiste?** La papelera a la izquierda del orbe (o la tecla Esc)
   descarta la grabación sin enviarla, como en WhatsApp.
5. Si tocás mientras Zecond piensa, se detiene la respuesta; si tocás mientras
   habla, se calla.

El hook `useSpeechRecognition` encapsula esto para React. Detalle: guarda el
callback de "terminé" en una `ref`, para que el reconocimiento siempre llame a
la versión más reciente (con el estado actual de la pantalla) sin reiniciarse.

Cancelar usa `abort()` en lugar de `stop()`: `stop()` espera el último
resultado y dispara `onend` para enviarlo; `abort()` corta en el momento. Igual
`onend` se dispara, así que antes de cortar marcamos la grabación como
cancelada (`cancelledRef`) y `onend` descarta el texto en vez de enviarlo.

### Privacidad y compatibilidad

- **Chrome y Edge** mandan el audio a servidores de Google o Microsoft para
  transcribirlo. **Safari** usa el reconocimiento de Apple (en el dispositivo o
  en sus servidores, según la versión). La app lo aclara en Ajustes.
- **Firefox** no soporta `SpeechRecognition`. En ese caso (o si preferís no
  usarlo) podés escribir, o usar el **dictado del teclado** del sistema
  (el micrófono del teclado en iPhone y Mac funciona en cualquier campo de texto).
- El micrófono exige **HTTPS** (o `localhost`) y permiso de la persona.

## Hablar: `speechSynthesis`, frase por frase

La respuesta de Claude llega de a pedacitos (streaming). Esperar el texto
completo para leerlo agregaría segundos de silencio. Leer cada pedacito suena
entrecortado. La clase `Speaker` hace lo intermedio: **acumula texto y lo lee
de a oraciones completas**.

```ts
push(delta) {
  this.buffer += delta;
  // Todo hasta el último fin de oración (. ! ? … : ; o salto) seguido de espacio
  const match = this.buffer.match(/^([\s\S]*[.!?…:;\n])\s+/);
  if (match) {
    this.say(match[1]);              // encola esa oración en speechSynthesis
    this.buffer = this.buffer.slice(match[0].length);
  }
}
flush() { /* al terminar la respuesta, lee lo que quedó */ }
reset() { /* callarse ya: speechSynthesis.cancel() */ }
```

Así, la primera oración empieza a sonar mientras Claude todavía genera la
segunda. Por eso el prompt de sistema pide respuestas cortas y sin markdown:
asteriscos y viñetas se leerían en voz alta.

La voz se elige según el idioma del navegador (`pickVoice`): primero una que
coincida exacto (`es-AR`), si no, cualquiera del mismo idioma (`es-*`).

### El truco de iOS

Safari en iOS solo deja hablar si la **primera** llamada a `speechSynthesis`
ocurre dentro de un toque de la persona. Como la respuesta llega segundos
después del toque, fallaría. Solución (`unlock()`): en el mismo toque del orbe
decimos una frase vacía con volumen 0. Eso "desbloquea" la síntesis para el
resto de la sesión.

## Lectura en voz alta: opcional

La lectura en voz alta viene **apagada**. Se activa con el check "Leer
respuestas en voz alta" arriba de la charla (o en **Ajustes → Voz y
detalles**; es la misma preferencia). Si la apagás mientras Zecond habla, se
calla en el momento.

- **No gasta tokens.** Claude devuelve texto, igual que siempre; la voz la
  genera tu navegador con las voces del sistema operativo. Tampoco pasa por el
  servidor de Zecond.
- La preferencia se guarda en el navegador (`localStorage`, clave
  `zecond.readAloud`), no en el servidor: es por dispositivo.

## Si más adelante querés mejor calidad

La Web Speech API es gratis y suficiente, pero la calidad de las voces depende
del sistema. Alternativas, a costa de complejidad y costo: mandar el audio al
servidor y transcribirlo con un servicio de reconocimiento de voz, y generar el
audio de respuesta con un servicio de texto a voz. El resto de Zecond no
cambiaría: el loop de Claude sigue recibiendo y devolviendo texto.
