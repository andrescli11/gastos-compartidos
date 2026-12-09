# Encabezado y registro de gastos — revisión de diseño

final result: passed

## Fuentes y estado

- Referencia visual: `/workspace/generated_images/exec-57d58fa3-ff46-4fd4-b6de-f6696371700c.png`, 2172 × 724 px. Se aplican las modificaciones posteriores explícitas del propietario: logo 25 % menor con máscara circular y fondo negro; Saldos a la izquierda y seleccionado inicialmente; Gastos a la derecha.
- Captura desktop: `/workspace/exports/header-qa/saldos-1440.png`, 1440 × 900 px; encabezado aislado `header-1440.png`, 1440 × 133 px. Chromium real, viewport CSS1440 × 900, deviceScaleFactor1.
- Evidencia conjunta: `/workspace/exports/header-qa/comparison.png`. Referencia normalizada a1440px de ancho mediante HTML, recortada solo para aislar el encabezado; implementación a su tamaño CSS real. Ambas imágenes visibles en la misma captura de comparación. Se inspeccionó además el encabezado aislado para leer selector, iconos, texto y logo.
- Móvil: capturas `saldos-390.png`, `saldos-320.png`, `header-320.png`, `entry-390.png` y `entry-320.png` en el mismo directorio. Viewports CSS390/320 × 900, densidad1, sin marcos de dispositivo.
- Estado: administrador sintético, Saldos activo, sin gastos; modal inicial en capturas de ingreso. Los fixtures solo interceptan peticiones del navegador local.

## Comparación y correcciones

1. Se conserva la jerarquía de identidad a la izquierda y dos filas a la derecha: usuario/configuración/salir encima; selector y acción separada debajo. Saldos/Gastos tiene estado activo blanco dentro del contenedor verde claro. El nombre y los iconos no compiten en la misma fila del CTA.
2. Tipografía: Georgia para el título, Arial para controles; tamaño adaptable y texto funcional14–16px. El encabezado implementado es deliberadamente más compacto que la imagen generada para respetar la petición previa de reducir paddings y alto. El título desktop conserva protagonismo; controles con objetivos de al menos44px.
3. Colores: fondo `#f6f5ef`, texto `#243d35`, primario `#345c46`, separadores `#d8ddd3`; sin sombras añadidas. Foco visible en enlaces y botones.
4. Imagen: se utiliza el retrato aprobado sobre negro como archivo raster real; máscara circular CSS, proporciones cuadradas, sin placeholder ni recreación mediante SVG. La máscara circular sustituye expresamente el rectángulo de la referencia.
5. Copy: Adiós Yacolino, Saldos, Gastos, Ingresar gastos, Administrador y controles accesibles coinciden con las decisiones del propietario. El contenido real de saldos sustituye el área vacía del mock.
6. Primera captura del formulario mostró un borde exterior alrededor de las tarjetas de gastos que estrechaba los campos en móvil. Se quitó ese contenedor visual, manteniendo una tarjeta por gasto. Las capturas posteriores `entry-390.png` y `entry-1440.png` muestran el espacio recuperado. La comparación posterior no deja P0/P1/P2 abiertos.

## Verificación funcional y límites

164 casos Playwright aprobados en escritorio/móvil; después de los últimos cambios de presentación/router,36 casos focalizados adicionales aprobados. Incluye encabezado persistente, URLs/refresco, orden de vistas, filtros conservados al cerrar modal, descarte, foco, un solo diálogo de confirmación, escritura explícita, actualización del libro, recuperación con la misma clave, expiración global y respuestas antiguas descartadas. Las pruebas existentes incluyen edición/reparto personalizado a320px.

Capturas manuales automatizadas de1440/390/320px: sin desbordamiento y sin `pageerror`. La captura no demuestra por sí sola compatibilidad completa con lectores de pantalla; se utilizan enlaces con `aria-current`, etiquetas y diálogo nativo. No se simularon transferencias ni gastos en producción. Los formularios sin confirmar no sobreviven al refresco; solo las operaciones enviadas de resultado incierto tienen recuperación cifrada.

## Checklist final

- Jerarquía, fuentes, espaciado, paleta, imágenes y copy inspeccionados.
- Composición desktop y adaptación móvil verificadas en navegador real.
- Corrección de contenedor del formulario recapturada y revisada.
- Sin P0/P1/P2 de diseño abiertos. Revisión independiente de código favorable.
