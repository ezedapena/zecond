/**
 * Genera los íconos PNG de la app (sin dependencias: PNG "a mano" con zlib).
 * Uso: npm run icons -w client
 *
 * Dibuja el "orbe" de Zecond: un círculo ámbar con brillo sobre fondo oscuro.
 * iOS necesita apple-touch-icon en PNG; Android/Chrome usan los del manifest.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const BG = hex("#0c1312");
const CORE_IN = hex("#ffe6b0");
const CORE_MID = hex("#f0b04a");
const CORE_OUT = hex("#9a5e0e");
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Color de un pixel en coordenadas normalizadas (0..1). */
function pixel(x, y, orbRadius) {
  const d = Math.hypot(x - 0.5, y - 0.5);
  const glowEnd = orbRadius * 1.75;
  if (d <= orbRadius) {
    // Gradiente radial desplazado hacia arriba a la izquierda (sensación de volumen).
    const t = Math.min(1, Math.hypot(x - 0.42, y - 0.4) / (orbRadius * 1.5));
    const color = t < 0.45 ? mix(CORE_IN, CORE_MID, t / 0.45) : mix(CORE_MID, CORE_OUT, (t - 0.45) / 0.55);
    const edge = Math.min(1, (orbRadius - d) * 400); // antialias del borde
    return mix(mix(BG, CORE_MID, 0.45), color, edge);
  }
  if (d < glowEnd) {
    const a = Math.pow(1 - (d - orbRadius) / (glowEnd - orbRadius), 2) * 0.45;
    return mix(BG, CORE_MID, a);
  }
  return BG;
}

function png(size, orbRadius) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filtro "none"
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel((x + 0.5) / size, (y + 0.5) / size, orbRadius);
      raw.set([Math.round(r), Math.round(g), Math.round(b), 255], row + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(outDir, { recursive: true });
const icons = [
  ["icon-192.png", 192, 0.25],
  ["icon-512.png", 512, 0.25],
  ["icon-maskable-512.png", 512, 0.2], // más chico: Android recorta los bordes
  ["apple-touch-icon.png", 180, 0.25],
];
for (const [name, size, r] of icons) {
  fs.writeFileSync(path.join(outDir, name), png(size, r));
  console.log("ok", name);
}
