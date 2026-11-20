/**
 * GA SIT-R0 · canales del CONSULTORIO (nunca de un profesional: el DTO no los trae): WhatsApp (solo un celular válido,
 * `sedeChannels`), teléfono e Instagram. Los externos abren en otra pestaña y lo avisan al lector de pantalla. Sin
 * ningún canal no se pinta nada. Necesita el sprite de íconos (`SiteShell` lo monta).
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { siteInstagramUrl } from "@/lib/clinic-site-logic";
import { SEDE_COPY, SITE_COPY, sedeChannels } from "../sede-copy";
import { SedeIcon } from "../sede-icons";
import s from "./parts.module.css";

export function ContactChannels({
  site,
  className,
  itemClassName,
}: {
  site: Pick<ClinicSite, "contact" | "instagram">;
  className?: string;
  /** Clase de cada link (o una por canal). */
  itemClassName?: string | ((id: "chat" | "phone" | "instagram") => string);
}) {
  const channels = sedeChannels(site.contact);
  if (channels.length === 0 && !site.instagram) return null;
  const cls = (id: "chat" | "phone" | "instagram") =>
    [s.channel, typeof itemClassName === "function" ? itemClassName(id) : itemClassName].filter(Boolean).join(" ");
  return (
    <ul className={`${s.list} ${s.channels}${className ? ` ${className}` : ""}`} role="list">
      {channels.map((ch) => (
        <li key={ch.id}>
          {ch.external ? (
            <a className={cls(ch.id)} href={ch.href} target="_blank" rel="noopener noreferrer">
              <SedeIcon id={ch.id} />
              {ch.label}
              <span className="k-sr-only">
                {" "}
                al {ch.display} {SEDE_COPY.newTab}
              </span>
            </a>
          ) : (
            <a className={cls(ch.id)} href={ch.href}>
              <SedeIcon id={ch.id} />
              <span className="k-sr-only">{ch.label}: </span>
              {ch.display}
            </a>
          )}
        </li>
      ))}
      {site.instagram && (
        <li>
          <a className={cls("instagram")} href={siteInstagramUrl(site.instagram)} target="_blank" rel="noopener noreferrer">
            {SITE_COPY.instagram}
            <span className="k-sr-only">
              {" "}
              @{site.instagram} {SEDE_COPY.newTab}
            </span>
          </a>
        </li>
      )}
    </ul>
  );
}
