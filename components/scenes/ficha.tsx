import "server-only";
import { FICHA_VISIBILITY_COPY } from "@/components/fichas/ficha-visibility-logic";
import { FICHA_CARD_COPY, HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import { practitionerInitials } from "@/lib/agenda-layout";
import { CLINICAL_NOTE_KIND_LABEL } from "@/lib/clinical-notes-types";
import { Avatar, Eyebrow, Monogram, Row, Scene, Tag, cx, kit, type StillSceneProps } from "./kit-b";
import { fichaSceneData } from "./ficha.data";
import s from "./ficha.module.css";

/**
 * GA WEB-1 · Escenas II · historia clínica: una ficha por consulta, cada una de quien la escribe.
 *
 * Qué muestra: dos fichas de la misma paciente (la propia, «Solo yo»; la de un colega, «Compartida con vos») y la
 * hoja que sale al exportarla, con el membrete del consultorio y los dos formatos. Sin movimiento: en el diseño es
 * una lámina quieta.
 *
 * Anclas al producto (solo módulos de copy y de lógica; `ficha-timeline-parts.tsx` es cliente y no se monta):
 * `HC_HOME_COPY.tabLabel`, `CLINICAL_NOTE_KIND_LABEL` (el título de cada ficha es su tipo), `FICHA_VISIBILITY_COPY`
 * («Solo yo» / «Compartida con vos») y `FICHA_CARD_COPY` («PDF» / «Word»).
 * El diseño decía «Solo vos», «Sesión de osteopatía» y «WORD»: acá va lo que dice la app.
 */

const VISIBILITY = {
  own: { label: FICHA_VISIBILITY_COPY.onlyMe, tone: "pending" },
  shared: { label: FICHA_VISIBILITY_COPY.sharedBy, tone: "confirmed" },
} as const;

export function FichaScene({ className, soft }: StillSceneProps) {
  const { patient, clinic, rows } = fichaSceneData();
  return (
    <Scene name="ficha" soft={soft} still className={cx(kit.pad, s.root, className)}>
      <Eyebrow>
        {HC_HOME_COPY.tabLabel} · {patient}
      </Eyebrow>
      {rows.map((row, i) => (
        <Row
          key={row.kind}
          first={i === 0}
          lead={<Avatar initials={practitionerInitials(row.author.name)} color={row.author.color} />}
          title={CLINICAL_NOTE_KIND_LABEL[row.kind]}
          sub={`${row.author.name} · ${row.date}`}
        >
          <Tag tone={VISIBILITY[row.visibility].tone}>{VISIBILITY[row.visibility].label}</Tag>
        </Row>
      ))}
      <div className={s.doc}>
        <div className={s.page}>
          <div className={s.letterhead}>
            <Monogram initials={clinic.initials} className={s.mark} />
            <span className={s.clinic}>{clinic.name}</span>
          </div>
          <span className={s.line} />
          <span className={s.line} />
          <span className={s.line} />
          <span className={s.line} />
        </div>
        <div className={s.formats}>
          <span className={s.format}>{FICHA_CARD_COPY.pdf}</span>
          <span className={s.format}>{FICHA_CARD_COPY.word}</span>
        </div>
      </div>
    </Scene>
  );
}
