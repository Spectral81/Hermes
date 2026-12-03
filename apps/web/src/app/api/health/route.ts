import { NextResponse } from 'next/server';

/** Health check público mínimo (sin configuración ni datos internos). */
export async function GET() {
  return NextResponse.json({ ok: true });
}
