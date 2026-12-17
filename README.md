# Zecond

**Tu segundo cerebro para no perderte de tus metas.** Le contás por voz cómo te
fue y cómo te sentiste; Zecond lo registra, cuida tu árbol de metas, te
recuerda el *para qué* de cada una y aprende quién sos a medida que charlan.

- **Web app instalable (PWA)**: misma app en Mac, Windows e iPhone/iPad.
- **Metas recursivas**: cada meta puede tener submetas, sin límite de niveles.
- **Charla por voz** con Claude (Haiku 5.5, con Opus 5.5 de respaldo), que puede
  crear y actualizar metas, registrar cómo te sentiste y recordar quién sos.
- **De uso personal**: el registro está cerrado para todos menos el dueño, y
  solo el dueño puede usar la key de Claude del servidor.
- **Gratis de hospedar**: corre en el plan gratuito de Netlify (una función y
  Postgres administrado).
- **Notificaciones push** que decide Claude: el código está completo pero
  viene **apagado** para no consumir créditos (ver docs/04).

Hecho con **React + Node.js** (TypeScript en los dos lados) y **Hono** para la API.

---

## Levantarlo en tu máquina

Necesitás **Node.js 22** o posterior (`node --version`). No hace falta instalar
ninguna base de datos: en local se usa PGlite, un Postgres que corre dentro de Node.

**1. Instalar dependencias** (desde la carpeta del proyecto):

```powershell
npm install
```

**2. Crear tu `.env`** a partir del ejemplo (todo es opcional en local):

```powershell
Copy-Item .env.example .env
```

Si ponés tu email en `ZECOND_OWNER_EMAILS`, tu máquina se comporta igual que
Netlify: solo vos podés registrarte.

**3. Credenciales de Claude.** Dos formas:

- **Recomendada en tu máquina: `ant auth login`.** Abre el navegador, entrás a
  la **Claude Console** y elegís un workspace; no hay key que crear ni copiar.
  Es una cuenta de la Console, distinta de claude.ai, y el uso se factura a esa
  organización. Necesitás el CLI `ant` de Anthropic instalado (en Mac:
  `brew install anthropics/tap/ant`; con Go:
  `go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest`; para
  otros sistemas, la guía de inicio rápido del CLI en platform.claude.com).
  Después corré esto en tu terminal:

  ```powershell
  ant auth login
  ```

- **O una API key**: creala en la Claude Console y ponela en `.env` como
  `ANTHROPIC_API_KEY=...` (está comentada en el ejemplo). En Netlify, esta es
  la forma: la key va en las variables del sitio.

También podés pegar una key en **Ajustes** dentro de la app.

**4. Arrancar** (servidor y cliente a la vez):

```powershell
npm run dev
```

Abrí **http://localhost:5173**, creá tu cuenta y tocá el orbe para hablar.
En **Ajustes → Claude → Probar conexión** podés verificar las credenciales sin
gastar tokens.

### La versión compilada, en local

```powershell
npm run build
```

```powershell
npm start
```

Queda todo (app y API) en **http://localhost:3001**, con las mismas cabeceras de
seguridad que en Netlify.

### Otros comandos

| Comando | Qué hace |
|---|---|
| `npm run typecheck` | Verifica tipos de servidor y cliente |
| `npm run icons -w client` | Regenera los íconos PNG de la PWA |
| `node server/scripts/mock-claude.mjs 4010` | API de Claude falsa para probar sin gastar (ver docs/02 §15) |

---

## Publicarlo

Está listo para el **plan gratuito de Netlify**. El paso a paso, qué variables
cargar y por qué no se paga nada (salvo la API de Claude) están en
[docs/08-netlify.md](docs/08-netlify.md).

---

## Documentación técnica

Pensada para leerse en orden, con el código al lado:

1. [Arquitectura](docs/01-arquitectura.md): las piezas, el stack y por qué.
2. [**Integración con Claude**](docs/02-integracion-claude.md): la parte
   central. Credenciales, prompt, herramientas, el loop agéntico, streaming,
   caché, errores y costos.
3. [Metas recursivas](docs/03-metas-recursivas.md): el árbol en SQL, el
   progreso calculado, cómo se evitan los ciclos.
4. [Notificaciones](docs/04-notificaciones.md): Web Push, el scheduler, los
   requisitos de iPhone y cómo prenderlas.
5. [Voz](docs/05-voz.md): reconocimiento y síntesis en el navegador.
6. [Login y seguridad](docs/06-auth-y-seguridad.md): uso personal, límites de
   uso, contraseñas, sesiones, cifrado de keys y checklist antes de publicar.
7. [Próximos pasos](docs/07-proximos-pasos.md): mejoras posibles.
8. [Netlify](docs/08-netlify.md): cómo se publica y qué cuesta.

---

## Para tener en cuenta

- **La API de Claude no puede leer tu perfil de claude.ai.** Zecond arma su
  propio perfil a medida que charlan; lo podés ver y editar en Ajustes (y pegar
  ahí lo que ya tengas en claude.ai).
- **La API de Claude se paga aparte** (Netlify es gratis, Claude no). Zecond
  tiene topes de mensajes por día y por minuto; conviene además un límite de
  gasto en la Claude Console.
- **Voz**: en Chrome y Edge, el dictado se procesa en servidores de Google o
  Microsoft. Firefox no tiene dictado web; ahí podés escribir o usar el dictado
  del teclado.
- **Datos**: en tu máquina, en `server/data/pglite` (ignorado por git); en
  Netlify, en Netlify Database.
