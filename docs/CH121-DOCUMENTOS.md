# CH121 · Documentos en el chat

18 de diciembre de 2026, Bogotá. [Web](https://app.chaggu.com/) y escritorio 0.3.28 publicados. [Manifiesto con pesos y huellas](https://www.chaggu.com/descargas/latest.json?schema=2).

## CH121-1 · «no le puedo dar zoom out en desktop revisa si pasa en web»

Los dos lectores compartían el límite mínimo de 100 % y recortaban el lado izquierdo al ampliar. El nuevo intervalo manual es 25–300 %. Ajustar centra la página completa. Pulsar el porcentaje restablece el ancho. Se conserva la zona de lectura y la posición relativa de las firmas. El lector y el worker usan la compilación compatible de PDF.js para motores anteriores.

## CH121-2 · «abrir words y exceles nativos tambien bro y poder converttilos a pdf para luego firmarlos»

En adjuntos del chat de Chaggu, el nombre o «Convertir a PDF» abre la vista de impresión de DOC, DOCX, XLS o XLSX de hasta 25 MB. Permite descargar el PDF y firmar una copia que se publica en el hilo tras confirmación. La flecha del adjunto descarga el original. No se editan hojas ni texto. En Excel conviene revisar áreas de impresión, fórmulas y saltos. Las fuentes y la disposición pueden variar. No se convierten enlaces externos, archivos protegidos con contraseña ni elementos de una sola vista.

La API comprueba el acceso antes y después de convertir y al firmar. LibreOffice se ejecuta en un contenedor sin red, sin credenciales, con macros y actualización de enlaces deshabilitadas, límites de memoria y tiempo y perfil temporal. La API conserva en memoria hasta 96 MiB de vistas por un máximo de 30 minutos. Si se pierde la vista, hay que abrir de nuevo el archivo. La huella original de la constancia corresponde al PDF revisado y la referencia de origen apunta al adjunto de Office.

El despliegue necesita la imagen de infra/office y su volumen de socket compartido con la API. Iniciar primero office para inicializar los permisos. Mantener el nombre del contenedor de API y el montaje de certificados del entorno. Evitar regenerar el compose productivo desde la plantilla histórica. No se requiere migración SQL.

## CH121-3 · «abrir pdfs de forma nativa en chaggu eso es importante en mobile analiza por favor»

iOS 4931c66c y Android ef910cb9 amplían los lectores nativos existentes. Se añadió zoom de lectura 50–400 %, se aisló la caché de iOS y se incorporaron en Android Archivos, correo y copias compartidas. Android revalida acceso en cada apertura y necesita conexión. Las dos ramas se subieron sin cambiar tiendas, revisiones, versiones ni grupos. La conversión de Office se entrega en web y escritorio.

## Pruebas y distribución

- API f46048ba sobre la misma base SHA-256 de CH111. Tipos correctos. Pasaron 17 pruebas de firma, con PostgreSQL 16 aislado, S3 simulado y conversor real. Se cubrieron acceso ajeno, archivo inválido, huella incorrecta, reintentos, fallo y reversión. El esquema local de prueba de chat necesitó las dos tablas históricas vacías ya descritas en CH114. No se alteró el esquema productivo.
- Web e546a0c3, empaquetada en e9aac919. 404 pruebas. Chrome 141 abrió y firmó los cuatro formatos desde un chat local. Los bytes descargados y la huella de la firma coincidieron. La web 20261218214459-4s8cfo sustituyó a CH119. Se observó un 502 transitorio al recrear Nginx. Después se verificaron 30 rutas, salud y rechazo de acceso anónimo a la nueva API. Los cuatro formatos pasaron por el conversor desplegado con datos sintéticos. No se firmó ni se escribió en conversaciones reales.
- Escritorio e9aac919, recursos 20261218214503-89xjte. Se verificaron los controles y las marcas con WKWebView y puente simulado, la copia de CH119, las pruebas Rust y la integridad de los paquetes. EXE y MSI siguen sin Authenticode. El MSI pasó instalación y actualización desde 0.3.27 en Wine con WebView2 simulado. Falta Windows nativo. La app y el DMG universales de Mac pasaron firma Developer ID, notarización y Gatekeeper. Se conservó la aplicación abierta. Ambas plataformas anuncian build 328 y mínimo 0. Se comprobaron los enlaces fijos y versionados con SHA-256.
- iPhone 17 simulado, 86 pruebas y revisión visual. Pixel 8 emulado, 36 pruebas unitarias y 6 instrumentadas. Quedan pendientes dispositivos físicos y distribución móvil.

Los comprobantes y las capturas se guardaron en entregas/CH121 del proyecto.
