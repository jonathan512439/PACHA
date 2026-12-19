// Base en memoria con la parte de supabase-js que usan las pruebas (filtros, insertar, actualizar y upsert).
// No resuelve relaciones: las columnas pedidas en select() se ignoran y se devuelven filas completas.
type Fila = Record<string, unknown>;
type Err = { code?: string; message: string } | null;

export class BaseFalsa {
  tablas: Record<string, Fila[]> = {};
  /** Error que devolverá la próxima escritura en esa tabla (p. ej. { alerts: {...} }). */
  fallas: Record<string, NonNullable<Err>> = {};
  private n = 0;

  t(nombre: string) { return (this.tablas[nombre] ??= []); }
  from(nombre: string) { return new Consulta(this, nombre); }
  storage = { from: () => ({
    upload: async () => ({ error: null }), list: async () => ({ data: [] }),
    getPublicUrl: (r: string) => ({ data: { publicUrl: `https://x/${r}` } }), createSignedUrls: async () => ({ data: [] }),
  }) };
  id() { return `id-${++this.n}`; }
}

class Consulta implements PromiseLike<{ data: Fila[] | null; error: Err }> {
  private filtros: ((f: Fila) => boolean)[] = [];
  private op: "leer" | "insertar" | "actualizar" | "upsert" = "leer";
  private datos: Fila = {};
  private clave = "id";
  private tope = Infinity;
  private orden: { c: string; asc: boolean } | null = null;
  constructor(private base: BaseFalsa, private tabla: string) {}

  select() { return this; }
  insert(d: Fila) { this.op = "insertar"; this.datos = d; return this; }
  update(d: Fila) { this.op = "actualizar"; this.datos = d; return this; }
  upsert(d: Fila, o?: { onConflict?: string }) { this.op = "upsert"; this.datos = d; this.clave = o?.onConflict ?? "id"; return this; }
  eq(c: string, v: unknown) {
    const [col, clave] = c.split("->>"); // "contexto->>bsuid": un campo dentro de un jsonb
    this.filtros.push((f) => (clave ? (f[col] as Fila | null)?.[clave] : f[c]) === v);
    return this;
  }
  in(c: string, v: unknown[]) { this.filtros.push((f) => v.includes(f[c])); return this; }
  neq(c: string, v: unknown) { this.filtros.push((f) => f[c] !== v); return this; }
  is(c: string, v: unknown) { this.filtros.push((f) => (f[c] ?? null) === v); return this; }
  order(c: string, o?: { ascending?: boolean }) { this.orden ??= { c, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.tope = n; return this; }

  private ejecutar(): { data: Fila[] | null; error: Err } {
    const filas = this.base.t(this.tabla);
    if (this.op !== "leer" && this.base.fallas[this.tabla]) {
      const error = this.base.fallas[this.tabla];
      delete this.base.fallas[this.tabla];
      return { data: null, error };
    }
    if (this.op === "insertar") {
      if (this.datos.source_url && filas.some((f) => f.source_url === this.datos.source_url)) return { data: null, error: { code: "23505", message: "duplicado" } };
      const nueva = { id: this.base.id(), created_at: new Date().toISOString(), processed_at: null, ...this.datos };
      filas.push(nueva);
      return { data: [{ ...nueva }], error: null };
    }
    if (this.op === "upsert") {
      const previa = filas.find((f) => this.clave.split(",").every((k) => f[k] === this.datos[k]));
      if (previa) Object.assign(previa, this.datos); else filas.push({ ...this.datos });
      return { data: [this.datos], error: null };
    }
    let r = filas.filter((f) => this.filtros.every((x) => x(f)));
    if (this.op === "actualizar") r.forEach((f) => Object.assign(f, this.datos));
    const o = this.orden;
    if (o) r = r.toSorted((a, b) => String(a[o.c]).localeCompare(String(b[o.c])) * (o.asc ? 1 : -1));
    return { data: r.slice(0, this.tope).map((f) => ({ ...f })), error: null };
  }
  private async una(obligatoria: boolean) {
    const { data, error } = this.ejecutar();
    if (error) return { data: null, error };
    if (!data?.length && obligatoria) return { data: null, error: { message: "sin filas" } };
    return { data: data?.[0] ?? null, error: null };
  }
  single() { return this.una(true); }
  maybeSingle() { return this.una(false); }
  then<A, B>(ok?: ((v: { data: Fila[] | null; error: Err }) => A | PromiseLike<A>) | null, mal?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.ejecutar()).then(ok, mal);
  }
}
