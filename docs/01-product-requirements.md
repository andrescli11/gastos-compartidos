# Requisitos de producto

La ampliación a espacios personales y compartidos, acceso por PIN y liquidación conjunta está definida en [ADR033](decisions.md#adr033--espacios-personales-y-compartidos). Las secciones siguientes describen el origen y los recorridos del libro del viaje.

## 1. Contexto y objetivo

Un grupo fijo regresó de un viaje a Cusco por la despedida de solteros de Yácole. Varias personas pagaron gastos diferentes y cada gasto puede corresponder a un subconjunto distinto del grupo.

El MVP debe permitir registrar esos gastos con la menor fricción posible, verificar los importes y repartos, entender quién debe a quién y cerrar las cuentas con pocas transferencias. El éxito se mide por completar el cuadre real de este viaje, no por preparar un producto comercial reutilizable.

## 2. Usuarios y acceso

### Participante

Accede con su usuario o celular y su PIN ([ADR042](decisions.md#adr042--usuarios-contactos-e-invitaciones)).

Puede:

- Leer todos los gastos, repartos, comprobantes autorizados, balances y pagos del viaje.
- Crear, editar y eliminar únicamente gastos donde él figura como pagador.
- Importar sus propios gastos de forma manual, masiva, desde Excel/CSV o desde imágenes.
- Registrar pagos que él realiza o cobros que recibe, que nacen confirmados; indicar que no recibió un pago para reabrir su saldo.

No puede cambiar el pagador de un gasto propio ni modificar gastos pagados por otra persona.

### Administrador

Accede mediante un enlace administrativo independiente. Puede gestionar todos los gastos, asignar pagadores, revocar enlaces, corregir datos, elegir el modo de liquidación y anular pagos mediante acciones auditadas.

## 3. Alcance funcional

### 3.1 Consulta

- Resumen separado de PEN y USD.
- Lista completa de gastos con búsqueda y filtros por pagador, moneda y fecha.
- Detalle de importe, moneda, fecha, nombre, lugar, pagador, fuente y reparto.
- Vista de la participación y saldo de la persona que consulta.

### 3.2 Registro individual

Campos mínimos: fecha, importe, moneda, uno o más pagadores (ADR051) y uno o más participantes beneficiarios. El nombre se sugiere si nadie lo escribe y el lugar es opcional (ADR050).

- Monedas admitidas: PEN y USD.
- El reparto es igual por defecto.
- Se permiten importes personalizados como excepción.
- El pagador puede estar o no dentro del reparto.
- Antes de guardar se muestra el reparto exacto al centavo.
- El formulario ofrece «Agregar» y «Cancelar». «Agregar» abre un modal con el resumen y las acciones «Confirmar» y «Cancelar», sin otro checkbox de confirmación. Solo «Confirmar» registra gastos.

### 3.3 Registro masivo

- Tabla editable con varias filas.
- Pegado de datos tabulares.
- Validación y errores por fila.
- Confirmación de todas las filas válidas seleccionadas en una operación idempotente.

### 3.4 Importación

- Excel y CSV.
- Capturas con uno o varios movimientos bancarios.
- Fotografías de boletas o comprobantes.
- La IA produce candidatos, no gastos definitivos.
- Una previsualización permite corregir, seleccionar o descartar cada candidato.
- Se muestran campos inciertos, advertencias, exclusiones y posibles duplicados.
- No hay un flujo visible para guardar, recuperar ni recargar borradores. La preparación privada temporal del servidor valida versiones, advertencias y duplicados antes del modal; ninguna fila se convierte en gasto financiero antes de la confirmación explícita.

### 3.5 Cuadre

- Vista por gasto: obligaciones originadas por cada gasto.
- Vista neta separada por moneda.
- Plan de transferencias reducido y determinista.
- Opción administrativa para consolidar USD a PEN usando un tipo de cambio acordado y visible.
- Un card por compañero con ambos sentidos, historial y saldo neto por moneda. Gastos propios con signo positivo, partes que se deben con signo negativo; los pagados siguen visibles y cada pago es una línea más, de modo que la suma es el saldo (ADR059).
- Un CTA por moneda con saldo pendiente: registrar el pago o cobro neto. La compensación entre deudas queda registrada con el efectivo real, sin crear transferencias ficticias. Monedas sin saldo no muestran total ni CTA de pago cero; deudas recíprocas iguales permiten compensar explícitamente.
- Registro mediante modal de pagos/cobros confirmados, con fecha opcional (por defecto el día de registro en Lima). El detalle muestra fecha del gasto y del pago.
- El receptor o administrador puede indicar «Marcar como no recibido», con confirmación: conserva historial, reabre el importe y muestra el pago tachado, «No recibido». En liquidaciones netas revierte el evento vinculado de forma atómica. Los estados pendientes anteriores se conservan hasta resolución explícita.

## 4. Reglas de negocio

1. El importe debe ser positivo y expresarse con dos decimales como máximo.
2. Todo gasto tiene exactamente una moneda: PEN o USD.
3. Todo gasto tiene exactamente un pagador y al menos un beneficiario.
4. Las partes deben sumar exactamente el importe del gasto.
5. Quienes consumieron lo mismo pagan lo mismo siempre que sea posible; la diferencia de céntimos se asigna de manera determinista y visible (ADR045).
6. Cada beneficiario debe recibir al menos un céntimo. Si el importe en céntimos es menor que el número de beneficiarios, se debe reducir la selección o usar un gasto distinto; no se crean partes de cero.
7. Un participante solo gestiona gastos cuyo `payer` es él; el administrador gestiona cualquiera.
8. Los pagos pendientes no modifican saldos. Solo los pagos confirmados lo hacen.
9. Antes del primer pago confirmado, el administrador elige liquidación separada por moneda o consolidada a PEN.
10. Tras el primer pago confirmado, el modo y el tipo de cambio quedan bloqueados. Para cambiarlos, el administrador debe anular primero todos los pagos confirmados.
11. Las sugerencias de transferencia son derivadas; los saldos se recalculan desde gastos y pagos confirmados.
12. Editar o eliminar un gasto después de pagos confirmados conserva historial y puede originar nuevos saldos.
13. Una persona puede pagar, solo en nombre propio, la parte completa que otra debe de un gasto: se la prestan («Me lo debe») o la invitan («Yo invito»). Se puede deshacer mientras no se haya liquidado (ADR046).
14. Quien puede editar un gasto puede moverlo a otro de sus espacios, solo o con otros, mientras ninguna parte se haya liquidado. Quien falte allí se agrega solo si quien mueve lo confirma y tiene permiso; el espacio de origen conserva el gasto anulado en su historial (ADR047).

## 5. Recorridos principales

### Registrar un gasto

Ingresar → dashboard → «Ingresar gastos» → elegir «Manual» o «Asistente IA» → completar uno o varios gastos y su reparto → «Revisar y agregar» → modal → «Confirmar» → ver resultado. «Cancelar» en el modal conserva los campos; la X cierra el panel sin registrar gastos nuevos y pide confirmación si hay cambios.

### Importar gastos

Abrir enlace → dashboard → «Ingresar gastos» → «Manual» → descargar la plantilla y subirla llena, o adjuntar cualquier archivo al «Asistente IA» → revisar candidatos junto a su evidencia → corregir y asignar beneficiarios → confirmar selección → ver resultado por fila y totales PEN/USD.

### Gasto de Personal repartido con otras personas

Dashboard → «Ingresar gasto» → Personal → «Repartir con otras personas» → indicar cuántas son, con nombres opcionales (contactos o personas nuevas) → completar el gasto → «Revisar y agregar» → «Confirmar». Queda en el Personal de cada participante con usuario, con su parte y su saldo. También se puede copiar un resumen, o guardar solo la parte propia. Reglas y privacidad en ADR044.

### Repartir después un gasto que era solo mío

«Editar» → «Repartir con otras personas» → indicar cuántas son y, si se quiere, sus nombres → elegir el reparto → revisar → confirmar. En un espacio donde no hay nadie más, antes de confirmar se elige si se agregan al espacio, se crea uno nuevo o el gasto pasa a Personal. Un gasto repartido de Personal puede volver a «Solo mío» mientras nadie haya pagado su parte ([ADR053](decisions.md#adr053--repartir-desde-editar-un-gasto-que-era-solo-mío)).

### Invitar a unirse a un gasto

Registrar el gasto → «Invitar a unirse» → elegir por ítem, por monto o partes iguales y, si se sabe, cuántas personas son → compartir el enlace o el QR → cada persona indica su parte, con o sin usuario → quien registró el gasto confirma lo que otros pusieron, asigna lo que falta y revisa → si alguien no está en el espacio, elige dónde guardarlo → «Guardar reparto». Reglas y privacidad en ADR052.

### Liquidar el viaje

Revisar gastos → resolver advertencias → elegir modo de liquidación → si aplica, definir tipo de cambio → generar plan → realizar pagos fuera de la aplicación → registrar y confirmar pagos → alcanzar saldos cero.

## 6. Estados y errores obligatorios

- Viaje sin gastos.
- Enlace inválido o revocado sin revelar datos.
- Archivo incompatible, corrupto, protegido o demasiado grande.
- Extracción en progreso, parcial, fallida o reintentable.
- Campos obligatorios ausentes o ambiguos.
- Reparto que no cuadra al centavo.
- Posible duplicado, con opción explícita de conservar ambos.
- Conflicto por edición concurrente.
- Cambio de datos con pagos ya confirmados.
- Reintento de una operación ya completada sin duplicar registros.

## 7. Criterios de éxito

- Todos los gastos reales del viaje pueden registrarse sin trabajo manual externo de consolidación.
- La suma de balances es cero por moneda antes de aplicar pagos.
- Todos los usuarios pueden explicar el origen de su saldo desde gastos concretos.
- El plan de liquidación lleva los saldos a cero y no contiene ciclos innecesarios.
- Ningún usuario modifica gastos ajenos mediante interfaz o llamadas directas.
- Las importaciones pueden preparar datos privados temporales para validar la confirmación, pero no ofrecen guardado/recuperación de borradores ni registran gastos financieros no confirmados.
- Los reintentos no crean duplicados.

## 8. Fuera de alcance

- Creación o administración de otros viajes.
- Registro público de usuarios, contraseñas o recuperación de cuenta por cuenta propia.
- Aplicaciones nativas.
- Integración bancaria o ejecución de pagos.
- Tipos de cambio en vivo.
- Notificaciones, mensajería entre participantes, presupuestos o analítica comercial. El chat con el asistente para ingresar gastos sí está incluido (ADR036).
- Repartos por porcentajes o ponderaciones; los repartos personalizados se expresan como importes.
- Edición colaborativa en tiempo real.

## 9. Insumos todavía pendientes

- Lista definitiva de participantes y nombres visibles.
- Fecha inicial y final del viaje para advertencias de importación.
- Muestras autorizadas o sintéticas de Excel, capturas y boletas.
- Decisión final del grupo sobre liquidación separada o consolidada; puede tomarse en la propia aplicación antes del primer pago.
