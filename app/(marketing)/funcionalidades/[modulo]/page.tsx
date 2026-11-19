import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { BRAND_NAME } from "@/lib/brand";

/**
 * GA WEB-0 B · `/funcionalidades/<modulo>` (plan «GA» §5.7, mapa del SEO). Esqueleto: una página estática por módulo,
 * con título y un párrafo provisorio verdadero; la descripción larga (que vive SOLO acá, sin duplicarse en `/para/*`) la
 * escribe WEB-2 «Funcionalidades» en `lib/marketing/modulos.ts`.
 *
 * La lista es LOCAL a propósito: el registro único de rutas (`lib/marketing/routes.ts`) es de SEO-K, que corre en
 * paralelo. Handoff: cuando exista, esta lista se borra y `generateStaticParams` lee los módulos del registro (los
 * slugs no cambian: son los del §5.7). `[GA-WEB-0B-2]` fija los ocho.
 *
 * `dynamicParams = false`: solo existen los ocho; otro slug es 404 sin renderizar nada (en prod lo responde Next antes
 * de la página). `noindex` hasta que WEB-3 lo saque con el contenido real.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

const MODULOS: { slug: string; title: string; about: string }[] = [
  { slug: "agenda", title: "Agenda", about: "la agenda" },
  { slug: "turnos-online", title: "Turnos online", about: "los turnos online" },
  { slug: "historia-clinica", title: "Historia clínica", about: "la historia clínica" },
  { slug: "planes-y-ejercicios", title: "Planes y ejercicios", about: "los planes de tratamiento y los ejercicios" },
  { slug: "cobros", title: "Cobros", about: "los cobros" },
  { slug: "caja", title: "Caja", about: "la caja" },
  { slug: "reportes", title: "Reportes", about: "los reportes" },
  { slug: "portal-del-paciente", title: "Portal del paciente", about: "el portal del paciente" },
];

type Props = { params: { modulo: string } };

const find = (slug: string) => MODULOS.find((m) => m.slug === slug);

export function generateStaticParams(): Props["params"][] {
  return MODULOS.map((m) => ({ modulo: m.slug }));
}

export function generateMetadata({ params }: Props): Metadata {
  const m = find(params.modulo);
  return { title: m ? m.title : "Página no encontrada", robots: { index: false } };
}

export default function ModuloPage({ params }: Props) {
  const m = find(params.modulo);
  // Con `dynamicParams = false` no llega en prod; en dev (`next dev` renderiza igual) pinta el 404 estático del grupo.
  if (!m) notFound();
  return (
    <SkeletonPage
      eyebrow="Funcionalidades"
      title={m.title}
      lead={`Estamos preparando esta página con el detalle de ${m.about} en ${BRAND_NAME}. Mientras tanto, si querés saber algo, escribinos.`}
      links={[
        { href: "/contacto", label: "Escribinos" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}
