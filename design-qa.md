# Gastos: reparto desplegable — verificación visual

## Evidencia

- Fuente aprobada: `/workspace/generated_images/exec-6237f14a-992f-4ccd-8721-1735b5b67b1c.png` (1487 × 1058 px).
- Implementación: `/workspace/exports/repartos-qa/gastos-1440.png`, ruta `/gastos`, viewport CSS 1440 × 1024, deviceScaleFactor 1, captura de página completa.
- Comparación conjunta: `/workspace/exports/repartos-qa/comparison-final.png`. Ambas imágenes se normalizan proporcionalmente a 720 px de ancho, sin deformar ni recortar el contenido. La página implementada puede extenderse verticalmente: las acciones conservan áreas de 44 px.
- Vistas adicionales: `gastos-900.png`, `gastos-390.png` y `gastos-320.png` en el mismo directorio, viewport de 1024 px de alto y densidad 1.
- Estado: sesión participante, Gastos activo, filtros cerrados, diez filas, dos repartos abiertos y ocho cerrados. Las capturas privadas permanecen fuera de Git.
- Revisión de detalle: textos, encabezados de los siete participantes y valores se inspeccionan en la captura desktop sin reducir; en móvil se comprueba la lista de reparto y los controles en la captura de 320 px.

## Historial de comparación

1. Primera comparación conjunta: `comparison.png`. P2: tipografía de tabla demasiado pequeña y filas con espacio vertical adicional. Se aumentó de 14 a 16 px y se retiró el padding vertical de las celdas principales, conservando los controles de 44 px. Se trasladó la leyenda al pie y se retiró el footer anterior que no figuraba en el diseño.
2. Comparación posterior: `comparison-final.png`, más recapturas desktop/móvil. Resueltos los desajustes de lectura y ritmo. La leyenda del pie usa texto simple, sin heredar la presentación de los totales.

## Superficies verificadas

- **Tipografía:** Georgia regular para marca; Arial para interfaz. Tabla 16 px, título 28 px sin negrita fuerte, acciones y etiquetas de menor jerarquía. En móvil nombres de gasto de 16 px y peso 500.
- **Espacio y estructura:** columna Reparto primero, flechas centradas, subtabla inmediatamente bajo su gasto y a todo el ancho. Selector de vistas y registro se mantienen en el encabezado fijo. Totales al pie. Las diferencias menores de altura frente a la imagen generada mantienen las áreas de interacción accesibles.
- **Color:** fondo crema, texto verde oscuro, divisores suaves y fondo claro de reparto. Columna propia resaltada; identificación adicional «tú» para lectores de pantalla.
- **Imagen:** se conserva el retrato suministrado de la app, con fondo negro y máscara circular. La aproximación del retrato en el mock no sustituye el archivo aprobado. Iconos Phosphor, sin imitaciones CSS ni glifos.
- **Contenido:** Mostrar repartos/Ocultar repartos, Reparto, Pagado por, monedas originales y guion de no participación. Sin Origen, KPI personales ni modal de reparto. Buscar por descripción dentro del campo; filtros cerrados al entrar.

## Comprobaciones funcionales

Expansión individual por teclado, control general en estado mixto/abierto/cerrado, conservación de selección al filtrar, siete participantes, PEN/USD y céntimos exactos, área de toque mínima de 44 px, acciones autorizadas y ausencia de escritura al consultar reparto. Recorrido de edición y modal de alta conservados. Capturas a 1440/900/390/320 px: sin desbordamiento del documento ni errores de página. La subtabla puede desplazarse dentro de su región en laptops estrechas.

## Hallazgos y limitaciones

Sin P0/P1/P2 pendientes en la tabla. La evidencia local utiliza respuestas privadas interceptadas; no requiere otra base ni escribe movimientos en Supabase. El despliegue mantiene sus gates de CI y revisión independiente. Esta entrega no incluye la consolidación financiera del grupo en curso.

final result: passed
