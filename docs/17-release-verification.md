# Verificación de liberación — 5 de noviembre de 2026

## Exportación administrativa de PIN — 8 de diciembre de 2026

El administrador puede descargar los códigos activos como XLSX desde Gestionar PIN. Las copias están cifradas con AES-256-GCM y ligadas al verificador actual; cada descarga vuelve a comprobar el KDF. El cambio de PIN actualiza la copia atómicamente y los cambios legacy la eliminan. El archivo y la clave del propietario no se publican en el repositorio.

La revisión cruzada de SQL, API, criptografía, interfaz y provisioning no encontró bloqueos. La primera ejecución de Quality pasó las 136 pruebas de navegador; identificó una vulnerabilidad crítica transitiva de cross-spawn. El lockfile se actualizó sin forzar versiones principales ni cambiar dependencias directas; npm audit pasó con cero vulnerabilidades. La primera ejecución Database aprobó SQL, cuatro ingresos concurrentes y respaldo/restauración; se corrigió la clave ficticia de exportación del runner para completar el smoke real.

Supabase CLI generó `20261208192908_pin_encrypted_exports.sql` en CI. La migración aditiva aplicada por Supabase tiene versión `20261208195444`; el archivo versionado correspondiente reproduce exactamente `db/pin-exports.sql`. No se restablecen PIN, enlaces, sesiones ni movimientos financieros para incorporar las copias del Excel aportado por el propietario. La validación en el servidor debe completar ocho comprobaciones antes de cargar ciphertext y retirar la configuración temporal.

La validación final y la publicación quedan registradas en [PR 15](https://github.com/andrescli11/gastos-compartidos/pull/15).

## Resultado

MVP operativo de gastos, importación determinística y pagos para el viaje fijo. Supabase real existente, siete participantes, fechas del 29/10/2026 al 02/11/2026. No se creó otro proyecto Supabase ni se insertaron movimientos financieros para comprobar producción.

La extracción de imágenes con IA queda deshabilitada por la excepción explícita de Gate E: no hay corpus aprobado, presupuesto ni condiciones de privacidad verificadas. No se presenta como función disponible.

## Evidencia del código

Commit de aplicación 8dac03abf9147a59221410d048ba9320c1947b79:

- [Quality aprobado](https://github.com/andrescli11/gastos-compartidos/actions/runs/42118054182): formato, lint, TypeScript, pruebas, build, navegador y audit sin críticos/altos. Persisten 8 avisos moderados transitivos del tooling TypeScript/ESLint documentados anteriormente; no se hizo downgrade forzado.
- [Database aprobado](https://github.com/andrescli11/gastos-compartidos/actions/runs/42118054183): SQL, autorización, idempotencia, concurrencia, importación parcial y TTL; backup/restore conserva datos y permisos, incluida denegación de EXECUTE público en funciones futuras.
- HTTP real Next→PostgreSQL aprobado.
- Navegador real→Next→PostgreSQL aprobado en escritorio/móvil: canje, URL limpia, revisión antes de gasto, pago y confirmación del receptor hasta saldo cero; administración; descarga de plantilla XLSX, llenado con ZIP/XML independiente, carga, borrador sin gasto y confirmación idempotente de una fila.
- Parsers hostiles ZIP/XML/CSV y plantilla verificados sin ejecutar fórmulas ni macros. La plantilla también pasó ZIP/CRC/XML con Python estándar.

## Producción real

Despliegue Vercel dpl_A3fJwUBX1cY2gLr9W78pqQUcuVKv READY, mismo commit, Node24 como CI. URL: https://gastos-compartidos-preview.vercel.app . El nombre histórico incluye preview; la base real y sus secretos se usan solo en production.

`check-live-readonly.mjs` pasó con Chromium en la URL HTTPS real, escritorio de 1280 px y móvil de 390 px: aislamiento anónimo, sesión con cookie segura, URL sin fragmento, gastos, pagos/resumen con suma de balances cero, importación, descarga/carga en memoria de plantilla, administración, CSP con nonce y logout de la sesión de verificación. No registró gastos, pagos ni borradores. No se guardaron trazas/capturas con datos privados.

Migraciones remotas generadas por Supabase y reproducidas en supabase/migrations:

- 20261105150002: esquema inicial.
- 20261105220620: importaciones, administración, mantenimiento y remediación de permisos; fechas autorizadas.
- 20261105220745: pg_cron, limpieza cada hora (minuto 17) y primera ejecución verificada.

Catálogo comprobado: RLS en todas las tablas privadas, sin SELECT directo del runtime, sin USAGE de anon en app_api. Advisors de seguridad sin WARN/ERROR; INFO de RLS sin políticas corresponde a denegación directa deliberada y funciones SQL autorizadas.

## Revisión y recuperación

Revisiones independientes de autorización/dinero, parser/archivos, UI, CSP y operaciones. Hallazgos corregidos antes de publicar: identidad de fila/origen, preservación de advertencias, precedencia JSON/alias SQL, permisos futuros y filtrado de políticas temporales del backup.

Respaldo real cifrado con age, descifrado/catálogo y SHA256 verificados, fuera de Git y descargable; identidad privada en archivo separado, con permisos 600. Cuenta de backup solo lectura, vencimiento de 30 minutos y 2 conexiones; cuenta y políticas retiradas y comprobadas. El filtro TOC elimina solo las políticas de esa cuenta al restaurar. La restauración completa se ensayó con datos sintéticos en la instancia CI existente; no se sobrescribió producción.

Rollback: volver a la versión previa de Vercel manteniendo las migraciones aditivas. El contrato previo de gastos/pagos sigue compatible. No usar DROP ni una restauración destructiva para revertir una publicación de interfaz. El workflow Database también compila el commit previo de producción 2c8caa7 y ejecuta su BFF contra el esquema migrado de la misma instancia efímera, sin crear otra base ni usar secretos reales. Ese ensayo cubre sesión, gasto idempotente, pago confirmado, saldo y revocación después de volver al código anterior.

## Gates

A/B/C/D/F superados con la evidencia anterior. Gate E deshabilitado conforme a su excepción. Gate G respaldado por configuración real verificada, migraciones aditivas, respaldo, restauración ensayada, smoke HTTPS/browser y accesos distribuidos por archivo privado del administrador. El simulador público no forma parte del libro financiero y no carga datos del grupo.

## Acceso por PIN — 10 de noviembre de 2026

El selector público incluye los siete participantes y el administrador, con PIN de tres dígitos y gestión exclusiva del administrador. La política sin límites de intentos ni bloqueo temporal es una decisión expresa del propietario, registrada en ADR026. Los enlaces privados siguen funcionando durante la transición.

- [Quality](https://github.com/andrescli11/gastos-compartidos/actions/runs/42729953732) aprobado: formato, lint, tipos, lógica, build y 116 pruebas de navegador móvil/escritorio. Incluye PIN con ceros iniciales, reintentos, sesión por rol, gestión y apertura de un enlace privado desde la pantalla de PIN.
- [Database](https://github.com/andrescli11/gastos-compartidos/actions/runs/42729953556) aprobado: permisos, revocación, carrera entre cambio de PIN e ingreso, idempotencia, respaldo/restauración, navegador→BFF→PostgreSQL y compatibilidad con la aplicación anterior. Revisiones independientes de backend, UI y corrección de hashchange sin bloqueos.
- Supabase CLI generó `20261110004008_basic_pin_access.sql` en CI. La migración aplicada por Supabase obtuvo la versión real `20261110004132`; el archivo versionado con ese nombre reproduce exactamente `db/pins.sql`.
- Se configuraron ocho verificadores, incluido uno administrativo, con ocho eventos de auditoría. Los códigos iniciales y `PIN_SECRET` permanecen fuera de Git. Catálogo verificado: sin SELECT directo de BFF/anon ni EXECUTE de anon sobre el verificador. No se escribieron gastos, repartos ni pagos para esta entrega.

La evidencia de integración y publicación está en [PR 13](https://github.com/andrescli11/gastos-compartidos/pull/13). La recuperación conserva el esquema aditivo y el secreto del servidor, según el runbook.

## Interacción de importes personalizados — 8 de diciembre de 2026

La edición de gastos conservaba el formulario anterior y una regla `.person input` aplicaba el tamaño de los checkboxes a los importes: 20 × 20 px, sin espacio útil para escribir. La regla queda limitada a `input[type="checkbox"]`; alta y edición comparten campos monetarios de al menos 112 × 44 px, con etiquetas adaptables y sin compresión del importe.

La edición usa «Tipo de reparto: Equitativo / Personalizado» y «Repartir entre». Equitativo muestra importes de solo lectura y selección desplegable con seleccionar/deseleccionar todos. Personalizado habilita los importes seleccionados, conserva su texto al quitar/reponer personas y muestra el faltante o exceso exacto. Cambiar a equitativo descarta importes anteriores; volver a personalizado parte del reparto equitativo vigente. Se conservan los importes originales al abrir una edición, los cálculos bigint, la validación de suma exacta y la confirmación antes de cualquier escritura. No cambia esquema, API, autorización ni datos de producción.

Las pruebas de navegador de alta y edición cubren foco/escritura real, dimensiones, móvil/escritorio, coma decimal, diferencias de un céntimo, importes inválidos, participantes, cambios de modo y revisión/confirmación. La revisión independiente de producto, dinero y calidad no encontró bloqueos. Los resultados de ejecución y despliegue quedan enlazados en el PR de esta corrección.

## Liquidación bilateral — 8 de diciembre de 2026

[PR 17](https://github.com/andrescli11/gastos-compartidos/pull/17) reúne tarjetas por pareja, saldo neto por moneda, compensaciones atribuidas, registro inmediato de pagos/cobros con fecha y denegación del receptor. Los gastos saldados permanecen tachados y los pagos no recibidos reabren el pendiente. Las monedas sin saldo no muestran un total cero; las deudas recíprocas iguales permiten compensar sin inventar una transferencia.

Revisión independiente de seguridad y dinero favorable. Quality y Database del commit `a2b09b71a5c1cbb8258bdabc8523337e54c1af86` aprobados: tipos, formato, lint, dominio/API, build, navegador móvil/escritorio, permisos, concurrencia, restauración y recorrido real navegador→Next→PostgreSQL. Se ensayan carreras entre liquidaciones opuestas, reintentos, denegaciones y expiración de sesión mientras se espera el lock. El rollback de aplicación mantiene el esquema aditivo y no recobra partes compensadas; las escrituras v1 se conservan como adaptador transitorio, mientras la nueva UI crea únicamente registros confirmados.

Antes de migrar se generó un respaldo lógico real cifrado OpenPGP por la API autorizada, sin conexión directa al pooler y sin entregar JSON legible a herramientas o logs. Verificación por descifrado en memoria con la clave privada exportada; SHA-256 del archivo cifrado `9b36300316adf0149173b753a581a5624b0d6b5ade8c68ecfd35e09bfa8c44b3`. El esquema de referencia es `78345f1fde13da9ebfb2d63ffe4f545c5a13047b`. Las copias y claves están fuera de Git. La restauración de este formato se ensayó exclusivamente con datos sintéticos en la instancia CI existente: conserva enteros exactos de 18 dígitos, identidades/secuencias, efectivo, compensaciones, auditoría y restricciones; excluye sesiones y fuentes temporales.

Supabase CLI generó inicialmente `20261209022211_bilateral_settlements.sql`; la versión aplicada por la API fue `20261209035526`. El archivo versionado se renombró a esta versión real y reproduce exactamente `db/bilateral-settlements.sql`. Los fingerprints antes/después de gastos, repartos, pagos y credenciales PIN coinciden; no se insertaron movimientos de prueba, cambiaron PIN ni invalidaron accesos. Verificación de RLS y grants del BFF, con advisors sin advertencias de seguridad, rendimiento ni salud.

La publicación y sus comprobaciones HTTPS quedan registradas en el PR. No revertir esta migración borrando tablas: volver a una publicación compatible y corregir hacia adelante.

## Encabezado compartido e ingreso en modal — 9 de diciembre de 2026

Saldos es la vista inicial después de PIN o enlace privado; el selector Saldos/Gastos conserva URLs independientes. El encabezado fijo comparte identidad y acciones, incorpora logo circular con fondo negro y abre el formulario unificado en un diálogo adaptable con confirmación dentro del mismo diálogo. El acceso directo al formulario sigue operativo.

Verificación local: build, lint sin advertencias,19 pruebas unitarias y toda la suite local de dominio/API/importaciones aprobados.164 casos de navegador aprobados en escritorio/móvil;36 casos focalizados repetidos tras los últimos ajustes también aprobados. Capturas y comparación visual en `design-qa.md`, sin desbordamiento a1440/390/320px ni errores de página. Revisión independiente resolvió expiración global, cargas antiguas y descarte de edición antes de abrir un alta. No cambian esquema, datos, PIN ni enlaces; rollback mediante la publicación anterior. Los resultados remotos de CI y el despliegue se registran en el PR de esta entrega.

## Consolidado del grupo — 11 de diciembre de 2026

[PR 21](https://github.com/andrescli11/gastos-compartidos/pull/21) incorpora Por persona / Consolidado, desglose de saldos y pagos consolidados con autorización del servidor. ADR032 documenta efectivo, fuentes versionadas, créditos residuales, ciclos explícitos, rechazo y compatibilidad. Los respaldos exigen catálogo completo y se comparan también los libros derivados después de restaurar.

El commit `313317cc6c11224ed35715f9c33916e008b6c36f` superó [Quality](https://github.com/andrescli11/gastos-compartidos/actions/runs/48699332192) y [Database](https://github.com/andrescli11/gastos-compartidos/actions/runs/48699332168): 24 pruebas unitarias, 202 casos Playwright, ocho escenarios SQL independientes, cinco carreras de grupo, ambos ensayos de restauración, recorrido real navegador→Next→PostgreSQL en escritorio/móvil con registro y rechazo consolidado, y rollback HTTP de la aplicación previa. Auditoría de dependencias sin vulnerabilidades. La revisión independiente financiera, de autorización y recuperación aprobó ese SHA sin hallazgos abiertos. La comparación visual cubre seis anchos y está documentada en `design-qa.md`.

Supabase CLI generó inicialmente `20261210000202_group_net_settlements.sql`; la API aplicó la versión real `20261211031337`. El archivo versionado se renombró a esa versión y conserva exactamente el contenido de `db/group-settlements.sql`. No cambia el código financiero revisado para registrar el identificador aplicado.

Antes de migrar se capturó un respaldo lógico real cifrado OpenPGP, con catálogo completo de 22 tablas y una secuencia. Su descifrado y validación se realizaron en memoria, sin publicar JSON legible ni claves. SHA-256 del archivo cifrado: `6f75ef2bf9d75a42342050055cb8bb983e08ca6f555a89f1d002ded77c8d7b96`. El commit de esquema de recuperación es `218250ccdfe8c67b7dd5cb3ad5bbf94577354942`.

Los fingerprints de diez conjuntos de datos antes/después coinciden: participantes, gastos, repartos, revisiones, pagos, eventos/asignaciones bilaterales, enlaces, credenciales PIN y viaje. No se crearon fixtures en Supabase real, cambiaron PIN ni invalidaron enlaces. Las 24 tablas privadas mantienen RLS; BFF no puede leer directamente las nuevas tablas, anon no puede ejecutar la nueva API ni usar el esquema. Las tablas nuevas quedaron vacías al migrar.

La comprobación del commit final, integración, publicación y smoke HTTPS quedan registradas en el PR. Después del primer evento de grupo, el rollback debe conservar una publicación compatible con créditos y eventos de grupo; no borrar tablas ni restaurar datos reales para revertir una interfaz.
