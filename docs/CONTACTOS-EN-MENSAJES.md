# Datos de contacto en mensajes · 14 de diciembre de 2026

> «cuando envie una direccion de correo o un telefono +57 o algo aparezca resaltado e incluso hacer llamadas o enviar correo y demas […] agrega cosas mas interesantes»

La interpretación ocurre al mostrar el texto. Funciona en mensajes enviados, recibidos e históricos de chats directos y grupos sin cambiar el cuerpo, las posiciones de menciones ni el contrato de la API. Las acciones se eligen desde un menú. No se solicita acceso a la agenda ni se envía información a terceros al detectar los datos.

| ID | Criterio para los clientes |
| --- | --- |
| CON-01 | Un correo con alias, como `ana+ventas@example.co`, queda resaltado con su ortografía original. «Redactar correo» prepara un único destinatario en la aplicación del sistema. «Copiar» conserva el alias. |
| CON-02 | El texto conserva espacios y guiones. Para marcar, copiar y abrir WhatsApp, se usa el formato internacional. Se interpreta como colombiano un celular de diez dígitos que empieza por 3 o un fijo de diez dígitos con prefijo regional 60 válido. Otros países requieren indicativo explícito. |
| CON-03 | En web y escritorio se puede copiar el enlace de WhatsApp o descargar una vCard con nombre opcional. En móviles se ofrecen las acciones de contacto del sistema y SMS cuando corresponde. El contacto incluye únicamente el dato seleccionado. |
| CON-04 | Respetar URLs existentes, menciones, código y contenido de una sola vista. Descartar fechas, montos e identificadores rotulados. Un número aislado que coincide con el patrón de un celular puede ser ambiguo. No se consulta su titular ni se valida si usa WhatsApp. |

La apertura depende de las aplicaciones instaladas. Para probar, interceptar los destinos, pegar cada dato copiado y revisar la vCard. Comprobar orden de mensajes, tema activo y navegación sin realizar llamadas, enviar mensajes o guardar contactos reales.
