import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME } from "@/lib/brand";
import { LEGAL_ENTITY, PRIVACY_PATH } from "@/lib/legal";
import { LegalDocument, legalEntityLine, type EntityData, type LegalSection } from "../legal-document";
import { NEXT_SUBPROCESSORS } from "./legal-next";

/**
 * CF6c LEG-TXT (§36 Anexo C, C-LEG2 + P0C-18): Términos y condiciones **v2, BORRADOR para el abogado**. No es la
 * vigente: `/terminos` sigue mostrando el v1 (`components/legal/current.ts`). Este texto se ve solo en la vista previa
 * de Plataforma y, con `LEGAL_NEXT.status = "announced"`, en `/terminos/proxima`.
 *
 * Cambios mínimos contra el v1 (todo lo demás va igual, con los mismos `id` de sección):
 * - acuerdo de tratamiento con la cláusula de instrucción permanente (C-LEG2, literal: «el consultorio nos instruye a
 *   suprimir, a pedido del titular verificado, las fichas sin historia clínica ni registros de cobro, y le avisamos»);
 * - baja y conservación: sin «90 días… después se borran» (D-CF6-C16) ni «export completo» (P0C-18: el export no lleva
 *   cargos, multas ni señas del plan, `lib/tenant-export-logic.ts:184-186`);
 * - seña y multa del plan (CF6b) junto a la seña por turno y el cargo por ausencia (BC3);
 * - ejercicios «Solo yo» / «Todo el consultorio» (CF6a, D-CF6-A11/A21);
 * - la cuenta del portal de pacientes y su baja; cambios con aviso de 15 días y nueva aceptación (D-CF6-C14);
 * - los proveedores del v2 (`NEXT_SUBPROCESSORS`, los mismos que la política v2).
 * Cada frase que depende de una respuesta del abogado lleva `// a-confirmar-abogado A<n>` (A1..A13).
 */

const CONTACT_HREF = "/contacto";

function sections(entity: EntityData): LegalSection[] {
  const operator = legalEntityLine(entity);
  return [
    {
      id: "aceptacion",
      title: "Qué es y cómo se aceptan estos términos",
      content: (
        <>
          <p>
            {BRAND_NAME} es un sistema en línea para gestionar consultorios de salud: agenda y turnos, pacientes,
            historia clínica, planes de tratamiento y cobros, con un portal para sus pacientes.
            {operator && ` ${operator}.`}
          </p>
          <p>
            Al crear una cuenta, sumarte a un consultorio o usar el servicio, aceptás estos términos y la{" "}
            <Link href={PRIVACY_PATH} prefetch={false}>
              Política de privacidad
            </Link>
            . Si no estás de acuerdo, no uses el servicio.
          </p>
          <p>
            Si sos paciente y usás el portal de pacientes, estos términos rigen tu cuenta del portal. La atención, los
            turnos y los cobros son una relación entre vos y tu consultorio.
          </p>
        </>
      ),
    },
    {
      id: "cuentas",
      title: "Cuentas",
      content: (
        <ul>
          <li>
            Cada consultorio tiene un Titular, que responde por el uso que hace su equipo (profesionales, Secretaría y
            demás personas que invita).
          </li>
          <li>
            Las credenciales son personales: no las compartas. Si sospechás que alguien entró a tu cuenta, cambiá la
            contraseña y avisanos.
          </li>
          <li>Los datos que cargás tienen que ser verdaderos y estar actualizados.</li>
        </ul>
      ),
    },
    {
      id: "planes-y-pagos",
      title: "Planes y pagos",
      content: (
        <ul>
          <li>Podés empezar con un período de prueba. Al terminar, para seguir usando el servicio elegís un plan.</li>
          <li>La suscripción es una cuota mensual que se cobra el día 4 de cada mes.</li>
          <li>
            Si un pago no entra, te avisamos. Si sigue sin pagarse, la cuenta pasa a solo lectura y, más adelante, se
            suspende. Aun así, la historia clínica siempre se puede consultar y exportar.
          </li>
          <li>Si cambiás de plan a mitad de mes, se cobra o se descuenta la diferencia proporcional.</li>
          <li>Podés dar de baja la suscripción cuando quieras, sin penalidad.</li>
        </ul>
      ),
    },
    {
      id: "datos-de-pacientes",
      title: "Datos de pacientes: acuerdo de tratamiento",
      content: (
        <>
          <p>
            El consultorio es el responsable de los datos de sus pacientes. {BRAND_NAME} los trata por su cuenta, como
            prestador de servicios de tratamiento de datos (Ley 25.326, art. 25). En ese rol nos comprometemos a:
          </p>
          <ul>
            <li>
              Tratar los datos solo según las instrucciones del consultorio y para prestar el servicio. Las de este
              acuerdo, incluida la instrucción permanente de supresión de abajo, son parte de esas instrucciones.
            </li>
            <li>Mantenerlos confidenciales, también por parte de nuestro equipo.</li>
            <li>Aplicar las medidas de seguridad descriptas en la Política de privacidad.</li>
            <li>
              {/* // a-confirmar-abogado A9: si los servicios push y YouTube son subencargados (art. 25) o terceros */}
              Usar solo estos subencargados:{" "}
              {NEXT_SUBPROCESSORS.map((p) => `${p.name} (${p.region})`).join("; ")}.
            </li>
            <li>Ayudar al consultorio a responder los pedidos de acceso, rectificación y supresión de sus pacientes.</li>
            <li>Avisarle sin demora si ocurre un incidente de seguridad que afecte sus datos.</li>
          </ul>
          <p>
            {/* // a-confirmar-abogado A1: supresión como encargados con instrucción permanente y aviso (C-LEG2, literal) */}
            <strong>Instrucción permanente de supresión.</strong> Al aceptar estos términos, el consultorio nos instruye
            a suprimir, a pedido del titular verificado, las fichas sin historia clínica ni registros de cobro, y le
            avisamos.
          </p>
          <ul>
            <li>
              {/* // a-confirmar-abogado A5: el titular se verifica por el control del email de su cuenta del portal */}
              «Titular verificado» es el paciente que lo pide desde su cuenta del portal o que lo confirma desde el email
              de esa cuenta. Solo se alcanzan las fichas vinculadas a esa cuenta; nunca se buscan por DNI ni por email.
            </li>
            <li>
              {/* // a-confirmar-abogado A2 y A3: qué es historia clínica y qué registros de cobro obligan a conservar */}
              {/* Lista cerrada de C-SUP3 (lib/patient-erasure-scope-internal.ts): este texto la resume, no la amplía.
                  INT-W1: «fichas clínicas» y no «evoluciones» ([FC-3h]); suma EVA, CASE e INSURER (W1-REV-4). */}
              Una ficha tiene historia clínica o registros de cobro, y entonces no se suprime, si tiene fichas clínicas,
              documentos, un resumen clínico, notas o un diagnóstico cargados, registros de dolor, un caso clínico, un
              plan de tratamiento (en cualquier estado), archivos, ejercicios compartidos, la historia compartida con otro
              profesional, un turno atendido o un turno pasado que no se canceló ni se marcó como ausencia, un turno
              facturado a la obra social, o un pago, una seña o un cargo.
            </li>
            <li>
              Si la ficha se suprime, se borran con ella sus turnos y el horario de los turnos futuros queda libre. Le
              avisamos al Titular, sin el nombre del paciente.
            </li>
            <li>
              {/* // a-confirmar-abogado A12: ¿el consultorio puede oponerse por prescripción de reclamos? */}
              Si la ficha se conserva, la desvinculamos de la cuenta del paciente y le avisamos al Titular que el paciente
              pidió la supresión. Qué hacer con esos datos lo decide el consultorio, como responsable.
            </li>
          </ul>
          <p>
            {/* // a-confirmar-abogado A8: fin del servicio de un consultorio (art. 25 inc. 2) */}
            <strong>Al terminar el servicio</strong>, el consultorio puede descargar el export de sus datos. No los
            borramos por el paso del tiempo: los conservamos para que pueda cumplir con la obligación de guardar la
            historia clínica, salvo que nos instruya otra cosa por escrito y esa instrucción sea compatible con la ley.
          </p>
        </>
      ),
    },
    {
      id: "uso-aceptable",
      title: "Uso aceptable",
      content: (
        <p>
          No se puede usar el servicio para actividades ilegales, para cargar datos sin la base legal correspondiente,
          para enviar mensajes no pedidos, ni para intentar acceder a datos de otros consultorios, vulnerar la seguridad o
          sobrecargar el sistema.
        </p>
      ),
    },
    {
      id: "herramientas-clinicas",
      title: "Herramientas clínicas",
      content: (
        <>
          <p>
            Las herramientas clínicas (diagnóstico, planes, ejercicios y maniobras) son una orientación. Nunca reemplazan
            el criterio del profesional, que es quien decide y responde por la atención de cada paciente.
          </p>
          <p>
            {/* Evidencia: lib/exercise-audience.ts (C-EJP1, `canSeeExercise`) y lib/plan-gating.ts:83 (soporte → NO_VIEWER). */}
            Cada ejercicio propio se guarda como «Todo el consultorio» o «Solo yo». Un ejercicio «Solo yo» lo ven quien
            lo creó, el Titular y el Co-titular; el equipo de soporte de {BRAND_NAME} no lo ve.
          </p>
        </>
      ),
    },
    {
      // CF6c (P0C-18): seña del plan y multa del plan (CF6b, ADR-052) junto a la seña por turno (T5) y el cargo por
      // ausencia (BC3, ADR-048). El id no cambia (`#cobros-online`).
      id: "cobros-online",
      title: "Señas, cargos y cobros online",
      content: (
        <>
          <p>
            Si el consultorio activa los cobros online, la plata de cada cobro va directo a la cuenta de Mercado Pago del
            consultorio o del profesional, no a {BRAND_NAME}. Los reintegros a pacientes y la relación con ellos por esos
            cobros son responsabilidad de quien cobra.
          </p>
          <ul>
            <li>
              El consultorio puede pedir una seña para reservar un turno y, en un plan de tratamiento, una seña del plan:
              un pago único al empezar, que se cobra en el consultorio, por un link de pago o desde el portal de
              pacientes. Al cerrar el plan, lo pagado puede quedar a favor del paciente o reintegrarse.
            </li>
            <li>
              {/* Evidencia: lib/email/templates-fees.ts (C-AUS8; D-CF6-B14 para el turno de plan). */}
              El consultorio puede registrar un cargo por ausencia cuando un paciente no va a un turno o cancela tarde,
              también en los turnos de un plan. El paciente recibe un email con el cargo y lo ve en el portal.
            </li>
            <li>
              Los montos, los plazos y si se cobran o no los decide el consultorio, que es responsable de informárselos
              a sus pacientes.
            </li>
          </ul>
        </>
      ),
    },
    {
      // claim-ok: prisma/schema.prisma:2513 (WA, M15: cláusula de WhatsApp Business del consultorio)
      id: "whatsapp",
      // claim-ok: prisma/schema.prisma:2513
      title: "WhatsApp",
      content: (
        <p>
          {/* // claim-ok: prisma/schema.prisma:2513 */}
          Si el consultorio conecta su número de WhatsApp Business, los mensajes se envían bajo las condiciones de Meta,
          que el consultorio acepta al conectarlo.
        </p>
      ),
    },
    {
      id: "disponibilidad",
      title: "Disponibilidad y soporte",
      content: (
        <p>
          Hacemos lo posible para que el servicio esté disponible siempre, pero puede haber interrupciones por
          mantenimiento o fallas de proveedores. El soporte se da por tickets, desde{" "}
          <Link href={CONTACT_HREF} prefetch={false}>
            el formulario de contacto
          </Link>{" "}
          o desde la pestaña Soporte de la Configuración.
        </p>
      ),
    },
    {
      id: "propiedad",
      title: "Propiedad intelectual y tus datos",
      content: (
        <p>
          {/* // a-confirmar-abogado A8 (C-LEG1 (3)): el export no incluye cargos por ausencia, reglas de multa ni señas del plan */}
          El software y la marca son de {BRAND_NAME}. Los datos que carga el consultorio son suyos: puede descargar el
          export de sus datos cuando quiera.
        </p>
      ),
    },
    {
      id: "responsabilidad",
      title: "Limitación de responsabilidad",
      content: (
        <p>
          En la medida que lo permita la ley, la responsabilidad total de {BRAND_NAME} frente a un consultorio tiene
          como tope lo que ese consultorio pagó por el servicio en los últimos 12 meses.
        </p>
      ),
    },
    {
      id: "suspension-y-baja",
      title: "Suspensión y baja",
      content: (
        <>
          <p>
            Podemos suspender una cuenta por falta de pago o por un uso que viole estos términos, con aviso previo salvo
            urgencia de seguridad.
          </p>
          <p>
            {/* // a-confirmar-abogado A8: conservación al terminar el servicio */}
            Si el consultorio da de baja su cuenta, puede descargar el export de sus datos. Sus datos se conservan como
            dice el acuerdo de tratamiento (sección «Datos de pacientes»).
          </p>
          <p>
            {/* // a-confirmar-abogado A13: botón de baja o de arrepentimiento (defensa del consumidor) */}
            Si sos paciente, podés dar de baja tu cuenta del portal cuando quieras desde Mi cuenta y, si querés, pedir la
            supresión de tus datos. Cómo se hace y qué se conserva está en la{" "}
            <Link href={`${PRIVACY_PATH}#eliminar-cuenta`} prefetch={false}>
              Política de privacidad
            </Link>
            .
          </p>
        </>
      ),
    },
    {
      id: "cambios",
      title: "Cambios en estos términos",
      content: (
        <p>
          {/* // a-confirmar-abogado A7: nueva aceptación o solo información (D-CF6-C14: nueva aceptación) */}
          Si cambiamos algo importante, te avisamos por email con al menos 15 días de anticipación y publicamos la
          versión nueva antes de que entre en vigencia. La próxima vez que ingreses después de esa fecha te vamos a
          pedir que la aceptes; si no estás de acuerdo, podés dar de baja tu cuenta antes. La versión vigente y su fecha
          están siempre arriba de esta página.
        </p>
      ),
    },
    {
      id: "ley-aplicable",
      title: "Ley aplicable y jurisdicción",
      content: (
        <p>
          Estos términos se rigen por la ley argentina. Ante cualquier conflicto, son competentes los{" "}
          {entity.jurisdiction}.
        </p>
      ),
    },
    {
      id: "contacto",
      title: "Contacto",
      content: (
        <p>
          Para cualquier consulta sobre estos términos, escribinos desde{" "}
          <Link href={CONTACT_HREF} prefetch={false}>
            el formulario de contacto
          </Link>
          : se abre un ticket y te respondemos por email.
        </p>
      ),
    },
  ];
}

/**
 * Términos v2. Sin props = la versión VIGENTE (`LEGAL_VERSION`), lo que hace falta el día del push B. La vista previa
 * y `/terminos/proxima` pasan la versión de `LEGAL_NEXT` y el cartel de `nextLegalBanner` (`./legal-next`).
 */
export function TerminosNextContent({
  entity = LEGAL_ENTITY,
  version,
  versionLabel,
  banner,
}: { entity?: EntityData; version?: string; versionLabel?: string; banner?: ReactNode } = {}) {
  return (
    <LegalDocument
      title="Términos y condiciones"
      entity={entity}
      version={version}
      versionLabel={versionLabel}
      banner={banner}
      lead={
        <p>
          Estas son las reglas para usar {BRAND_NAME}. Las escribimos para que se entiendan: si algo no queda claro,
          escribinos.
        </p>
      }
      sections={sections(entity)}
    />
  );
}
