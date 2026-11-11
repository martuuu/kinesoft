/**
 * Directorio de usuarios de /plataforma (BO3-D). Sin "use client": filas y paginado se renderizan en el server con
 * la página que trajo `searchPlatformUsers`; solo el buscador y la tarjeta «Solo en Auth» son client components.
 *
 * PHI: para la parte de portal la fila dice «Paciente en N consultorios» y nada más (`rowTenantsSummary`). El
 * render test lo fija con un fixture.
 *
 * La tabla tiene scroll horizontal propio (`overflowX: auto` + `minWidth`), como la de consultorios, para que en
 * 360 px no scrollee la página entera. MB-1f (C-MB3): bajo 768 cada fila es una card con rótulos (`data-label`).
 * MB2-PLAT (C-MB2-T, R-MB-15): también en tablet (768-1023), con las 4 celdas en una fila bajo el usuario.
 */
import { displayUserName } from "@/lib/display-name";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import type { PlatformUserPage, PlatformUserRow } from "@/lib/platform-health-logic";
import { UserSearch } from "@/components/plataforma/users/user-search";
import { AuthOnlyCard } from "@/components/plataforma/users/auth-only-card";
import {
  USER_KIND_LABEL,
  buildUsersHref,
  rowTenantsSummary,
  totalPages,
  userHref,
  usersCountLabel,
  type UsersQuery,
} from "@/components/plataforma/users/users-logic";
import table from "@/components/plataforma/responsive-table.module.css";

// Mínimos 180+100+140+104+104 = 628 + 4 gaps de 12 + padding 32 = 708.
// MB2-PLAT (R-MB-15): eran 240/130/200/110/110 = 870 y a 1024 (sidebar de 246 + padding de 28 → ~733-750 útiles)
// «Estado» quedaba fuera del corte de la tabla. Con 708 entra a 1024 aun con la barra de scroll de Windows (17 px).
// Lo que más mide en cada columna fija: «Paciente de portal» (parte en 2 líneas en 100), la etiqueta «Superadmin» (~96)
// y «Deshabilitado» (~85). De 768 a 1023 la tabla es card (`.cardsTablet`, C-MB2-T).
const COLS = "minmax(180px,1.6fr) 100px minmax(140px,1.2fr) 104px 104px";
const MIN_WIDTH = 708;
const TABLE_VARS = { "--pt-cols": COLS, "--pt-min-w": `${MIN_WIDTH}px` } as CSSProperties;

function Head({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--navy-500)", whiteSpace: "nowrap" }}>
      {children}
    </div>
  );
}

function Row({ r }: { r: PlatformUserRow }) {
  return (
    <div
      data-user-row={r.id}
      className={table.row}
      style={{
        gap: 12,
        padding: "12px 16px",
        borderBottom: "1px solid rgba(15,30,51,0.05)",
        alignItems: "center",
        fontSize: 13,
        color: "var(--navy-700)",
      }}
    >
      <div style={{ minWidth: 0 }}>
        {/* MB2-PLAT (R-MB-15): era un inline de ~18 px de alto (25 de los 26 targets < 24 de la pantalla); `.hitLink`
            lo hace tocable en 44 sin cambiar lo que se ve (el área tapa media línea del email, que no es interactivo). */}
        <Link
          href={userHref(r.id)}
          className={table.hitLink}
          style={{ fontWeight: 700, color: "var(--navy-900)", textDecoration: "none", overflowWrap: "anywhere" }}
        >
          {displayUserName(r.fullName)}
        </Link>
        {/* DIR-0: el email va siempre en su línea (es el dato «Email»), nunca en lugar del nombre. */}
        <div style={{ fontSize: 12, color: "var(--navy-300)", overflowWrap: "anywhere" }}>{r.email}</div>
      </div>
      <div data-label="Tipo">{USER_KIND_LABEL[r.kind]}</div>
      <div data-label="Consultorios" style={{ fontSize: 12.5 }}>{rowTenantsSummary(r)}</div>
      <div data-label="Plataforma">{r.isPlatformAdmin ? <Tag tone="lime">Superadmin</Tag> : <span style={{ color: "var(--navy-300)" }}>—</span>}</div>
      <div data-label="Estado">
        {r.disabled ? (
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--danger-fg)" }}>Deshabilitado</span>
        ) : (
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--lime-700)" }}>Habilitado</span>
        )}
      </div>
    </div>
  );
}

function Pagination({ page, query }: { page: PlatformUserPage; query: UsersQuery }) {
  const pages = totalPages(page.total, page.pageSize);
  if (pages <= 1) return null;
  const linkStyle: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "var(--sky-700)" };
  return (
    <nav aria-label="Paginación" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <span style={{ fontSize: 13, color: "var(--navy-500)" }}>
        Página {page.page} de {pages}
      </span>
      <span style={{ display: "flex", gap: 16 }}>
        {page.page > 1 && (
          <Link href={buildUsersHref(query, page.page - 1)} className={table.chip} style={linkStyle}>
            ← Anterior
          </Link>
        )}
        {page.page < pages && (
          <Link href={buildUsersHref(query, page.page + 1)} className={table.chip} style={linkStyle}>
            Siguiente →
          </Link>
        )}
      </span>
    </nav>
  );
}

export function UserList({ page, query }: { page: PlatformUserPage; query: UsersQuery }) {
  const filtered = !!query.q || query.kind !== "all";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Card className={table.tapScope} style={{ padding: 16 }}>
        <UserSearch q={query.q} kind={query.kind} />
      </Card>

      {page.authOnly && <AuthOnlyCard hit={page.authOnly} />}

      <div style={{ fontSize: 13, color: "var(--navy-500)" }}>
        {usersCountLabel(page.total)}
        {filtered ? " con estos filtros" : ""}
      </div>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div className={`${table.scroller} ${table.cardsTablet}`} style={TABLE_VARS}>
          <div className={table.inner}>
            <div
              className={table.head}
              style={{
                gap: 12,
                padding: "10px 16px",
                borderBottom: "1px solid rgba(15,30,51,0.07)",
                background: "rgba(246,249,253,0.6)",
              }}
            >
              <Head>Usuario</Head>
              <Head>Tipo</Head>
              <Head>Consultorios</Head>
              <Head>Plataforma</Head>
              <Head>Estado</Head>
            </div>
            {page.rows.length === 0 ? (
              <div style={{ padding: 24, fontSize: 13, color: "var(--navy-500)" }}>
                {filtered ? "No hay usuarios con estos filtros." : "Todavía no hay usuarios."}
              </div>
            ) : (
              page.rows.map((r) => <Row key={r.id} r={r} />)
            )}
          </div>
        </div>
      </Card>

      <Pagination page={page} query={query} />
    </div>
  );
}
