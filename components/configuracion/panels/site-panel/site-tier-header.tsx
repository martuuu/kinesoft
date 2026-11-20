"use client";

/**
 * GA SIT-UE: la etiqueta del nivel, la línea de origen y la banda de «hasta cuándo / qué se conserva» (SIT-D §3.4,
 * diseño de la corrida 6 §4.1). Todo sale de `siteTierStatus`: ninguna fecha guardada.
 */
import { Tag } from "@/components/ui/tag";
import { IconAlert } from "@/components/ui/icons";
import type { SiteEditor } from "@/lib/clinic-site-settings-schemas";
import { SITE_TIER_COPY, siteSourceLine, siteTierBand, siteTierLabel } from "./site-panel-logic";
import styles from "../site-panel.module.css";

export function SiteTierHeader({ editor }: { editor: Pick<SiteEditor, "tier" | "panel" | "request"> }) {
  const { tier, panel } = editor;
  const source = siteSourceLine(tier);
  const band = siteTierBand(tier, panel);
  return (
    <div className={styles.tierHeader} data-testid="site-tier" data-panel={panel}>
      <Tag tone={panel === "site" ? "lime" : "soft"}>{siteTierLabel(panel)}</Tag>
      <p className={styles.lead}>{source ?? (panel === "site" ? SITE_TIER_COPY.siteLead : SITE_TIER_COPY.baseLead)}</p>
      {band && (
        <div role="note" className={styles.note} data-testid="site-band">
          <IconAlert size={16} />
          <span>{band.text}</span>
        </div>
      )}
      {panel === "requested" && (
        <div role="status" className={`${styles.note} ${styles.noteInfo}`} data-testid="site-requested">
          <span>{SITE_TIER_COPY.requested}</span>
        </div>
      )}
    </div>
  );
}
