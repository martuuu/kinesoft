import { PageSkeleton, Skel, SkelCard, SkelHeader } from "@/components/ui/skeleton";

/**
 * BC1 · IMP-UI1: esqueleto de /pacientes/importar con la forma de la pantalla sin importación abierta (la más común):
 * encabezado, «Cómo funciona» en dos columnas y la zona de subida. Mismo ancho máximo que la página (880 px) para que
 * no salte al pintar.
 */
export default function ImportarPacientesLoading() {
  return (
    <PageSkeleton label="Cargando la importación de pacientes">
      <div style={{ display: "grid", gap: 16, maxWidth: 880 }}>
        <SkelHeader actions={1} titleW={240} />
        <SkelCard pad={24}>
          <Skel w={140} h={18} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "28px 1fr", gap: 12 }}>
                <Skel w={28} h={28} r={999} />
                <div style={{ display: "grid", gap: 6 }}>
                  <Skel w="50%" h={14} />
                  <Skel w="90%" h={12} />
                  <Skel w="70%" h={12} />
                </div>
              </div>
            ))}
          </div>
        </SkelCard>
        <SkelCard pad={24}>
          <Skel h={180} r={16} />
          <Skel w="60%" h={12} />
        </SkelCard>
      </div>
    </PageSkeleton>
  );
}
