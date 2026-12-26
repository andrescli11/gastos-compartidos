# Publicación de espacios compartidos (ADR033 y ADR034)

Pasos para llevar las seis migraciones `20261226000000` a `20261226000005` a Supabase real y publicar la app. Usan el editor SQL de Supabase; no requieren conexión directa ni compartir credenciales.

## Generar los archivos

Desde el commit que se va a publicar:

```bash
node scripts/prepare-space-release.mjs /ruta/privada/publicacion
```

Si cambia cualquier migración, volver a generarlos. No editar los archivos a mano.

## Antes de empezar

- CI y revisión independiente aprobados para ese commit exacto.
- Elegir un momento sin uso de la app y avisar al grupo.
- Anotar los saldos de dos o tres personas para compararlos al final.

## Pasos

En Supabase: proyecto `app-gastos-compartidos` → **SQL Editor** → nueva consulta. Pegar el archivo completo y ejecutar **Run**.

1. **`1-comprobar.sql`** (solo lectura). No seguir si alguna fila dice `DETENERSE`. Si «Participantes activos sin PIN activo» no es cero, asignarles PIN en `/administrar/pines`: después de publicar no se puede entrar sin él. Si alguien tiene más de un PIN, ambos seguirán abriendo su cuenta mientras el acceso más reciente siga vigente. Si hay accesos con fecha de vencimiento, resolverlos antes: al vencer, esa persona dejaría de ver el viaje.
2. **`2-respaldo.sql`** (solo lectura). Descargar el resultado con **Export → CSV** y guardarlo en un lugar privado. Contiene nombres e importes; no subirlo a GitHub ni enviarlo por chat. Comprobar que el archivo no está vacío y que incluye `cusco-private-data-v1`. Si el plan ofrece copias en Database → Backups, confirmar además que hay una reciente.
3. **`3-migrar.sql`**. Debe terminar con `LISTO`. Aplica las seis migraciones en una sola transacción. Se cancela, sin cambiar nada, si ya había alguna aplicada, si una función desplegada no es la revisada, si cambia el saldo entre dos personas, si se altera un registro anterior o si un PIN activo quedaría sin cuenta. Ante cualquier error, ejecutar `rollback;` y no reintentar hasta entender la causa.
4. **`4-verificar.sql`** (solo lectura). Las filas 1 a 4 deben decir `OK` y la 5 coincidir con el paso 1. Si alguien tenía dos PIN, la fila 1 dirá `REVISAR` por ese motivo.
5. **Fusionar y publicar** el commit revisado en Vercel, proyecto `gastos-compartidos-preview`, entorno Production. No hay variables nuevas. Hasta entonces la app publicada sigue funcionando con la base migrada.
6. **Probar** con una cuenta de participante y con la del administrador: entrar con PIN, ver Adiós Yacolino en el inicio, comparar los saldos anotados y abrir Administración. No registrar gastos de prueba en el viaje; usar el espacio Personal y anularlos.

## Si algo falla

- **Antes del paso 3 o si se cancela:** no hubo cambios. La app sigue como estaba.
- **Después del paso 3, antes de usar espacios nuevos:** volver a la publicación anterior en Vercel. No revertir la base. Los saldos por correcciones aparecerán como «Pago por conciliar», igual que hoy.
- **Con movimientos en espacios nuevos o liquidaciones entre espacios:** la versión anterior no los muestra. Suspender el uso y corregir hacia adelante.
- **Restaurar el respaldo** reemplaza datos reales y requiere autorización expresa del propietario. El formato se ensaya en CI con datos sintéticos.

Los archivos se ensayaron en PostgreSQL 16 con el esquema de producción versionado y datos sintéticos, incluidos los casos que deben cancelarse. No se ha comprobado el esquema realmente desplegado: eso lo hacen los pasos 1 y 3.
