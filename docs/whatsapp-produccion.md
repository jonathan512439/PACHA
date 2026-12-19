# WhatsApp para uso real: guía de puesta en marcha

**Para:** quien lidera PACHA y la institución que será titular del número.
**Resultado:** las comunidades escriben a un número de WhatsApp, se registran, reportan por audio y reciben las alertas aunque no hayan escrito ese día.
**Datos de Meta consultados el 18/12/2026.**

## 1. La decisión

**Usar la API oficial de WhatsApp (Cloud API de Meta), con la cuenta a nombre del municipio, la gobernación u otra institución con documentos propios.**

| Opción | Sirve para | Por qué sí o no |
|---|---|---|
| **Cloud API de Meta, directo** | **Uso real** | Oficial, sin servidor propio ni intermediario. El código de PACHA ya la usa |
| Cloud API con un proveedor (360dialog, Twilio…) | Si la institución no logra el alta directa | Es la misma API con ayuda para el alta, pero suma su tarifa y hay que adaptar el envío |
| whapi.cloud u otros «por QR» | Solo demostraciones | No es oficial: conecta el número como si fuera WhatsApp Web, y WhatsApp puede bloquearlo. No debe cargar alertas de las que depende gente |
| App WhatsApp Business del celular | Atención a mano | No permite automatizar ni conectar el bot |

## 2. La cuenta actual

Estado consultado en la API de Meta el 18/12/2026: la cuenta figura **activa y aprobada**, y ya no informa el bloqueo del 22/11 (error 131031). Aun así **no puede enviar**, por tres motivos que se pueden resolver:

| Qué falta | Dónde se resuelve |
|---|---|
| Método de pago (141006) | *Billing Hub* de Meta |
| Nombre legal, país y sitio web del negocio (131000) | *Meta Business Suite › Configuración › Información del negocio* |
| Verificación del negocio (141010): Meta pidió más datos | *Configuración del negocio › Centro de seguridad* |

Además usa el **número de prueba** de Meta, que solo escribe a 5 teléfonos registrados. Para uso real hace falta un número propio.

**Dos caminos:**
1. **Recomendado: que la institución cree su propio portafolio**, con su nombre, su web y sus documentos. Es quien de verdad envía los avisos, la verificación es más simple y puede acceder a la tarifa para gobiernos. Nadie debe presentarse como una institución sin su autorización escrita.
2. **Completar la cuenta actual**, si el equipo tiene una entidad legal con documentos. Si vuelve el 131031, [solo se levanta con una apelación](https://developers.facebook.com/documentation/business-messaging/whatsapp/policy-enforcement) en [Business Support Home](https://business.facebook.com/business-support-home). No conviene abrir otra cuenta del mismo titular para esquivarlo.

## 3. Qué tiene que conseguir la institución

- [ ] Una persona responsable con cuenta de Facebook, que será administradora del portafolio, y una segunda de respaldo.
- [ ] **Un número nuevo**, que no esté en uso en WhatsApp y pueda recibir un SMS o una llamada. Es recomendable un chip móvil a nombre de la institución. Meta [desaconseja las líneas fijas para el SMS](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers).
- [ ] Nombre legal, país y sitio web de la institución, y sus documentos para la verificación.
- [ ] Una tarjeta para la facturación de Meta. Sin ella no se entregan las respuestas que pasen del cupo gratis.
- [ ] El teléfono de una persona que atienda. La [política de WhatsApp](https://business.whatsapp.com/policy) exige que un bot ofrezca una salida hacia una persona, por teléfono, correo u oficina.

## 4. Puesta en marcha (una tarde, más la espera de Meta)

**A. Alta en Meta** (administradora de la institución)
1. En <https://developers.facebook.com/apps>, **Crear app** › caso de uso **Conectarte con los clientes a través de WhatsApp** › elegir o crear el portafolio **de la institución**.
2. En **API Setup**, agregar el número nuevo y confirmarlo con el código. El nombre visible debe ser el de la institución o el del programa, por ejemplo «PACHA – Municipio de Toledo».
3. Anotar el **identificador del número** y el **identificador de la cuenta de WhatsApp**. Son dos números largos distintos.
4. Crear el **token permanente**: *Configuración del negocio* › *Usuarios del sistema* › agregar › asignar la app y la cuenta con control total › generar con los permisos `business_management`, `whatsapp_business_messaging` y `whatsapp_business_management`.

**B. Conectar PACHA** (quien mantiene el sistema)
5. Cargar las variables en Vercel (*Production*) y en el `.env` local. Los valores secretos nunca van al chat ni al repositorio.

   | Variable | Valor |
   |---|---|
   | `WHATSAPP_TOKEN` | token permanente |
   | `WHATSAPP_PHONE_NUMBER_ID` | identificador del número |
   | `WHATSAPP_WABA_ID` | identificador de la cuenta de WhatsApp |
   | `WHATSAPP_APP_SECRET` | *App settings › Basic* |
   | `WHATSAPP_VERIFY_TOKEN` | una clave larga inventada |
   | `WHATSAPP_NUMERO_PUBLICO` | el número con código de país, sin `+`. Activa el QR en `/suscribirse` |
   | `CONTACTO_MUNICIPIO` | lo que responde el bot a «PERSONA», p. ej. `Unidad de Gestión de Riesgos, 5252525` |
   | `WHAPI_TOKEN` | **borrarla**: si existe, los mensajes salen por whapi y no por Meta |
   | `DEMO_FIXTURES` | `off`: sin respuestas de ejemplo |

6. Hacer **Redeploy**. Las variables no se aplican hasta entonces.
7. En Meta, *WhatsApp › Configuration*: URL `https://pacha-lilac.vercel.app/api/webhooks/whatsapp`, el mismo *verify token*, y suscribirse al campo **`messages`**.
8. En la terminal del proyecto:
   ```
   npm run whatsapp -- suscribir     # conecta la app a la cuenta (sin esto no llega ningún mensaje)
   npm run whatsapp -- plantillas    # envía los 4 textos a revisión de Meta
   npm run whatsapp -- revisar       # dice qué falta; no cambia nada
   ```
   La revisión de las plantillas puede tardar [hasta 24 horas](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview).

**C. Probar con 5 personas antes de invitar a nadie**
9. Escribir «Hola», registrarse y mandar un audio: el reporte aparece en el panel.
10. Esperar **más de 24 horas sin escribir** y enviar un simulacro. Tiene que llegar el aviso corto con el botón **Ver qué hacer**; al tocarlo, el texto completo y el audio.
11. En el panel, la alerta debe decir cuántos mensajes confirma WhatsApp como entregados y leídos.
12. Escribir «PERSONA» y «BAJA», y comprobar las dos respuestas.

## 5. Cómo funciona la regla de las 24 horas

WhatsApp deja escribir libremente solo durante las 24 horas siguientes al último mensaje de la persona. Después exige un texto aprobado de antemano (*plantilla*). PACHA elige solo:

- **Escribió hoy:** recibe la alerta completa con su audio.
- **No escribió:** recibe la plantilla corta, con la cita del Senamhi y el botón **Ver qué hacer**. Al tocarlo se abre la conversación y llega todo lo demás.

Las cuatro plantillas (aviso, «¿llegó la entrega?», recomendación y aviso a la técnica) están en `lib/canales/plantillas.ts`. Se piden como **utilidad**: Meta incluye ahí los mensajes solicitados por la persona o [esenciales para su seguridad](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization). Si Meta las clasifica como *marketing*, cuestan unas 6,5 veces más: revisa la categoría con `npm run whatsapp -- revisar` y apela.

## 6. Costos y límites

Bolivia está en la tarifa «Rest of Latin America» de la [lista oficial de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) vigente desde el 1/10/2026:

| Mensaje | Costo por mensaje entregado |
|---|---|
| Lo que escribe la persona | gratis |
| Respuestas del bot | las primeras 1.000 de cada mes, gratis; luego USD 0,0113 |
| Plantilla de utilidad (alertas) | USD 0,0113 |
| Plantilla de marketing | USD 0,0740 |

**Ejemplo:** 500 personas y 3 alertas al mes son 1.500 plantillas, unos **USD 17**. Si todas tocan el botón, cada una recibe dos mensajes más (texto y audio): 3.000 respuestas, 1.000 gratis, unos **USD 23**. Total aproximado: **USD 40 al mes**, más los reportes.

**Para gobiernos y ONG:** Meta [no cobra las respuestas](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing#service-pricing-policy-for-eligible-governments-and-non-profits) a las organizaciones que reconoce como elegibles, hasta el 31/12/2027. Incluye entidades de gobierno y ONG de ayuda en desastres. El ejemplo bajaría a unos USD 17. `npm run whatsapp -- revisar` muestra si la cuenta lo tiene (`PAID_EXEMPT`). Es otra razón para que el titular sea la institución.

**Cuántas personas por día** (fuera de las 24 horas): una cuenta nueva empieza con [250](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits). Con el negocio verificado sube a 2.000, y después a 10.000 y más, de forma automática si la calidad es buena. El límite de 250 alcanza para un piloto pequeño, pero **pide la verificación el primer día**: en la cuenta actual, Meta la marca como uno de los motivos para no dejar enviar.

## 7. Reglas para no perder el número

- Escribir solo a quien se registró. El registro del bot ya pide permiso; no cargar listas de teléfonos a mano.
- Mandar solo avisos oficiales, entregas y recomendaciones pedidas. Nada político ni promocional.
- Respetar BAJA. El bot y el botón **No recibir más** lo hacen solos.
- Revisar la calidad del número cada mes con `npm run whatsapp -- revisar`.
- Mantener **Telegram** y el **comunicado por radio** como respaldo. Si WhatsApp falla o bloquea la cuenta, la alerta tiene que salir igual.

## 8. Si algo falla

| Síntoma o código | Qué significa | Qué hacer |
|---|---|---|
| El bot no responde a nadie | La app no está conectada a la cuenta, o `messages` no está suscrito | `npm run whatsapp -- suscribir` y paso 7 |
| 190 | El token venció | Generar el token permanente y hacer Redeploy |
| 131031 | Cuenta bloqueada | Apelar (sección 2) |
| 131042 o 141006 | Problema con el pago | Revisar la tarjeta en el *Billing Hub* |
| 131047 | Mensaje libre fuera de las 24 horas | No debería pasar: avisar a quien mantiene el sistema |
| 132001 | La plantilla no existe o no está aprobada | `npm run whatsapp -- revisar` |
| 131026 | No se pudo entregar (sin WhatsApp o versión vieja) | Avisar a esa persona por otro medio |
