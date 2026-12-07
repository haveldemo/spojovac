// Jen typy rozhraní adaptéru (Cloudflare varianta čte data výhradně z databází).
import type { Rec } from "./policy.js";
export interface Query {
  text?: string;
  textFields: string[];
  filters: Record<string, string | number | boolean>;
  limit: number;
}
export interface Adapter {
  list(q: Query): Promise<Rec[]>;
  get(id: string): Promise<Rec | null>;
  create?(data: Rec): Promise<Rec>;
  update?(id: string, data: Rec): Promise<Rec | null>;
  delete?(id: string): Promise<boolean>;
  restrictColumns?(cols: string[]): void;
  columnNames?(): string[];
}
