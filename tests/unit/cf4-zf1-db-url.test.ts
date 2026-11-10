/**
 * [CF4-ZF1-6] (fila 5 de los hallazgos de CF4, sesión OPS): el canal service de `lib/db.ts` elegía su URL con `??`. Con
 * `DATABASE_URL_SERVICE=""` (una variable cargada vacía en Vercel, o un `.env` con la clave sin valor) el `""` ganaba
 * y Prisma caía a la URL por defecto del datasource, la del rol de la APP (`kinesoft_app`, con RLS): el turnero, el
 * webhook y Plataforma corrían sin BYPASSRLS y sin GUC de tenant → 0 filas o errores de policy. Un vacío (o solo
 * espacios) cuenta como «no está» y se pasa a la siguiente opción.
 */
import { describe, it, expect } from "vitest";
import { resolveServiceDbUrl } from "@/lib/db";

describe("[CF4-ZF1-6] URL del canal service", () => {
  it("[CF4-ZF1-6] un DATABASE_URL_SERVICE vacío o con espacios no gana: cae a DIRECT_URL y después a DATABASE_URL", () => {
    expect(resolveServiceDbUrl({ DATABASE_URL_SERVICE: "", DIRECT_URL: "postgres://owner", DATABASE_URL: "postgres://app" })).toBe(
      "postgres://owner"
    );
    expect(resolveServiceDbUrl({ DATABASE_URL_SERVICE: "   ", DIRECT_URL: "", DATABASE_URL: "postgres://app" })).toBe("postgres://app");
    expect(resolveServiceDbUrl({ DATABASE_URL_SERVICE: " postgres://svc ", DIRECT_URL: "postgres://owner" })).toBe("postgres://svc");
    expect(resolveServiceDbUrl({})).toBeUndefined();
  });
});
