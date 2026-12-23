import { community } from './i18n-community.ts';

/** Textos de empresas en los grupos, guardados, encuestas, respuestas, comunidades y espacio anónimo (CH125). */
export const social = {
  // ---------- Con quién es un grupo ----------
  'co.with': 'Con', 'co.and': ' y ', 'co.andMore': 'y {n} más',
  'co.onlyMine': 'Solo {org}', 'co.myTeam': 'mi equipo', 'co.yours': 'Grupo tuyo', 'co.about': 'sobre {name}',
  'co.inside': 'interno', 'co.insideHint': 'Solo lo ve tu empresa. {name} no está en este grupo.',
  'co.nobodyYet': 'aún no entra nadie de allá',
  'co.count': 'empresa', 'co.counts': 'empresas',
  'co.shared': 'Entre varias empresas',

  // ---------- Guardados ----------
  'sv.title': 'Guardados', 'sv.save': 'Guardar', 'sv.unsave': 'Quitar de guardados', 'sv.saved': 'Guardado', 'sv.savedIn': 'Guardado en «{name}»', 'sv.removed': 'Quitado de guardados', 'sv.mark': 'Lo tienes guardado',
  'sv.folder': 'Carpeta', 'sv.chooseFolder': 'Elegir carpeta', 'sv.move': 'Mover a carpeta', 'sv.noFolder': 'Sin carpeta', 'sv.newFolder': 'Nueva carpeta', 'sv.folderName': 'Nombre de la carpeta',
  'sv.renameFolder': 'Cambiar nombre', 'sv.deleteFolder': 'Eliminar carpeta', 'sv.deleteFolderConfirm': '¿Eliminar la carpeta «{name}»? Los mensajes siguen guardados, sin carpeta.',
  'sv.intro': 'Solo tú ves lo que guardas y cómo lo ordenas.', 'sv.kinds': 'Qué ver', 'sv.folders': 'Carpetas',
  'sv.all': 'Todo', 'sv.links': 'Enlaces', 'sv.media': 'Fotos y videos', 'sv.files': 'Archivos', 'sv.voice': 'Notas de voz',
  'sv.search': 'Buscar en guardados', 'sv.empty': 'Aún no guardas nada', 'sv.emptyHow': 'Pasa el mouse por un mensaje y toca el marcador. En el celular, mantenlo presionado y elige «Guardar».', 'sv.emptyHowTouch': 'Mantén presionado un mensaje y elige «Guardar».', 'sv.emptyFilter': 'No hay nada guardado aquí.',
  'sv.open': 'Ver en el chat', 'sv.messages': 'Mensajes', 'sv.later': 'Enlaces para después', 'sv.more': 'Ver más', 'sv.readAll': 'Leer todo', 'sv.readLess': 'Ver menos', 'sv.savedOn': 'Guardado {when}',
  // ---------- Encuestas ----------
  'poll.new': 'Encuesta', 'poll.newTitle': 'Nueva encuesta', 'poll.question': 'Pregunta', 'poll.questionHint': '¿Qué quieres preguntar?', 'poll.options': 'Opciones', 'poll.option': 'Opción {n}', 'poll.removeOption': 'Quitar esta opción',
  'poll.multiple': 'Se puede elegir más de una', 'poll.secret': 'Voto secreto', 'poll.secretHint': 'Nadie ve quién votó qué, tampoco tú. El resultado sale al cerrarla, si votaron al menos {n} personas.', 'poll.secretFew': 'Necesita al menos {n} personas en el chat.',
  'poll.must': 'Todos tienen que votar', 'poll.mustHint': 'Quien falte no puede seguir escribiendo en este chat hasta que vote o conteste.',
  'poll.closes': 'Se cierra', 'poll.never': 'Cuando yo la cierre', 'poll.send': 'Enviar encuesta', 'poll.repeated': 'Hay dos opciones iguales', 'poll.closesPast': 'Esa hora ya pasó',
  'poll.one': 'Elige una', 'poll.many': 'Elige una o varias', 'poll.isSecret': 'Voto secreto', 'poll.atClose': 'El resultado sale al cerrar', 'poll.soon': 'El resultado sale enseguida',
  'poll.tooFew': 'Votaron menos de {n} personas: para cuidar el secreto, el resultado no se muestra.', 'poll.noVotes': 'Aún no vota nadie', 'poll.votedOne': 'Votó 1 persona', 'poll.voted': 'Votaron {n} personas',
  'poll.closedAt': 'Cerró {when}', 'poll.closesAt': 'Cierra {when}', 'poll.votesOne': '{n} voto', 'poll.votesMany': '{n} votos', 'poll.best': 'La más votada',
  'poll.seeVotes': 'Ver votos', 'poll.close': 'Cerrar encuesta', 'poll.closeConfirm': '¿Cerrar la encuesta? Nadie más podrá votar ni cambiar su voto.', 'poll.closeFew': '¿Cerrar la encuesta ya? Han votado menos de {n} personas, así que el resultado no se mostraría.', 'poll.votes': 'Votos', 'poll.nobody': 'Nadie',
  // ---------- Confirmar recibido y respuesta obligatoria ----------
  'ask.receipt': 'Pedir que confirmen', 'ask.receiptOne': 'Pedir que confirme', 'ask.answer': 'Exigir respuesta',
  'ask.receiptHint': 'Para seguir escribiendo aquí hay que tocar «Recibido».', 'ask.answerHint': 'Para seguir escribiendo aquí hay que contestar.',
  'ask.onReceipt': 'Pide confirmar recibido', 'ask.onAnswer': 'Exige respuesta', 'ask.always': 'siempre', 'ask.toAll': 'a todo el grupo', 'ask.toOne': 'a {name}', 'ask.toMany': 'a {n} personas', 'ask.off': 'No pedir nada en este mensaje',
  'ask.change': 'Cambiar qué se pide', 'ask.who': '¿A quién se lo pides?', 'ask.whoAll': 'A todo el grupo', 'ask.whoNow': 'Quienes están ahora: {n}', 'ask.done': 'Listo', 'ask.tooMany': 'Hasta {n} personas con nombre propio. Para más, pídeselo a todo el grupo.',
  'ask.sendReceipt': 'Enviar y pedir que confirmen', 'ask.sendAnswer': 'Enviar y exigir respuesta', 'ask.sleeping': '{name} está en su descanso: le llega sin sonar.',
  'ask.dropped': 'El mensaje salió, pero sin pedir que confirmen o respondan: chaggu se está actualizando. Pídelo otra vez en unos minutos.',
  // Lo que ve quien lo pidió, bajo su mensaje.
  'ask.who.wait.receipt': 'Falta que {name} confirme', 'ask.who.wait.answer': 'Falta que {name} responda', 'ask.who.seen.receipt': '{name} lo vio, falta que confirme', 'ask.who.seen.answer': '{name} lo vio, falta que responda',
  'ask.who.one.receipt': '{name} confirmó recibido', 'ask.who.one.answer': '{name} respondió', 'ask.who.one.declined': '{name} no puede responder ahora',
  'ask.wait.receipt': 'Falta que confirme', 'ask.wait.answer': 'Falta que responda', 'ask.seen.receipt': 'Lo vio, falta que confirme', 'ask.seen.answer': 'Lo vio, falta que responda',
  'ask.n.receipt': 'Confirmaron {n} de {total}', 'ask.n.answer': 'Respondieron {n} de {total}', 'ask.all.receipt': 'Confirmaron todos', 'ask.all.answer': 'Respondieron todos',
  'ask.one.receipt': 'Confirmó recibido', 'ask.one.answer': 'Respondió', 'ask.one.declined': 'No puede responder ahora', 'ask.nDeclined': '{n} no puede ahora', 'ask.nDeclinedMany': '{n} no pueden ahora', 'ask.withdrawn': 'Ya no hace falta contestar',
  'ask.asks.receipt': 'Pide confirmar', 'ask.asks.answer': 'Pide respuesta',
  // Lo que ve quien tiene que contestar.
  'ask.confirm': 'Confirmar recibido', 'ask.reply': 'Responder', 'ask.cannot': 'No puedo ahora', 'ask.you.receipt': 'Confirmaste que lo recibiste', 'ask.you.answer': 'Ya respondiste', 'ask.you.declined': 'Avisaste que no puedes ahora', 'ask.vote': 'Vota para responder',
  'ask.bar.receipt': '{name} pide que confirmes que recibiste', 'ask.bar.receipts': 'Te piden confirmar {n} mensajes', 'ask.bar.answer': '{name} necesita tu respuesta para seguir', 'ask.bar.vote': '{name} necesita tu voto para seguir', 'ask.toVote': 'Votar', 'ask.bar.of': '{i} de {n}', 'ask.received': 'Recibido', 'ask.receivedAll': 'Recibí los {n}',
  'ask.placeholder': 'Tu respuesta a {name}…', 'ask.firstConfirm': 'Primero confirma que recibiste el mensaje', 'ask.see': 'Ver el mensaje', 'ask.confirmed': 'Listo, confirmaste', 'ask.sendAsAnswer': 'Enviar como respuesta', 'ask.firstAnswer': 'Primero responde a {name}; después sigues con lo demás', 'ask.isIt': '{name} te acaba de pedir respuesta. Lo que escribiste saldrá como tu respuesta.', 'ask.sendIt': 'Enviar así',
  'ask.isItVoice': '{name} te pidió respuesta mientras grababas. Si la envías, esta nota sale como tu respuesta.',
  'ask.cannotTitle': 'No puedo responder ahora', 'ask.cannotBody': '{name} verá que no puedes ahora y tú podrás seguir escribiendo en este chat.', 'ask.cannotNote': '¿Le dices por qué? (opcional)', 'ask.cannotEx': 'Estoy en una reunión, te confirmo a las 4', 'ask.cannotSend': 'Avisar y seguir',
  // Lista de chats y Hoy.
  'ask.row.receipt': 'Confirma recibido', 'ask.row.answer': 'Te piden respuesta', 'ask.row.vote': 'Falta tu voto', 'ask.stripOne': '1 espera tu respuesta', 'ask.strip': '{n} esperan tu respuesta', 'ask.today': 'Esperan tu respuesta',
  // Quién va en qué.
  'ask.title.receipt': 'Quién confirmó', 'ask.title.answer': 'Quién respondió', 'ask.g.done.receipt': 'Confirmaron', 'ask.g.done.answer': 'Respondieron', 'ask.g.declined': 'No pueden ahora', 'ask.g.seen': 'Lo vieron, falta', 'ask.g.unseen': 'Aún no lo ven',
  'ask.how.button': 'Tocó «Recibido»', 'ask.how.reply': 'Contestó', 'ask.how.reaction': 'Reaccionó al mensaje', 'ask.how.vote': 'Votó', 'ask.how.declined': 'Avisó que no puede ahora', 'ask.seenAt': 'Lo vio {when}', 'ask.sentAt': 'Enviado {when}',
  'ask.remind': 'Recordarles', 'ask.remindOne': 'Recordarle', 'ask.remindOut': '«Recordarles» nombra a {max} personas, que es lo que cabe en un mensaje. Las otras {n} no reciben el aviso.', 'ask.remindOutOne': '«Recordarles» nombra a {max} personas, que es lo que cabe en un mensaje. La otra no recibe el aviso.', 'ask.remindText.receipt': '¿Pueden confirmar que recibieron este mensaje?', 'ask.remindText.answer': '¿Pueden responder este mensaje?', 'ask.withdraw': 'Retirar', 'ask.withdrawConfirm': '¿Retirar la petición? Quienes faltan podrán seguir escribiendo sin contestar.', 'ask.withdrawnDone': 'Petición retirada',
  // Pedir siempre.
  'ask.alwaysTitle': 'Pedir en cada mensaje mío', 'ask.alwaysNone': 'Nada', 'ask.alwaysReceipt': 'Que confirmen recibido', 'ask.alwaysAnswer': 'Que respondan', 'ask.alwaysHint': 'Vale para lo que escribes tú en este chat. Contestar el último mensaje cubre los anteriores.', 'ask.alwaysStop': 'Dejar de pedirlo siempre', 'ask.alwaysStart': 'Pedirlo siempre en este chat',
  // Constancia.
  'proof.open': 'Constancia', 'proof.title.receipt': 'Constancia de recibido', 'proof.title.answer': 'Constancia de respuesta', 'proof.message': 'Mensaje', 'proof.from': 'Quién lo envió', 'proof.chat': 'Chat', 'proof.direct': 'Conversación directa', 'proof.sent': 'Enviado', 'proof.files': 'Archivos adjuntos', 'proof.people': 'A quiénes se envió',
  'proof.seen': 'Lo vio', 'proof.done.receipt': 'Confirmó', 'proof.done.answer': 'Respondió', 'proof.pending': 'Sin confirmar', 'proof.pendingAnswer': 'Sin responder', 'proof.notSeen': 'No consta', 'proof.how': 'Cómo', 'proof.reply': 'Respuesta', 'proof.replyGone': 'La respuesta se borró después.', 'proof.replyChanged': 'La respuesta cambió después de enviarse; la huella es la del texto original.',
  'proof.hash': 'Huella del texto (SHA-256)', 'proof.withdrawn': 'Se retiró la petición', 'proof.made': 'Generada por Chaggu el {when}', 'proof.zone': 'Horas en {zone}', 'proof.save': 'Descargar', 'proof.print': 'Imprimir o PDF', 'proof.copy': 'Copiar', 'proof.copied': 'Constancia copiada',
  'proof.legal': 'Qué demuestra: que el mensaje se envió y quién lo confirmó o lo contestó, con fecha y hora. No demuestra que esté de acuerdo con lo que dice. En Colombia, la Ley 527 de 1999 da valor a los mensajes de datos (arts. 5 y 10) y regula el acuse de recibo (arts. 20 a 22).',
  // Un envío programado que se deshizo, o que no se pudo programar, cuando su caja ya no está a la vista.
  'sched.toDraft': 'Quedó de borrador en {name}',
  // ---------- Entró otra cuenta en otra pestaña ----------
  'tab.other': 'En otra pestaña entró {name}. Aquí se cerró tu sesión para que nada tuyo salga con ese nombre.', 'tab.otherKept': 'Lo que no alcanzó a salir quedó guardado y sale cuando vuelvas a entrar.', 'tab.otherGo': 'Abrir esa cuenta',
  // ---------- Comunidades ----------
  'sys.community.created': 'Comunidad «{name}» creada.', 'cm.kind': 'Comunidad', 'cm.section': 'Comunidades', 'cm.announcements': 'Avisos', 'cm.open': 'Abrir comunidad', 'cm.new': 'Nueva comunidad', 'cm.newGroup': 'Nuevo grupo en la comunidad', 'cm.people': 'Personas',
  // ---------- Espacio anónimo ----------
  'anon.title': 'Anónimos', 'anon.newOne': 'publicación nueva', 'anon.newMany': 'publicaciones nuevas',

  // ---------- Comunidades ----------
  'cm.intro': 'Varios grupos alrededor de un tema, un proyecto o una red de gente: avisos para todos, grupos públicos y privados, y otros donde se escribe sin nombre.',
  'cm.discover': 'Puedes entrar', 'cm.discoverHint': 'Comunidades abiertas de tu empresa.', 'cm.join': 'Entrar', 'cm.joined': 'Ya estás en {name}',
  'cm.empty': 'Aún no estás en ninguna comunidad', 'cm.emptyHow': 'Crea una y comparte el enlace. También puede entrar gente de otras empresas.', 'cm.notFound': 'Esta comunidad ya no está o no tienes acceso.',
  'cm.company': 'empresa', 'cm.companies': 'empresas', 'cm.person': 'persona', 'cm.persons': 'personas', 'cm.group': 'grupo', 'cm.groups': 'grupos', 'cm.all': 'Comunidades', 'cm.options': 'Opciones de la comunidad',
  'cm.announceHint': 'Lo leen todas las personas. Escribe quien administra.', 'cm.joinGroup': 'Unirme', 'cm.openGroup': 'Abrir', 'cm.noGroups': 'Todavía no hay más grupos.', 'cm.noGroupsHow': 'Crea el primero: por tema, por ciudad, por proyecto…',
  'cm.access.announcements': 'Avisos', 'cm.access.everyone': 'Todas las personas',
  'cm.access.everyoneHint': 'Entran solas, también quienes lleguen después.',
  'cm.groupName': 'Nombre del grupo', 'cm.groupNameHint': 'Ej.: Dudas técnicas', 'cm.groupAbout': 'De qué se habla (opcional)', 'cm.groupWho': '¿Quién entra?', 'cm.groupPeople': 'Agregar personas', 'cm.createGroup': 'Crear grupo', 'cm.groupAccess': 'Cambiar quién entra', 'cm.groupInfo': 'Ajustes del grupo',
  'cm.name': 'Nombre', 'cm.nameHint': 'Ej.: Red de egresados', 'cm.about': '¿Para qué es? (opcional)', 'cm.aboutHint': 'Una frase que la explique', 'cm.icon': 'Ícono y color', 'cm.iconLetter': 'La primera letra', 'cm.color': 'Color', 'cm.colorNames': 'Azul, Verde, Violeta, Turquesa, Fucsia, Naranja, Índigo, Rojo',
  'cm.firstGroups': 'Grupos para empezar', 'cm.firstGroupsHint': 'Avisos ya viene incluido. Entran todas las personas y puedes crear más después.', 'cm.groupN': 'Otro grupo',
  'cm.policy': 'Que la gente de {org} la encuentre', 'cm.policyHint': 'Entran sin invitación. Los demás, solo con el enlace.',

  'cm.visible': 'Quienes entran ven el nombre, la foto y la empresa de los demás.', 'cm.create': 'Crear comunidad', 'cm.created': 'Comunidad creada',
  'cm.settings': 'Ajustes de la comunidad', 'cm.membersCreate': 'Cualquiera puede crear grupos', 'cm.membersCreateHint': 'Si no, solo quien administra.', 'cm.save': 'Guardar', 'cm.saved': 'Cambios guardados',
  'cm.words': 'Palabras que no se admiten en los grupos anónimos', 'cm.wordsHint': 'Separadas por comas. Se suman a los insultos y amenazas, que nunca pasan.', 'cm.photo': 'Cambiar foto', 'cm.addPhoto': 'Poner foto', 'cm.photoOff': 'Quitar foto', 'cm.photoFit': 'Ajusta la foto de la comunidad',

  'cm.leave': 'Salir de la comunidad', 'cm.leaveConfirm': '¿Salir de {name}? También sales de sus grupos.', 'cm.left': 'Saliste de {name}', 'cm.archive': 'Cerrar la comunidad', 'cm.archiveConfirm': '¿Cerrar {name}? Sus grupos salen de la lista de todas las personas.', 'cm.leaveBuys': 'Tienes compras vigentes en {name}. Si sales dejas de ver tu entrada y tu comprobante, y no se te devuelve la plata. ¿Salir de todas formas?', 'cm.removeBuys': '{name} tiene una entrada pagada o un pago por confirmar aquí. Dejará de ver su código y su comprobante. ¿Sacar a {name} de todas formas?', 'cm.archiveBuys': 'En {name} hay compras pagadas: nadie volverá a ver su comprobante, ni tú la lista de quién pagó. Si la necesitas, descárgala antes. ¿Cerrar de todas formas?',
  'cm.find': 'Buscar personas', 'cm.nobody': 'Nadie con ese nombre', 'cm.admin': 'Administra', 'cm.makeAdmin': 'Que también administre', 'cm.dropAdmin': 'Que deje de administrar', 'cm.remove': 'Sacar de la comunidad', 'cm.removeConfirm': '¿Sacar a {name} de la comunidad y de sus grupos?',
  'cm.addPeople': 'Agregar personas de {org}', 'cm.addNone': 'Ya está toda la gente de {org}.', 'cm.addOthers': 'A la gente de otras empresas compártele el enlace.', 'cm.addN': 'Agregar',
  'cm.invitedBy': '{name}{org} te invita', 'cm.joinAs': 'Entrarás como {name}. Quienes están en la comunidad verán tu nombre, tu foto y tu empresa.',
  'cm.invite': 'Invitar', 'cm.inviteTitle': 'Invitar a {name}', 'cm.inviteHow': 'Con este enlace entra cualquiera, también de otras empresas. Vence el {when}.', 'cm.inviteForever': 'Con este enlace entra cualquiera, también de otras empresas.', 'cm.copyLink': 'Copiar enlace', 'cm.linkCopied': 'Enlace copiado', 'cm.shareLink': 'Compartir', 'cm.askAdmin': 'Pídele el enlace a quien administra la comunidad.', 'cm.addSearch': 'Buscar en la comunidad', 'cm.allInside': 'Todas las personas de la comunidad ya están en este grupo.', 'cm.notInside': 'Esa persona no está en la comunidad. Invítala con el enlace.', 'cm.notInsideAsk': 'Esa persona no está en la comunidad.',

  // ---------- Espacio anónimo ----------
  'anon.promise': 'Nadie ve quién escribió, tampoco quien administra.', 'anon.prompt': 'Di algo sin que nadie sepa que eres tú', 'anon.how': '¿Qué tan anónimo es?', 'anon.sort': 'Orden', 'anon.sort.hot': 'Lo más movido', 'anon.sort.new': 'Lo nuevo', 'anon.sort.top': 'Lo más votado',
  'anon.tags': 'Tipo', 'anon.tag.question': 'Pregunta', 'anon.tag.idea': 'Idea', 'anon.tag.concern': 'Inquietud', 'anon.tag.thanks': 'Gracias', 'anon.mine': 'Lo mío', 'anon.search': 'Buscar publicaciones',
  'anon.freshOne': 'Ver 1 publicación nueva', 'anon.fresh': 'Ver {n} publicaciones nuevas', 'anon.empty': 'Todavía nadie publica', 'anon.emptyHow': 'Empieza tú con una pregunta o una idea. Nadie verá que fuiste tú.', 'anon.emptyFilter': 'No hay publicaciones así.', 'anon.loadMore': 'Ver más',
  'anon.comment': 'Comentar', 'anon.commentOne': '1 comentario', 'anon.comments': '{n} comentarios', 'anon.up': 'A favor', 'anon.down': 'En contra', 'anon.points': '{n} puntos', 'anon.ownVote': 'Lo que escribiste no lo puedes votar',
  'anon.you': 'Tú', 'anon.youHint': 'Solo tú ves que es tuyo', 'anon.op': 'Publicó', 'anon.pinned': 'Fijada', 'anon.locked': 'Cerrada', 'anon.edited': 'editado', 'anon.now': 'ahora',
  'anon.gone.author': 'Quien la escribió la borró.', 'anon.gone.moderator': 'La quitó quien modera.', 'anon.goneC.author': 'Comentario borrado', 'anon.goneC.moderator': 'Lo quitó quien modera', 'anon.onlyYouSee': 'Solo la ven tú y quien modera.',
  'anon.new': 'Nueva publicación', 'anon.as': 'Sales como', 'anon.oneTime': 'Con un alias solo para esta vez', 'anon.oneTimeHint': 'Nadie podrá juntarla con lo demás que escribes aquí.', 'anon.once': 'Anónimo',
  'anon.titleHint': '¿Qué quieres decir o preguntar?', 'anon.titleLabel': 'Título', 'anon.bodyHint': 'Cuéntalo con calma (opcional)', 'anon.addPoll': 'Agregar encuesta', 'anon.dropPoll': 'Quitar encuesta', 'anon.publish': 'Publicar', 'anon.published': 'Publicada. Nadie ve que fuiste tú.',
  'anon.leakName': 'Escribiste tu nombre: quien lo lea sabrá que eres tú.', 'anon.leakLink': 'Ese enlace dice quién lo hizo. Si es tuyo, quien lo abra sabrá que eres tú.', 'anon.leakContact': 'Aquí no se publican teléfonos ni correos.', 'anon.care': 'Evita nombres, fechas y detalles que solo tú conoces.',
  'anon.commentAs': 'Comenta como {name}', 'anon.reply': 'Responder', 'anon.replyTo': 'Respóndele a {name}', 'anon.send': 'Comentar', 'anon.lockedHint': 'Quien modera cerró esta conversación: se lee, pero no se comenta.', 'anon.noComments': 'Nadie ha comentado. Sé la primera persona.',
  'anon.moreOne': '1 respuesta más', 'anon.more': '{n} respuestas más', 'anon.edit': 'Corregir', 'anon.save': 'Guardar', 'anon.delete': 'Borrar', 'anon.deletePost': '¿Borrar esta publicación para todas las personas?', 'anon.deleteComment': '¿Borrar este comentario?', 'anon.options': 'Más opciones', 'anon.copyLink': 'Copiar enlace', 'anon.back': 'Volver a los grupos anónimos',
  'anon.report': 'Reportar', 'anon.reportTitle': '¿Qué pasa con esto?', 'anon.r.insult': 'Insulta o amenaza', 'anon.r.person': 'Expone a una persona', 'anon.r.false': 'Es falso y hace daño', 'anon.r.other': 'Otra cosa', 'anon.reportNote': 'Cuéntale más a quien modera (opcional)', 'anon.reportSend': 'Enviar reporte', 'anon.reported': 'Gracias. Quien modera lo va a revisar y no verá quién reportó.',
  'anon.mod.pin': 'Fijar arriba', 'anon.mod.unpin': 'Dejar de fijar', 'anon.mod.lock': 'Cerrar comentarios', 'anon.mod.unlock': 'Abrir comentarios', 'anon.mod.remove': 'Quitar', 'anon.mod.restore': 'Volver a mostrar', 'anon.mod.mute': 'Pausar a quien lo escribió', 'anon.mod.pause': 'Pausar', 'anon.mod.mute1': 'Un día', 'anon.mod.mute7': 'Una semana', 'anon.mod.mute30': 'Un mes',
  'anon.mod.muted': 'Listo. No podrá escribir aquí por ese tiempo, y tú no sabrás quién es.', 'anon.mod.dismiss': 'Está bien así', 'anon.reports': 'Reportes', 'anon.reportsOne': '1 reporte por revisar', 'anon.reportsMany': '{n} reportes por revisar', 'anon.reportsNone': 'No queda nada por revisar.', 'anon.report.gone': 'Quien lo escribió ya lo borró. Puedes pausar ese alias.', 'anon.see': 'Ver',
  'anon.mutedUntil': 'Quien modera pausó tu participación hasta el {when}. Puedes leer y votar.',
  'anon.missingOne': 'Falta 1 persona para abrirlo', 'anon.missing': 'Faltan {n} personas para abrirlo', 'anon.missingWhy': 'Con menos de {n} sería fácil adivinar quién escribió.',
  'anon.off': 'Un espacio para lo que cuesta decir con nombre propio', 'anon.offWhy': 'La gente pregunta, propone y vota sin que nadie vea quién fue. Tú moderas sin saber quién escribió.', 'anon.turnOn': 'Crear grupo anónimo', 'anon.offMember': 'Esta comunidad no tiene grupos anónimos.',
  'anon.how1': 'Nadie de la comunidad ve quién escribió, tampoco quien la administra. Solo se ve un alias.', 'anon.how2': 'Tienes un alias fijo en cada grupo y distinto en los demás: nadie puede juntar lo que dices en uno con lo que dices en otro. Si escoges uno solo para esta vez, tampoco se junta con lo demás que escribes en ese grupo.',
  'anon.how3': 'Quien modera puede quitar algo o pausar un alias sin saber de quién es; la pausa vale para todos los alias que uses en ese grupo. Si reportan algo tuyo, queda una copia hasta que lo revisen, aunque lo borres. Los votos y los reportes también son anónimos.', 'anon.how4': 'No es anonimato absoluto: junto a lo que escribes se guarda una huella cifrada, y quien opera los servidores de chaggu y tiene la clave podría comprobar de quién es.', 'anon.how5': 'Lo que más delata es lo que cuentas y cuándo. Evita nombres, fechas y detalles que solo tú conoces, y no escribas con tu nombre justo antes o después.', 'anon.howOk': 'Entendido',
  ...community,
};
