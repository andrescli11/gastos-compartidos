# Contrato para agentes de desarrollo

Lee `README.md` y todos los documentos de `docs/` antes de implementar. Si existen contradicciones, prevalecen en este orden: requisitos de producto, seguridad y privacidad, datos y liquidación, arquitectura, backlog.

## Misión

Mantener el libro del viaje Adiós Yacolino y la aplicación multi-espacio de gastos personales y compartidos en PEN y USD según ADR033.

## Límites innegociables

- El alta directa de usuarios por un administrador y la creación de espacios están permitidas por ADR033. Una persona también puede crear su usuario con la invitación personal de un contacto (ADR042). El registro público, la recuperación de contraseñas por cuenta propia y las funciones comerciales quedan fuera del alcance.
- Se pueden persistir borradores privados y candidatos temporales para recuperación. No convertirlos en gastos financieros definitivos sin revisión y confirmación explícita.
- No usar números flotantes para dinero.
- No exponer secretos, tokens privados, imágenes bancarias ni datos personales en logs, telemetría o respuestas de error.
- Un participante puede leer los gastos de sus espacios compartidos y solo gestionar gastos donde él es el pagador. Quien creó un espacio puede además actuar por sus participantes sin acceso, y un organizador por los que agregó (ADR034, ADR041). El administrador del viaje puede gestionar Adiós Yacolino. El espacio Personal es accesible únicamente por su propietario.
- Toda autorización se valida en el servidor; ocultar botones en la interfaz no es un control de seguridad.
- No cambiar el modo de liquidación ni el tipo de cambio después del primer pago confirmado, salvo que el administrador anule antes todos los pagos confirmados.
- No realizar cambios destructivos en producción ni ampliar el alcance sin una decisión registrada.

## Forma de trabajo autónoma

- Toma decisiones menores usando los supuestos documentados; no interrumpas al propietario por preferencias reversibles.
- Trabaja en cortes verticales pequeños con criterios de aceptación y pruebas.
- Ejecuta revisión cruzada de producto, seguridad y calidad antes de integrar.
- No declares una fase terminada si no supera sus gates en `docs/07-autonomous-development.md`.
- Registra decisiones arquitectónicas nuevas en `docs/decisions.md`.
- Si falta una credencial o permiso externo, completa todo lo que pueda validarse localmente y reporta un único bloqueo concreto.

## Definición global de terminado

La aplicación debe funcionar en móvil y escritorio, ser accesible con teclado, mantener invariantes monetarias, impedir acceso no autorizado, sobrevivir reintentos sin duplicar datos y desplegarse mediante GitHub, Supabase y Vercel con rollback documentado.
