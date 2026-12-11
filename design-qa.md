# Saldos: Por persona y Consolidado — verificación visual

## Evidencia

- Fuente Consolidado: `/workspace/generated_images/exec-9beb50b4-affd-4dc4-99dd-858dddb470b7.png`, 1586 × 992 px.
- Fuente Por persona: `/workspace/generated_images/exec-376d1c71-e4c1-4b8e-b572-ad9610b07e20.png`, 1105 × 1424 px.
- Implementación: `/workspace/exports/consolidado-qa/`, capturas `consolidado-1586.png` y `por-persona-abierto-1105.png`. Viewports CSS iguales a cada fuente y deviceScaleFactor 1.
- Comparaciones conjuntas: `comparison-group-final.png` y `comparison-person-final.png`, ambas fuentes e implementación escaladas proporcionalmente al mismo ancho de presentación. Se inspeccionan también originales sin reducir.
- Recapturas: 1440/900/390/320 px, alto 1024 px, densidad 1; 1105 y 1586 conservan el alto de su fuente. Estados cerrado y con Andrés desplegado, misma sesión participante y moneda que la referencia.
- La consulta privada de solo lectura, versión 28, alimenta respuestas interceptadas del navegador. El capturador prohíbe escrituras. Datos, imágenes y respuestas permanecen fuera de Git; no se creó otra base.

## Historial de comparación

1. P2: flecha duplicada al expandir por reglas CSS antiguas; eliminados los glifos heredados, conservando el icono Phosphor.
2. P2: historial repetido y espacio vertical excesivo en el card abierto. Se compactaron las celdas y se agrupó el historial bajo un desplegable independiente. Los pendientes anteriores mantienen ese historial abierto para su resolución.
3. P2: «Saldado» heredaba una etiqueta de estado extensa. Se reemplazó por texto «Sin saldo pendiente», con jerarquía secundaria.
4. Comparación final y recapturas: resueltos los hallazgos. No hay modal accidental en el estado de card abierto. Se conserva el área de interacción de 44 px.

## Superficies verificadas

- **Tipografía:** Georgia regular para la marca; Arial 14–16 px para interfaz, título 28 px y pesos 400/500 para evitar competencia visual. Importes y nombres no usan negritas pesadas. Los diseños generados tenían algunos pesos mayores; prevalece la petición de reducir el peso visual.
- **Estructura:** cards completos por persona; detalle firmado y gastos pagados tachados; totales personales al pie. Consolidado sitúa tabla y Pagos consolidados en paralelo en laptop, apilados en móvil. La tabla tiene desplazamiento interno en pantallas estrechas; el documento no se desborda. Header fijo, vistas y registro separados.
- **Color:** crema, verde oscuro y bordes suaves; identificación propia, pendiente y pagado con texto adicional, sin depender solo del color.
- **Activos:** retrato original aprobado, fondo negro y recorte circular; iconos Phosphor. No se sustituye el logo por la aproximación generada de las referencias.
- **Contenido:** Por persona / Consolidado, Resumen de saldos, Saldos pendientes antes de consolidar, Por cobrar / Por pagar / Saldo final y Pagos consolidados. Dos controles de detalle por fila cuando existen importes. Sin sección duplicada de cuentas originales. Fecha de pago opcional y detalle de fuentes revisadas.

## Comprobaciones funcionales

202 casos Playwright de escritorio/móvil aprobados tras los ajustes: navegación y URL, autorización de CTA, desglose accesible por teclado, monedas, revisión antes de escribir, registro y rechazo, ciclos sin efectivo, recuperación incierta e interacción de gastos/repartos. Las pruebas HTTP y PostgreSQL reales y la revisión financiera independiente mantienen su gate separado antes de producción.

Capturas en seis anchos sin desbordamiento del documento ni errores de página/consola. En móvil los gastos del card se adaptan a filas etiquetadas y el resumen consolidado se desplaza dentro de su región. El historial plegado mantiene acceso a pagos anteriores sin duplicar el bloque principal.

## Hallazgos y límites

Sin P0/P1/P2 visuales pendientes. Una edición real posterior a la referencia cambia un importe USD; la implementación refleja la consulta actual, sin fijar cantidades de la imagen. Las capturas verifican la interfaz local con lecturas interceptadas; no demuestran una escritura en producción. Los gates remotos, la revisión independiente y la migración respaldada se documentan en `docs/17-release-verification.md` y en el PR de publicación.

final result: passed
