/**
 * PP-UI-AUTH (W4): la marca de un consultorio en las pantallas de entrada (bienvenida, invitación PP0-c). Reusa
 * `ClinicMark` de UI-TRN-BR: el logo (`/<slug>/logo`, solo la ruta propia) con las iniciales DEBAJO hasta que carga y
 * sin `<img>` roto si la ruta da 404. Decorativa: el nombre del consultorio va siempre en texto al lado o abajo.
 */
import { ClinicMark } from "@/components/booking/clinic-mark";
import s from "./auth.module.css";

const MONO = { 40: s.mono40, 56: s.mono56, 72: s.mono72 } as const;

export function AuthClinicMark({ name, logoUrl, size }: { name: string; logoUrl: string | null; size: keyof typeof MONO }) {
  return (
    <span className={s.mark} style={{ minHeight: size }}>
      <ClinicMark name={name} logoUrl={logoUrl} monoClassName={`${s.mono} ${MONO[size]}`} size={size} />
    </span>
  );
}
