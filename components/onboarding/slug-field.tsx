"use client";

/**
 * GA · SLUG-UX: campo «Tu dirección» del paso Consultorio (decisión de Martin del 20-nov, plan «GA», «Dirección
 * pública»: «el nombre queda tal cual lo pone el consultorio. No le agregamos nada. Si se repite el nombre, se le
 * informa al consultorio y deberá modificarlo al momento de elegirlo, cuanto mucho le sugerimos dos o tres opciones»).
 *
 * - Mientras la persona no lo toca, sigue al nombre (`slugify`). Si lo edita, queda lo suyo; si lo vacía, vuelve a
 *   seguir al nombre.
 * - Consulta al server con debounce (`checkOnboardingSlug`, 450 ms) y muestra la A4 (`.k-busy` con `aria-busy`)
 *   mientras tanto. Tomada, reservada o inválida → el aviso en el campo y 2 o 3 sugerencias LIBRES (verificadas en la
 *   base) como botones: tocar una la pone en el campo.
 * - La URL completa se ve siempre: el prefijo del host va pegado al control y la línea de estado la repite entera.
 * - Es lectura (no escribe): no va por `useLightSave`. Un error de red o el rate limit no traba el alta: se avisa y la
 *   action vuelve a chequear al crear (`saveOnboardingClinic`), que es la que manda.
 */
import { useEffect, useId, useRef, useState } from "react";
import { checkOnboardingSlug } from "@/lib/onboarding";
import { normalizeSlug, slugify, typingSlug, SLUG_STATUS_MESSAGE, type SlugStatus } from "@/lib/onboarding-logic";
import css from "./onboarding.module.css";

export const SLUG_CHECK_DEBOUNCE_MS = 450;

/** Lo que el server rechazó al crear (carrera o tomada): se muestra mientras el campo siga diciendo eso mismo. */
export type SlugRejection = { slug: string; message: string; suggestions: string[] };

/** Estado que el paso necesita para no dejar avanzar con una dirección tomada. */
export type SlugFieldState = { slug: string; status: SlugStatus | "checking" | "unknown" };

export type SlugView =
  | { kind: "empty" }
  | { kind: "checking" }
  | { kind: "free" }
  | { kind: "unknown"; message: string }
  | { kind: "bad"; message: string; suggestions: string[] };

/**
 * Lo que dice la línea de estado. Pura (sin efectos) para el render test: la rechazada del server gana sobre un «libre»
 * viejo de la consulta, siempre que el campo siga diciendo la misma dirección.
 */
export function slugView(
  slug: string,
  check: { slug: string; status: SlugStatus; suggestions: string[] } | null,
  o: { pending: boolean; failed: string | null; rejection: SlugRejection | null }
): SlugView {
  if (!slug) return { kind: "empty" };
  if (o.rejection && o.rejection.slug === slug) {
    return { kind: "bad", message: o.rejection.message, suggestions: o.rejection.suggestions };
  }
  if (o.pending || !check || check.slug !== slug) {
    return o.failed && !o.pending ? { kind: "unknown", message: o.failed } : { kind: "checking" };
  }
  if (check.status === "free") return { kind: "free" };
  return { kind: "bad", message: SLUG_STATUS_MESSAGE[check.status], suggestions: check.suggestions };
}

export function SlugField({
  name,
  vertical,
  siteHost,
  rejection,
  onState,
}: {
  /** Nombre del consultorio tal como está en su campo (el slug lo sigue mientras no se edite). */
  name: string;
  vertical: "GENERAL" | "KINESIOLOGY";
  /** Host público («consultorioonline.com.ar»): la dirección se muestra entera. */
  siteHost: string;
  rejection: SlugRejection | null;
  onState: (s: SlugFieldState) => void;
}) {
  const id = useId();
  const statusId = `${id}-status`;
  const [typed, setTyped] = useState<string | null>(null);
  const [check, setCheck] = useState<{ slug: string; status: SlugStatus; suggestions: string[] } | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sin tocar, sigue al nombre; con el nombre vacío no hay dirección que mostrar.
  const raw = typed ?? (name.trim() ? slugify(name) : "");
  const slug = normalizeSlug(raw);

  useEffect(() => {
    if (!slug || (check && check.slug === slug)) {
      // Vacío, o volvió a una dirección ya consultada: se descarta la consulta en vuelo de la anterior.
      seq.current++;
      setPending(false);
      setFailed(null);
      return;
    }
    setPending(true);
    setFailed(null);
    const mine = ++seq.current;
    const t = window.setTimeout(async () => {
      try {
        const r = await checkOnboardingSlug({ slug, vertical });
        if (mine !== seq.current) return;
        if (r.ok) setCheck({ slug: r.data.slug, status: r.data.status, suggestions: r.data.suggestions });
        else setFailed(`${r.error} Igual la revisamos al crear el consultorio.`);
      } catch {
        if (mine !== seq.current) return;
        setFailed("No pudimos revisar la dirección ahora. La revisamos al crear el consultorio.");
      } finally {
        if (mine === seq.current) setPending(false);
      }
    }, SLUG_CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // `check` fuera a propósito: cambia por la respuesta de esta misma consulta y no tiene que volver a disparar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, vertical]);

  const view = slugView(slug, check, { pending, failed, rejection });

  const status: SlugFieldState["status"] =
    view.kind === "free"
      ? "free"
      : view.kind === "bad"
        ? check?.slug === slug && check.status !== "free" && !(rejection && rejection.slug === slug)
          ? check.status
          : "taken"
        : view.kind === "checking"
          ? "checking"
          : view.kind === "empty"
            ? "invalid"
            : "unknown";
  useEffect(() => {
    onState({ slug, status });
  }, [slug, status, onState]);

  const pick = (s: string) => {
    setTyped(s);
    // Foco al campo sin mover la página: la persona ve la dirección elegida donde estaba mirando.
    inputRef.current?.focus({ preventScroll: true });
  };

  const bad = view.kind === "bad";
  return (
    <div className="k-field" style={{ minWidth: 0 }}>
      <label htmlFor={id} className="k-label">
        Tu dirección
      </label>
      <div className={`${css.slugBox} ${bad ? css.slugBoxBad : ""}`}>
        <span className={css.slugPrefix} aria-hidden>
          {siteHost}/
        </span>
        <input
          ref={inputRef}
          id={id}
          name="slug"
          className={css.slugInput}
          value={raw}
          onChange={(e) => {
            const v = typingSlug(e.target.value);
            setTyped(v ? v : null);
          }}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={40}
          aria-invalid={bad || undefined}
          aria-describedby={statusId}
          placeholder="nombre-de-tu-consultorio"
        />
      </div>
      <div id={statusId} className={css.slugStatus} aria-live="polite">
        {view.kind === "empty" ? (
          <span className="k-hint">Sale del nombre del consultorio. La podés cambiar.</span>
        ) : view.kind === "checking" ? (
          <span className={`k-hint k-busy ${css.slugChecking}`} aria-busy="true">
            Revisando si {siteHost}/{slug} está libre…
          </span>
        ) : view.kind === "free" ? (
          <span className={css.slugFree}>
            Libre. La página de tu consultorio va a estar en{" "}
            <strong className={css.slugUrl}>
              {siteHost}/{slug}
            </strong>
          </span>
        ) : view.kind === "unknown" ? (
          <span className="k-hint">{view.message}</span>
        ) : (
          <>
            <span className="k-field-error" role="alert">
              <span>
                <strong className={css.slugUrl}>
                  {siteHost}/{slug}
                </strong>
                : {view.message}
              </span>
            </span>
            {view.suggestions.length > 0 && (
              <span className={css.slugSuggest}>
                <span className={css.slugSuggestLabel}>Libres:</span>
                {view.suggestions.map((s) => (
                  <button key={s} type="button" className={css.slugChip} onClick={() => pick(s)}>
                    <span className={css.slugChipHost}>{siteHost}</span>/<strong>{s}</strong>
                  </button>
                ))}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
