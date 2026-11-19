import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { BRAND_NAME } from "@/lib/brand";

/**
 * GA WEB-0 B · `/para/<tipo>` (plan «GA» §5.7, mapa del SEO). Esqueleto: una página estática por tipo de profesional o
 * de consultorio, con título y un párrafo provisorio verdadero. El contenido (introducción, plan recomendado, resumen
 * que enlaza a cada módulo y preguntas propias, sin repetir los párrafos de `/funcionalidades/*`) lo escribe WEB-2
 * «Seguridad y tipos». `/para` sola no existe (404).
 *
 * La lista es LOCAL a propósito: el registro único de rutas (`lib/marketing/routes.ts`) es de SEO-K, que corre en
 * paralelo. Handoff: cuando exista, esta lista se borra y `generateStaticParams` lee los tipos del registro (los slugs
 * no cambian: son los del §5.7). `[GA-WEB-0B-2]` fija los cinco. Kinesiología y osteopatía comparten la vertical en el
 * producto: si WEB-2 no encuentra contenido distinto, el §5.7 permite juntarlas (y esta lista se achica).
 *
 * `dynamicParams = false`: solo existen los cinco; otro slug es 404 sin renderizar nada. `noindex` hasta WEB-3.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

const TIPOS: { slug: string; title: string; audience: string }[] = [
  { slug: "profesionales-independientes", title: "Para profesionales independientes", audience: "los profesionales que atienden por su cuenta" },
  { slug: "consultorios", title: "Para consultorios", audience: "los consultorios" },
  { slug: "clinicas", title: "Para clínicas", audience: "las clínicas" },
  { slug: "kinesiologia", title: "Para kinesiología", audience: "los consultorios de kinesiología" },
  { slug: "osteopatia", title: "Para osteopatía", audience: "los consultorios de osteopatía" },
];

type Props = { params: { tipo: string } };

const find = (slug: string) => TIPOS.find((t) => t.slug === slug);

export function generateStaticParams(): Props["params"][] {
  return TIPOS.map((t) => ({ tipo: t.slug }));
}

export function generateMetadata({ params }: Props): Metadata {
  const t = find(params.tipo);
  return { title: t ? t.title : "Página no encontrada", robots: { index: false } };
}

export default function ParaTipoPage({ params }: Props) {
  const t = find(params.tipo);
  // Con `dynamicParams = false` no llega en prod; en dev (`next dev` renderiza igual) pinta el 404 estático del grupo.
  if (!t) notFound();
  return (
    <SkeletonPage
      eyebrow="Para quién es"
      title={t.title}
      lead={`Estamos preparando esta página con lo que ${BRAND_NAME} ofrece a ${t.audience}. Mientras tanto, si querés saber algo, escribinos.`}
      links={[
        { href: "/contacto", label: "Escribinos" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}
