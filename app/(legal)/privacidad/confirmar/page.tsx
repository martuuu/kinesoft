import type { Metadata } from "next";
import Link from "next/link";
import s from "@/components/legal/legal-document.module.css";
import { ERASURE_CONFIRM_PUBLIC_COPY, parseErasureConfirmParams } from "@/lib/patient-erasure-confirm-internal";
import { ErasureConfirmForm, ErasureConfirmNotice } from "./confirm-form";

/**
 * CF6c · SUP-PUB (W2) · `GET /privacidad/confirmar?r=<id>&t=<token>`: el link del mail de confirmación de la supresión
 * (ADR-054; C-SUP2, rama `EMAIL_LINK`). Lo emite `requestErasureConfirmation` (Plataforma, SUP-PLAT) con el núcleo de
 * SUP-TOK, siempre a la casilla de la CUENTA (`UserProfile.email`), nunca al email tipeado en el ticket.
 *
 * C-SUP2 (literal): «`GET /privacidad/confirmar?r=<id>&t=<token>` no escribe: muestra «Confirmo que quiero suprimir mi
 * cuenta y mis datos».» Los previsualizadores de links (Outlook Safe Links, WhatsApp, el antivirus del correo) abren el
 * link antes que la persona: si el GET confirmara, confirmarían ellos. Por eso:
 *  - el GET NO lee la base: solo valida la FORMA de `r` y `t` (`parseErasureConfirmParams`, puro). Ni siquiera consulta
 *    si el pedido existe, así el HTML es el mismo para un pedido real que para uno inventado y un previsualizador no
 *    aprende nada (lo fija `[CF6-TOK-P1]`);
 *  - con la forma rota muestra la MISMA respuesta que el POST da a un link que no sirve (el texto sale del núcleo);
 *  - confirmar es un POST (la action `confirmErasure`, `./actions.ts`) que dispara la persona con el botón.
 *
 * Dinámica (lee `searchParams`): nunca se prerenderiza ni se cachea una respuesta con el token. Fuera de los buscadores
 * (`robots` acá; `X-Robots-Tag` y `Referrer-Policy: no-referrer` por HTTP en `next.config.mjs`, P0C-12, que aplica
 * INT-W2). La metadata también pone `<meta name="referrer" content="no-referrer">`: el token de la URL no sale como
 * Referer ni a los links de esta página ni a otro sitio. Por qué el form es una isla de cliente y no un `<form action>`
 * pelado: ver `confirm-form.tsx` (con `no-referrer`, el POST nativo sale con `Origin: null` y Next 14 lo rechaza con 500).
 *
 * Superficie pública (C-F7): vive bajo `app/(legal)/layout.tsx` (sin UIProviders, framer, toast, modal ni drawer; lo
 * vigila `tests/unit/public-surface-imports.test.ts`), grupo de bundle `public` (≤ 120 kB, `scripts/bundle-groups.mjs`).
 * Sin datos personales: la página no sabe de quién es el pedido.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirmar la supresión de tus datos",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type SP = Record<string, string | string[] | undefined>;
/** Un parámetro repetido (`?r=a&r=b`) no es un link del mail: cuenta como roto. */
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default function ConfirmErasurePage({ searchParams }: { searchParams: SP }) {
  const params = parseErasureConfirmParams({ r: one(searchParams?.r), t: one(searchParams?.t) });

  return (
    <article className={s.doc}>
      <header className={s.head}>
        <h1 className={`k-display ${s.title}`}>Supresión de tu cuenta y tus datos</h1>
      </header>

      {params ? (
        <div style={{ display: "grid", gap: 20 }}>
          <div className={s.lead} style={{ marginTop: 0 }}>
            <p>
              Recibimos un pedido para suprimir tu cuenta del portal de pacientes y tus datos. Si lo pediste vos,
              confirmalo con el botón de abajo.
            </p>
            <p>
              Si no fuiste vos, no hagas nada: sin tu confirmación no se suprime nada y el link vence solo.
            </p>
            <p>
              {/* CF6c ZB-17: con el borrado de fichas apagado se conserva todo, no solo «lo que la ley exige»; y
                  «te avisamos cuál» no tenía a qué referir. */}
              Después de confirmar, nuestro equipo revisa el pedido y suprime tu cuenta. Lo que tiene cada consultorio
              sobre vos (por ejemplo, tu historia clínica) lo conserva ese consultorio: te contamos por mail qué
              conserva cada uno y cómo pedirle una copia. Más detalles en la{" "}
              <Link href="/privacidad" prefetch={false}>
                Política de privacidad
              </Link>
              .
            </p>
          </div>
          <ErasureConfirmForm r={params.requestId} t={params.token} prompt={ERASURE_CONFIRM_PUBLIC_COPY.prompt} />
          <noscript>
            <p style={{ margin: 0 }}>Para confirmar necesitás tener JavaScript activado en el navegador.</p>
          </noscript>
        </div>
      ) : (
        <ErasureConfirmNotice kind="invalid" message={ERASURE_CONFIRM_PUBLIC_COPY.invalid} />
      )}
    </article>
  );
}
