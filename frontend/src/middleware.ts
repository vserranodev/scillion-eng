import { NextRequest, NextResponse } from "next/server";

const ACCESS_TOKEN_KEY = "scillion_access_token";

export function middleware(request: NextRequest) {
  const token = request.cookies.get(ACCESS_TOKEN_KEY)?.value;
  const { pathname } = request.nextUrl;

  // 1. Si NO hay token y está intentando entrar al dashboard -> Al Login
  if (!token && pathname.startsWith("/dashboard")) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  // 2. Si HAY token y está en la página de login (/) -> Al Dashboard (opcional pero recomendado)
  if (token && pathname === "/") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/dashboard/:path*", "/testing"],
};