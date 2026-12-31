# Registro de decisiones

## ADR032 — Consolidación explícita de las cuentas del grupo

**Decisión del propietario:** Saldos permite alternar «Por persona» y «Consolidado», conservando la vista y moneda al refrescar. «Consolidado» muestra por moneda los saldos pendientes por cobrar/pagar y el neto de cada persona, junto con «Pagos consolidados». Los detalles explican cada total desde sus gastos y créditos. Solo los participantes involucrados en una transferencia, o el administrador, pueden registrarla; las demás propuestas son de consulta.

**Efectivo y atribución:** registrar un pago consolidado guarda únicamente el efectivo real, confirmado y con fecha opcional. Se conserva un evento con fuentes revisadas por versión y asignaciones inmutables; el cierre de las obligaciones se deriva de ciclos entre partes pendientes y créditos inversos de los pagos de grupo. Un pago válido que todavía no cierre un ciclo conserva un crédito explícito, sin inventar gastos ni conciliaciones administrativas. Rechazar un evento conserva el historial, revierte su efecto y vuelve a derivar el estado sin borrar otros pagos reales. Las fuentes editadas posteriormente no quedan cerradas por un evento que revisó una versión anterior.

**Consentimiento sin efectivo:** los ciclos con neto cero requieren una consolidación explícita de una persona involucrada o del administrador; no generan pagos de importe cero. Saldo neto cero no implica que todas las obligaciones estén cerradas. La API distingue `netBalanced` del cierre completo contextual; la interfaz mantiene visibles los ciclos pendientes.

**Compatibilidad y revisión:** los pagos de grupo quedan excluidos de la atribución legacy y unidos a su evento. Las APIs anteriores no pueden modificar ese efectivo por separado ni recobrar partes cerradas. Una liquidación bilateral neta con créditos de grupo requiere el importe exacto revisado (`expectedAmountMinor`) y versión vigente; un cliente anterior que omita el importe falla cerrado. Autorización de sesión, moneda, fuentes, idempotencia y versión se revalidan bajo el lock del viaje.

**Recuperación:** el respaldo incluye todas las tablas y secuencias del esquema de referencia; omitir una tabla conocida o secuencia es un error, aunque las demás filas sean válidas. Los ensayos contienen efectivo confirmado, rechazado y consolidaciones sin efectivo, y comparan también el libro derivado después de restaurar. Tras el primer evento de grupo, un rollback de aplicación debe conservar una versión que entienda créditos y eventos de grupo; no se revierten tablas ni se usa una versión anterior para deshacer una consolidación.

## ADR031 — Repartos desplegables dentro de la lista de gastos

**Decisión del propietario:** la primera columna de la tabla se llama «Reparto». Su control abre una subtabla a todo el ancho inmediatamente debajo del gasto, con las partes de todos los participantes en la moneda original y «—» cuando alguien no participa. La parte del usuario conectado se identifica visualmente y para lectores de pantalla. En móvil se mantienen tarjetas con un reparto desplegable en lista.

**Interacción:** todos los repartos empiezan cerrados. «Mostrar repartos» abre los gastos visibles; cuando todos están abiertos cambia a «Ocultar repartos». En un estado mixto se ofrece mostrar todos. Cada gasto se puede abrir/cerrar independientemente. Filtrar conserva la selección de los demás gastos y el control general afecta solo al resultado visible. El estado es local a la vista, no se guarda en la base ni genera mutaciones financieras.

**Consulta:** Gastos omite los saldos personales y la columna Origen, mantiene los totales originales del viaje debajo de la tabla y usa un icono para abrir los filtros, cerrados al entrar. La búsqueda indica «Buscar por descripción». Esta entrega no cambia persistencia, autorización, PIN, enlaces ni el comportamiento de liquidación. La consolidación del grupo continúa en un corte independiente.

## ADR-001 — Un único viaje fijo

**Decisión:** el MVP contiene un viaje preconfigurado y una lista fija de participantes.

**Motivo:** resolver el cuadre real sin construir administración comercial.

## ADR-002 — Acceso por enlaces privados

**Decisión:** tokens aleatorios canjeados por sesiones; sin cuentas ni Supabase Auth.

**Consecuencia:** quien obtiene un enlace hereda sus permisos. Deben existir revocación, rotación y recuperación operativa del administrador.

## ADR-003 — BFF como límite de confianza

**Decisión:** el navegador llama a Next.js; el BFF autoriza y accede a Supabase/OpenAI.

**Motivo:** centralizar permisos y evitar credenciales administrativas en el cliente.

## ADR-004 — Propiedad basada en pagador

**Decisión:** un participante gestiona únicamente gastos cuyo pagador almacenado es él. Solo el administrador cambia el pagador.

## ADR-005 — Dos libros monetarios

**Decisión:** PEN y USD permanecen separados por defecto. La consolidación a PEN usa una tasa fija acordada, visible y bloqueada tras el primer pago confirmado.

## ADR-006 — Dinero exacto

**Decisión:** importes como enteros en unidad menor y aritmética exacta; nunca flotantes.

## ADR-007 — IA asistida

**Decisión:** la IA genera candidatos estructurados. Validación determinística y confirmación humana preceden cualquier efecto financiero.

## ADR-008 — Optimización verificable

**Decisión:** usar algoritmo exacto dentro de un límite explícito de participantes con saldo. Fuera del límite, etiquetar el resultado como optimizado, no mínimo probado.

## ADR-009 — Monolito modular administrado

**Decisión:** Next.js, Supabase y Vercel; no microservicios ni cola externa inicialmente.

## ADR-010 — Automatización con gates

**Decisión:** agentes especializados implementan y revisan; CI, seguridad, evaluación de IA y smoke tests condicionan integración y despliegue.

## ADR-011 — Previews aisladas de producción

**Decisión:** previews usan una rama o proyecto Supabase dedicado, con secretos, Storage y datos independientes. Si no existe, no se conectan a datos reales.

**Motivo:** el código de un pull request no debe poder leer o modificar producción.

## Plantilla para nuevas decisiones

### ADR-XXX — Título

**Contexto:**

**Decisión:**

**Alternativas:**

**Consecuencias y riesgos:**

## ADR-012 — Liquidación exacta mediante programación dinámica

**Contexto:** se requiere mínimo probado hasta 18 saldos no nulos y resultado determinista.

**Decisión:** maximizar cortes de suma cero mediante DP de subconjuntos O(n·2^n), con reconstrucción de grupos. Dentro de cada grupo se cancelan deudas por ID estable. Por encima de 18 se aplica cancelación determinista sin afirmar mínimo probado. Dinero y sumas usan bigint; las máscaras y cantidades de grupos usan índices enteros.

**Alternativas:** búsqueda recursiva con poda; voraz global (no garantiza mínimo).

**Consecuencias:** consumo exponencial acotado explícitamente. El cálculo deberá ejecutarse en servidor para datos reales. Pruebas contrastan grupos pequeños contra un oráculo de búsqueda exhaustiva independiente.

## ADR-013 — API PostgreSQL privada para gastos

**Contexto:** el BFF debe autorizar dentro de la misma transacción que modifica dinero, reparto e historial.

**Decisión:** tablas en `app_private`, funciones específicas en `app_api` sin acceso desde Data API, y login runtime con rol `cusco_bff` limitado a EXECUTE. Sesiones opacas verificadas en base. Mutaciones serializadas por fila del único viaje, versión optimista e idempotencia atómica. El JSON monetario usa strings para no perder precisión. El BFF accede mediante PostgreSQL con TLS y pool limitado; no requiere service_role.

**Alternativas:** CRUD REST con credencial administrativa; descartado por ampliar los permisos runtime y separar validación y escritura.

**Consecuencias:** requiere credencial de conexión PostgreSQL de mínimo privilegio y acceso al pooler. Funciones SECURITY DEFINER requieren revisión, search_path fijo y grants explícitos. La serialización limita rendimiento deliberadamente para el grupo fijo. SQL fuente pendiente de generación de migración y ejecución contra PostgreSQL antes de liberar.

## ADR-014 — Sesión opaca, límites persistentes y recuperación de confirmaciones

**Decisión:** canje de token de fragmento por sesión aleatoria HttpOnly/Secure/SameSite, solo hashes en PostgreSQL y comprobación por operación. CSRF derivado de la sesión, validación de origen exacto y cuotas persistentes en transacciones independientes previas al intento protegido. El IP se toma solo del header de infraestructura Vercel; en otros hosts se comparte un bucket conservador sin confiar en headers del cliente.

**Recuperación:** antes de enviar una confirmación se guarda un diario privado cifrado AES-GCM en sessionStorage, con clave derivada del CSRF que no se persiste. Se recupera la misma clave de idempotencia tras recarga en esa pestaña/sesión y se exige reintento explícito. Una respuesta de cuota/CSRF después de resultado incierto no demuestra que el intento original fallara. Cerrar pestaña o expirar/cambiar sesión no está cubierto por este mecanismo; drafts privados de servidor corresponden a ingesta posterior.

**Consecuencias:** cookies y APIs privadas no usan caché compartida; no se registra contenido ni tokens. Los límites globales/IP se confirman aun cuando el canje falle. Contadores caducados requieren limpieza operativa; sesiones y enlaces exigen herramientas administrativas seguras antes de producción. CSV local es transcripción asistida a registro manual, no pipeline de importación con trazabilidad durable.

## ADR-015 — Pagos externos y revisión del saldo vigente

**Contexto:** el producto permite liquidación por gasto o neta y registrar transferencias realizadas fuera de la aplicación. No especifica un tope de pago igual al saldo neto.

**Decisión:** conservar transferencias reales confirmadas, con advertencias y revisión explícita de la versión del libro cuando difieran del neto. No imponer una prohibición nueva de sobrepago. Confirmados alteran saldo; pendientes y rechazados no. Anulación administrativa conserva historial y motivo privado.

**Consecuencias:** una transferencia real puede producir un saldo inverso explicable. La confirmación requiere la versión vigente y futura transacción SQL con lock del viaje; una función pura no demuestra aislamiento de base de datos. Configuración/tasa permanecen bloqueadas con pagos pendientes o confirmados; pendientes se resuelven por rechazo conforme a la máquina de estados existente.

## ADR-016 — Verificación remota y bootstrap temporal en rama

**Contexto:** el terminal no puede descargar dependencias, pero GitHub Actions sí puede ejecutar PostgreSQL y herramientas de Node.

**Decisión:** publicar avances como PR de borrador y ejecutar comprobaciones en runners aislados. El bootstrap limitado al repositorio/rama de desarrollo genera el lockfile, fija dependencias y normaliza formato de archivos tracked; su token de escritura solo existe en el paso REST de commit, con comprobación de HEAD y sin force. No recibe secretos de aplicación ni escribe en main. Los checks siguen siendo obligatorios.

**Consecuencias:** el commit creado por GITHUB_TOKEN no dispara por sí mismo otra ejecución; bootstrap valida su snapshot y debe comprobarse el estado del commit exacto antes de integrar. La configuración remota de Vercel/Supabase se inspecciona por sus herramientas y no se asume que el proyecto vacío sea un entorno de pruebas.

## ADR-017 — Conflicto de versión distinguible de idempotencia

**Decisión:** el BFF expone `STALE_VERSION` solo para mensajes SQL conocidos de versión monótona del libro/gasto/pago. Permite descartar un comando incierto que ya no puede aplicarse por versión y revisar sobre datos actuales. Un conflicto de idempotencia genérico no demuestra ausencia de escritura y mantiene la clave/diario.

**Actualización ADR-016:** el token de Actions recibió403 al escribir el resultado. El bootstrap pasa a permisos de lectura y entrega un artefacto de fuentes normalizadas/lockfile, con exclusión de secretos. La publicación se realiza mediante la conexión GitHub autorizada, conservando revisión y lease del HEAD. No se pide ampliar permisos del repositorio ni se ocultan checks fallidos.

## ADR018 — Importación determinística sin retener originales

CSV se procesa en el navegador; Excel .xlsx se parsea en memoria en el BFF y se descarta inmediatamente. No se carga ningún original a Storage. Los borradores privados conservan solo evidencia de celdas acotada durante siete días; confirmar/cancelar elimina la evidencia. Esto reduce exposición y evita credenciales de Storage amplias. CSV admite15MB y Excel4MB para respetar el techo de petición de Vercel; archivos activos/macros/protegidos se rechazan. El lector OOXML conservador preserva literales decimales y usa límites ZIP/XML, en lugar de transformar importes con coma flotante. IA deshabilitada según GateE.

## ADR019 — Confirmación de lotes y procedencia

Una importación tiene versión privada, filas seleccionadas/revisadas y resultados por fila. SQL confirma exactamente la revisión almacenada, revalida sesión/pagador/duplicados y usa identidad estable trabajo+fila. Éxitos no se repiten; fallos se corrigen y reintentan. La procedencia mínima sobrevive al borrado de la evidencia temporal. El servidor recalcula advertencias de fechas y duplicados; el usuario reconoce cada fila y mantiene ambos explícitamente si corresponde.

## ADR020 — Seguridad y recuperación operativa

CSP con nonce por petición y render dinámico, caché privada en recorridos autenticados. Administración de accesos permite renovar/revocar con confirmación; la autorrotación administrativa se reserva al procedimiento de recuperación para no invalidar su propia operación antes de entregar el enlace. El backup financiero cifrado excluye sesiones/cuotas/comandos y se bloquea mientras existan borradores con evidencia temporal; no borra trabajo para poder exportar. Se ensaya restauración solo en la instancia efímera de CI existente, nunca sobre Supabase real.

## ADR021 — Permisos futuros del rol de migración

PostgreSQL concede EXECUTE a PUBLIC por defecto de forma global; un REVOKE por esquema no puede restar ese permiso global. La remediación y restauración revocan el default global de EXECUTE del rol de migración y conceden funciones de app_api explícitamente a cusco_bff. No modifica funciones existentes fuera de la app; una RPC nueva de ese propietario requiere grants explícitos. La prueba de restauración crea una función temporal y verifica que no es pública.

## ADR022 — Ingreso de gastos separado del dashboard

**Contexto:** los formularios y accesos de carga competían con el resumen del viaje.

**Decisión:** `/` y `/gastos` muestran el dashboard. El CTA «Ingresar gastos» abre `/gastos/nuevo`, que reúne registro individual, lote manual/pegado e importación Excel/CSV. El lote y los archivos reutilizan la misma revisión privada y confirmación explícita. `/importar` redirige al flujo unificado; el simulador público se conserva en `/simulador`.

**Consecuencias:** se elimina el asistente CSV duplicado del dashboard; edición/anulación y operaciones pendientes siguen disponibles con revisión. El inicio recibe las mismas cabeceras privadas sin caché que las demás pantallas autenticadas. Navegar desde un formulario con datos pide descartarlos; durante revisión o resultado incierto se conserva la operación. No cambia ningún contrato de API, cálculo monetario ni permiso de servidor.

## ADR023 — Un solo formulario para uno o varios gastos

**Decisión:** el CTA del dashboard abre directamente `/gastos/nuevo` con un gasto vacío. «+ Añadir otro gasto» agrega campos al mismo registro y la confirmación revisa el conjunto. Excel/CSV y la plantilla descargable quedan en una sección secundaria. Las rutas individuales y por lote anteriores redirigen a esta pantalla. La lista general permanece en el dashboard.

**Consecuencias:** la entrada manual reutiliza los borradores privados versionados y la confirmación idempotente de importaciones. «Revisar gastos» reconoce los campos manuales sin advertencias; los archivos, duplicados y advertencias recalculadas por el servidor requieren reconocimiento por gasto antes de confirmar. No cambia el esquema ni los permisos y no se crean gastos definitivos al guardar borradores.

## ADR024 — Liquidación por persona con detalle por gasto

**Decisión:** «Liquidar saldos» presenta las partes pendientes agrupadas por acreedor y moneda. Cada persona despliega sus gastos; se puede saldar el conjunto disponible o un gasto concreto. Son obligaciones directas derivadas de los repartos, sin compensar silenciosamente cobros o desviar pagos a terceros del plan neto. Los cobros y pagos históricos se muestran aparte. El modo separado/consolidado conserva su conversión exacta; la configuración pasa a `/administrar/liquidacion`.

**Persistencia:** cada pago nuevo conserva una asignación inmutable a gastos calculada por el servidor bajo el lock del viaje. Los pendientes reservan importe sin modificar el saldo financiero; confirmados lo cubren y rechazados/anulados liberan su efecto. Una operación nueva revalida versión, pagador, participante, moneda e importes disponibles. Los pagos genéricos anteriores se atribuyen determinísticamente a partes de la misma pareja/moneda; crédito que no pueda atribuirse y cambios posteriores incompatibles exigen conciliación antes de cobrar otra vez. Nunca se eliminan ni reescriben pagos históricos.

**UX y compatibilidad:** no hay botón de actualización, formulario genérico inicial ni vistas separadas por persona/gasto. La confirmación del receptor y la recuperación idempotente permanecen. Las funciones API anteriores conservan su firma para permitir rollback de la aplicación sin revertir el esquema. El Supabase real tenía cero pagos al preparar este cambio; los ensayos de pagos y reservas se ejecutan únicamente en PostgreSQL efímero de CI.

## ADR025 — Recepciones iniciadas por el acreedor

**Requisito:** el participante también puede saldar las partes que otras personas le deben. «Pendiente de cobrar» presenta las mismas tarjetas por persona y gasto que los pagos propios.

**Decisión:** `receive` registra dinero que el receptor declara haber recibido, mediante revisión y confirmación explícita. Solo el receptor real de la sesión o el administrador pueden ejecutarlo; no se amplía la autorización del comando `register`, que sigue reservado al emisor/admin. La recepción nace confirmada y atribuida a partes disponibles, con actor creador/confirmador y auditoría de registro y confirmación. No necesita que el emisor haya creado previamente un pendiente, porque la declaración la realiza quien acepta el cobro.

**Invariantes:** mismo lock, versión revisada, clave idempotente, moneda/configuración e importes exactos. No se puede registrar una nueva recepción sobre importe ya reservado por un pago pendiente: se confirma ese pago existente. Recepciones simultáneas o concurrentes con el registro del emisor no pueden cubrir dos veces la misma parte. La anulación administrativa conserva el historial y libera la atribución correspondiente.

## ADR026 — Acceso por PIN solicitado por el propietario

**Decisión explícita:** selector público de participantes y administrador, con PIN de exactamente tres dígitos ASCII (se preservan ceros iniciales). Por instrucción del propietario, no se implementan límites de intentos, contadores de fallos ni bloqueos temporales en el login por PIN, también para administrador. El propietario aceptó que las 1.000 combinaciones permiten adivinar accesos mediante pruebas automatizadas. Esta decisión reemplaza la restricción anterior de entrada exclusiva mediante enlaces privados; las demás autorizaciones siguen vigentes.

**Almacenamiento:** scrypt asíncrono con parámetros fijos, salt único y material HMAC ligado a identidad y `PIN_SECRET` exclusivo del servidor. No se persisten PIN legibles en tablas, idempotencia, almacenamiento del navegador o logs, ni se devuelven verificadores por API. La gestión administrativa permite asignar o desactivar PIN, nunca consultar códigos anteriores. Los PIN iniciales se entregan al propietario en un archivo privado fuera de Git.

**Sesiones y gestión:** se reutilizan cookies opacas HttpOnly/Secure/SameSite y permisos SQL actuales. Cada login revalida bajo lock la versión del enlace y la credencial después del KDF. Cambiar/desactivar PIN incrementa la versión del enlace e invalida sus sesiones anteriores, incluida la sesión del administrador cuando modifica su propio acceso. Los reintentos administrativos conservan clave y verificador derivado de forma estable, sin guardar PIN legible. El PIN solo permanece en memoria durante la revisión o un resultado incierto.

**Transición y operación:** los enlaces privados existentes siguen operativos. Renovar un enlace crea un ID nuevo y requiere asignar un PIN nuevo; la administración lo indica. Revocar un enlace bloquea también su PIN. La ruta pública de PIN no usa las cuotas de autenticación anteriores; las cuotas operativas de las APIs ya existentes no cambian. `PIN_SECRET` debe preservarse al restaurar y entre despliegues: cambiarlo requiere restablecer los PIN. El directorio público expone únicamente los nombres, roles e IDs de accesos PIN habilitados, nunca datos financieros.

## ADR027 — Registro con Agregar y confirmación en modal

**Decisión del propietario:** el alta unificada ofrece únicamente «Agregar» y «Cancelar» como acciones principales. «Agregar» valida los campos y abre un modal con «Confirmar» y «Cancelar», sin checkbox adicional. Se eliminan los flujos visibles de guardar, recuperar y recargar borradores. Se mantienen «+ Añadir otro gasto» y la carga secundaria desde Excel/CSV.

**Persistencia y recuperación:** se conserva internamente la preparación privada versionada existente para comprobar advertencias/duplicados y confirmar exactamente los datos revisados. No es una acción de guardado de borradores en la interfaz. Solo «Confirmar» crea gastos; cancelar el modal conserva los campos y cancelar el formulario descarta la preparación y vuelve al dashboard. Los resultados inciertos recuperan la misma confirmación idempotente; los éxitos parciales nunca se vuelven a registrar. No se cambia el esquema, la autorización ni los cálculos monetarios.

Esta decisión reemplaza la presentación de borradores de ADR023. Los temporales anteriores mantienen su caducidad normal; no se borran datos existentes mediante una migración.

## ADR028 — Descarga de PIN vigentes por el administrador

**Decisión del propietario:** el administrador puede volver a generar el Excel de PIN vigentes desde la app. Esta decisión amplía ADR026: se mantienen los hashes de autenticación y se añade una copia recuperable cifrada, sin conservar códigos legibles en base de datos ni depender del espacio temporal de una conversación.

**Criptografía:** cada copia usa AES-256-GCM con nonce aleatorio de 12 bytes y clave independiente `PIN_EXPORT_KEY` de 32 bytes en base64url, exclusiva del servidor. El AAD liga cuenta y hash del verificador actual. Al descargar, el servidor descifra y verifica otra vez cada PIN contra el verificador de autenticación. Se rechazan copias ausentes, alteradas u obsoletas; nunca se entrega un archivo parcialmente correcto. Las celdas son texto para conservar `000` y no ejecutar fórmulas.

**Autorización y consistencia:** el POST de exportación exige sesión administrativa, Origin y CSRF antes de consultar credenciales; devuelve únicamente un adjunto XLSX con cachés privadas deshabilitadas. Las listas de usuarios no incluyen códigos ni copias cifradas. Cambiar PIN guarda verificador y copia en la misma transacción. Cambios legacy o desactivaciones eliminan la copia anterior. La idempotencia no compara el cifrado aleatorio y una reproducción obsoleta no puede sobrescribir una versión posterior.

**Incorporación de accesos anteriores:** un ingreso correcto puede completar una copia ausente sin cambiar PIN ni versión. Para esta entrega se incorporan los códigos del Excel facilitado por el propietario únicamente después de verificar su KDF con el secreto vigente en el servidor y de comprobar que la versión de credencial sigue siendo la misma. La validación temporal de provisioning maneja solo copias cifradas por configuración privada, no PIN legibles, y se retira al terminar. Los accesos, enlaces y datos financieros no se restablecen.

**Operación:** conservar `PIN_EXPORT_KEY` con la configuración protegida de Vercel. El respaldo privado incluye ciphertext, no esta clave. Una rotación debe volver a cifrar con la clave anterior disponible; perderla no invalida el login por hash, pero impide recuperar esas copias hasta incorporarlas de nuevo. Los originales subidos se leen como datos y no se publican en Git ni en artefactos de CI.

## ADR029 — Liquidación bilateral neta y pagos confirmados con denegación

**Decisión del propietario:** un único card por compañero reúne las obligaciones en ambos sentidos y el historial. El saldo y el único CTA de liquidación se presentan por moneda, omitiendo importes cero. Los importes del usuario acreedor son positivos; los que debe devolver son negativos. Los gastos saldados aparecen tachados y aportan cero al pendiente; el pie de la tabla coincide con el encabezado. Si deudas recíprocas iguales requieren cierre, se ofrece compensación explícita sin un pago cero.

**Modelo financiero:** separar el efectivo real de la compensación bilateral atribuida a gastos. No inventar pagos brutos ni modificar gastos/pagos anteriores para representar una transferencia neta. Una liquidación se confirma bajo el lock del viaje sobre una versión revisada, con clave idempotente y asignaciones calculadas en servidor. La compensación queda vinculada al evento, conserva suma cero por moneda y no cambia el saldo global por sí sola. Solo el efectivo confirmado modifica el balance financiero.

**Estados y fechas:** los nuevos registros de pago y cobro nacen confirmados. Fecha del pago opcional, por defecto el día de registro en America/Lima; fecha del gasto independiente y visible en el detalle. El receptor del efectivo o el administrador puede marcar «No recibí este pago» tras confirmar; revierte el efectivo y la compensación vinculada en una operación atómica, conserva el historial y reabre el pendiente con tag «Pago no recibido». En eventos de pura compensación, ambas personas son receptoras de obligaciones compensadas y pueden revertirla; el CTA se denomina «Revertir compensación».

**Compatibilidad y seguridad:** tablas nuevas privadas con RLS, API SQL sin acceso público y permisos de ejecución explícitos del BFF. No se reescriben registros financieros previos. Las confirmaciones pendientes anteriores necesitan resolución explícita. Las APIs v1 conservan contratos para rollback; los nuevos comandos validan sesión, rol, pareja, moneda, versión, fecha y asignaciones dentro de la transacción. El código anterior debe consumir posiciones actualizadas o rechazar operaciones ambiguas, para impedir recobrar partes compensadas. Una conciliación afecta solo a su pareja/moneda y sigue mostrando el crédito por exceso de pago; no se convierte ese crédito en un gasto inventado.

Esta decisión reemplaza la separación visual de pagos/cobros/historial de ADR024 y la confirmación bilateral de las nuevas operaciones; mantiene las invariantes, permisos de gastos y el historial anteriores.

## ADR030 — Encabezado compartido, Saldos inicial e ingreso en modal

**Decisión del propietario:** separar navegación de vistas y acción de registro. El encabezado permanece visible en Saldos y Gastos, con el selector «Saldos · Gastos», la acción «+ Ingresar gastos» y usuario/configuración administrativa/salir arriba a la derecha. Se incorpora el logo aprobado con fondo negro, tamaño reducido y recorte circular. `/`, el PIN y los enlaces privados llevan a `/pagos`; `/gastos` conserva la lista y sus KPI. Ambas vistas tienen URL propia y sobreviven a refrescar.

**Formulario:** el CTA abre un único diálogo nativo sobre la vista actual, amplio en escritorio y a pantalla completa en móvil. El registro unificado, reparto personalizado, añadir gastos y carga secundaria Excel/CSV conservan sus validaciones. La confirmación ocupa el mismo diálogo, sin modales apilados; volver conserva campos y solo Confirmar registra gastos. Guardar cierra el modal y vuelve a consultar los datos de la vista de origen, manteniendo filtros. Cancelar con cambios pide descartarlos; una preparación privada se cancela con la API existente. `/gastos/nuevo` y las redirecciones anteriores conservan acceso directo al formulario con el encabezado compartido.

**Seguridad y recuperación:** cada workspace registra un guard para navegación, alta y logout durante revisión/escritura/resultado incierto. El diario cifrado de confirmación conserva clave y versión; al refrescar se reabre el modal si existe una confirmación incierta, sin ejecutar escrituras hasta un reintento explícito. No se persisten los campos manuales no confirmados. Una sesión vencida retira encabezado, modal y datos subyacentes. Cargas antiguas no sobrescriben consultas posteriores al guardado. Sin cambios en API, esquema, dinero, PIN ni enlaces privados. Rollback: volver a la publicación anterior; no revertir tablas ni datos.

**Ampliación (2026-12-29):** toda pantalla con sesión muestra un header fijo al desplazarse: el del espacio dentro de un espacio y, fuera de ellos (inicio, detalle de gastos, contactos, administración y configuración de liquidación), el mismo de la pantalla inicial. «Ingresar gasto» solo va donde se ven gastos o saldos: inicio, espacios y detalle de gastos; contactos, administración y configuración tienen su propia acción principal. Entrar e invitación no lo llevan porque todavía no hay sesión. En pantallas muy bajas no queda fijo.

## ADR033 — Espacios personales y compartidos

**Decisión del propietario:** el inicio reúne el gasto mensual propio, los espacios y los saldos por persona. El gasto mensual suma las partes del usuario en sus gastos personales y compartidos en la moneda original. El saldo actual reúne sus obligaciones directas por moneda en los espacios compartidos. La vista inicial mide el área visible y muestra filas completas de espacios y hasta tres saldos recientes. Las listas se expanden en la misma pantalla.

**Acceso:** se conserva el selector y PIN de tres dígitos. Se retiran el canje y la administración de enlaces privados de la web. Un administrador crea usuarios directamente. El correo, contraseña e invitaciones quedan en el backlog. Un participante sin acceso tiene una identidad propia, reutilizable por su creador en otros espacios. La coincidencia de nombres no vincula personas.

**Migración:** Adiós Yacolino conserva los identificadores y su libro. Las cuentas reutilizan los accesos PIN existentes y obtienen un espacio Personal. Las membresías determinan qué libro puede operar cada sesión. PostgreSQL verifica el ámbito por transacción y el acceso personal requiere ser propietario, incluso si la sesión administra Adiós Yacolino. Se conserva la denominación SQL `trip` para evitar reescribir referencias históricas.

**Liquidación:** una transferencia externa por pareja y moneda se registra cuando el receptor confirma. El servidor compara el desglose revisado con la deuda vigente bajo locks ordenados, registra la transferencia una sola vez y aplica sus atribuciones y compensaciones en todos los espacios en la misma transacción. Los pagos anteriores conservan sus estados. Los asientos de una liquidación conjunta se identifican en el historial y se protegen de anulación individual. Si hay asignaciones reservadas, diferencias por conciliar o configuración incompleta, se resuelven en el espacio de origen antes de liquidar conjuntamente.

**Publicación y rollback:** aplicar las migraciones antes de publicar la nueva app. Verificar copia y restauración con el catálogo actualizado. El rollback de código puede consultar los registros de Adiós Yacolino con sus identificadores previos, pero la app anterior desconoce cuentas y liquidaciones conjuntas. Tras empezar a registrar operaciones multi-espacio, suspender escrituras para ensayar cualquier rollback y evitar operar desde una UI que oculte ese contexto.

## ADR034 — Delegación para participantes sin acceso y encabezado común

**Decisión del propietario:** quien crea un espacio puede registrar, editar y anular gastos pagados por los participantes sin acceso que agregó, y confirmar o negar cobros en su nombre. Sin esta delegación, esas personas solo podían figurar como deudoras.

**Límites:** PostgreSQL autoriza cada operación. La delegación exige ser dueño del espacio, haber creado a la persona y que ella no tenga acceso; termina en cuanto lo recibe. No alcanza a personas con PIN ni a Adiós Yacolino, que no tiene dueño. La auditoría registra siempre a quien actuó, y las liquidaciones conjuntas guardan por separado receptor y confirmante. En la vista Consolidado, las transferencias sugeridas entre dos personas sin acceso se registran desde la vista Por persona.

**Interfaz:** el inicio y los espacios comparten nombre, engranaje para el administrador y cierre de sesión. El engranaje abre Administración, que reúne crear usuarios, gestionar PIN y configurar la liquidación del viaje.

**Migración y rollback:** `20261226000002_guest_delegation.sql` es aditiva y amplía solo los predicados de autoría de las funciones existentes; si una definición desplegada no coincide con la revisada, aborta sin cambios. La app anterior ignora el indicador `managed`.

**Correcciones de la revisión independiente:** `20261226000003_review_fixes.sql` completa la cuenta de un participante migrado sin acceso cuando se le activa un PIN; permite que todos los accesos vigentes de una misma persona abran su cuenta; exige un espacio explícito a las cuentas ajenas al viaje; evita un interbloqueo entre confirmaciones simultáneas; y atribuye los pagos generales a gastos aún abiertos después de una liquidación conjunta.

**Correcciones posteriores a una liquidación conjunta:** por decisión del propietario, si un gasto ya liquidado entre espacios se corrige o se anula, la diferencia es un saldo ordinario en sentido contrario. Se vuelve a liquidar desde el inicio, por persona o en el Consolidado, sin deshacer la liquidación anterior y sin bloquear a nadie. `20261226000004_resettle_corrections.sql` la representa como crédito de esa liquidación; no reescribe recibos. El Consolidado ya descuenta las liquidaciones conjuntas al comprobar sus saldos.

**Pagos dentro de un espacio:** el propietario extendió esa regla a los pagos registrados dentro de un solo espacio, incluido Adiós Yacolino. Reemplaza, para pagos confirmados, la conciliación bloqueante de ADR029: el exceso que deja una corrección, una anulación o un pago anterior sin gasto asociado es un saldo ordinario que se liquida como los demás. Los pagos pendientes siguen bloqueando a su pareja y moneda hasta resolverse, y negar un pago conserva su efecto. `20261226000005_resettle_space_payments.sql` no modifica registros. La app anterior sigue leyendo el libro y muestra esos saldos como pagos por revisar.

**Deudas de terceros:** la segunda revisión independiente mostró que una corrección entre dos personas podía ser absorbida por un pago de grupo anterior y cambiar a quién le debe una tercera, sin alterar el neto de nadie. Cada pago de grupo guarda ahora en `reviewed_credits` los saldos por corrección que existían al registrarse y solo puede usar esos. Los pagos de grupo anteriores a la migración no usan ninguno. Se conserva el comportamiento previo cuando lo corregido es un gasto cubierto por el propio pago de grupo.

**Consentimiento para unirse a un espacio:** el propietario lo dejó en el backlog. Riesgo aceptado mientras el administrador sea el único que crea usuarios: quien crea un espacio puede agregar a cualquier persona con acceso y compensar con un gasto propio lo que le debe en otro. Debe implementarse antes de abrir la app a personas que no se conocen.

## ADR035 — Ruta de navegación e imagen de cada espacio

**Decisión del propietario:** dentro de un espacio se muestra la ruta «Inicio › espacio › vista», con un enlace directo al inicio en todas las vistas. Respeta las mismas protecciones de cambios sin guardar que el resto de la navegación. En móvil se omite el nombre del espacio, que ya es el título. Cada espacio puede tener una imagen como la de Adiós Yacolino; sin ella se muestra su inicial.

**Imagen:** el navegador recorta el centro y la reduce a un JPEG de 256 píxeles, lo que descarta los metadatos de la foto, como la ubicación. PostgreSQL la guarda en `space_images`, limita su tamaño a 64 KB y solo admite JPEG. No se usa un almacenamiento externo ni direcciones públicas. Solo quien creó el espacio puede cambiarla o quitarla; solo sus miembros pueden leerla. La imagen de Adiós Yacolino sigue siendo la aprobada en ADR030, porque ese espacio no tiene dueño. El control es un lápiz sobre la imagen: sin imagen abre la selección y con imagen ofrece cambiarla o quitarla.

**Migración y rollback:** `20261226000006_space_images.sql` es aditiva y debe aplicarse antes de publicar. La app anterior ignora la versión de imagen que añade el inicio.

## ADR036 — Ingreso de gastos por chat con DeepSeek

**Decisión del propietario:** «Ingresar gastos» incluye un chat donde se escribe con naturalidad y se adjuntan fotos, PDF, Excel, CSV o texto. Todo lo interpreta un modelo de DeepSeek; reemplaza al proveedor previsto en `04-ai-imports.md`. Se usa `deepseek-flash`, el modelo de su API que lee imágenes, y puede cambiarse con `DEEPSEEK_MODEL`.

**Control:** el asistente solo completa el formulario existente. No tiene ninguna vía para guardar: siguen siendo obligatorios «Agregar», la revisión y «Confirmar», con las mismas validaciones de PostgreSQL. El servidor comprueba importes, fechas, moneda, personas y pagador; lo desconocido o inválido queda vacío y bloquea la confirmación. El modelo solo indica qué parte asume cada persona; todos los repartos y la comprobación de que una boleta cuadre los calcula la app con importes exactos, porque en las pruebas reales el modelo se equivocó al dividir. Los cambios hechos en el formulario se envían con el siguiente mensaje.

**Privacidad:** DeepSeek declara que procesa y guarda datos en China. Antes del primer uso se muestra un aviso con lo que se envía: mensajes, adjuntos, borrador y nombres de las personas del espacio. No se envían identificadores internos. Las fotos se reducen en el dispositivo y pierden sus metadatos. Los PDF se suben con vencimiento de una hora y se borran al terminar cada respuesta. La app no guarda la conversación ni los adjuntos, y no registra su contenido ni los errores del proveedor. No se ha podido confirmar cuánto tiempo conserva DeepSeek las consultas de su API ni si las usa para entrenar.

**Límites:** hasta 30 archivos por vez, leídos en grupos según ADR048, 60 gastos por borrador y 20 mensajes por minuto y sesión. El gasto máximo es el saldo prepagado de la cuenta de DeepSeek; no hay un presupuesto por persona.

**Acceso único (reemplazado por ADR037):** el inicio y cada espacio usan la misma acción «+ Ingresar gastos», con el mismo aspecto. Desde el inicio se elige primero el espacio y se abre la misma ventana sobre él. `/nuevo` se conserva para enlaces directos.

**Activación y rollback:** no hay migración. Sin `DEEPSEEK_API_KEY` el chat no aparece; quitarla lo desactiva. El corpus y los umbrales de Gate E siguen pendientes: la lectura de cada documento debe revisarse siempre.

## ADR037 — Ingreso de gastos en un solo panel con dos métodos

**Una sola ventana (reemplaza el panel desplegado):** por decisión del propietario, ingresar y editar un gasto se abren en la misma ventana sobre la página (`ExpenseWindow`), a pantalla completa en móvil. La confirmación ocupa el lugar del formulario en esa ventana. Escape equivale a cerrar o volver, y avisa si hay cambios sin guardar.

**Decisión original del propietario:** «+ Ingresar gastos» despliega un panel en la misma pantalla, tanto en el inicio como dentro de un espacio. Ofrece «Manual» y «Asistente IA» con el mismo peso visual y sin ninguno elegido. Reemplaza la ventana que mostraba a la vez chat, formulario y archivo.

**Espacio:** desde el inicio es un campo más del panel y se puede cambiar sin perder lo escrito. Al cambiarlo se recalculan las personas; las que no pertenecen al nuevo espacio se quitan. La confirmación nombra el espacio.

**Excel:** la plantilla tiene seis columnas: descripción, fecha, importe, moneda, pagado por y repartir entre. Las dos últimas son opcionales. La app la reconoce por sus encabezados y la lee sin IA, también si se adjunta al asistente. Una persona desconocida o ambigua no se adivina: queda vacía y bloquea la confirmación. Un archivo que no es la plantilla se puede pasar al asistente. Se retiran el pegado de tablas y la asignación manual de columnas.

**Revisión:** las filas de la plantilla se revisan en conjunto en la lista y en la confirmación. Solo las filas con advertencias o posibles duplicados exigen marcarse una por una. PostgreSQL conserva sus validaciones.

**Asistente (el recorrido cambió en ADR039):** cada persona se identifica ante el modelo con un código que incluye su nombre, y el esquema solo admite esos códigos; con códigos sin nombre se observaron repartos asignados a otra persona. El modelo transcribe la boleta línea por línea, señala las marcadas a mano y la app suma. Si las líneas no dan el total, se le pide una sola relectura; si sigue sin cuadrar, el borrador queda con la advertencia que exige revisión. En una prueba con una boleta real con marcas a mano, 12 lecturas identificaron bien quién consumió menos en 11 casos, pero el importe exacto solo en 3: el reparto por marcas debe comprobarse siempre.

**Activación y rollback:** no hay migración ni variables nuevas. La versión anterior puede volver a publicarse sin cambios en los datos.

## ADR038 — Gastos sueltos con personas que no usan la app

> Reemplazada en parte por ADR044: ya no existen gastos sueltos; se registran en Personal.

**Decisión del propietario:** un gasto ocasional se puede repartir con personas que no están en la app sin crear un espacio. En «Espacio» se elige «Gasto suelto con otras personas» y se indica cuántas son, contando a quien escribe. Los nombres son opcionales y pueden ponerse antes de guardar sin perder el reparto.

**Datos:** cada cuenta tiene como máximo un libro privado de gastos sueltos (`trip.loose`), que se crea la primera vez. Reutiliza el libro de un espacio compartido, así que el reparto, los saldos, los cobros y la edición no cambian. Las personas son participantes sin acceso y su titular actúa por ellas según ADR034. Dentro del libro el nombre identifica a la persona: escribirlo otra vez no la duplica, y dos personas con el mismo nombre deben distinguirse. No se unen con participantes del mismo nombre de otros espacios.

**Acceso:** solo su titular puede abrirlo. PostgreSQL lo impide a cualquier otra cuenta, incluso si una de esas personas recibe acceso después, y no permite añadir a quien ya tiene acceso; para compartir con usuarios de la app se usa un espacio.

**Inicio:** no aparece en «Espacios». Sus gastos cuentan en el gasto del mes y lo pendiente aparece en «Saldos», donde se confirma el cobro.

**No llevar la cuenta:** guarda únicamente la parte propia como gasto en Personal, tras la misma confirmación. No se registra quién más participó ni quién debe. «Copiar resumen para enviar» copia el reparto como texto.

**Asistente:** solo recibe los nombres de quienes participan en ese gasto. Para cada parte indica «todos», «todos menos» o «solo», y la app calcula las personas: al enumerarlas él mismo entre ocho, atribuyó la parte menor a quien no correspondía en 8 de 12 lecturas de una boleta; con el cambio no ocurrió en 16, aunque una quedó sin importes. La lectura de los importes puede fallar y debe compararse.

**Personas sin nombre:** se llaman «Persona 2», «Persona 3»… Mientras una tiene un saldo pendiente no se vuelve a ofrecer, para no mezclar deudas de gastos distintos; una vez saldada se reutiliza. Por eso un gasto nuevo puede empezar en «Persona 9». En Saldos se muestra de qué gasto viene su deuda. El asistente las trata como intercambiables: no pregunta nombres, asigna las primeras libres y dice a quién eligió. Con una boleta de ocho personas acertó a las dos que pagaban menos en 16 de 16 lecturas; el importe de lo marcado fue exacto en 9.

**Nombres y reparto en el asistente:** DeepSeek daña las letras con tilde en los valores restringidos por el esquema («Tía» llegaba ilegible), y la app descartaba en silencio a esa persona: se le cobraba lo que no consumió. Los códigos de persona ahora solo usan letras sin tilde y, si uno no se reconoce, los importes quedan vacíos en vez de calcularse. El borrador conserva la lectura de la boleta y sus partes: los mensajes siguientes no la pierden y, al cambiar quiénes participan, la app recalcula sin consultar al modelo. Al modelo se le avisa de quién salió del gasto si su nombre ya se escribió en la conversación. La app, no el modelo, dice quién no paga lo marcado.

**Personas de cada gasto:** el libro de gastos sueltos reúne a todas las personas usadas alguna vez, incluidas las «Persona N» sin uso que quedan al ponerles nombre. Por eso, al editar un gasto suelto y en su reparto solo aparecen las personas de ese gasto; las demás con nombre se agregan desde una lista. En Saldos solo aparece quien tiene algún movimiento. Al agregar participantes a un espacio tampoco se ofrecen las personas sin nombre. Es un cambio de presentación: no se borra ni se une a nadie.

**Migración y rollback:** `20261227000000_loose_expenses.sql` y `20261227000001_unnamed_people.sql` son aditivas y deben aplicarse antes de publicar. La app anterior mostraría el libro como un espacio más.

## ADR039 — Asistente guiado e ítems de cada gasto

**Decisión del propietario:** el asistente guía por pasos: Gasto, Personas y Reparto. Se puede dar todo en un mensaje, pero cada paso se confirma. Solo pregunta lo que falta y nada viene elegido cuando no se dijo. Un gasto sin ítems se resume en una pantalla y señala lo que se supuso. En móvil se ve solo la pregunta actual, con la última respuesta como nota; en escritorio, la conversación queda al lado.

**Confirmación (reemplaza la de ADR036 y ADR037 para el asistente):** el último paso muestra gasto, personas y reparto, y «Agregar gasto» lo guarda. No hay otra pantalla de confirmación. Cambiar algo vuelve a pedir solo el paso afectado. Las advertencias y los posibles duplicados todavía exigen marcarse. El método Manual y la plantilla en Manual conservan su confirmación.

**Ítems:** de una boleta se identifican los ítems y el total. Si no suman lo mismo no se puede seguir: se pregunta si la diferencia es propina o servicio, un descuento, un ítem que falta o sobra, o un total mal leído. También se puede seguir solo con el total. «Por ítem» reemplaza a «Algunos no consumieron todo».

**Quién paga cada ítem (reemplaza la selección de varios a la vez):** por decisión del propietario, cada ítem se abre en su lugar y ahí se eligen sus personas; «Todos» y «Ninguno», con un contador, marcan o desmarcan a todas de una vez; «Siguiente ítem» pasa al próximo. También se puede escribir quién consumió qué, por ejemplo «los postres son de Inés».

**Propina:** la propina, el servicio y los recargos se reparten según lo que consumió cada uno, o en partes iguales entre las personas que se elijan, a mano o por mensaje. Con personas propias se guardan como cualquier ítem, así que no cambia la base de datos. Al editar se reconocen por su nombre. Los descuentos siguen siendo proporcionales.

**Reparto por mensaje:** el modelo devuelve solo los ítems que cambian y la app los aplica sobre el borrador; antes reescribía el reparto completo y a veces perdía lo elegido a mano. Los cambiados se señalan como «Actualizado» y se pide confirmar. Si nombra a alguien que no está en el gasto, el ítem queda sin personas y no se puede seguir hasta elegirlas. La cantidad de personas solo cambia si el mensaje la dice, aunque la boleta imprima otra. La app traduce «Persona 4» antes de enviar el mensaje, porque el modelo solo conoce códigos. Las marcas de la boleta no se envían si el mensaje no habla de ellas: «el ceviche» incluía otros platos marcados. Con el modelo real, los mensajes combinados pasaron de 35 a 44 aciertos en 45, y los demás quedaron en 100 de 100. Puede equivocarse: la lista se revisa antes de seguir.

**Cálculo:** la app calcula con céntimos enteros; el modelo no reparte. Propina, servicio y descuento se reparten en proporción a lo que consumió cada uno. Los céntimos sobrantes se asignan al final (desde ADR045, según su regla), así que las partes suman siempre el total. Los toques en los controles no consultan al modelo.

**Datos:** `expenses.items` guarda nombre, importe y quiénes pagan cada ítem. Es opcional. PostgreSQL exige que sumen el importe del gasto y que sus personas estén en el reparto. El reparto oficial sigue siendo `expense_splits`: saldos y liquidación no leen los ítems. Los ven las mismas personas que ven el gasto. Un ítem sin personas es propina o descuento o, si ninguno tiene, un detalle informativo. Una edición sin ítems los quita.

**Personas sin nombre:** en un gasto suelto el asistente propone cuántas fueron y qué nombres se dijeron; la app crea o quita a esas personas y sustituye las referencias. Todo sigue limitado al libro privado de su titular.

**Límite conocido:** la lectura de una boleta larga varía. En las pruebas con una de 28 ítems, a veces faltó uno o se leyeron 5 marcados en vez de 6. Por eso la suma se comprueba y los marcados se revisan antes de seguir.

**Migración y rollback:** `20261228000000_expense_items.sql` es aditiva y debe aplicarse antes de publicar. La app anterior funciona con ella, pero al editar un gasto con ítems los quitaría; el importe y el reparto se conservan.

## ADR040 — Espacios fijados

**Decisión del propietario:** cada persona puede fijar espacios. Los fijados van primero, en el orden en que se fijaron, y se ven siempre, aunque la pantalla sea pequeña y los demás se oculten tras «Mostrar más espacios».

**Alcance:** se pueden fijar varios. Es una preferencia de cada cuenta: no cambia la lista de los demás ni ningún permiso. «Ingresar gasto» desde el inicio sigue empezando en Personal, para no registrar sin querer un gasto privado en un espacio compartido. «Gastos sueltos» no se puede fijar porque no aparece en esa lista.

**Datos:** `space_members.pinned_at`. PostgreSQL comprueba que la persona sea miembro activo del espacio.

**Migración y rollback:** `20261228000001_pinned_spaces.sql` es aditiva y debe aplicarse antes de publicar. La app anterior funciona con ella: mostraría los fijados primero, sin el botón.

## ADR041 — Creador, organizadores y participantes

**Decisión del propietario:** cada espacio compartido distingue tres roles. Todos ven los gastos, los saldos y quiénes participan, y gestionan los gastos que pagaron.

- **Creador:** agrega personas, cambia la imagen y nombra o retira organizadores.
- **Organizador:** agrega personas y cambia la imagen. Debe tener acceso a la app. No nombra a otros.
- **Participante:** no gestiona el espacio.

Se llama «Organizador» para no confundirlo con la cuenta «Administrador», que crea usuarios, gestiona los PIN y configura Adiós Yacolino. Esa cuenta no figura como participante. Nadie edita por su rol los gastos que pagó otra persona con acceso.

**Personas sin acceso (amplía ADR034):** el creador actúa por todas las de su espacio y cada organizador solo por las que agregó. Así, si alguien deja de ser organizador, esas personas no quedan sin quien registre sus gastos. Una liquidación entre varios espacios en su nombre exige poder actuar por ellas en todos los que comparten.

**Interfaz:** un ícono de persona junto al nombre del espacio, en Gastos y en Saldos, abre la ventana de participantes con el rol de cada uno. Quien no gestiona solo consulta la lista.

**Adiós Yacolino:** no tenía creador. Por decisión del propietario, lo es la cuenta que creó los demás espacios compartidos. Se asigna una sola vez en producción al publicar; no cambia gastos, repartos ni saldos. Alguien que ya tiene PIN no se repite en «Gestionar PIN» al agregarlo al viaje.

**Datos:** `space_members.organizer`; el creador sigue siendo `trip.owner_account_id`. PostgreSQL comprueba el rol en cada operación.

**Migración y rollback:** `20261228000002_space_roles.sql` es aditiva y debe aplicarse antes de publicar. Si una definición desplegada no coincide con la revisada, aborta sin cambios. La app anterior funciona con ella, pero sus organizadores no verían los controles.

## ADR042 — Usuarios, contactos e invitaciones

**Decisión del propietario:** cada persona entra con su nombre de usuario (por defecto `nombre_apellido`) o su celular y un PIN de 6 dígitos. El ingreso ya no muestra la lista de usuarios. El dispositivo puede recordar quién entra, nunca su PIN, y pedir solo el PIN la próxima vez.

**Contactos:** libreta propia de cada usuario, con nombre y celular opcional. Los espacios agregan contactos, también al crearlos. El celular que alguien anotó solo lo ve quien lo anotó. Un contacto puede no tener acceso y participar igual (ADR034).

**Invitaciones:** un enlace personal, de un solo uso y con 7 días de vigencia, permite que el contacto cree su usuario o vincule el que ya tiene; conserva los espacios y saldos con los que ya figuraba. No hay registro público: sin enlace no se crea una cuenta. Esto precisa el límite de ADR033 y de `AGENTS.md`.

**PIN:** al crear un usuario, el administrador da un PIN inicial con los 6 últimos dígitos del celular; vale 3 días y solo para el primer ingreso, donde se elige otro. No se aceptan secuencias, repeticiones ni el final del celular. Quien lo olvida recibe del administrador un enlace de 7 días (ADR057). Los PIN de 3 dígitos existentes sirven una vez, durante 30 días para participantes y sin plazo para el administrador, y obligan a registrar el celular y elegir uno nuevo.

**Intentos:** cinco fallos bloquean ese usuario 15 minutos. Un nombre inexistente responde y se bloquea igual, para no revelar quién tiene cuenta. Sustituye el ingreso sin límite de ADR026. En contra: alguien que conozca un nombre de usuario puede bloquearlo por 15 minutos.

**Exportación:** se retira el Excel de PIN vigentes (ADR028): nadie, tampoco el administrador, conoce el PIN de otra persona. Las copias cifradas dejan de usarse; borrarlas requiere una decisión aparte.

**Gastos sueltos** (reemplazado por ADR044)**:** siguen siendo privados. Si una de esas personas llega a ser usuario, no los ve y quien los registró sigue liquidándolos ahí.

**Migración y rollback:** `20261229000000_users_contacts.sql` es aditiva, asigna nombres de usuario y no cambia gastos, pagos ni saldos. Conserva las funciones de la versión anterior. Al volver a la app anterior, quien ya eligió un PIN de 6 dígitos no puede entrar en ella hasta que el administrador le asigne uno de 3; por eso conviene corregir hacia adelante.

## ADR043 — Tipo de liquidación de cada espacio

**Decisión del propietario:** cada espacio compartido se liquida «Por persona» (predeterminado) o «Consolidado». Se elige al crearlo; después lo cambia solo su creador. Adiós Yacolino usa Consolidado, porque el grupo se pagó así.

**Desde 3 participantes (decisión del propietario):** entre dos personas no hay con quién compensar y ambos tipos dan el mismo resultado. Con dos, no se ofrece elegir el tipo ni la vista «Consolidado», al crear el espacio ni en Saldos; aparecen al sumar a la tercera persona. Se cuentan participantes, no accesos. PostgreSQL lo exige (`20261231000003_netting_from_three.sql`). La app anterior funciona con esa migración, pero mostraría un error al elegir Consolidado con dos.

**Inicio:** de un espacio consolidado aparecen solo las transferencias que resultan de compensar todo, las mismas que propone su vista «Consolidado», y llevan a ella. Si el neto de alguien es cero, no aparece nada. No se suman con lo que se debe por persona en otros espacios, ni entran en la liquidación conjunta de ADR033: ahí se cobraría una deuda ya compensada.

**Dentro del espacio:** se abre en la vista de su tipo. «Por persona» sigue disponible para ver de qué gastos viene cada monto.

**Qué no cambia:** ningún gasto, pago, posición ni versión del libro. Es una forma de presentar y ofrecer pagos; no es el modo de liquidación por moneda ni el tipo de cambio, que siguen bloqueados tras el primer pago confirmado.

**Al abrir un espacio** se muestra Saldos. Personal, que no tiene saldos, abre en Gastos.

**Migración y rollback:** `20261229000001_balance_types.sql` agrega una columna con valor predeterminado. La app anterior funciona con ella, pero no mostraría en el inicio los saldos de espacios consolidados.

## ADR044 — Gastos de Personal compartidos

**Decisión del propietario:** no existen gastos sueltos. Un gasto de Personal es «Solo mío» o se reparte «con otras personas»: contactos o solo una cantidad. Aparece en el Personal de cada participante que tenga usuario, con su parte y su saldo. Los gastos sueltos ya registrados pasan a Personal.

**Privacidad:** cada participante ve solo los gastos en los que figura, con sus personas e importes; nada más del Personal de otro. «El espacio Personal es accesible únicamente por su propietario» sigue cumpliéndose: cada gasto compartido tiene su propio libro (`trip.loose`), cuyos miembros son solo sus participantes, y Personal los presenta juntos. Quien deja de figurar deja de verlo, salvo que tenga un pago ahí. Solo lo cambia quien pagó, o quien lo registró por alguien sin acceso; solo quien lo registró agrega personas, y han de ser contactos suyos. Quien crea su usuario después ve los gastos en los que ya figuraba.

**Datos:** en Personal, las demás personas se identifican por su cuenta y PostgreSQL traduce esas referencias al libro de cada gasto. Un libro así nunca recibe un segundo gasto. Un nombre repetido entre los contactos no se adivina: se pide distinguirlo.

**Saldos:** en el inicio todos los gastos compartidos de Personal cuentan como un solo espacio. Al liquidar con alguien se muestra, dentro de cada espacio, qué gastos forman el importe; lo que no viene de un gasto figura como «Ajuste por pagos anteriores». Los saldos de un solo gasto se abren desde su fila.

**Detalle del mes:** deja de ser una ventana y es una página como la lista de un espacio: fecha, pagador, espacio, mi parte y el total, reparto, ítems, filtros y totales. Editar y Anular abren el gasto en su espacio, donde se aplican sus reglas.

**Gastos individuales (decisión del propietario):** si quien pagó asume todo, no hay reparto que mostrar, ni aquí ni en la lista de un espacio. Sus ítems quedan bajo la descripción. Sin ningún gasto repartido a la vista, tampoco aparecen la columna ni «Mostrar repartos».

**Migración y rollback:** `20261230000000_personal_sharing.sql` da a cada gasto suelto su propio libro, con las mismas personas, importes e historial; si cambia algún saldo o hay pagos en ese libro, aborta sin cambios. El libro anterior queda vacío y sin uso. Debe aplicarse junto con la publicación: la app anterior funciona con ella, salvo «Gasto suelto con otras personas», que deja de guardar. Conviene corregir hacia adelante.

## ADR045 — Quienes consumieron lo mismo pagan lo mismo

**Decisión del propietario:** al repartir por ítem o en partes iguales, dos personas con el mismo consumo no deben quedar con céntimos de diferencia. Se usa la primera opción que sume exactamente el total:

1. Si el reparto ya es exacto, no se toca.
2. Importes en múltiplos de 0.10, iguales para quienes consumieron lo mismo, incluido quien pagó, sin mover a nadie más de 0.10.
3. Lo mismo, al céntimo.
4. Al céntimo, y quien pagó asume la diferencia.
5. Si tampoco se puede, porque quien pagó no participa, los céntimos se reparten por el mayor resto, como antes.

Entre varias soluciones se elige la que menos se aleja de lo consumido, y nadie que consumió menos paga más que otro, salvo la diferencia de quien pagó. Cambiar de pagador recalcula el reparto. No se tocan los importes escritos a mano ni los que alguien dijo en el asistente.

**Validación:** la app acepta ítems cuyo reparto se aleje de lo consumido hasta 10 céntimos por persona, o un céntimo por participante si son más de 10, y siempre exige la suma exacta. Exigir el céntimo exacto bloqueaba Personal: el desempate dependía de los identificadores, que allí son otros. PostgreSQL ya exige la suma y las personas.

**Datos:** sin migración. Los gastos guardados conservan su reparto hasta que se editen.

## ADR046 — Pagar por otra persona

**Decisión del propietario:** una persona puede pagar la parte que otra le debe a quien pagó el gasto. Elige «Me lo debe», y entonces esa persona pasa a deberle a ella, o «Yo invito», y nadie se la debe. No hace falta que los demás lo aprueben, pero todos los participantes del gasto lo ven.

**Reglas:**

- Solo en nombre propio: nadie hace deudor a otro, tampoco un organizador o administrador.
- La parte completa, no un importe parcial.
- Un solo paso: no se puede pagar por quien ya paga por otra persona, ni si alguien ya paga por uno.
- Solo si esa parte no se ha pagado. Se puede deshacer mientras nadie haya liquidado con ella.
- Sigue las correcciones del gasto. Si la persona sale del reparto o pasa a ser quien pagó, o si quien prestó pasa a ser quien pagó, termina.
- No se ofrece en espacios consolidados: ahí las deudas ya se compensan entre todos.

**Datos:** el reparto (`expense_splits`) sigue diciendo quién consumió qué. `expense_covers` guarda aparte quién paga cada parte, y las posiciones salen de ambos: «me lo debe» crea dos (de la persona a quien paga por ella, y de esta a quien pagó) e «invitar» solo la segunda. Si alguien debe varias partes de un gasto a la misma persona, se suman en una posición, así que pagos, compensaciones y créditos no cambian. «Tu gasto» suma lo que uno invita y resta lo que le invitan; prestar no lo cambia.

**Seguridad:** PostgreSQL comprueba cuenta, participación y versión del gasto, y compara todos los saldos del libro antes y después: si cambia algo más que las deudas esperadas, o aparece un crédito o una conciliación, no guarda nada. La vista previa ejecuta la misma operación y la revierte, así que lo mostrado es lo que se guarda. Es idempotente y queda en el historial y la auditoría.

**Dónde se hace:** cada gasto con alguien por quien se pueda pagar ofrece «Pagar por otra persona» junto a Editar, Anular y Mover, tanto en su espacio como en el detalle del mes. No depende del permiso de editar, porque quien paga por otro no suele ser quien pagó la cuenta. El gasto dice por quién se paga sin abrir el reparto. «Editar» solo da acceso a la misma ventana: no es un campo del formulario, para que corregir un gasto no cambie deudas sin querer. Con cambios sin guardar, primero pregunta si se guardan o se descartan. Siguen disponibles el reparto y el saldo con cada persona.

**Fuera de esta entrega:** «cuentas juntas» (que una persona pague siempre por otra) queda en el backlog.

**Migración y rollback:** `20261231000000_paid_for_others.sql` agrega una tabla y ajusta funciones; sin ninguna parte pagada por otro, todos los saldos son idénticos. Debe aplicarse antes de publicar la app. La anterior funciona con ella mientras no se use la función; si ya hay invitaciones, mostraría una diferencia en los totales consolidados, por lo que conviene corregir hacia adelante.

## ADR047 — Mover gastos a otro espacio

**Decisión del propietario:** un gasto registrado en el espacio equivocado se puede mover a otro, uno por uno o varios a la vez (hasta 50).

**Reglas:**

- Lo mueve quien puede editarlo, y solo a un espacio donde participa y puede registrar gastos de ese pagador.
- No se mueve si alguna parte se liquidó o tiene un pago pendiente: ese pago quedaría sin su gasto. Las liquidaciones hechas dentro del espacio se pueden revertir; las hechas desde el inicio no.
- Si alguien del reparto no está en el destino, se elige agregarlo, con los permisos de siempre, o cambiar antes el reparto. Nadie se agrega sin confirmarlo, porque verá todos los gastos de ese espacio.
- Lo que alguien paga por otra persona (ADR046) va con el gasto, salvo a un espacio consolidado, donde primero hay que deshacerlo.
- En un espacio consolidado cambia a quién le toca pagar: se muestran los saldos antes y después.
- Varios gastos se mueven todos o ninguno.

**Datos:** mover es anular en el origen y crear en el destino en una sola transacción. El origen conserva su historial y `expense_moves` guarda el enlace, quién lo hizo y cuándo. El gasto movido dice quién lo trajo y desde dónde; el nombre del origen solo lo ve quien participa en él.

**Seguridad:** PostgreSQL usa la misma operación que registra y anula gastos, con sus permisos, y comprueba sesión, versión, participación y saldos entre personas; si algo no coincide, no guarda nada. La vista previa ejecuta la misma operación y la revierte. Es idempotente y queda en la auditoría.

**Migración y rollback:** `20261231000001_move_expenses.sql` agrega una tabla y funciones; no cambia ningún gasto ni saldo. Se aplica después de `20261231000000_paid_for_others.sql` y antes de publicar la app. La anterior funciona con ella: muestra los gastos movidos como gastos normales.

## ADR048 — Leer muchos archivos por grupos

**Decisión del propietario:** se pueden adjuntar hasta 30 archivos por vez al asistente. La app los lee por grupos y presenta un solo resultado.

**Por qué grupos:** una solicitud admite 3 MB y 60 segundos. Cada grupo lleva hasta 4 archivos seguidos y 3 MB, y se leen 3 grupos a la vez. Un PDF, Excel o texto sigue limitado a 3 MB; las fotos se reducen en el dispositivo. Con 4 archivos o menos se hace una sola solicitud, como antes.

**Reglas:**

- Nada entra al borrador hasta terminar, y nada se guarda hasta que la persona lo confirma. Al detener o cerrar se elige seguir, quedarse con lo encontrado o descartarlo.
- Si un grupo falla, lo demás se conserva y solo se reintenta ese, en grupos más pequeños.
- Cada gasto recuerda los archivos de donde salió. Si una boleta quedó partida entre dos grupos y una mitad está incompleta o no dio un gasto, esas fotos se leen juntas otra vez.
- Un archivo leído no se vuelve a enviar: van su número y su nombre. El asistente puede pedir uno si necesita un dato que no está en el borrador.
- Dos gastos de archivos distintos con la misma fecha, importe y moneda se comparan en la app, sin IA, y se pregunta si son el mismo. Decir que son dos compras también responde la advertencia de duplicados del borrador; las coincidencias con gastos ya guardados se siguen preguntando.
- Con varios gastos, quién pagó y el reparto se preguntan una vez para los que no lo dicen. La respuesta los completa sin pasar por cada uno, siempre que sus ítems sumen el total. Los pendientes salen primero en la lista. Con un solo gasto el flujo no cambia.

**Privacidad:** los archivos y miniaturas quedan en la memoria de la pantalla y no se guardan en el servidor. DeepSeek recibe cada archivo una vez, salvo reintentos o los casos anteriores.

**Límites:** sigue el de 20 mensajes por minuto y sesión; 30 archivos usan 8, más los que se vuelvan a leer juntos. El asistente corrige hasta 60 gastos a la vez y un registro admite 200.

**Migración y rollback:** no cambia la base de datos. Se revierte publicando la versión anterior.

## ADR049 — Hasta 200 registros por día en cada espacio

**Contexto:** el límite de 20 importaciones por persona, espacio y día se pensó para cargar archivos. Hoy todo gasto nuevo se guarda como un registro, así que se alcanzaba con el uso normal y el mensaje pedía esperar un minuto cuando la espera podía ser de horas.

**Decisión:** 200 registros por persona y espacio en 24 horas. El mensaje dice que es un límite diario. Guardar no usa IA ni tiene costo; el asistente conserva su propio límite por minuto y siguen los de solicitudes por sesión y conexión.

**Migración y rollback:** `20261231000002_daily_records.sql` solo cambia ese número en una función; no toca datos y funciona con la app anterior. Para volver atrás se repone 20.

## ADR050 — Nombre, lugar y datos del banco por separado

**Contexto:** el concepto que escribe el banco, el nombre que la persona le da al gasto y el local donde se hizo compartían un solo campo, y se perdían el destinatario, el mensaje, la hora, el medio y el número de operación de las constancias.

**Decisión del propietario:** se guardan por separado. El concepto no se modifica, salvo para corregir una lectura. El gasto siempre tiene un nombre aunque nadie lo escriba. El lugar es opcional y nunca impide registrar.

**Reglas:**

- **Nombre:** si nadie lo escribe, la app propone uno con lo que se compró y el lugar («Almuerzo en La Caleta»), el lugar, el destinatario, el concepto o la fecha, en ese orden. Si la cuenta ya usó dos veces el mismo nombre para ese concepto, propone ese. El gasto recuerda si el nombre fue sugerido.
- **Lugar:** se completa, marcado como sugerido, cuando el concepto coincide con el de gastos anteriores de la misma cuenta. Si solo se parece o es nuevo, se pregunta «¿Fue en…?» y se puede ignorar. Quitarlo impide que se vuelva a proponer en ese gasto.
- **Datos del banco:** concepto, destinatario, mensaje, hora, medio y número de operación. Nunca números de tarjeta o cuenta: la app los oculta y PostgreSQL los rechaza.
- El mismo número de operación, importe y moneda avisa de un posible duplicado aunque cambie la fecha.
- Mover un gasto lleva todo. Cambiar quién pagó quita los datos del banco, que quedan solo en el historial.

**Privacidad y seguridad:** los demás participantes ven el nombre y el lugar. Los datos del banco solo los reciben quien pagó y quien registró el gasto; ni el administrador ni quien lo mueve los leen, y nadie reemplaza lo que no puede leer. Lo decide PostgreSQL en cada respuesta. Al guardar, el borrador los olvida. Lo aprendido sale solo de los gastos propios de cada cuenta, se compara en la app y no se envía a DeepSeek.

**Migración y rollback:** `20261231000004_expense_details.sql` agrega tres columnas y ajusta funciones. A los gastos cuyo nombre ya era un texto del banco se les copia ese texto como concepto; no cambia ningún nombre, importe ni saldo. Se aplica antes de publicar la app. La anterior funciona con ella y conserva estos datos al editar.

## ADR051 — Varias personas pagan un gasto

**Decisión del propietario:** cualquier gasto puede tener varios pagadores, cada uno con lo que puso. Solo lo edita quien lo registró, además del administrador del viaje y de quienes ya podían actuar por esa persona.

**Reglas:**

- Lo que puso cada uno suma exactamente el total. Un gasto con un solo pagador se guarda como siempre y no cambia.
- `payer_id` sigue siendo quien administra el gasto y debe estar entre quienes pagaron. Así los permisos, los datos del banco y las reglas para mover no cambian.
- Cada deuda sale de lo que puso cada uno menos su parte. Se cruzan primero los montos iguales y luego los mayores, para que haya la menor cantidad de pagos. El resultado no depende del orden de los datos y es el mismo en la app y en PostgreSQL.
- El céntimo sobrante es de quien más puso.
- Quien puso dinero no paga por otra persona en ese gasto ni otro paga por él. Pagar por alguien que le debe a varios traslada todas esas deudas juntas.
- Para mover el gasto, todos los pagadores deben participar en el espacio de destino.
- Los datos del banco son los de quien registró el gasto; los demás pagadores no los ven.
- El asistente entiende cuánto puso cada uno. Si no cuadra o no conoce a alguien, lo pregunta. La plantilla Excel conserva un pagador por fila.

**Migración y rollback:** `20261231000005_several_payers.sql` agrega una tabla y ajusta funciones; no cambia gastos ni saldos. Se aplica antes de publicar la app. La versión anterior funciona con ella: conserva los pagadores al editar y rechaza el cambio si el importe o el responsable ya no cuadran.

## ADR052 — Invitar a unirse a un gasto

**Decisión del propietario:** quien registró un gasto puede invitar a otras personas con un enlace o un código QR para que cada una indique su parte: por ítem, por monto o en partes iguales. Nadie está obligado a crear una cuenta. Al guardar, si alguien no está en el espacio, se pregunta si agregarlo, crear un espacio nuevo o guardar el gasto en Personal; ninguna opción viene marcada.

**Reglas:**

- Solo se invita a un gasto propio que aún no está repartido. Mientras el reparto está abierto, el gasto sigue entero a nombre de quien lo registró, no cambia saldos y no se puede editar, anular ni mover.
- La cantidad de personas es opcional y se puede cambiar. Nunca baja de las que ya se unieron.
- Quien tiene la sesión abierta puede unirse con su usuario. Los demás escriben un nombre, y su teléfono los reconoce al volver al enlace.
- Lo que alguien dice que puso cuenta solo cuando quien registró el gasto lo confirma.
- Nada se guarda sin revisión: quien invitó asigna lo que falta, ve el resultado y elige dónde guardarlo. Si alguien cambia algo entre tanto, debe revisarlo de nuevo.
- Si un nombre coincide con un contacto, se pregunta si es la misma persona.
- «Agregar al espacio» solo aparece si quien invitó puede agregar personas. En Personal, los demás ven solo ese gasto.
- Quien no tiene cuenta queda como participante sin acceso. El enlace no crea usuarios: para eso sigue siendo necesaria la invitación personal (ADR042).

**Privacidad y seguridad:** el enlace lleva un código imposible de adivinar en la parte de la dirección que el navegador no envía al servidor. PostgreSQL guarda solo su huella. Vence en 7 días o al guardar o cancelar. Quien lo abre ve únicamente ese gasto, sin datos del banco ni del espacio, y solo su propio aporte y su resultado. Después de guardar, lo siguen viendo solo quienes participaron. Los permisos, límites y totales se validan en PostgreSQL. Las invitaciones se borran 30 días después de cerrarse o vencer.

**Migración y rollback:** `20261231000006_expense_invites.sql` agrega dos tablas, funciones y una protección para los gastos con reparto abierto; no cambia gastos ni saldos. Se aplica antes de publicar la app. La versión anterior funciona con ella, pero no puede cerrar un reparto abierto: esos gastos se vuelven a editar cuando vence la invitación.

## ADR053 — Repartir desde «Editar» un gasto que era solo mío

**Estado:** aprobada por el propietario el 29 de diciembre de 2026.

**Contexto:** un gasto registrado como individual no se podía repartir al editarlo: había que anularlo y volver a ingresarlo, o invitar por enlace (ADR052).

**Decisión:** «Editar» pregunta «¿De quién es el gasto?» en los gastos que pagó quien los edita, dentro de Personal y de los espacios donde no participa nadie más.

- «Repartir con otras personas» pide cuántas son y, si se quiere, sus nombres, igual que al ingresar un gasto. Se reparte en partes iguales, por ítem o con montos, y pueden haber pagado varias.
- En Personal, el gasto se queda ahí. Los demás ven solo ese gasto (ADR044).
- En un espacio donde solo está quien edita, antes de guardar se elige dónde queda: en el mismo espacio con las personas nuevas, en un espacio nuevo o en Personal. Son las opciones y reglas de ADR052 y ninguna viene elegida. Los demás gastos del espacio no cambian.
- Para entrar a un espacio hace falta un nombre. A quien quedó como «Persona 2» solo se le puede repartir en Personal.
- Un gasto repartido de Personal vuelve a ser «Solo mío» mientras nadie haya pagado su parte ni pague la de otra persona. Desde entonces los demás dejan de verlo.
- En los espacios con más participantes, «Editar» no cambia.

**Seguridad:** PostgreSQL decide todo en una sola operación que no se duplica al reintentar: solo quien pagó el gasto, solo si sigue siendo individual y sin invitación abierta, y solo con sus contactos o personas que creó. Agregar a alguien al espacio exige ser su creador u organizador.

**Migración y rollback:** `20261231000007_share_expense.sql` agrega una función y no cambia datos. Se aplica antes de publicar la app. La versión anterior funciona con ella.

## ADR054 — Ocultar los montos de la pantalla inicial

**Pedido del propietario (30 de diciembre de 2026):** poder ocultar los gastos y los saldos de la pantalla inicial, evaluando si con un botón o con uno por sección.

**Decisión:** un solo botón, «Ocultar montos», cubre el gasto del mes, los totales de saldos y el saldo con cada persona. Sirve para que otra persona no vea los montos en la pantalla: con dos botones sería fácil dejar una parte a la vista. Siguen visibles los nombres y quién le debe a quién, y los montos cubiertos tienen siempre el mismo largo.

**Alcance:** solo la pantalla inicial. Abrir un saldo, un espacio o el detalle de gastos muestra sus montos, porque es una acción expresa. Es una comodidad visual, no un control de acceso. La elección se recuerda en el dispositivo, sin guardar montos ni datos de la cuenta. No cambia la API ni la base de datos.

## ADR055 — Registrar una parte del saldo

**Pedido del propietario (30 de diciembre de 2026):** al registrar un cobro o un pago se debe poder ingresar un monto específico o el total de la deuda.

**Decisión:** la ventana ofrece «Todo el saldo», ya elegido, u «Otro monto», que no puede superar el saldo. Aplica a los saldos por persona y a los consolidados de un espacio. Registrar un solo gasto y la liquidación conjunta de la pantalla inicial siguen siendo por el total.

**Reglas:**

- Lo que cada uno pagó por el otro se descuenta siempre completo. El dinero cubre después los gastos más antiguos.
- Un gasto cubierto a medias aparece como «Pagado en parte» con lo que falta, y para corregirlo rige lo mismo que para uno pagado.
- Cada parte es un pago propio en el historial. Quien debía recibirlo puede marcarlo como no recibido sin afectar a los demás.
- La ventana explica el descuento con las dos deudas («te debe», «tú le debes») en lugar de «se consolidarán gastos en cada sentido».

**Seguridad:** PostgreSQL valida que el monto esté entre un céntimo y el saldo revisado, y que ese saldo siga vigente. El reintento de una operación incierta envía el mismo monto y no se duplica.

**Migración y rollback:** `20261231000008_partial_settlements.sql` ajusta tres funciones y no cambia datos. Se aplica antes de publicar la app. La versión anterior funciona con ella y muestra los pagos parciales ya registrados.

## ADR056 — Orden de los gastos por fecha e ingreso

**Pedido del propietario (30 de diciembre de 2026):** ordenar los gastos por la fecha del gasto y, dentro del mismo día, por la fecha y hora en que se ingresaron a la app. Antes, los del mismo día salían sin un orden reconocible.

**Decisión:** lo más reciente primero, con esas dos reglas. La hora del gasto, que solo existe en los que vienen de una constancia del banco, no se considera.

Aplica a los gastos de un espacio, el detalle del mes, la pantalla inicial, los saldos y su desglose. También decide qué gastos cubre primero un pago parcial entre dos personas (ADR055): los de fecha más antigua y, en un mismo día, los ingresados antes.

**Límites:** los pagos consolidados ya registrados se recalculan en cada lectura con su orden interno, que no cambia para no mover saldos liquidados. Los gastos cargados juntos antes de este cambio tienen la misma hora de ingreso y conservan entre ellos un orden arbitrario; los nuevos guardan cada uno la suya.

**Migración y rollback:** `20261231000009_expense_order.sql` agrega dos funciones, ajusta siete consultas y la hora con la que nace un gasto. No cambia datos. Se aplica antes de publicar la app y la versión anterior funciona con ella.

## ADR057 — El enlace para elegir un PIN dura 7 días

**Pedido del propietario (31 de diciembre de 2026):** los enlaces que se envían a los usuarios deben durar 7 días. La invitación de un contacto ya duraba 7; el enlace con el que el administrador permite elegir un PIN duraba 24 horas.

**Decisión:** ambos duran 7 días. El enlace del PIN sigue siendo personal, sirve una vez y generar otro anula el anterior. En contra: si llega a otra persona, tiene más tiempo para usarlo; el administrador puede anularlo generando uno nuevo. No cambian el PIN inicial (3 días) ni el paso de elegir PIN al entrar (15 minutos).

**Migración y rollback:** `20261231000010_pin_link_week.sql` cambia ese plazo en una función. Los enlaces ya creados conservan el suyo. Funciona con la versión anterior de la app.

## ADR058 — Fecha de la liquidación conjunta

**Pedido del propietario (31 de diciembre de 2026):** al confirmar la recepción de un saldo desde la pantalla de inicio faltaba el campo de fecha que sí tienen los pagos de un espacio.

**Decisión:** «Confirmar recepción» muestra «Fecha del pago (opcional)»; vacía, se usa la del registro. Esa fecha aparece en el pago dentro de cada espacio (ADR059). No cambia montos ni el orden en que se aplican las liquidaciones. Un reintento conserva la fecha elegida.

**Migración y rollback:** `20261231000011_settlement_date.sql` agrega una columna opcional y una variante de la función con la fecha. Las liquidaciones anteriores siguen mostrando su día de registro. La versión anterior de la app funciona con ella.

## ADR059 — Movimientos: gastos y pagos en una misma lista

**Pedido del propietario (31 de diciembre de 2026):** los pagos registrados no se veían en los espacios de dos personas ni en el desglose del inicio. La pestaña «Gastos» pasa a ser «Movimientos» y «Saldos» agrupa gastos y pagos. «Ingresar gasto» no cambia. Diseño aprobado antes de construirlo.

**Decisión:**

- **Movimientos** muestra gastos y pagos con un filtro «Todos / Gastos / Pagos». El orden es la fecha del gasto o del pago y luego la fecha y hora de ingreso a la app. «Total de gastos del espacio» solo suma gastos. El inicio, el detalle del mes y Personal siguen llamándose «Gastos».
- Cada persona ve en la lista sus propios pagos; los de todos, solo donde el saldo es consolidado. Es un criterio de presentación: el libro del espacio ya era legible por sus participantes.
- **Saldos** es un estado de cuenta con cada persona: la suma de sus líneas es exactamente el saldo por moneda. Lo pagado ya no se tacha (sustituye a ADR029 en ese punto); un pago no recibido se tacha y no suma. Lo que ningún pago entre las dos personas explica, como una compensación con terceros, queda en una línea aparte.
- Entre dos personas la cuenta está abierta; con más, cada una se despliega. Se ven los cinco últimos movimientos y el resto se resume con su neto.
- El desglose del inicio y «Ver saldados» muestran la misma cuenta por espacio. «Liquidaciones entre espacios» desaparece: esos pagos son una línea «Desde Inicio» y su detalle indica en qué espacios se aplicaron.
- «Marcar como no recibido» sigue en el detalle, con confirmación y con las mismas reglas del servidor.

**Autorización:** el servidor solo entrega la cuenta de quien consulta, en los espacios que comparte con la otra persona, y el detalle de un pago del inicio solo a quien pagó, recibió o lo confirmó.

**Migración y rollback:** `20261231000012_movements.sql` solo agrega lecturas (hora de registro, personas al día y las dos consultas anteriores); no modifica gastos, pagos ni saldos. La versión anterior de la app funciona con ella: basta volver a publicarla.
