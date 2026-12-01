import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/lib/auth";

export function proxy(req: NextRequest) {
  const d = decideAccess(
    {
      pathname: req.nextUrl.pathname,
      authorization: req.headers.get("authorization"),
      gatewayToken: req.headers.get("x-gateway-token"),
    },
    process.env
  );
  if (d.allow) return NextResponse.next();
  return new NextResponse(d.message, {
    status: d.status,
    headers: d.status === 401 ? { "WWW-Authenticate": 'Basic realm="MMA console", charset="UTF-8"' } : {},
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|models/).*)"],
};
