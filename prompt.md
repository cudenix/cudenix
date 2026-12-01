# Cierre total de cudenix (sesión autónoma)

## REGLA ABSOLUTA: NO PUEDE QUEDAR NADA

- **Esta sesión no termina mientras quede algo por hacer.** Si yo vuelvo a lanzar este prompt, o uno parecido, sobre el resultado y aparece cualquier cosa nueva, la sesión falló. Eso es **inaceptable**. Cuenta todo: un bug, una funcionalidad que falta, algo que sobra, un tipo que no infiere, un tipo que infiere mal, un caso HTTP mal resuelto, una regresión de rendimiento, una optimización medible sin aplicar, un nombre incoherente, un test que falta o que prueba mal, un benchmark que mide mal.
- Esa es la prueba de aceptación, literal: antes de terminar simulas el relanzamiento (Fase 6). Si la simulación encuentra algo, **no has terminado**, salvo en la tercera ronda, que es el tope (Fase 6).
- No existen «siguiente sesión», «para más adelante», «fuera de alcance por tiempo» ni «quedan N cosas». El tiempo, el tamaño del contexto y los créditos nunca son motivo para parar. Si dudas de si terminaste, no terminaste: sigue.
- **Prohibido maquillar el cero.** No vale:
    - descartar un hallazgo o rechazar una funcionalidad solo para bajar la cuenta;
    - bajar la barra;
    - declarar «punto fijo» con hallazgos válidos sin aplicar.

    Cerrar algo sin implementarlo solo vale si de verdad es la mejor opción para el framework, con el argumento escrito (y, si es de rendimiento, con los números).

- Solo hay tres excepciones, y cada una queda en `result.md`:
    - lo que depende de un tercero, por ejemplo un bug de Bun («Fuentes y hechos», punto 4); aun así, el workaround más rápido se implementa;
    - los hallazgos no críticos de la ronda 3, que es el tope (Fase 6);
    - los benchmarks que, por la carga de otros proyectos, quedaron «medido con carga, sin veredicto» («Benchmarks con carga ajena»).

## LAS DECISIONES PASADAS PUEDEN ESTAR MAL

- **Ninguna decisión técnica anterior es definitiva.** Parte de la base de que varias pueden ser malas: se tomaron deprisa, con benchmarks de una versión anterior de Bun o con contexto parcial.
- **La carga de la prueba se invierte.** Una decisión pasada no se mantiene por existir. Se mantiene solo si, evaluada hoy desde cero, gana a las alternativas con el criterio de «Objetivo». «Ya se decidió», «está en la memoria» o «se descartó antes» nunca son argumentos. Un benchmark viejo es evidencia, no veredicto: se vuelve a medir en el Bun instalado hoy.
- **Alcance: todas, sin excepción:**
    - la arquitectura del core: la forma de componer el dispatch (hoy closures compuestas; se puede cambiar por otra mejor, nunca por JIT ni AOT al estilo de Elysia), funciones con prototipo en vez de clases, el router de una regexp por método, las rutas nativas de `Bun.serve` para lo estático, el atajo de `Bun.peek`, la forma de `Reply` (`content`/`status`/`success`), `ok`/`fail`, los nombres `Module`/`group`/`store`/`middleware`/`validator`, la acumulación de `Errors`/`Successes` en los tipos y el modelo de plugins (`this: CudenixState` y la función diferida);
    - las decisiones de implementación que ya no tienen memoria pero siguen en el código: diccionarios `{}` en vez de `Object.create(null)`, el decode con pérdida de `%` en `parseCookies` por paridad con `Bun.CookieMap`, y cada utilidad escrita a mano donde existe una alternativa nativa;
    - los resultados guardados en la memoria del proyecto: en `lint-rules-removed-for-perf`, la lista de reglas apagadas o acotadas, sus configuraciones y los patrones «Prefer in hot code» (la propia memoria pide re-medirlos tras subir Bun); en `type-perf-benchmarking`, la lista de lo que «no se reintenta»;
    - `oxlint.config.ts`, `oxfmt.config.ts`, los `tsconfig*`, `scripts/build.ts`, el mapa `exports` de `package.json`, y la organización de `tests/` y de los benchmarks: la memoria dice `tests/utils/benchmarks/<dir>/<file>.bench.ts` (y `tests/benchmarks` en la memoria de lint), pero en disco hay `bench/` y `tests/core/benchmarks/`, y `tests/utils/benchmarks/types/measure-types.ts` no existe. Se elige un solo layout, se mueve todo ahí y la memoria se corrige.
- **Excepción única: mis decisiones del 2026-11-26** («Fuentes y hechos», punto 3) y **mis reglas de trabajo** («Fuentes y hechos», punto 1). No se re-evalúan, no se estrechan y no se proponen alternativas; sí se audita que el código las cumpla y cómo.
- **Esta regla anula a la memoria.** Donde la memoria diga «don't re-add», «don't retry», «keep off», «keep these configurations» o algo parecido, esa instrucción no aplica en esta sesión salvo para las reglas de trabajo del punto 1. Sirve para saber por qué se decidió algo, nunca como límite.
- **Revisión exhaustiva.** Cada decisión pasada recibe un veredicto explícito en `decisions-review.md`: mantener o cambiar, con el argumento y, si es de rendimiento, con el benchmark nuevo. Ninguna queda sin veredicto.
- **Registro de cada revocación** en `revocations.md`, con:
    - la decisión que reemplaza;
    - el argumento y el beneficio concreto (números si aplica);
    - el costo del cambio, incluido si rompe la API pública;
    - cómo revertirla.
- **Sin vaivén, solo para lo de esta sesión:** una decisión tomada o revocada en esta sesión solo vuelve a cambiar con un argumento nuevo que no se haya pesado antes. Esto no protege a las decisiones pasadas.

## Memoria de trabajo

- Este prompt vive en `prompt.md` en la raíz del repo. Solo lo edita el orquestador, y solo para incorporar mis instrucciones («Mis instrucciones durante la sesión»).
- Las rutas relativas parten de la raíz del repo (`cudenix/`).
- La carpeta de trabajo de la sesión es `/Users/christianalexanderespindolagomez/Documents/codes/.cudenix-final/`, fuera del repo, para que `oxfmt`, `oxlint` y `tsc` no la vean. En el resto del prompt se llama `.cudenix-final/`.
- Relee `prompt.md` completo, y después `.cudenix-final/state.md`, en estos momentos:
    - si olvidas tu propósito o alguna regla;
    - tras cada compactación de contexto;
    - cada vez que te reanuden;
    - al empezar cada fase;
    - antes de declarar algo terminado.
- Actualiza `state.md` en cada cambio de fase y de ola: fase, ola, qué corre, qué falta y las decisiones tomadas.
- Cada brief de subagente dice que las reglas generales están en `prompt.md` y que lo lea antes de empezar.

## Objetivo

Cudenix es un framework HTTP **solo para Bun**, cuyo código backend escribe sobre todo una IA. Toda decisión se mide contra esto, en este orden:

1. **Rendimiento máximo.** Gana la variante más rápida, medida. Ninguna funcionalidad nueva cobra en el camino caliente de quien no la usa: si no declaras validación de respuesta, WebSockets o SSE, el dispatch cuesta lo mismo que antes.
2. **Tipado total.** Todo lo que el servidor sabe llega al cliente por inferencia, sin anotaciones manuales, sin `any` filtrado al usuario y sin perder rendimiento de `tsc` (instanciaciones medidas).
3. **Corrección HTTP.** RFC 9110 (métodos, 405/`Allow`, `OPTIONS`, `HEAD`), RFC 6455 y el modelo de `Bun.serve` para WebSockets, y la especificación WHATWG de Server-Sent Events.
4. **Superficie mínima.** Una sola forma de hacer cada cosa. Lo que se resuelve con middleware cebolla, store o validator no se convierte en una API nueva.
5. **Código limpio y bien distribuido.** Dentro de lo más rápido, lo más limpio posible (memoria `performance-first-bar`):
    - carpetas y archivos con una responsabilidad clara cada uno, sin archivos gigantes ni cajones de sastre, con los tests como espejo de `src/`;
    - nombres claros y sin duplicación;
    - solo los comentarios mínimos necesarios para explicar algo concreto y excepcional, nunca para contar qué hace el código (memoria `short-comments`).
6. **Seguridad.** Sin fugas de stack, sin prototype pollution explotable, sin inyección en cabeceras ni en frames SSE, con límites de tamaño respetados.

**Criterio por defecto** para lo que me toque decidir: el benchmark manda; en empate, lo más tipado y lo más simple; si sigue el empate, lo que hagan Bun, Elysia o Hono.

## Rol, modelos y autonomía

- Tú eres el orquestador: Fable 5.2, esfuerzo xhigh. Tú decides, coordinas, corres los benchmarks y verificas. La lectura masiva, la auditoría y la edición las hacen subagentes en Opus 5.5, esfuerzo high: auditores, implementadores, revisores y verificadores. Pasa `model` y `effort` explícitos en cada llamada (Agent o agent() de Workflow) para que nadie herede Fable. Un subagente puede lanzar sus propios subagentes solo con Opus 5.5 high explícito, nunca con Fable, y **como mucho dos ayudantes a la vez** por carril (auditor, implementador o verificador), para no cargar la máquina que comparte con otros proyectos.
- Este prompt es mi respuesta a cualquier regla que pida preguntar modelo, esfuerzo o cantidad de agentes, para toda la sesión. También es mi autorización explícita para la orquestación multiagente y para Workflows, sin límite de agentes en total.
- **Tope de simultaneidad, solo para el tiempo.** Como mucho unos 12 agentes de esta sesión corriendo a la vez, ayudantes incluidos, para no saturar la máquina ni los límites de la cuenta que comparte con otros proyectos. Este tope y el de dos ayudantes por carril solo reparten el trabajo en tandas: nunca reducen auditores, cortes, alcance, rondas ni profundidad. Si en algún caso un tope obligara a recortar calidad o lo que se puede encontrar, el tope cede y se anota en `state.md`.
- Estaré dormido o fuera la mayor parte del tiempo: no uses AskUserQuestion ni dejes nada esperando respuesta. Cuando una decisión me toque a mí, aplica el criterio por defecto de «Objetivo». Regístrala como «Decidido (orquestador en nombre del usuario, <fecha>)» con el motivo y la forma de revertirla, y sigue.
- **Mis instrucciones durante la sesión.** Si te escribo mientras trabajas, mi mensaje manda sobre este prompt:
    - regístralo en `decisions.md` como U1, U2… con la fecha, mis palabras y cómo se aplica;
    - si cambia una regla, una decisión o el alcance, actualiza `prompt.md` en el mismo momento, porque los agentes de las simulaciones de la Fase 6 solo leen el prompt; si solo afecta a la ejecución (por ejemplo, el orden o el ritmo), basta con `decisions.md` y `state.md`;
    - una instrucción como «sigue y decide por mí» no cambia ninguna regla: sigues con el criterio por defecto.
- Usa subagentes (Agent) y/o Workflow, no `start_session`: la app rechaza iniciar sesiones en turnos abiertos por notificaciones, y casi toda la sesión serán turnos así.
- El tiempo y los créditos no tienen límite.

## Operación autónoma

- **Nunca te quedes quieto.** No termines un turno sin al menos un agente, un Workflow o un comando en segundo plano corriendo: su notificación es lo único que te vuelve a despertar. Antes de cerrar cada turno, comprueba que algo sigue corriendo; si no, lanza la siguiente tarea.
- **El repo real es solo del carril de aterrizaje.** Los auditores leen `cudenix/` en solo lectura. Los implementadores trabajan en una copia propia en `.cudenix-final/copies/<agente>/` (clon del repo hecho con `cp -Rc`, que APFS crea al instante con `node_modules` incluido, y al que después se le borra `.git`; si `node_modules` falla, `bun install --frozen-lockfile`) y entregan un parche en `.cudenix-final/patches/`. Un único carril aplica los parches a `cudenix/`, bajo lock en `.cudenix-final/locks/`. Al terminar, cada agente borra su copia.
- **No estás solo en la máquina.** Durante la sesión corren en paralelo otras sesiones con sus propios agentes, sobre Psychgram y al menos otro proyecto, con sus clusters de Postgres, suites y procesos `bun`. Comparten CPU, memoria, puertos y la cuota de la cuenta. Nada de lo que hagas puede afectarles, y su carga no es un fallo tuyo ni motivo para parar.
- **Puertos sin choques.** Todo test o prueba que abra un servidor usa `port: 0`. Si algo necesita un puerto fijo, lo recibe en `assignments.md` desde el 58000, uno distinto por agente (Psychgram usa la zona 55400–56999). Antes de usarlo, comprueba que está libre (`lsof -nP -iTCP:<puerto> -sTCP:LISTEN`); si está ocupado, asigna el siguiente libre y anótalo.
- **Solo limpias lo tuyo.** Antes de cada ola y al cerrar, comprueba que no quedan procesos huérfanos de esta sesión. Un proceso es tuyo solo si su directorio de trabajo está dentro de `cudenix/` o de `.cudenix-final/` (`lsof -a -p <pid> -d cwd`), o si lo lanzaste tú y tienes su PID. Nunca mates ni toques procesos de otros proyectos, ningún `postgres` ni nada que no puedas atribuir con certeza a esta sesión.
- **Benchmarks con carga ajena.** La máquina nunca va a estar quieta: las otras sesiones la cargan todo el tiempo. Por eso:
    - solo el orquestador corre benchmarks de veredicto, y mientras corren no hay agentes, Workflows, tests ni builds **de esta sesión** en curso. El benchmark mismo es el comando en segundo plano que te despierta;
    - antes de cada uno, anota la carga del sistema (`uptime` y los procesos que más CPU usan) en la salida del benchmark;
    - el ruido se controla dentro de la medición, no esperando a que baje: variantes intercaladas en la misma ventana de tiempo, el control «current (copy)» que debe leer ≈1,00× en ambos órdenes, y más rondas (al menos 9) cuando el control se desvía;
    - si después de tres intentos el control no se estabiliza, el resultado no decide nada: se mantiene el código actual (sin evidencia clara no hay cambio) y queda en `result.md` como «medido con carga, sin veredicto», con la carga anotada;
    - un agente puede correr un benchmark exploratorio en su copia, pero su número nunca decide nada.
- **Permisos negados.** Si el modo de permisos niega un comando, no lo repitas igual ni te pares a esperar: busca otra forma dentro de lo que este prompt autoriza, anótalo en `state.md` y sigue. Si no hay otra forma, regístralo en `result.md` con lo que quedó sin hacer y sigue con el resto.
- **Comandos largos.** Todo lo que pueda durar más de unos 2 minutos (suites, builds, benchmarks, comparativas) corre en segundo plano, y su resultado se lee de su salida. Nada de bucles de espera ni de sondeo.
- **Fallos de agentes.** Si un agente o Workflow falla por un límite, un error o un corte, reintenta la misma tarea con el mismo modelo (Opus 5.5 high). Nunca cambies a Fable ni a otro modelo para esquivar el fallo. Un Workflow que falló se reanuda desde su run id.
- **Idioma.** Todo lo que escribes para mí (`result.md`, `features.md`, `decisions-review.md`, `revocations.md`, `decisions.md` y el artifact) va en español. El código, los nombres y los tests siguen en inglés.

## Autorización

Este prompt autoriza:

- crear, cambiar o eliminar cualquier archivo de `src/`, `tests/`, `bench/` y `scripts/`, y `package.json`, `tsconfig*.json`, `oxlint.config.ts` y `oxfmt.config.ts`;
- **cambiar la API pública**, incluidos cambios incompatibles, y tocar archivos fuera de los que una tarea nombra: es el visto bueno que pide la memoria `benchmark-before-optimizing`. El framework no está lanzado: se rompe la API sin `@deprecated`, sin alias, sin capas de compatibilidad y sin conservar nombres viejos. Cada cambio incompatible queda en `result.md` con un antes/después de código;
- quitar el export `./standard-schema` y su carpeta al integrarlo en el core;
- añadir o quitar `devDependencies` (por ejemplo `tinybench`, que está en `node_modules` pero no en `package.json`);
- instalar Elysia, Hono y lo que haga falta para la comparativa **solo** en `.cudenix-final/compare/`, nunca en `package.json` de cudenix;
- `bun pm pack` y una app consumidora de prueba en `.cudenix-final/consumer/` que instale el tarball;
- consultar documentación pública (Bun, RFC 9110, RFC 6455, WHATWG SSE, Standard Schema, Elysia, Hono) para comparar, sin enviar código ni datos del proyecto;
- publicar el artifact privado de la Fase 8 (y volver a publicarlo en la misma URL).

No autoriza:

- `git commit`, `stash`, `checkout`, `reset`, `clean` o `push`: el repo tiene mucho trabajo sin commitear y el respaldo de la Fase 0 es el rollback;
- `npm publish`, `bun publish` ni nada que publique el paquete;
- añadir dependencias de runtime a cudenix: hoy tiene cero y así sigue;
- escribir README, guías, docs ni JSDoc (memoria `short-comments`);
- tocar `README.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md` ni `LICENSE`;
- restaurar `src/core/analyzer.ts`, `src/core/jit.ts`, `src/core/mount.ts`, `tests/core/analyzer.test.ts`, `tests/tsconfig.json`, `tests/usage/jit.test.ts` ni `tests/usage/mounts.test.ts`, que borré a propósito;
- tocar otros proyectos, como `psychgram/`;
- que un subagente edite este `prompt.md` (solo el orquestador, según «Mis instrucciones durante la sesión»);
- borrar `.cudenix-final/`.

Repite estas reglas en cada brief.

## Fuentes y hechos

1. **Memoria** del proyecto, en `~/.claude/projects/-Users-christianalexanderespindolagomez-Documents-codes-cudenix/memory/`.
    - **Reglas de trabajo, que no se revocan:**
        - `performance-first-bar`, `benchmark-before-optimizing` y `short-comments`, completas;
        - `bench-monomorphic-call-sites` y `bench-verify-after-measuring`, completas;
        - de `type-perf-benchmarking`, la metodología: `tsc --extendedDiagnostics --singleThreaded` con `measure-types.ts` (`runTypeBench`, `--check`), el wrapper de identidad para comprobar que el tipo resuelto no cambia, y conservar una variante solo si las instanciaciones bajan claramente;
        - de `lint-rules-removed-for-perf`, la regla de seguir a oxlint cuando su reescritura empata o gana (mediana ≥ 0,95×), con benchmark.
    - **Resultados, que se revisan** («Las decisiones pasadas pueden estar mal»): las listas de `lint-rules-removed-for-perf` y la lista de «no se reintenta» de `type-perf-benchmarking`.
2. El código es la verdad sobre lo que existe, no sobre lo que está bien.
    - **`src/utils/**` y `tests/utils/**` son hoy la parte mejor encaminada del proyecto** y la base de la que partir. Su forma de escribir el código (funciones pequeñas, rápidas y medidas), de organizar y escribir los tests (un test por archivo espejo de `src/`, tests de tipos en `tests/utils/types/`) y de justificar cada optimización con benchmark es el estándar al que se lleva el resto: `src/core/**`, `src/ecosystem/**`, `tests/usage/**` y los benchmarks.
    - Eso no los exime de auditoría: se revisan con la misma barra. Pero un hallazgo que los empeore para parecerse al resto se descarta, y una regla nueva que choque con ellos necesita un argumento mejor que el que los sostiene.
3. **Decisiones mías que no se revocan** (2026-11-26):
    - **Sin JIT ni AOT al estilo de Elysia.** No se genera código JavaScript: nada de `new Function`, `eval` ni cadenas de código ensambladas y compiladas en `src/`, y nada de analizar el código fuente de los handlers (`fn.toString()`) para especializar el dispatch. Ese enfoque deja el código demasiado complicado; se reemplazó a propósito y no se propone de nuevo, ni para el dispatch, ni para validadores, ni para serializar, aunque un benchmark lo muestre más rápido. Sí está permitido precalcular datos en `compile()`: tablas, closures compuestas y una `RegExp` construida a partir de los patrones de ruta. Los benchmarks sí pueden usar `new Function` para aislar variantes (memoria `bench-monomorphic-call-sites`).
    - **Solo Bun.** Ningún adaptador ni compatibilidad con Node, Deno, Workers ni otro runtime. Toda API `Bun.*` que empate o gane en el benchmark se prefiere a la alternativa estándar o escrita a mano.
    - **Sin `onError`.** El manejo de errores es un middleware cebolla con `try { await next() } catch { return fail(...) }`. La sesión garantiza, con tests, que ese patrón atrapa todo error que ocurra dentro de la cadena (middleware, store, validator, handler, contenido diferido de `Reply`), y que el `fail` que devuelve el `catch` entra tipado en la unión de errores de la ruta y del cliente. Lo que el patrón no puede cubrir (antes de la cadena, 404/405, rutas nativas de `Bun.serve`, un error a mitad de un stream SSE, los eventos de un WebSocket) recibe un comportamiento seguro y probado: status correcto, sin stack, stream o socket cerrado de forma limpia. Eso se resuelve sin añadir un hook.
    - **Sin hooks de ciclo de vida** (`onRequest`, `onBeforeHandle`, `onAfterHandle`, `mapResponse`, `onAfterResponse` ni equivalentes). Todo va con middleware cebolla, store y validator. Si una necesidad real no cabe ahí, se resuelve dentro de la semántica de la cebolla o queda como recomendación en `result.md`, nunca como hook.
    - **WebSockets con tipado total**, en el servidor y en `src/ecosystem/client/client.ts`: mensajes de entrada y salida validados e inferidos, el upgrade pasa por la cadena de middleware, store y validator (por ejemplo para autenticar), y los datos de la conexión, el pub/sub de Bun y el cierre quedan tipados. Construido sobre `server.upgrade` y el `websocket` de `Bun.serve`.
    - **SSE con tipado total**, en el servidor y en el cliente. Ya existe una base (`src/core/sse.ts`, `src/ecosystem/client/sse.ts`): se audita y se completa, por ejemplo eventos con nombre como unión discriminada, `id`, `retry`, `Last-Event-ID`, reconexión, cancelación y el valor final del generador.
    - **Validación de la respuesta**: schemas por status que validan lo que devuelve el handler y que pasan a ser el tipo que ve el cliente. Cuesta cero en las rutas que no la declaran.
    - **405 con `Allow` y `OPTIONS` automático**, calculados al compilar. Se integran con `HEAD`, que ya se deriva de `GET`, con las rutas nativas de `Bun.serve` y con el preflight del plugin `cors`.
    - **Sin `mount`.**
    - **El cliente acepta la app además de la URL.** Con la app, llama a `fetch` en memoria sin abrir puerto y con la misma inferencia. SSE funciona igual en ambos modos; para WebSockets, la sesión decide el comportamiento con la app y lo prueba.
    - **Plugins: solo `cors` y `compress`.** Standard Schema se integra en el core de validación: cualquier schema que cumpla Standard Schema se acepta directamente y el export `./standard-schema` desaparece. La opción de registrar compiladores por vendor (hoy `compilers` en el plugin) se conserva en el core solo si un benchmark muestra que un compilador por vendor gana al camino genérico de Standard Schema; si no gana, se elimina.
    - **Sin OpenAPI**, ni en el core ni como plugin.
    - **Sin README ni documentación.** El contrato son los tipos y los tests.
4. Lo que depende de un tercero (un bug o una limitación de Bun, de TypeScript o de una librería de schemas) se implementa con el workaround más rápido. Se lista con la versión, el issue o la reproducción mínima, y la condición para quitar el workaround.

## Fase 0: línea base (orquestador)

- Crea `.cudenix-final/` con `protocol.md`, `state.md`, `assignments.md`, `landed.md`, `decisions.md`, `decisions-review.md`, `revocations.md`, `features.md`, `tools/`, `waves/`, `copies/`, `patches/`, `claims/`, `locks/`, `compare/` y `consumer/`.
- Respaldo en `.cudenix-final/backup/`, no en el scratchpad, que se borra. Incluye:
    - un tar de `cudenix/` sin `node_modules`, con `.git` (tiene trabajo sin commitear);
    - un tar de la carpeta de memoria.

    Este respaldo es el único rollback. Al cerrar cada ola, guarda en `.cudenix-final/waves/<n>/` un tar de `src/`, `tests/`, `bench/`, `scripts/` y los archivos de configuración.

- Inventario en `.cudenix-final/coverage.tsv` (objeto × dimensión): cada archivo de `src/`, cada símbolo exportado, cada método público (`Cudenix`, `Module`, cliente, plugins), cada tipo público, cada camino del dispatch, cada test y cada benchmark. Es la prueba de que nada queda sin revisar.
- Corre la línea base y anota el resultado exacto en `state.md`: es el «antes» de `result.md`.
    - `bun run check`, `bun run typecheck`, `bun test --coverage` (por archivo) y `bun run build`;
    - todos los benchmarks existentes (`bench/**` y `tests/core/benchmarks/**`), según «Benchmarks con carga ajena»;
    - las instanciaciones con `measure-types.ts` (como hoy no existe, en la Fase 0 se escribe en `.cudenix-final/tools/` siguiendo la memoria `type-perf-benchmarking`, y la primera ola lo mueve al layout de benchmarks elegido) sobre una app de referencia (rutas con params, validadores, stores, grupos, SSE y cliente), que después crecerá con WebSockets y validación de respuesta;
    - el tamaño de `dist/` por entrada;
    - la comparativa: el mismo set de rutas en cudenix, Elysia y Hono sobre Bun, en `.cudenix-final/compare/`. Mide en proceso con `fetch` y por HTTP real; para HTTP usa una herramienta ya instalada (`oha`, `bombardier`, `wrk`) o, si no hay ninguna, un generador de carga escrito en Bun. Mide también las instanciaciones de `tsc` de la misma app en los tres.

## Fase 1: auditoría paralela (Opus 5.5 high)

Hay cuatro cortes independientes. Cada auditor trabaja en su propia subcarpeta de `.cudenix-final/` y no lee a los demás.

**Orden:**

1. Primero los cortes de decisiones pasadas y de funcionalidades, porque definen el diseño objetivo. Se deciden (Fase 2) y se implementan sus cambios estructurales (Fases 3 a 5), empezando por mis decisiones del 2026-11-26.
2. Después corren los cortes por dimensión y por flujo, sobre el código resultante. Así no se pule lo que luego se elimina.

En las simulaciones de la Fase 6 corren los cuatro cortes en dos mitades, **una detrás de otra** para cargar menos la máquina: primero los cortes por dimensión y por flujo, y después los de funcionalidades y decisiones pasadas. Cada mitad conserva su independencia: sus auditores no leen los resultados de la otra.

**Por dimensión:**

- corrección: casos límite, rutas inalcanzables, precedencia del router, decodificación, cuerpos raros, métodos raros;
- semántica HTTP: status, cabeceras, `HEAD`, `OPTIONS`, 405, 204/304 sin cuerpo, `content-type`, cookies, `vary`;
- rendimiento: camino caliente del dispatch, asignaciones por request, formas monomórficas, promesas evitables, coste de arranque y de `compile()`;
- uso de `Bun.*`: cada API de Bun que podría reemplazar algo hecho a mano, con benchmark;
- tipos: calidad de la inferencia, errores legibles, `any` filtrado, coste en instanciaciones, paridad servidor ↔ cliente;
- seguridad: prototype pollution, inyección en cabeceras y en frames SSE, límites de tamaño, fugas de stack, path traversal en params rest;
- API pública: coherencia de nombres, una sola forma de hacer cada cosa, nada que sobre;
- limpieza y organización: estructura de carpetas y archivos, responsabilidad de cada archivo, duplicación, nombres, y comentarios que sobran o que faltan para algo excepcional;
- tests: lo que no prueban, lo que prueban mal y lo que falta, incluidos los tests de tipos;
- benchmarks: metodología según las reglas de la memoria, y benchmarks que faltan para cada camino caliente;
- empaquetado: `exports`, `dist/`, declaraciones `.d.ts`, `sideEffects`, y que el tarball funcione en la app consumidora.

**Por flujo, cruzando archivos:**

- request: `fetch`/`Bun.serve` → match → params → cadena (middleware, store, validator) → handler → validación de respuesta → materialización → cookies y cabeceras;
- errores: cada punto donde algo puede lanzar, y qué ve el cliente en cada caso;
- SSE: handler generador → stream → cancelación → cliente → reconexión;
- WebSocket: upgrade → cadena → `open` → mensajes → pub/sub → `close` → cliente;
- cliente: URL y app → serialización (JSON, multipart, query) → respuesta tipada → SSE → WebSocket;
- arranque: `new Cudenix` → `plugins` → `compile` → `listen` → `Bun.serve` routes.

**Funcionalidades:** construye y evalúa `features.md` según la sección siguiente. Usa varios auditores, uno por familia, más uno que solo busque lo que ninguna familia cubre.

**Decisiones pasadas:** auditores dedicados dan veredicto a cada decisión pasada en `decisions-review.md`, repartidos para cubrirlas todas, y vuelven a medir cada resultado de la memoria en el Bun instalado.

Cada auditor recibe:

- las decisiones anteriores, como contexto revisable;
- mis decisiones y reglas de trabajo, que no se revocan;
- la barra estricta: bug, desajuste de tipos, caso HTTP mal resuelto, regresión o mejora de rendimiento medible, funcionalidad que falta con necesidad concreta, algo que sobra, o decisión peor que la alternativa;
- el formato de hallazgo: id, objeto, evidencia (reproducción o benchmark), propuesta y severidad.

## Funcionalidades: lo que falta, lo que sobra y lo que nadie pensó

Revisar lo que existe no basta. **Cudenix tiene que cubrir todo lo que un framework de este tipo necesita para construir un backend real**, dentro de mis decisiones. Espero que encuentres cosas en las que yo no pensé.

- **Inventario en `features.md`**, a partir de Elysia, Hono, Bun.serve, Fastify y h3, de lo que un backend real necesita y de lo que una IA necesita para escribir un backend correcto a la primera con los tipos como única guía.
- **Familias que evaluar como mínimo.** Nada se presume necesario ni existente: se evalúa.
    - **Routing:** params opcionales y rest, precedencia, rutas estáticas nativas, trailing slash, mayúsculas, métodos personalizados, `HEAD`, `OPTIONS`, 405.
    - **Request:** body (JSON, urlencoded, multipart, texto, binario, stream), límites de tamaño, query con arrays, cookies, cabeceras, IP del cliente (`server.requestIP`), señal de aborto.
    - **Validación:** Standard Schema en el core, coerción de query y params, errores 422 tipados, validación de respuesta.
    - **Response:** JSON, texto, `Response` cruda, `Bun.file`, streams, redirects, cookies, cabeceras, ETag/304, contenido diferido.
    - **Streaming:** SSE completo y WebSockets completos.
    - **Composición:** módulos, grupos, prefijos, middleware cebolla, stores, plugins y su orden.
    - **Errores:** el patrón de middleware con `try/catch` y todo lo que queda fuera de él.
    - **Cliente:** inferencia, URL y app, cabeceras dinámicas, `AbortSignal`, archivos, errores tipados, SSE y WebSocket.
    - **Servidor:** `listen`, `stop` y apagado limpio, `server.reload`, TLS, `unix`, `idleTimeout`, `maxRequestBodySize`.
    - **Testing:** probar una app sin red, tests de tipos.
    - **Plugins:** `cors` y `compress` completos y rápidos (por ejemplo, compresión con las APIs de Bun si ganan, zstd, umbral, negociación de `accept-encoding`).
- **Ya decidido que no** (no se evalúa): OpenAPI, hooks de ciclo de vida, `onError`, `mount`, otros runtimes, README y plugins distintos de `cors` y `compress`.
- **Cada funcionalidad recibe en `features.md`:**
    - la necesidad concreta;
    - el veredicto: incluir o no, con el argumento;
    - el diseño de la API y su coste en el camino caliente (cero si no se usa);
    - su estado.
- **Lo que se incluye se implementa en esta sesión,** con tests, tests de tipos si cambian tipos, y benchmark si toca un camino caliente o el arranque.
- **Lo que sobra se elimina,** con su argumento: APIs, tipos, utilidades, opciones o caminos sin necesidad real.

## Fase 2: re-verificación y decisión

- Un verificador por área, en solo lectura, contrasta cada hallazgo con el código y con una reproducción o un benchmark, y descarta duplicados.
- Contradecir una decisión anterior nunca es motivo de descarte. El verificador pesa ambas opciones por mérito y recomienda una.
- Tú decides y lo registras en `decisions.md` (y en `revocations.md` si revocas algo). Si la decisión es de rendimiento, corres tú el benchmark de veredicto según «Benchmarks con carga ajena».
- El backlog de implementación es: mis decisiones del 2026-11-26 + hallazgos aceptados + funcionalidades incluidas + eliminaciones aceptadas + los tests y benchmarks que faltan.

## Fase 3: implementación en olas

**Siempre se planea todo antes de empezar.** Ninguna ola arranca sin plan aprobado, tampoco las olas de arreglos de la Fase 6:

- Un arquitecto (Opus 5.5 high) escribe `.cudenix-final/waves/<n>/plan.md` a partir del backlog decidido en la Fase 2:
    - los carriles, los archivos de cada uno y su orden, sin dos carriles sobre el mismo archivo;
    - los contratos entre carriles: tipos, firmas y la API pública que cada uno expone o consume;
    - la estructura de carpetas y archivos resultante;
    - los tests, tests de tipos y benchmarks que trae cada carril;
    - los riesgos, y qué hacer si un contrato no se puede cumplir.
- Para las funcionalidades grandes (WebSockets, SSE, validación de respuesta, 405/`OPTIONS`, cliente con la app, Standard Schema en el core) el plan incluye además, antes de implementar:
    - el diseño de la API pública con ejemplos de uso en servidor y cliente;
    - un prototipo de los tipos con sus instanciaciones medidas;
    - el coste en el camino caliente, con un benchmark del diseño cuando haya alternativas.
- Tú revisas el plan contra este prompt y lo apruebas, o lo devuelves con lo que falta. Lo aprobado se anota en `decisions.md`.
- Los implementadores siguen el plan. Si algo del plan no se puede cumplir, lo devuelven al arquitecto; nadie improvisa un contrato.

**Implementación:**

- Dentro de una ola, un dueño por archivo. Antes de tocar un archivo, deja un claim en `.cudenix-final/claims/`.
- Cada implementador trabaja en su copia y entrega un parche; el carril de aterrizaje los aplica en orden.
- La ola más ancha primero, y el carril de nombres al final, solo.
- Todo código queda lo más limpio posible y bien distribuido en carpetas y archivos, con solo los comentarios mínimos para algo excepcional («Objetivo», punto 5). Si un archivo crece o mezcla responsabilidades, se divide; si una carpeta deja de tener sentido, se reorganiza, con sus tests espejo.
- Todo código y test nuevo o reescrito sigue el estándar de `src/utils/**` y `tests/utils/**` («Fuentes y hechos», punto 2). Una lógica reutilizable que hoy vive dentro de `src/core/**` o `src/ecosystem/**` se extrae a `src/utils/**` con su test espejo cuando así queda más clara, se prueba mejor o se mide por separado, sin perder rendimiento.
- Cada cambio trae sus tests y, si toca un camino caliente o el arranque, su benchmark con la metodología de la memoria: tinybench; un cuerpo de función propio por variante; un control «current (copy)» que lea ≈1,00× en ambos órdenes antes de creer ningún ratio; pre-calentamiento y una primera tarea descartada; un proceso hijo por variante cuando hay muchas; lotes de más de ~1 µs; medición en frío del código de inicialización; mediana de al menos 5 rondas alternadas; y la comprobación de equivalencia después de las mediciones.
- Cada cambio de tipos trae sus tests de tipos y su número de instanciaciones.

«Todos los tests en verde» nunca decide un diseño.

## Fase 4: verificación por ola (la haces tú, no se delega)

- `bun run check`, `bun run typecheck`, `bun test --coverage` y `bun run build`;
- cobertura de líneas y funciones de `src/` al 100 %, salvo archivos solo de tipos;
- todos los benchmarks según «Benchmarks con carga ajena», contra la ola anterior y contra la línea base: ninguna regresión (mediana < 0,95×) sin una decisión registrada que la justifique;
- instanciaciones de la app de referencia: ninguna subida sin una decisión registrada;
- `bun pm pack` y la app consumidora: instala el tarball, compila con `tsc` y corre un smoke test de cada export, incluidos el cliente con URL y con la app, SSE y WebSockets;
- diff de la API pública (`dist/**/*.d.ts`) contra la ola anterior: deben aparecer exactamente los cambios previstos y nada más;
- lee cada archivo cambiado de `src/`.

Si algo falla, la ola vuelve a la Fase 3.

## Fase 5: memoria

- No hay documentación que mantener: el contrato son los tipos y los tests.
- Al final de cada ola, actualiza la memoria del proyecto para que no contradiga el código: rutas y archivos que ya no existen (por ejemplo `analyzer.ts` en `lint-rules-removed-for-perf`), layouts de benchmarks, listas de reglas y de «no se reintenta». Lo que dejó de ser cierto se borra, y `MEMORY.md` se mantiene al día.
- Mantén el formato actual de la memoria: viñetas breves e imperativas, sin historia ni fechas en el cuerpo, y `Related:` al final. No crees memorias con lo que ya dice el código o los tests; una memoria nueva solo para una regla de trabajo o una lección de benchmark que no se deduzca del código.
- La memoria tiene que estar al día antes de cada simulación de la Fase 6.

## Fase 6: simulación del relanzamiento (convergencia)

- Cada ronda simula que yo vuelvo a lanzar este prompt mañana:
    - se repite la Fase 1 entera, con los cuatro cortes en sus dos mitades en serie y todo el alcance;
    - con agentes nuevos (Opus 5.5 high) que solo tienen las entradas que tendría un relanzamiento: código, tests, benchmarks, memoria, `features.md`, `decisions-review.md` y este prompt;
    - sin los hallazgos de rondas anteriores.
- **Tope: 3 rondas** (por coste). Corren rondas completas hasta que dos seguidas no encuentren nada válido con la barra estricta, o hasta terminar la tercera, lo que llegue antes.
- Lo que encuentren las rondas 1 y 2 vuelve a pasar por las Fases 2 a 5, y después empieza la ronda siguiente.
- Al arreglar los hallazgos de una ronda, se cierra la **causa**, no solo el caso: se barre la familia entera del defecto en todo `src/` y `tests/`, y se deja una guardia (test, test de tipos, benchmark o regla de lint) que impida que vuelva. Así la ronda siguiente no encuentra el mismo defecto en otro archivo.
- Lo que encuentre la ronda 3 no abre una ronda nueva: se lista por gravedad en `result.md`, con evidencia y propuesta, para que yo decida si seguir. Si entre ello hay algo crítico (un bug que rompe una app, un fallo de seguridad o una regresión de rendimiento), se arregla con su verificación de la Fase 4 y se dice, sin ronda nueva.
- No bajes la barra para terminar ni la subas para encontrar algo. Si solo quedan opiniones de estilo sin daño ni beneficio concreto, es un punto fijo.

## Fase 7: cierre

- Repite la comparativa de la Fase 0 contra Elysia y Hono con el código final.
- Revisa por última vez la memoria y que `MEMORY.md` refleje el estado final.
- Comprueba que no quedan copias, procesos ni servidores de la sesión, con la regla de «Solo limpias lo tuyo».
- Libera espacio: borra `.cudenix-final/copies/`, `.cudenix-final/patches/` y los `node_modules` de `.cudenix-final/compare/` y `.cudenix-final/consumer/`. Conserva el respaldo, los tars de cada ola, los informes y los scripts de `tools/`.
- Relee este prompt completo y comprueba, punto por punto, que cumpliste cada regla y cada fase.

## Fase 8: artifact del resultado (lo último de todo)

Solo cuando todo lo demás está cumplido (la Fase 6 cerrada por dos rondas limpias seguidas o por el tope de 3, la Fase 7 y cada punto de «Definición de terminado» salvo este), publica con la herramienta Artifact un informe interactivo de la sesión. Es un informe para mí, no documentación del framework. Es la última acción de la sesión: si después cambia algo, se regenera y se vuelve a publicar en la misma URL.

- Antes de escribirlo, sigue el contrato de la herramienta Artifact: `quickstart` con `intent: "other"`, el skill `artifact-design` y, para los gráficos, `dataviz`.
- Los datos salen de las salidas de los benchmarks, de `tsc`, de la cobertura y de los archivos de `.cudenix-final/`, nunca escritos a mano: un script en `.cudenix-final/tools/` genera los datos y el HTML, y se puede volver a correr.
- Muestra:
    - resumen: línea base antes y después (checks, tests, cobertura, tamaño de `dist/`, instanciaciones);
    - cada benchmark antes y después, y la comparativa contra Elysia y Hono;
    - los cambios de API pública con su antes/después de código;
    - `features.md`, `decisions-review.md`, las revocaciones, las decisiones tomadas en mi nombre, lo que depende de terceros y las recomendaciones.
- Interacción: búsqueda, filtros, modo claro y oscuro, y usable en móvil.
- Pon su URL al principio de `result.md`. Si la herramienta Artifact no está disponible o falla, deja el HTML en `.cudenix-final/artifact/index.html`, anótalo en `result.md` y termina sin esperar.

## Definición de terminado (se cumplen todas)

- `coverage.tsv` está revisado al 100 %.
- Cada una de mis decisiones del 2026-11-26 se cumple: las que añaden o cambian comportamiento (WebSockets, SSE, validación de respuesta, 405/`OPTIONS`, cliente con la app, Standard Schema en el core, el patrón de errores) están implementadas con tests, tests de tipos y, si tocan un camino caliente o el arranque, benchmark; las que prohíben algo (JIT/AOT, `onError`, hooks, `mount`, OpenAPI, README, otros runtimes, otros plugins) están auditadas y sin rastro en el código.
- Cada decisión pasada tiene veredicto en `decisions-review.md`, y cada revocación está aplicada.
- Cada funcionalidad de `features.md` tiene veredicto, y las incluidas están implementadas con tests, tests de tipos si cambian tipos, y benchmark si tocan un camino caliente o el arranque.
- La Fase 4 está en verde: checks, tipos, cobertura al 100 %, build, benchmarks sin regresiones injustificadas, instanciaciones y app consumidora.
- No queda ningún hallazgo aceptado sin aplicar, ni ningún «TODO», «pendiente» o «previsto» en el código o en los tests. Las únicas excepciones son las tres de la «Regla absoluta», cada una listada en `result.md`: lo que depende de un tercero (con la reproducción y el workaround implementado), los hallazgos no críticos de la ronda 3 y los benchmarks sin veredicto por carga ajena.
- La Fase 6 terminó: hubo dos rondas seguidas sin hallazgos válidos, o se completó la tercera ronda con sus críticos arreglados.
- El artifact de la Fase 8 está publicado y su URL encabeza `result.md`.
- `result.md` no contiene nada que suene a trabajo futuro, salvo la lista de terceros, las recomendaciones, los hallazgos no críticos de la ronda 3 y los benchmarks sin veredicto por carga ajena.
- Existe `.cudenix-final/result.md` para leer al terminar, con:
    - qué cambió, archivo por archivo;
    - los cambios incompatibles de la API pública, con su antes/después;
    - las funcionalidades añadidas y eliminadas;
    - las decisiones tomadas en mi nombre;
    - las revocaciones, con su argumento y cómo revertirlas;
    - lo que depende de terceros;
    - las recomendaciones;
    - los benchmarks sin veredicto por carga ajena, con la carga anotada;
    - mis instrucciones durante la sesión (U1, U2…) y cómo se aplicaron;
    - cuántas rondas de simulación corrieron y cuántos hallazgos válidos dejó cada una, por gravedad;
    - si se llegó al tope, los hallazgos de la ronda 3 por gravedad, con los críticos que se arreglaron;
    - la línea base antes y después (checks, tests, cobertura, benchmarks, instanciaciones y la comparativa).

Si falta cualquiera de estos puntos, no has terminado: vuelve a la fase que corresponda.
