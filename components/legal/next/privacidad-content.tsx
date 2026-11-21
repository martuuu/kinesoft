import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME } from "@/lib/brand";
import { LEGAL_ENTITY, TERMS_PATH } from "@/lib/legal";
import { hubSettings } from "@/lib/portal-paths";
import { LegalDocument, legalEntityLine, type EntityData, type LegalSection } from "../legal-document";
import s from "../legal-document.module.css";
import { PRIVACY_CONTACT_HREF } from "../legal-constants";
import { AAIP_ACCESS_NOTICE, AAIP_AUTHORITY_NOTICE } from "../privacidad-content";
import { NEXT_SUBPROCESSORS } from "./legal-next";

/**
 * CF6c LEG-TXT (§36 Anexo C, C-LEG2 + P0C-18): Política de privacidad **v2, BORRADOR para el abogado**. No es la
 * vigente: `/privacidad` sigue mostrando el v1 (`components/legal/current.ts`). Este texto se ve solo en la vista previa
 * de Plataforma y, con `LEGAL_NEXT.status = "announced"`, en `/privacidad/proxima`.
 *
 * Cambios mínimos contra el v1 (todo lo demás va igual):
 * - roles: somos responsables de la cuenta del paciente del portal; los datos de la ficha son del consultorio;
 * - datos: perfil, DNI, datos fiscales, domicilios y dispositivos de la cuenta del portal; señas y cargos;
 * - proveedores: servicios de avisos push y YouTube (`NEXT_SUBPROCESSORS`);
 * - retención reescrita a lo que hace el producto (D-CF6-C16): sin «los borramos» a los 90 días ni «12 meses»;
 * - derechos y «Eliminar tu cuenta» con la supresión real (C-SUP1..C-SUP5, P0C-10): qué se borra, qué se conserva y
 *   qué queda;
 * - ejercicios «Solo yo» fuera del alcance del soporte (P0C-18, D-CF6-A11/A21);
 * - cambios: aviso de 15 días y nueva aceptación (C-LEG3/C-LEG4, D-CF6-C14).
 *
 * Igual que el v1: los dos textos AAIP van LITERALES (se importan del v1, una sola fuente), toda cookie del código está
 * declarada (`[CF6-LEG-TXT2]` barre el código como `[LG-2]`) y los anclas que se linkean desde la app (`#derechos`,
 * `#eliminar-cuenta`, `#cookies`) no cambian. Cada frase que depende de una respuesta del abogado lleva
 * `// a-confirmar-abogado A<n>` (A1..A13, `.docs/LEGALES-ABOGADO.md`).
 */

/** Cookies propias y necesarias: las mismas del v1 (el v2 no suma ninguna). `[CF6-LEG-TXT2]` barre el código. */
const COOKIES: { name: string; what: string }[] = [
  { name: "sb-…-auth-token", what: "mantiene tu sesión iniciada." },
  { name: "kine_session_mode", what: "recuerda si elegiste mantener la sesión abierta en este dispositivo." },
  { name: "kine_idle", what: "cierra la sesión después de un rato sin uso." },
  { name: "kine_tenant", what: "recuerda qué consultorio tenés abierto, si trabajás en más de uno." },
  { name: "kine_2fa", what: "confirma que pasaste la verificación en dos pasos." },
  { name: "kine_stepup", what: "confirma que volviste a verificar tu identidad antes de una acción sensible." },
  { name: "kine_support", what: "marca un acceso de soporte autorizado (solo la usa el equipo de soporte)." },
  { name: "kine_platform_reauth", what: "verificación extra del equipo que administra la plataforma." },
  { name: "kine_mp_oauth", what: "protege la conexión de una cuenta de Mercado Pago; se borra al terminar." },
  // claim-ok: lib/whatsapp/crypto.ts:117 (la cookie la firma `startWhatsAppConnect`)
  { name: "kine_wa_signup", what: "protege la conexión de un número de WhatsApp Business; se borra al terminar." },
  { name: "kine_tv", what: "identifica una pantalla de sala de espera vinculada al consultorio." },
  { name: "ks_recovery", what: "permite usar una sola vez el link para restablecer tu contraseña." },
  // claim-ok: lib/web-push-types.ts PUSH_SUB_COOKIE (la setea savePushSubscription, la borra el sign-out)
  { name: "ks_push_sub", what: "recuerda qué dispositivo activó los avisos, para borrarlo cuando cerrás sesión." },
  // claim-ok: lib/ui-tier.ts UI_COOKIE (MB2 · C-MB2-TIER)
  { name: "ks_ui", what: "recuerda cómo preferís ver la app en este dispositivo: barra inferior, menú y diseño tablet." },
  // claim-ok: lib/booking-manage-token.ts BOOKING_MANAGE_COOKIE (C-PP4) y lib/portal-claim-token.ts PORTAL_CLAIM_COOKIE (C-PP3)
  { name: "ks_bm", what: "te deja ver y gestionar un turno desde el link del mail sin iniciar sesión; vale solo para ese turno y dura una hora." },
  { name: "ks_claim", what: "después de sacar un turno online, te deja sumarlo a tu cuenta del portal; dura dos horas y se borra al usarla." },
];

const FORM_LINK = (
  <Link href={PRIVACY_CONTACT_HREF} prefetch={false}>
    el formulario de privacidad
  </Link>
);

function sections(entity: EntityData): LegalSection[] {
  const operator = legalEntityLine(entity);
  return [
    {
      id: "quienes-somos",
      title: "Quiénes somos",
      content: (
        <>
          <p>
            {BRAND_NAME} es un sistema en línea para consultorios de kinesiología, osteopatía y otras disciplinas de
            salud: agenda y turnos, pacientes, historia clínica, planes de tratamiento y cobros. Incluye un portal de
            pacientes, donde cada paciente puede sacar y gestionar sus turnos, pagar y ver lo que su consultorio le
            comparte.
            {operator && ` ${operator}.`}
          </p>
          <p>
            En esta política, «nosotros» es {BRAND_NAME}; «el consultorio» es quien contrata el servicio (su Titular y su
            equipo), y «paciente» es cada persona que el consultorio atiende.
          </p>
        </>
      ),
    },
    {
      id: "roles",
      title: "Quién es responsable de cada dato",
      content: (
        <>
          <p>Hay tres situaciones distintas:</p>
          <ul>
            <li>
              <strong>Datos de los pacientes que carga el consultorio</strong> (la ficha, los turnos, la historia clínica
              y los cobros). El responsable es cada consultorio: decide qué carga y para qué. Nosotros los tratamos solo
              por cuenta del consultorio y siguiendo sus instrucciones, como prestadores de un servicio de tratamiento de
              datos (Ley 25.326, art. 25). Entre esas instrucciones está la de suprimir, a pedido del paciente, las
              fichas sin historia clínica ni registros de cobro (ver los{" "}
              {/* // a-confirmar-abogado A1: la instrucción permanente del consultorio (Términos v2, «Datos de pacientes») */}
              <Link href={TERMS_PATH} prefetch={false}>
                Términos y condiciones
              </Link>
              ). No los usamos para otros fines, no los vendemos ni los cedemos a nadie.
            </li>
            <li>
              <strong>Tu cuenta del portal de pacientes</strong> (tu perfil, tus domicilios, tus datos de facturación y
              los dispositivos donde activaste avisos). La creás vos y te sirve en todos tus consultorios: el responsable
              somos nosotros.
            </li>
            <li>
              <strong>Datos de tu cuenta del equipo de un consultorio y de contacto</strong> (tu nombre, email, teléfono,
              los datos del consultorio para la suscripción y lo que nos escribís en un ticket). El responsable somos
              nosotros.
            </li>
          </ul>
        </>
      ),
    },
    {
      id: "datos",
      title: "Qué datos tratamos",
      content: (
        <ul>
          <li>
            <strong>Cuenta del equipo:</strong> nombre, email, teléfono, contraseña (guardada cifrada, nunca en texto) y,
            si la activás, la verificación en dos pasos.
          </li>
          <li>
            {/* Evidencia: prisma/schema.prisma `PatientUserProfile`, `PatientUserAddress` y `PushSubscription` (M27). */}
            <strong>Cuenta del portal de pacientes:</strong> email, nombre y apellido, DNI, fecha de nacimiento,
            teléfono, datos de facturación (nombre o razón social, CUIT o CUIL y condición frente al IVA), los
            domicilios que cargues, los dispositivos donde activaste los avisos y cuándo aceptaste estos textos.
          </li>
          <li>
            <strong>Consultorio:</strong> nombre, dirección, sedes, profesionales, servicios, precios y datos de
            facturación de la suscripción.
          </li>
          <li>
            <strong>Pacientes:</strong> datos de contacto e identificación, cobertura, turnos, pagos, señas, cargos por
            ausencia, ejercicios compartidos y la historia clínica. La información de salud es un{" "}
            <strong>dato sensible</strong> (Ley 25.326, art. 2): la carga el consultorio y se protege con las medidas de
            la sección «Seguridad».
          </li>
          <li>
            <strong>Tickets de soporte y consultas:</strong> lo que nos escribís y tus datos de contacto.
          </li>
          <li>
            <strong>Registros técnicos y de seguridad:</strong> fecha, dirección IP, navegador y errores, para seguridad y
            para resolver fallas. No incluyen contenido clínico.
          </li>
        </ul>
      ),
    },
    {
      id: "finalidades",
      title: "Para qué los usamos",
      content: (
        <>
          <ul>
            <li>Prestar el servicio: que el consultorio pueda trabajar con su agenda, sus pacientes y sus cobros.</li>
            <li>Que cada paciente pueda usar el portal: sacar y gestionar turnos, pagar y ver lo que le comparten.</li>
            <li>Cuidar la seguridad de las cuentas y prevenir abusos.</li>
            <li>Cobrar la suscripción.</li>
            <li>
              Enviar avisos por email (recordatorios de turnos, accesos, avisos de la cuenta), en el celular o la{" "}
              {/* // claim-ok: prisma/schema.prisma:2513 (avisos de WA, M15) */}
              computadora si activás los avisos y, solo si el consultorio lo activa, por WhatsApp.
            </li>
            <li>Responder tus consultas, tickets de soporte y pedidos sobre tus datos.</li>
          </ul>
          <p>No usamos los datos para publicidad ni los compartimos con anunciantes.</p>
        </>
      ),
    },
    {
      id: "proveedores",
      title: "Proveedores y transferencias internacionales",
      content: (
        <>
          <p>Para dar el servicio usamos estos proveedores, que tratan datos por nuestra cuenta:</p>
          <ul>
            {NEXT_SUBPROCESSORS.map((p) => (
              <li key={p.name}>
                <strong>
                  {p.name} ({p.region})
                </strong>
                : {p.what}.
              </li>
            ))}
            <li>
              <strong>Google y Facebook</strong>: solo si elegís ingresar con tu cuenta de alguno de ellos (es opcional).
            </li>
          </ul>
          <p>
            {/* // a-confirmar-abogado A9: transferencias internacionales y contratos con los proveedores del exterior */}
            Cuando un proveedor está fuera de la Argentina, la transferencia se hace con cláusulas contractuales que
            protegen los datos según la Disposición AAIP 60-E/2016.
          </p>
        </>
      ),
    },
    {
      id: "soporte",
      title: "Acceso del equipo de soporte",
      content: (
        <>
          <p>
            Si para resolver un problema necesitamos entrar a la cuenta de un consultorio, el acceso queda registrado, le
            avisamos por email al Titular y lo puede ver en la sección Accesos de soporte de la pestaña Soporte, en
            Configuración. Durante ese acceso vemos datos administrativos, <strong>nunca la historia clínica</strong>, y
            solo cambiamos configuración.
          </p>
          <p>
            {/* Evidencia: lib/plan-gating.ts:83 (`exerciseViewerOf`: con soporte, NO_VIEWER → solo «Todo el consultorio»). */}
            Tampoco vemos los ejercicios que un profesional guardó como «Solo yo»: esos los ven solo quien los creó, el
            Titular y el Co-titular del consultorio.
          </p>
        </>
      ),
    },
    {
      id: "seguridad",
      title: "Seguridad",
      content: (
        <ul>
          <li>Conexión cifrada (HTTPS) en todo el sitio.</li>
          <li>Cifrado de los datos guardados, provisto por nuestro proveedor de base de datos.</li>
          <li>Aislamiento por consultorio en la base de datos: un consultorio no puede ver los datos de otro.</li>
          <li>Credenciales de terceros (Mercado Pago, WhatsApp) guardadas selladas, nunca en texto.{/* // claim-ok: prisma/schema.prisma:2556 (`WhatsAppCredential`, token sellado) */}</li>
          <li>Verificación en dos pasos para las cuentas de los consultorios.</li>
          <li>Copias de seguridad periódicas.</li>
          <li>Registro de auditoría de las acciones sensibles.</li>
        </ul>
      ),
    },
    {
      // D-CF6-C16: se reescribe a lo que hace el producto. El v1 decía «90 días… los borramos» y «registros técnicos, 12
      // meses»: ninguna de las dos purgas existe, y desde BC4 (ADR-050) nada de lo que se elimina en la app se borra.
      id: "retencion",
      title: "Cuánto tiempo guardamos los datos",
      content: (
        <ul>
          <li>Mientras la cuenta del consultorio esté activa, guardamos sus datos para prestar el servicio.</li>
          <li>
            {/* Evidencia: tests/unit/arc-no-hard-delete.test.ts (ADR-050) y `PatientFile_no_hard_delete` (M36). */}
            No borramos datos por el paso del tiempo. Lo que se elimina desde la app se archiva: deja de usarse y se puede
            restaurar. Los archivos de la historia clínica no se borran nunca desde la app.
          </li>
          <li>
            {/* // a-confirmar-abogado A3: plazo de los registros de cobro y si la historia clínica se purga pasado el plazo */}
            Conservar la historia clínica durante el plazo legal (Ley 26.529, art. 18: al menos 10 años) es una
            obligación de cada consultorio. Por eso la puede consultar y exportar siempre.
          </li>
          <li>
            {/* // a-confirmar-abogado A8: qué pasa con los datos al terminar el servicio de un consultorio (art. 25 inc. 2) */}
            Si el consultorio da de baja su cuenta, puede descargar el export de sus datos, y los conservamos como dice
            el acuerdo de tratamiento de los{" "}
            <Link href={TERMS_PATH} prefetch={false}>
              Términos y condiciones
            </Link>
            .
          </li>
          <li>
            Tu cuenta del portal de pacientes se guarda mientras exista. Si la das de baja, queda archivada y sin acceso
            hasta que pidas recuperarla o suprimir tus datos (ver «Cómo eliminar tu cuenta»).
          </li>
          <li>
            {/* // claim-ok: lib/patient-import-purge-internal.ts:5 (borradores y descartados a las 48 h; confirmados al vencer `undoUntil`) */}
            Si el consultorio sube una planilla para importar pacientes, su contenido se borra a las 48 horas si no se
            confirma, y si se confirma, cuando vence el plazo para deshacer la importación.
          </li>
          <li>
            {/* // claim-ok: lib/portal-auth-internal.ts:598 (`PortalOtpChallenge` se purga a los 2 días) */}
            Los códigos para ingresar al portal se borran a los 2 días.
          </li>
          <li>
            {/* // a-confirmar-abogado A10: el v1 decía «12 meses» y no había purga; ¿se corrige el texto o se purga? */}
            Los registros de seguridad (fechas, IP y navegador de los ingresos y de las acciones sensibles) se guardan
            como constancia mientras exista el servicio. Los registros de errores los guarda Sentry el tiempo que fija su
            servicio. Ninguno tiene contenido clínico.
          </li>
          <li>
            {/* // a-confirmar-abogado A4 (y C-LEG8: Martin da la retención de los backups de Supabase y de sus copias locales) */}
            Las copias de seguridad guardan, por un tiempo limitado, lo que se borra después, hasta que se renuevan.
          </li>
        </ul>
      ),
    },
    {
      id: "derechos",
      title: "Tus derechos",
      content: (
        <>
          <p>
            Podés pedir acceso, rectificación, actualización o supresión de tus datos (derechos ARCO) desde {FORM_LINK}.
          </p>
          <ul>
            <li>
              <strong>Tu cuenta del portal</strong> la respondemos nosotros. Para suprimirla, seguí los pasos de «Cómo
              eliminar tu cuenta del portal y suprimir tus datos».
            </li>
            <li>
              <strong>Tu ficha en un consultorio</strong> (turnos, historia clínica, cobros) es del consultorio:
              escribile a él, que es el responsable, y nosotros lo ayudamos a responder. Si pedís la supresión desde tu
              cuenta, la ficha se borra solo si no tiene historia clínica ni registros de cobro (ver la sección
              siguiente).
              {/* // a-confirmar-abogado A1: supresión como encargados con instrucción permanente y aviso */}
            </li>
            <li>
              {/* // a-confirmar-abogado A5: alcanza el control de la casilla de email como identidad */}
              Para proteger tus datos, confirmamos que el pedido es tuyo con un link que mandamos al email de tu cuenta.
              Nunca lo mandamos a otra dirección.
            </li>
            <li>
              {/* // a-confirmar-abogado A1 (plazos de C-LEG1 (4)): Ley 25.326, art. 14 inc. 2 (acceso) y art. 16 inc. 2 (rectificación y supresión) */}
              Respondemos los pedidos de acceso dentro de los 10 días corridos y los de rectificación, actualización o
              supresión dentro de los 5 días hábiles.
            </li>
          </ul>
          <p className={s.notice}>{AAIP_ACCESS_NOTICE}</p>
          <p className={s.notice}>{AAIP_AUTHORITY_NOTICE}</p>
        </>
      ),
    },
    {
      // [PP-UI-PERFIL] G3 / hallazgo 46: el ancla `#eliminar-cuenta` es la «URL de instrucciones para la eliminación de
      // datos» que pide Meta para el ingreso con Facebook (`ACCOUNT_DELETION_INFO_HREF`): NO cambia.
      // CF6c (C-SUP1..C-SUP5, C-SUP11, P0C-10): describe la supresión real. Los rótulos («Eliminar mi cuenta», «Dar de
      // baja mi cuenta», «Además quiero que supriman mis datos») tienen que coincidir con `profile-copy.ts` (SUP-UI-PORT).
      id: "eliminar-cuenta",
      title: "Cómo eliminar tu cuenta del portal y suprimir tus datos",
      content: (
        <>
          <p>
            Si entraste al portal de pacientes de {BRAND_NAME} con tu email, con Google o con Facebook, podés dar de
            baja tu cuenta vos mismo, cuando quieras, y además pedir que suprimamos tus datos:
          </p>
          <ol>
            <li>
              Entrá al portal y abrí{" "}
              <Link href={hubSettings()} prefetch={false}>
                Mi cuenta
              </Link>
              .
            </li>
            <li>
              {/* CF6c ZB-5: con la supresión marcada el botón dice «Dar de baja y suprimir»; la casilla de supresión
                  va primero (destildarla limpia «Entiendo…»). */}
              En «Cuenta», tocá «Eliminar mi cuenta». Si también querés que suprimamos tus datos, marcá «Además quiero
              que supriman mis datos». Marcá «Entiendo…» y tocá «Dar de baja mi cuenta» (o «Dar de baja y suprimir», si
              pediste la supresión).
            </li>
            <li>
              Si no podés entrar, escribinos desde {FORM_LINK} con el email de tu cuenta. Te mandamos a ese email un link
              para confirmar el pedido; vence a las 72 horas.
              {/* // a-confirmar-abogado A5: identidad por el control de la casilla */}
            </li>
          </ol>
          <p>
            <strong>Si solo das de baja la cuenta</strong>, la baja es inmediata: cerramos tu sesión, la cuenta deja de
            tener acceso y se desvincula de tus consultorios. Tus datos de perfil, tus domicilios y tus datos de
            facturación no se borran: quedan archivados y dejamos de usarlos. Si cambiás de idea, podés recuperar la
            cuenta escribiéndonos desde {FORM_LINK} con el email de la cuenta; no hay un plazo para pedirlo.
          </p>
          <p>
            <strong>Si además pedís la supresión</strong>, una persona de nuestro equipo la revisa y la ejecuta. Se
            suprimen:
          </p>
          <ul>
            <li>
              tu cuenta y tu acceso, tu perfil (nombre, DNI, fecha de nacimiento, teléfono), tus datos de facturación,
              tus domicilios, los dispositivos con avisos, tus preferencias y tus notificaciones;
            </li>
            <li>tus datos personales en el ticket del pedido;</li>
            <li>
              {/* // a-confirmar-abogado A1 y A2: qué cuenta como historia clínica (turno pasado sin cerrar, ejercicio compartido, plan sin sesiones, archivo) */}
              en cada consultorio donde tu ficha está vinculada a tu cuenta, si nunca te atendieron, no pagaste nada y no
              debés nada (la ficha no tiene historia clínica ni registros de cobro): la ficha y tus turnos. Tus turnos
              futuros dejan de existir y el horario queda libre. Le avisamos al consultorio sin decirle tu nombre.
            </li>
          </ul>
          <p>
            {/* // a-confirmar-abogado A3 y A12: conservación por la Ley 26.529 y por los registros de cobro; oposición del consultorio */}
            <strong>Lo que se conserva.</strong> Si tu ficha en un consultorio tiene historia clínica o registros de
            cobro, ese consultorio tiene la obligación de conservarla (Ley 26.529) y no la borramos: la desvinculamos de
            tu cuenta y le avisamos que pediste la supresión. Para pedirle una copia o lo que corresponda sobre esos
            datos, escribile a ese consultorio.
            {/* // a-confirmar-abogado A6: el mail del resultado nombra los consultorios que conservan tu ficha */}{" "}
            En el mail con el resultado te decimos qué consultorios la conservan.
          </p>
          <p>
            {/* // a-confirmar-abogado A4: lo que queda (C-SUP5 + P0C-10) */}
            {/* INT-W1 (W1-REV-1): dos grupos. Los registros de la base no tienen nombre, DNI, teléfono ni domicilio, pero el
                registro de mails guarda además `toMasked` (lib/email/transport.ts maskEmail: primera letra + dominio);
                las copias de seguridad y los mails enviados conservan todo, tal como estaba. */}
            <strong>Lo que queda.</strong> Algunos registros no se pueden borrar porque son la constancia de seguridad
            del servicio. Ninguno de estos tiene tu nombre, DNI, teléfono ni domicilio:
          </p>
          <ul>
            <li>el registro de seguridad de tu cuenta (fechas, IP y navegador de los ingresos);</li>
            <li>
              nuestro registro interno de acciones y la constancia del pedido de supresión, solo con identificadores y
              cantidades;
            </li>
            <li>los códigos para ingresar al portal, hasta 2 días;</li>
            <li>
              en los consultorios que conservan tu ficha: el registro de actividad de lo que hiciste en el portal (con IP
              y navegador) y el registro de los mails que te mandaron. Ahí tu email no queda como texto: queda como un
              código (hash) y abreviado, con la primera letra y el dominio (por ejemplo, «j***@dominio.com»).
            </li>
          </ul>
          <p>
            Aparte, hay copias que ya salieron de nuestras manos o que no se editan: las copias de seguridad de la base,
            hasta que se renuevan, y los mails que ya te mandamos. Esas copias conservan tus datos tal como estaban
            cuando se hicieron.
          </p>
          <p>
            Después de la supresión podés volver a crear una cuenta con el mismo email: empieza vacía. Si un consultorio
            vuelve a cargar tus datos, por ejemplo desde su planilla, la ficha vuelve a existir en ese consultorio.
            {/* D-CF6-C9: sin lista de exclusión (el reimport la recrea). */}
          </p>
        </>
      ),
    },
    {
      id: "cookies",
      title: "Cookies",
      content: (
        <>
          <p>Usamos solo cookies necesarias para que el servicio funcione y sea seguro:</p>
          <ul>
            {COOKIES.map((c) => (
              <li key={c.name}>
                <code>{c.name}</code>: {c.what}
              </li>
            ))}
          </ul>
          <p>
            También guardamos en tu navegador (localStorage) preferencias de apariencia y de vistas, como el tema o el
            orden de una lista. Sin analítica ni publicidad.
          </p>
          <p>
            {/* // a-confirmar-abogado A9: YouTube como tercero que usa el navegador del usuario */}
            Los videos de ejercicios y de las pantallas de sala de espera se muestran desde youtube-nocookie.com, el modo
            de YouTube sin cookies de publicidad. Al reproducir un video, tu navegador se conecta con YouTube, que trata
            esos datos según su propia política.
          </p>
        </>
      ),
    },
    {
      id: "menores",
      title: "Menores de edad",
      content: (
        <p>
          Los datos de pacientes menores de edad los carga el consultorio, junto con los de su representante legal. El
          servicio no está pensado para que lo usen menores por su cuenta: la cuenta del portal de pacientes de un menor
          la usa su representante.
          {/* // a-confirmar-abogado A11: edad mínima para la cuenta del portal */}
        </p>
      ),
    },
    {
      id: "cambios",
      title: "Cambios en esta política",
      content: (
        <p>
          {/* // a-confirmar-abogado A7: ¿el paciente vuelve a aceptar o basta informarle? (D-CF6-C14: vuelve a aceptar) */}
          Si cambiamos algo importante, te avisamos por email con al menos 15 días de anticipación y publicamos la
          versión nueva antes de que entre en vigencia. La próxima vez que ingreses después de esa fecha te vamos a
          pedir que la aceptes; si no estás de acuerdo, podés dar de baja tu cuenta antes. La versión vigente y su fecha
          están siempre arriba de esta página. Ver también los{" "}
          <Link href={TERMS_PATH} prefetch={false}>
            Términos y condiciones
          </Link>
          .
        </p>
      ),
    },
    {
      id: "contacto",
      title: "Contacto",
      content: (
        <p>
          Para cualquier consulta sobre tus datos, escribinos desde {FORM_LINK}: se abre un ticket y te respondemos por
          email.
        </p>
      ),
    },
  ];
}

/**
 * Política de privacidad v2. Sin props = la versión VIGENTE (`LEGAL_VERSION`), que es lo que hace falta el día del push
 * B, cuando `current.ts` la re-exporta. La vista previa y `/privacidad/proxima` pasan la versión de `LEGAL_NEXT` y el
 * cartel de `nextLegalBanner` (`./legal-next`).
 */
export function PrivacidadNextContent({
  entity = LEGAL_ENTITY,
  version,
  versionLabel,
  banner,
}: { entity?: EntityData; version?: string; versionLabel?: string; banner?: ReactNode } = {}) {
  return (
    <LegalDocument
      title="Política de privacidad"
      entity={entity}
      version={version}
      versionLabel={versionLabel}
      banner={banner}
      lead={
        <p>
          Esta política explica qué datos trata {BRAND_NAME}, para qué, con quién los compartimos, cuánto tiempo los
          guardamos y cómo podés ejercer tus derechos, también la supresión de tu cuenta del portal de pacientes.
        </p>
      }
      sections={sections(entity)}
    />
  );
}
