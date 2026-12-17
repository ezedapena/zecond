# 03 · Metas recursivas

Pediste que una meta pueda tener submetas, que a su vez tengan submetas, sin
límite. Esto es un **árbol**, y hay varias formas de guardarlo en una base
relacional. Zecond usa la más simple: la **lista de adyacencia**.

## El modelo: cada meta conoce a su padre

```sql
CREATE TABLE goals (
  id        INTEGER PRIMARY KEY,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES goals(id) ON DELETE CASCADE,  -- NULL = meta raíz
  title     TEXT NOT NULL,
  why       TEXT NOT NULL DEFAULT '',   -- el propósito: "para qué quiero esto"
  status    TEXT NOT NULL DEFAULT 'active',  -- active | done | paused | dropped
  progress  INTEGER NOT NULL DEFAULT 0,      -- 0..100, lo carga la persona (o Claude)
  ...
);
CREATE INDEX goals_by_parent ON goals(user_id, parent_id);
```

```
#1 Estar más sano                 parent_id = NULL
├─ #2 Correr 3 veces por semana   parent_id = 1
│  └─ #3 Primera salida de 5 km   parent_id = 2
└─ #4 Dormir 7 horas              parent_id = 1
```

Ventajas: insertar, mover y borrar son operaciones de una sola fila. La
profundidad no tiene límite. Desventaja: para leer el árbol entero hay que
"armarlo". Para una persona con decenas o cientos de metas, eso es trivial.

El campo `why` no es un detalle: es lo que Zecond usa para recordarte **el
propósito** detrás de cada meta cuando flaqueás.

## Armar el árbol: una consulta y un recorrido en memoria

[services/goals.ts](../server/src/services/goals.ts), función `buildTree`:

1. Una sola consulta trae todas las metas del usuario.
2. Se crea un `Map<id, nodo>`.
3. Una pasada conecta cada nodo con su padre (`parent.children.push(node)`);
   los que no tienen padre son raíces.

Costo O(n): una pasada, sin consultas por cada nivel.

## Progreso calculado

Cada meta tiene un `progress` propio (lo que cargó la persona), pero en el árbol
se muestra un **progreso calculado** que sube desde las hojas:

- Si la meta está **cumplida** → 100%.
- Si tiene submetas → el **promedio** del progreso calculado de sus submetas,
  **sin contar las descartadas**.
- Si es una hoja → su propio `progress`.

Se calcula con un recorrido **post-orden** (primero los hijos, después el
padre), en el mismo paso en que se arma el árbol. Así, marcar "Primera salida
de 5 km" como cumplida sube automáticamente "Correr 3 veces por semana" y
"Estar más sano".

## Evitar ciclos: una consulta recursiva

Al mover una meta (cambiar su `parent_id`) hay un peligro: ponerla debajo de sí
misma o de una de sus descendientes. Eso crearía un ciclo y el árbol dejaría de
ser un árbol.

Para chequearlo, Postgres permite **consultas recursivas** (`WITH RECURSIVE`):

```sql
WITH RECURSIVE subtree(id) AS (
  SELECT id FROM goals WHERE id = :meta AND user_id = :usuario   -- caso base: la meta
  UNION ALL
  SELECT g.id FROM goals g JOIN subtree s ON g.parent_id = s.id   -- paso: sus hijos
)
SELECT 1 FROM subtree WHERE id = :nuevoPadre LIMIT 1;
```

Se lee así: "empezá por la meta; agregá sus hijos; después los hijos de esos
hijos; y así hasta que no haya más. ¿Aparece el nuevo padre en ese conjunto?".
Si aparece, el cambio se rechaza con *"Una meta no puede ser submeta de sí misma
ni de sus descendientes"*.

## Borrar en cascada

`ON DELETE CASCADE` en `parent_id` hace que borrar una meta borre todo su
subárbol. Por eso la interfaz pide confirmación, y por eso Claude **no tiene**
herramienta para borrar: solo puede marcar como `dropped` (descartada), que es
reversible.

## Las metas, vistas por Claude

En cada turno, el árbol viaja a Claude como texto indentado dentro del contexto
(`treeToText`):

```
- #1 "Estar más sano" [activa · 50%] — por qué: tener energía para lo que amo
  - #2 "Correr 3 veces por semana" [activa · 50%] · vence 2027-01-31
    - #3 "Primera salida de 5 km" [cumplida · 100%]
```

Incluye los ids para que Claude pueda usarlos en `update_goal` o como
`parent_id` en `create_goal`. Así, si contás "terminé mi primera salida de 5 km",
Claude sabe que es la #3 y la marca como cumplida.

## En la interfaz

[client/src/pages/Goals.tsx](../client/src/pages/Goals.tsx) usa un componente
**recursivo**: `GoalItem` se dibuja a sí mismo para cada submeta. Cada nivel se
puede plegar, y desde cada meta podés agregar una submeta, editarla, marcarla
como cumplida o borrarla.
