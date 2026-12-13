import "server-only";
import { GatewayError } from "./api";

export type Loaded<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** Runs a gateway call and keeps its error as data, so a page can show it instead of crashing. */
export async function load<T>(fetcher: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await fetcher() };
  } catch (error) {
    if (error instanceof GatewayError) {
      return { ok: false, status: error.status, message: error.message };
    }
    throw error;
  }
}
